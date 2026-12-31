import type {
  ApiResult,
  ParsedAggregatedUsageEvents,
  ParsedCreditGrant,
  ParsedModelUsageRow,
  ParsedUsageCallEvent,
} from "../api/types";
import { parsePercent, roundCents } from "../api/parse-usage";
import type { MergeInput, ISnapshotMerger } from "./contracts";
import { callCacheHitRate } from "./format";
import {
  SOURCE_DEGRADED_PERCENT_DELTA,
  UsageSourceId,
  type AggregatedTokenUsage,
  type CallEventsSnapshot,
  type CreditGrant,
  type GrokWeeklySnapshot,
  type ModelTokenUsage,
  type Money,
  type OnDemandSnapshot,
  type PlanInterval,
  type PlanSnapshot,
  type PoolPercentSource,
  type PoolSnapshot,
  type SourceDiagnostic,
  type SourceHealth,
  type UsageCallEvent,
  type UsageSnapshot,
  type UsageSourceReport,
} from "./types";

export class SnapshotMerger implements ISnapshotMerger {
  merge(input: MergeInput): UsageSnapshot {
    return mergeSnapshot(input);
  }
}

export function mergeSnapshot(input: MergeInput): UsageSnapshot {
  const sources = collectSources(input);
  const restFailed = input.usageSummary?.ok === false;
  const connectFailed = input.currentPeriodUsage?.ok === false;
  if (restFailed && connectFailed && input.previous) {
    return { ...input.previous, stale: true, sources };
  }

  const summary = input.usageSummary?.ok ? input.usageSummary.data : null;
  const connect = input.currentPeriodUsage?.ok ? input.currentPeriodUsage.data : null;
  const legacy = input.legacyUsage?.ok ? input.legacyUsage.data : null;
  const planInfo = input.planInfo?.ok ? input.planInfo.data : null;
  const stripe = input.stripeProfile?.ok ? input.stripeProfile.data : null;

  const cursor = pickPercent(
    summary?.autoPercentUsed ?? null,
    summary?.autoModelSelectedDisplayMessage ?? null,
    connect?.autoPercentUsed ?? legacy?.autoPercentUsed ?? null,
  );
  const other = pickPercent(
    summary?.apiPercentUsed ?? null,
    summary?.namedModelSelectedDisplayMessage ?? null,
    connect?.apiPercentUsed ?? legacy?.apiPercentUsed ?? null,
  );
  if (cursor.degraded || other.degraded) {
    markDegraded(sources, UsageSourceId.restUsageSummary);
    markDegraded(sources, UsageSourceId.connectCurrentPeriodUsage);
  }

  const includedSpend = connect?.includedSpend ?? summary?.includedSpend ?? legacy?.includedSpend ?? null;
  const bonusSpend = connect?.bonusSpend ?? summary?.bonusSpend ?? null;
  const totalSpend = connect?.totalSpend ?? summary?.totalSpend ?? combinedSpend(includedSpend, bonusSpend);
  const cursorPool: PoolSnapshot = {
    percentUsed: cursor.value,
    source: cursor.source,
    includedSpend: null,
    bonusSpend: null,
    totalSpend: null,
    limit: null,
  };
  const otherPool: PoolSnapshot = {
    percentUsed: other.value,
    source: other.source,
    includedSpend: null,
    bonusSpend: null,
    totalSpend: null,
    limit: null,
  };
  const overallPool: PoolSnapshot = {
    percentUsed: connect?.totalPercentUsed ?? null,
    source: connect ? "connect" : "unknown",
    includedSpend,
    bonusSpend,
    totalSpend,
    limit: connect?.limit ?? summary?.limit ?? null,
  };

  return {
    fetchedAt: input.fetchedAt,
    stale: false,
    plan: buildPlan(planInfo, stripe, summary?.planName ?? null, legacy?.planName ?? null),
    cycle: {
      periodStart: connect?.periodStart ?? summary?.periodStart ?? null,
      periodEnd: connect?.periodEnd ?? summary?.periodEnd ?? null,
      resetAt: connect?.periodEnd ?? summary?.periodEnd ?? null,
    },
    pools: { cursorModels: cursorPool, otherModels: otherPool, overall: overallPool },
    grokWeekly: grokFrom(input),
    onDemand: onDemandFrom(connect),
    creditGrants: creditsFrom(input),
    modelUsage: modelUsageFrom(input),
    callEvents: callEventsFrom(input),
    sources,
  };
}

function pickPercent(
  restNumber: number | null,
  displayMessage: string | null,
  connectNumber: number | null,
): { value: number | null; source: PoolPercentSource; degraded: boolean } {
  const fromDisplay = restNumber == null ? parsePercent(displayMessage) : null;
  const restValue = restNumber ?? fromDisplay;
  const restSource: PoolPercentSource = restNumber != null ? "rest" : fromDisplay != null ? "display_message" : "unknown";
  if (restValue != null && connectNumber != null && Math.abs(restValue - connectNumber) > SOURCE_DEGRADED_PERCENT_DELTA) {
    return { value: restValue, source: restSource, degraded: true };
  }
  if (restValue != null) return { value: restValue, source: restSource, degraded: false };
  if (connectNumber != null) return { value: connectNumber, source: "connect", degraded: false };
  return { value: null, source: "unknown", degraded: false };
}

function buildPlan(
  planInfo: { name: string | null; price: Money | null; interval: PlanInterval | null; isMerged: boolean | null; isUnified: boolean | null } | null,
  stripe: { planName: string | null; price: Money | null; interval: PlanInterval | null; isMerged: boolean | null } | null,
  summaryName: string | null,
  legacyName: string | null,
): PlanSnapshot {
  return {
    name: planInfo?.name ?? stripe?.planName ?? summaryName ?? legacyName,
    price: planInfo?.price ?? stripe?.price ?? null,
    interval: planInfo?.interval ?? stripe?.interval ?? "unknown",
    isMerged: planInfo?.isMerged ?? stripe?.isMerged ?? null,
    isUnified: planInfo?.isUnified ?? null,
  };
}

function grokFrom(input: MergeInput): GrokWeeklySnapshot | null {
  const result = input.sandUsageStatus;
  if (!result?.ok) return null;
  const data = result.data;
  if (data.percentUsed == null && data.hasAvailableUsage !== true) return null;
  return {
    percentUsed: data.percentUsed,
    periodStart: data.periodStart,
    resetsAt: data.resetsAt,
    hasAvailableUsage: data.hasAvailableUsage,
    isUnified: data.isUnified ?? false,
    planLabel: data.planLabel,
  };
}

function onDemandFrom(connect: MergeInput["currentPeriodUsage"] extends infer T ? T extends { ok: true; data: infer D } ? D : null : null): OnDemandSnapshot {
  if (!connect) {
    return { enabled: false, individualUsed: null, individualLimit: null, pooledUsed: null, pooledLimit: null };
  }
  const amounts = [connect.individualUsed, connect.individualLimit, connect.pooledUsed, connect.pooledLimit];
  const enabled = connect.onDemandEnabled ?? amounts.some((amount) => amount != null);
  return {
    enabled,
    individualUsed: connect.individualUsed,
    individualLimit: connect.individualLimit,
    pooledUsed: connect.pooledUsed,
    pooledLimit: connect.pooledLimit,
  };
}

function callEventsFrom(input: MergeInput): CallEventsSnapshot | null {
  const result = input.filteredUsageEvents;
  if (!result?.ok) return null;
  const events = result.data.events.map((event, index) => toCallEvent(event, index));
  events.sort((left, right) => eventMillis(right.timestamp) - eventMillis(left.timestamp));
  return {
    totalCount: result.data.totalCount ?? events.length,
    events,
  };
}

function toCallEvent(event: ParsedUsageCallEvent, index: number): UsageCallEvent {
  const inputTokens = event.inputTokens ?? 0;
  const outputTokens = event.outputTokens ?? 0;
  const cacheReadTokens = event.cacheReadTokens ?? 0;
  const cacheWriteTokens = event.cacheWriteTokens ?? 0;
  return {
    id: event.id ?? `unknown-${index}`,
    timestamp: event.timestamp ?? "",
    model: event.model ?? "unknown",
    kind: event.kind ?? "",
    conversationId: event.conversationId,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
    cacheHitRate: callCacheHitRate(inputTokens, cacheReadTokens, cacheWriteTokens),
    cost: event.cost,
    maxMode: event.maxMode ?? false,
    tokenBased: event.tokenBased,
  };
}

function eventMillis(timestamp: string): number {
  const parsed = Date.parse(timestamp);
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

function modelUsageFrom(input: MergeInput): AggregatedTokenUsage | null {
  const result = input.aggregatedUsageEvents;
  if (!result?.ok) return null;
  const base = aggregateModelUsage(result.data);
  const filteredEvents = input.filteredUsageEvents?.ok ? input.filteredUsageEvents.data.events : [];
  return supplementAggregatedUsage(base, filteredEvents, compareModelUsage);
}

export interface PeriodModelUsageFilter {
  readonly allFilter: string;
  readonly conversationId: string;
  readonly modelName: string;
  readonly hideZeroCalls: boolean;
}

/**
 * 依呼叫明細的對話、模型與 0 Token 篩選條件同步過濾「當期各模型 API Token 總彙總」，
 * 並以 `allEvents` 補齊舊快取 `modelUsage` 中尚未包含的模型（如 `grok-bot-default`）。
 */
export function filterPeriodModelUsage(
  modelUsage: AggregatedTokenUsage | null,
  allEvents: readonly UsageCallEvent[],
  filteredEvents: readonly UsageCallEvent[],
  filter: PeriodModelUsageFilter,
): AggregatedTokenUsage | null {
  const periodStart = modelUsage?.periodStart ?? null;
  const periodEnd = modelUsage?.periodEnd ?? null;

  if (filter.conversationId !== filter.allFilter) {
    return aggregateCallEvents(filteredEvents, periodStart, periodEnd);
  }

  if (modelUsage == null) {
    if (filteredEvents.length === 0) return null;
    return aggregateCallEvents(filteredEvents, null, null);
  }

  const supplemented = supplementAggregatedUsage(modelUsage, allEvents, compareModelUsage);
  const models = supplemented.models.filter((item) => {
    if (filter.modelName !== filter.allFilter && item.model !== filter.modelName) return false;
    if (filter.hideZeroCalls && isZeroFreeModel(item)) return false;
    return true;
  });

  if (filter.modelName === filter.allFilter && models.length === supplemented.models.length) {
    return supplemented;
  }

  return buildAggregatedUsage(models, supplemented.periodStart, supplemented.periodEnd);
}

/**
 * 將僅出現於明細事件（如 `grok-bot-default`）且非純零噪音的模型補入彙總與總計，
 * 已存在於上游彙總表的模型不會重複加總。
 */
export function supplementAggregatedUsage(
  base: AggregatedTokenUsage,
  filteredEvents: readonly ParsedUsageCallEvent[],
  compare: (left: ModelTokenUsage, right: ModelTokenUsage) => number,
): AggregatedTokenUsage {
  if (filteredEvents.length === 0) return base;
  const existingModels = new Set(base.models.map((item) => item.model));
  const missing = new Map<string, ModelTokenUsage>();
  for (const event of filteredEvents) {
    const model = event.model ?? "unknown";
    if (existingModels.has(model)) continue;
    const row: ParsedModelUsageRow = {
      model,
      inputTokens: event.inputTokens ?? 0,
      outputTokens: event.outputTokens ?? 0,
      cacheWriteTokens: event.cacheWriteTokens ?? 0,
      cacheReadTokens: event.cacheReadTokens ?? 0,
      cost: event.cost,
    };
    const current = missing.get(model);
    missing.set(model, current ? combineModelUsage(current, row) : modelUsageFromRow(row));
  }
  const supplementedModels = [...missing.values()].filter((item) => !isZeroFreeModel(item));
  if (supplementedModels.length === 0) return base;
  const added = sumModelUsage(supplementedModels);
  const totalInputTokens = base.totalInputTokens + added.inputTokens;
  const totalOutputTokens = base.totalOutputTokens + added.outputTokens;
  const totalCacheWriteTokens = base.totalCacheWriteTokens + added.cacheWriteTokens;
  const totalCacheReadTokens = base.totalCacheReadTokens + added.cacheReadTokens;
  return {
    ...base,
    totalInputTokens,
    totalOutputTokens,
    totalCacheWriteTokens,
    totalCacheReadTokens,
    totalTokens: totalInputTokens + totalOutputTokens + totalCacheWriteTokens + totalCacheReadTokens,
    totalCost: addCost(base.totalCost, added.cost),
    models: [...base.models, ...supplementedModels].sort(compare),
  };
}

function isZeroFreeModel(item: Pick<ModelTokenUsage, "totalTokens" | "cost">): boolean {
  return item.totalTokens === 0 && (item.cost == null || item.cost.cents === 0);
}

function aggregateCallEvents(
  events: readonly UsageCallEvent[],
  periodStart: string | null,
  periodEnd: string | null,
): AggregatedTokenUsage {
  return buildAggregatedUsage(groupModelRows(events), periodStart, periodEnd);
}

function buildAggregatedUsage(
  models: readonly ModelTokenUsage[],
  periodStart: string | null,
  periodEnd: string | null,
): AggregatedTokenUsage {
  const sorted = [...models].sort(compareModelUsage);
  const summed = sumModelUsage(sorted);
  return {
    periodStart,
    periodEnd,
    totalInputTokens: summed.inputTokens,
    totalOutputTokens: summed.outputTokens,
    totalCacheWriteTokens: summed.cacheWriteTokens,
    totalCacheReadTokens: summed.cacheReadTokens,
    totalTokens: summed.inputTokens + summed.outputTokens + summed.cacheWriteTokens + summed.cacheReadTokens,
    totalCost: summed.cost,
    models: sorted,
  };
}

function groupModelRows(rows: readonly ParsedModelUsageRow[]): ModelTokenUsage[] {
  const grouped = new Map<string, ModelTokenUsage>();
  for (const row of rows) {
    const current = grouped.get(row.model);
    grouped.set(row.model, current ? combineModelUsage(current, row) : modelUsageFromRow(row));
  }
  return [...grouped.values()].sort(compareModelUsage);
}

function aggregateModelUsage(data: ParsedAggregatedUsageEvents): AggregatedTokenUsage {
  const models = groupModelRows(data.rows);
  const summed = sumModelUsage(models);
  // 上游總計缺漏時解析結果為 0，改以合併後的各模型加總補齊。
  const totalInputTokens = data.totalInputTokens || summed.inputTokens;
  const totalOutputTokens = data.totalOutputTokens || summed.outputTokens;
  const totalCacheWriteTokens = data.totalCacheWriteTokens || summed.cacheWriteTokens;
  const totalCacheReadTokens = data.totalCacheReadTokens || summed.cacheReadTokens;
  return {
    periodStart: data.periodStart,
    periodEnd: data.periodEnd,
    totalInputTokens,
    totalOutputTokens,
    totalCacheWriteTokens,
    totalCacheReadTokens,
    totalTokens: totalInputTokens + totalOutputTokens + totalCacheWriteTokens + totalCacheReadTokens,
    totalCost: data.totalCost ?? summed.cost,
    models,
  };
}

function modelUsageFromRow(row: ParsedModelUsageRow): ModelTokenUsage {
  return {
    model: row.model,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    cacheWriteTokens: row.cacheWriteTokens,
    cacheReadTokens: row.cacheReadTokens,
    totalTokens: row.inputTokens + row.outputTokens + row.cacheWriteTokens + row.cacheReadTokens,
    cost: row.cost,
  };
}

function combineModelUsage(current: ModelTokenUsage, row: ParsedModelUsageRow): ModelTokenUsage {
  const inputTokens = current.inputTokens + row.inputTokens;
  const outputTokens = current.outputTokens + row.outputTokens;
  const cacheWriteTokens = current.cacheWriteTokens + row.cacheWriteTokens;
  const cacheReadTokens = current.cacheReadTokens + row.cacheReadTokens;
  return {
    model: current.model,
    inputTokens,
    outputTokens,
    cacheWriteTokens,
    cacheReadTokens,
    totalTokens: inputTokens + outputTokens + cacheWriteTokens + cacheReadTokens,
    cost: addCost(current.cost, row.cost),
  };
}

function sumModelUsage(models: readonly ModelTokenUsage[]): {
  inputTokens: number;
  outputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  cost: Money | null;
} {
  const initial = {
    inputTokens: 0,
    outputTokens: 0,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    cost: null as Money | null,
  };
  return models.reduce(
    (sum, model) => ({
      inputTokens: sum.inputTokens + model.inputTokens,
      outputTokens: sum.outputTokens + model.outputTokens,
      cacheWriteTokens: sum.cacheWriteTokens + model.cacheWriteTokens,
      cacheReadTokens: sum.cacheReadTokens + model.cacheReadTokens,
      cost: addCost(sum.cost, model.cost),
    }),
    initial,
  );
}

function addCost(left: Money | null, right: Money | null): Money | null {
  if (!left && !right) return null;
  return { cents: roundCents((left?.cents ?? 0) + (right?.cents ?? 0)), currency: "USD" };
}

function combinedSpend(included: Money | null, bonus: Money | null): Money | null {
  if (!included || !bonus || !(bonus.cents > 0)) return null;
  return addCost(included, bonus);
}

function compareModelUsage(left: ModelTokenUsage, right: ModelTokenUsage): number {
  const byCost = (right.cost?.cents ?? -1) - (left.cost?.cents ?? -1);
  if (byCost !== 0) return byCost;
  return right.totalTokens - left.totalTokens;
}

function creditsFrom(input: MergeInput): readonly CreditGrant[] | null {
  const result = input.creditGrants;
  if (!result?.ok) return null;
  return result.data.grants.flatMap((grant) => {
    const normalized = normalizeGrant(grant);
    return normalized ? [normalized] : [];
  });
}

function normalizeGrant(grant: ParsedCreditGrant): CreditGrant | null {
  if (!grant.remaining) return null;
  const label = grant.label ?? grant.id;
  const id = grant.id ?? grant.label;
  if (!id || !label) return null;
  return { id, label, remaining: grant.remaining, total: grant.total, expiresAt: grant.expiresAt };
}

function collectSources(input: MergeInput): UsageSourceReport {
  return {
    [UsageSourceId.connectCurrentPeriodUsage]: describe(input.currentPeriodUsage),
    [UsageSourceId.connectPlanInfo]: describe(input.planInfo),
    [UsageSourceId.connectSandUsageStatus]: describe(input.sandUsageStatus),
    [UsageSourceId.connectCreditGrants]: describe(input.creditGrants),
    [UsageSourceId.connectAggregatedUsageEvents]: describe(input.aggregatedUsageEvents),
    [UsageSourceId.connectFilteredUsageEvents]: describe(input.filteredUsageEvents),
    [UsageSourceId.restUsageSummary]: describe(input.usageSummary),
    [UsageSourceId.restLegacyUsage]: describe(input.legacyUsage),
    [UsageSourceId.restStripe]: describe(input.stripeProfile),
  };
}

function describe(result: ApiResult<unknown> | null): SourceDiagnostic {
  if (!result) return { health: "unsupported", errorClass: "not_called" };
  if (result.ok) return { health: "ok", statusCode: result.statusCode };
  const unsupported = result.statusCode === 403 || result.statusCode === 404 || result.errorClass === "unsupported";
  return diagnostic(unsupported ? "unsupported" : "failed", result.statusCode, result.errorClass, result.errorMessage);
}

function markDegraded(sources: UsageSourceReport, id: UsageSourceId): void {
  const current = sources[id];
  if (current.health !== "ok") return;
  sources[id] = diagnostic(
    "degraded",
    current.statusCode ?? null,
    current.errorClass ?? "percent_delta",
    "REST and Connect percentages differ by more than 1 percentage point.",
  );
}

function diagnostic(
  health: SourceHealth,
  statusCode: number | null,
  errorClass: string | null | undefined,
  message?: string,
): SourceDiagnostic {
  return {
    health,
    ...(statusCode != null ? { statusCode } : {}),
    ...(errorClass ? { errorClass } : {}),
    ...(message ? { message } : {}),
  };
}
