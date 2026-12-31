import type { ConnectClient } from "../api/connect-client";
import type {
  ParsedAggregatedUsageEvents,
  ParsedModelUsageRow,
  ParsedUsageCallEvent,
  UpstreamRequestAuth,
} from "../api/types";
import type { AuthProvider } from "../auth/auth-provider";
import type { ILocalSessionService, IStatsService } from "./contracts";
import { supplementAggregatedUsage } from "./merge-snapshot";
import {
  ErrorCode,
  UsageMonitorError,
  type AggregatedTokenUsage,
  type BillingCycle,
  type IsoDateTime,
  type LocalSessionItem,
  type Money,
  type MonthlyHistoryReport,
  type MonthlyUsageBar,
  type StatsQuery,
  type StatsRankingItem,
  type StatsReport,
  type UsageTrendPoint,
} from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const MAX_RANGE_MS = 365 * DAY_MS;
const HOURLY_LIMIT_MS = 72 * HOUR_MS;
const FILTER_PAGE_SIZE = 100;
const MAX_FILTER_PAGES = 3;
const MAX_FILTER_EVENTS = 300;
const MONTHLY_CACHE_MS = 10 * 60 * 1000;
const MONTHLY_CONCURRENCY = 3;
const TOP_MODELS = 5;

export interface StatsServiceDeps {
  readonly auth: AuthProvider;
  readonly connect: ConnectClient;
  readonly getCurrentCycle: () => BillingCycle | null;
  readonly localSessions?: ILocalSessionService;
  readonly now?: () => Date;
}

interface TokenTotals {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  cost: Money | null;
  calls: number;
}

interface FilteredPageBatch {
  readonly ok: boolean;
  readonly events: readonly ParsedUsageCallEvent[];
  readonly totalCount: number | null;
  readonly errorClass: string | null;
}

export class StatsService implements IStatsService {
  private readonly monthlyCache = new Map<number, { readonly at: number; readonly report: MonthlyHistoryReport }>();

  constructor(private readonly deps: StatsServiceDeps) {}

  async queryStats(query: StatsQuery): Promise<StatsReport> {
    const now = this.now();
    const window = this.resolveWindow(query, now);
    const auth = await this.requireAuth();
    const [aggregated, filtered, sessions] = await Promise.all([
      this.deps.connect.getAggregatedUsageEvents(auth, window),
      this.fetchFiltered(auth, window.startMs, window.endMs),
      this.loadSessions(),
    ]);
    if (!aggregated.ok && !filtered.ok) {
      throw new UsageMonitorError(failureCode(aggregated.errorClass ?? filtered.errorClass), "Usage statistics are unavailable.");
    }

    const granularity = window.endMs - window.startMs <= HOURLY_LIMIT_MS ? "hour" : "day";
    const trend = buildTrend(window.startMs, window.endMs, granularity, filtered.events);
    const usage = aggregated.ok
      ? usageFromAggregated(aggregated.data, window, filtered.ok ? filtered.events : [])
      : usageFromEvents(filtered.events, window);
    const sessionsById = new Map(sessions.map((session) => [session.id, session]));
    return {
      range: query.range,
      periodStart: new Date(window.startMs).toISOString(),
      periodEnd: new Date(window.endMs).toISOString(),
      granularity,
      fetchedAt: now.toISOString(),
      usage,
      totalCalls: filtered.ok ? (filtered.totalCount ?? filtered.events.length) : 0,
      trend,
      peakPoint: peakTrendPoint(trend),
      modelRankings: modelRankings(usage, filtered.events),
      sessionRankings: sessionRankings(filtered.events, sessionsById),
      projectRankings: projectRankings(filtered.events, sessionsById),
    };
  }

  async queryMonthlyHistory(year: number): Promise<MonthlyHistoryReport> {
    const now = this.now();
    assertYear(year, now);
    const cached = this.monthlyCache.get(year);
    if (cached && now.getTime() - cached.at < MONTHLY_CACHE_MS) return cached.report;

    const auth = await this.requireAuth();
    let stopForRateLimit = false;
    const months = await mapLimited(
      Array.from({ length: 12 }, (_, index) => index + 1),
      MONTHLY_CONCURRENCY,
      async (month): Promise<MonthlyUsageBar> => {
        const range = monthRange(year, month, now.getTime());
        if (!range || stopForRateLimit) return emptyMonth(month);
        const result = await this.deps.connect.getAggregatedUsageEvents(auth, range);
        if (!result.ok) {
          if (result.errorClass === "rate_limited") stopForRateLimit = true;
          return emptyMonth(month);
        }
        return monthBar(month, result.data);
      },
    );
    const report: MonthlyHistoryReport = {
      year,
      fetchedAt: now.toISOString(),
      months: [...months].sort((left, right) => left.month - right.month),
    };
    this.monthlyCache.set(year, { at: now.getTime(), report });
    return report;
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private async requireAuth(): Promise<UpstreamRequestAuth> {
    let credentials: Awaited<ReturnType<AuthProvider["getCredentials"]>>;
    try {
      credentials = await this.deps.auth.getCredentials();
    } catch (error) {
      if (error instanceof UsageMonitorError) {
        throw new UsageMonitorError(error.code, "Sign in to Cursor.", { statusCode: error.statusCode });
      }
      throw new UsageMonitorError(ErrorCode.AuthRequired, "Sign in to Cursor.");
    }
    if (credentials.source === "none" || (!credentials.accessToken && !credentials.sessionCookie)) {
      throw new UsageMonitorError(ErrorCode.AuthRequired, "Sign in to Cursor.");
    }
    return { accessToken: credentials.accessToken, sessionCookie: credentials.sessionCookie };
  }

  private resolveWindow(query: StatsQuery, now: Date): { startMs: number; endMs: number } {
    const nowMs = now.getTime();
    switch (query.range) {
      case "today":
        return { startMs: startOfLocalDay(nowMs), endMs: nowMs };
      case "1d":
        return { startMs: nowMs - DAY_MS, endMs: nowMs };
      case "7d":
        return { startMs: nowMs - 7 * DAY_MS, endMs: nowMs };
      case "14d":
        return { startMs: nowMs - 14 * DAY_MS, endMs: nowMs };
      case "30d":
        return { startMs: nowMs - 30 * DAY_MS, endMs: nowMs };
      case "cycle":
        return cycleWindow(this.deps.getCurrentCycle(), nowMs);
      case "custom":
        return customWindow(query.customStartMs, query.customEndMs);
      default:
        return { startMs: nowMs - 30 * DAY_MS, endMs: nowMs };
    }
  }

  private async fetchFiltered(auth: UpstreamRequestAuth, startMs: number, endMs: number): Promise<FilteredPageBatch> {
    const events: ParsedUsageCallEvent[] = [];
    let totalCount: number | null = null;
    let sawOk = false;
    let errorClass: string | null = null;
    for (let page = 1; page <= MAX_FILTER_PAGES && events.length < MAX_FILTER_EVENTS; page += 1) {
      const result = await this.deps.connect.getFilteredUsageEvents(auth, {
        startMs,
        endMs,
        page,
        pageSize: FILTER_PAGE_SIZE,
      });
      if (!result.ok) {
        errorClass = result.errorClass;
        break;
      }
      sawOk = true;
      totalCount = result.data.totalCount;
      events.push(...result.data.events);
      if (result.data.events.length < FILTER_PAGE_SIZE) break;
      if (totalCount != null && events.length >= totalCount) break;
    }
    if (events.length > MAX_FILTER_EVENTS) events.length = MAX_FILTER_EVENTS;
    return { ok: sawOk, events, totalCount, errorClass };
  }

  private async loadSessions(): Promise<readonly LocalSessionItem[]> {
    if (!this.deps.localSessions) return [];
    try {
      const snapshot = await this.deps.localSessions.scanSessions();
      return snapshot.sessions;
    } catch {
      return [];
    }
  }
}

function cycleWindow(cycle: BillingCycle | null, nowMs: number): { startMs: number; endMs: number } {
  const startMs = parseTime(cycle?.periodStart);
  const endMs = parseTime(cycle?.periodEnd);
  if (startMs != null && endMs != null && endMs > startMs) return { startMs, endMs };
  if (startMs != null && nowMs > startMs) return { startMs, endMs: nowMs };
  return { startMs: nowMs - 30 * DAY_MS, endMs: nowMs };
}

function customWindow(startMs: number | undefined, endMs: number | undefined): { startMs: number; endMs: number } {
  if (typeof startMs !== "number" || typeof endMs !== "number" || !Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs >= endMs) {
    throw new UsageMonitorError(ErrorCode.ConfigInvalid, "Custom range is invalid.");
  }
  const clampedStart = endMs - startMs > MAX_RANGE_MS ? endMs - MAX_RANGE_MS : startMs;
  return { startMs: clampedStart, endMs };
}

function assertYear(year: number, now: Date): void {
  if (!Number.isInteger(year) || year < 2020 || year > now.getFullYear() + 1) {
    throw new UsageMonitorError(ErrorCode.ConfigInvalid, "Year is out of range.");
  }
}

function monthRange(year: number, month: number, nowMs: number): { startMs: number; endMs: number } | null {
  const startMs = new Date(year, month - 1, 1).getTime();
  if (startMs > nowMs) return null;
  const endMs = Math.min(new Date(year, month, 1).getTime(), nowMs);
  if (endMs <= startMs) return null;
  return { startMs, endMs };
}

function emptyMonth(month: number): MonthlyUsageBar {
  return { month, totalTokens: 0, totalCost: null, calls: 0, topModels: [] };
}

function monthBar(month: number, data: ParsedAggregatedUsageEvents): MonthlyUsageBar {
  const usage = usageFromAggregated(data, { startMs: 0, endMs: 0 });
  return {
    month,
    totalTokens: usage.totalTokens,
    totalCost: usage.totalCost,
    calls: 0,
    topModels: [...usage.models]
      .sort((left, right) => right.totalTokens - left.totalTokens || left.model.localeCompare(right.model))
      .slice(0, TOP_MODELS)
      .map((model) => ({ model: model.model, totalTokens: model.totalTokens, cost: model.cost })),
  };
}

function buildTrend(
  startMs: number,
  endMs: number,
  granularity: "hour" | "day",
  events: readonly ParsedUsageCallEvent[],
): UsageTrendPoint[] {
  const starts = bucketStarts(startMs, endMs, granularity);
  const points: UsageTrendPoint[] = starts.map((bucketStart) => ({
    bucketStart: new Date(bucketStart).toISOString(),
    label: granularity === "hour" ? hourLabel(bucketStart) : dayLabel(bucketStart),
    totalTokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cost: null,
    calls: 0,
  }));
  const mutable = points.map((point) => ({ ...point }));
  for (const event of events) {
    const timestamp = parseTime(event.timestamp);
    if (timestamp == null || timestamp < startMs || timestamp >= endMs) continue;
    const index = bucketIndex(starts, timestamp);
    const point = index >= 0 ? mutable[index] : undefined;
    if (!point) continue;
    const tokens = eventTokens(event);
    point.inputTokens += tokens.inputTokens;
    point.outputTokens += tokens.outputTokens;
    point.cacheReadTokens += tokens.cacheReadTokens;
    point.cacheWriteTokens += tokens.cacheWriteTokens;
    point.totalTokens += tokens.totalTokens;
    point.cost = addMoney(point.cost, event.cost);
    point.calls += 1;
  }
  return mutable;
}

function peakTrendPoint(trend: readonly UsageTrendPoint[]): UsageTrendPoint | null {
  let peak: UsageTrendPoint | null = null;
  for (const point of trend) {
    if (point.totalTokens <= 0) continue;
    if (!peak || point.totalTokens > peak.totalTokens) peak = point;
  }
  return peak;
}

function modelRankings(usage: AggregatedTokenUsage, events: readonly ParsedUsageCallEvent[]): StatsRankingItem[] {
  const calls = new Map<string, number>();
  const extras = new Map<string, TokenTotals>();
  for (const event of events) {
    const model = event.model ?? "unknown";
    calls.set(model, (calls.get(model) ?? 0) + 1);
    const tokens = eventTokens(event);
    const current = extras.get(model) ?? emptyTotals();
    extras.set(model, addTotals(current, { ...tokens, cost: event.cost, calls: 1 }));
  }
  const seen = new Set<string>();
  const items: StatsRankingItem[] = usage.models.map((model) => {
    seen.add(model.model);
    return rankingItem(model.model, model.model, null, {
      inputTokens: model.inputTokens,
      outputTokens: model.outputTokens,
      cacheReadTokens: model.cacheReadTokens,
      cacheWriteTokens: model.cacheWriteTokens,
      totalTokens: model.totalTokens,
      cost: model.cost,
      calls: calls.get(model.model) ?? 0,
    });
  });
  for (const [model, totals] of extras) {
    if (seen.has(model)) continue;
    items.push(rankingItem(model, model, null, totals));
  }
  return items.sort(byTokens);
}

function sessionRankings(
  events: readonly ParsedUsageCallEvent[],
  sessions: ReadonlyMap<string, LocalSessionItem>,
): StatsRankingItem[] {
  const grouped = new Map<string, TokenTotals & { label: string; sublabel: string | null }>();
  for (const event of events) {
    const id = event.conversationId?.trim() ? event.conversationId : "unknown";
    const session = id === "unknown" ? undefined : sessions.get(id);
    const current = grouped.get(id) ?? {
      ...emptyTotals(),
      label: session?.title ?? (id === "unknown" ? "Untitled" : id.slice(0, 8)),
      sublabel: session?.projectName ?? null,
    };
    grouped.set(id, { ...addTotals(current, { ...eventTokens(event), cost: event.cost, calls: 1 }), label: current.label, sublabel: current.sublabel });
  }
  return [...grouped.entries()]
    .map(([key, totals]) => rankingItem(key, totals.label, totals.sublabel, totals))
    .sort(byTokens);
}

function projectRankings(
  events: readonly ParsedUsageCallEvent[],
  sessions: ReadonlyMap<string, LocalSessionItem>,
): StatsRankingItem[] {
  const grouped = new Map<string, TokenTotals>();
  for (const event of events) {
    const id = event.conversationId?.trim() ? event.conversationId : "";
    const projectName = (id ? sessions.get(id)?.projectName : undefined) ?? "Cursor";
    const current = grouped.get(projectName) ?? emptyTotals();
    grouped.set(projectName, addTotals(current, { ...eventTokens(event), cost: event.cost, calls: 1 }));
  }
  return [...grouped.entries()].map(([projectName, totals]) => rankingItem(projectName, projectName, null, totals)).sort(byTokens);
}

function usageFromAggregated(
  data: ParsedAggregatedUsageEvents,
  window: { startMs: number; endMs: number },
  filteredEvents: readonly ParsedUsageCallEvent[] = [],
): AggregatedTokenUsage {
  const base = finalizeUsage(data.rows, data, isoWindow(window));
  return supplementAggregatedUsage(base, filteredEvents, compareStatsModelUsage);
}

function compareStatsModelUsage(
  left: { readonly model: string; readonly totalTokens: number },
  right: { readonly model: string; readonly totalTokens: number },
): number {
  return right.totalTokens - left.totalTokens || left.model.localeCompare(right.model);
}

function usageFromEvents(events: readonly ParsedUsageCallEvent[], window: { startMs: number; endMs: number }): AggregatedTokenUsage {
  const rows: ParsedModelUsageRow[] = events.map((event) => {
    const tokens = eventTokens(event);
    return {
      model: event.model ?? "unknown",
      inputTokens: tokens.inputTokens,
      outputTokens: tokens.outputTokens,
      cacheWriteTokens: tokens.cacheWriteTokens,
      cacheReadTokens: tokens.cacheReadTokens,
      cost: event.cost,
    };
  });
  return finalizeUsage(rows, null, isoWindow(window));
}

function finalizeUsage(
  rows: readonly ParsedModelUsageRow[],
  header: ParsedAggregatedUsageEvents | null,
  period: { periodStart: IsoDateTime; periodEnd: IsoDateTime },
): AggregatedTokenUsage {
  const grouped = new Map<string, TokenTotals & { model: string }>();
  for (const row of rows) {
    const totalTokens = row.inputTokens + row.outputTokens + row.cacheReadTokens + row.cacheWriteTokens;
    const current = grouped.get(row.model);
    grouped.set(
      row.model,
      current
        ? { ...addTotals(current, { ...row, totalTokens, calls: 0 }), model: row.model }
        : { model: row.model, inputTokens: row.inputTokens, outputTokens: row.outputTokens, cacheReadTokens: row.cacheReadTokens, cacheWriteTokens: row.cacheWriteTokens, totalTokens, cost: row.cost, calls: 0 },
    );
  }
  const models = [...grouped.values()]
    .map((model) => ({
      model: model.model,
      inputTokens: model.inputTokens,
      outputTokens: model.outputTokens,
      cacheReadTokens: model.cacheReadTokens,
      cacheWriteTokens: model.cacheWriteTokens,
      totalTokens: model.totalTokens,
      cost: model.cost,
    }))
    .sort(compareStatsModelUsage);
  const summed = models.reduce(
    (sum, model) => addTotals(sum, { ...model, calls: 0 }),
    emptyTotals(),
  );
  const totalInputTokens = header?.totalInputTokens || summed.inputTokens;
  const totalOutputTokens = header?.totalOutputTokens || summed.outputTokens;
  const totalCacheWriteTokens = header?.totalCacheWriteTokens || summed.cacheWriteTokens;
  const totalCacheReadTokens = header?.totalCacheReadTokens || summed.cacheReadTokens;
  return {
    periodStart: period.periodStart,
    periodEnd: period.periodEnd,
    totalInputTokens,
    totalOutputTokens,
    totalCacheWriteTokens,
    totalCacheReadTokens,
    totalTokens: totalInputTokens + totalOutputTokens + totalCacheWriteTokens + totalCacheReadTokens,
    totalCost: header?.totalCost ?? summed.cost,
    models,
  };
}

function isoWindow(window: { startMs: number; endMs: number }): { periodStart: IsoDateTime; periodEnd: IsoDateTime } {
  if (window.startMs === 0 && window.endMs === 0) {
    return { periodStart: new Date(0).toISOString(), periodEnd: new Date(0).toISOString() };
  }
  return { periodStart: new Date(window.startMs).toISOString(), periodEnd: new Date(window.endMs).toISOString() };
}

function eventTokens(event: ParsedUsageCallEvent): Omit<TokenTotals, "cost" | "calls"> {
  const inputTokens = event.inputTokens ?? 0;
  const outputTokens = event.outputTokens ?? 0;
  const cacheReadTokens = event.cacheReadTokens ?? 0;
  const cacheWriteTokens = event.cacheWriteTokens ?? 0;
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
  };
}

function emptyTotals(): TokenTotals {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, cost: null, calls: 0 };
}

function addTotals(left: TokenTotals, right: Omit<TokenTotals, "totalTokens"> & { totalTokens?: number }): TokenTotals {
  const inputTokens = left.inputTokens + right.inputTokens;
  const outputTokens = left.outputTokens + right.outputTokens;
  const cacheReadTokens = left.cacheReadTokens + right.cacheReadTokens;
  const cacheWriteTokens = left.cacheWriteTokens + right.cacheWriteTokens;
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
    cost: addMoney(left.cost, right.cost),
    calls: left.calls + right.calls,
  };
}

function addMoney(left: Money | null, right: Money | null): Money | null {
  if (!left && !right) return null;
  return { cents: (left?.cents ?? 0) + (right?.cents ?? 0), currency: "USD" };
}

function rankingItem(key: string, label: string, sublabel: string | null, totals: TokenTotals): StatsRankingItem {
  return {
    key,
    label,
    sublabel,
    totalTokens: totals.totalTokens,
    inputTokens: totals.inputTokens,
    outputTokens: totals.outputTokens,
    cacheReadTokens: totals.cacheReadTokens,
    cacheWriteTokens: totals.cacheWriteTokens,
    cost: totals.cost,
    calls: totals.calls,
  };
}

function byTokens(left: StatsRankingItem, right: StatsRankingItem): number {
  if (right.totalTokens !== left.totalTokens) return right.totalTokens - left.totalTokens;
  return left.label.localeCompare(right.label);
}

function bucketStarts(startMs: number, endMs: number, granularity: "hour" | "day"): number[] {
  const last = endMs > startMs ? endMs - 1 : startMs;
  const starts: number[] = [];
  let cursor = granularity === "hour" ? startOfLocalHour(startMs) : startOfLocalDay(startMs);
  const endCursor = granularity === "hour" ? startOfLocalHour(last) : startOfLocalDay(last);
  const guard = granularity === "hour" ? 24 * 370 : 4000;
  while (cursor <= endCursor && starts.length < guard) {
    starts.push(cursor);
    const next = granularity === "hour" ? addLocalHours(cursor, 1) : addLocalDays(cursor, 1);
    if (next <= cursor) break;
    cursor = next;
  }
  return starts;
}

function bucketIndex(starts: readonly number[], timestamp: number): number {
  let low = 0;
  let high = starts.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const start = starts[mid] ?? 0;
    if (start <= timestamp) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
}

function startOfLocalHour(ms: number): number {
  const date = new Date(ms);
  date.setMinutes(0, 0, 0);
  return date.getTime();
}

function startOfLocalDay(ms: number): number {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function addLocalHours(ms: number, hours: number): number {
  const date = new Date(ms);
  date.setHours(date.getHours() + hours);
  return date.getTime();
}

function addLocalDays(ms: number, days: number): number {
  const date = new Date(ms);
  date.setDate(date.getDate() + days);
  return date.getTime();
}

function hourLabel(ms: number): string {
  return `${pad(new Date(ms).getHours())}:00`;
}

function dayLabel(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function parseTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^-?\d+$/.test(trimmed)) {
    const numeric = Number(trimmed);
    if (!Number.isFinite(numeric)) return null;
    return Math.abs(numeric) > 10_000_000_000 ? numeric : numeric * 1000;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function failureCode(errorClass: string | null): (typeof ErrorCode)[keyof typeof ErrorCode] {
  if (errorClass === "rate_limited") return ErrorCode.RateLimited;
  if (errorClass === "auth_required") return ErrorCode.AuthRequired;
  if (errorClass === "timeout") return ErrorCode.RequestTimeout;
  return ErrorCode.UpstreamFailed;
}

async function mapLimited<T, R>(items: readonly T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      const item = items[index];
      if (item === undefined) return;
      results[index] = await worker(item);
    }
  });
  await Promise.all(runners);
  return results;
}
