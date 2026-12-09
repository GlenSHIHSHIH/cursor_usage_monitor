import type {
  IsoDateTime,
  Money,
  PlanInterval,
} from "../core/types";
import type {
  ParsedAggregatedUsageEvents,
  ParsedCreditGrant,
  ParsedCreditGrants,
  ParsedCurrentPeriodUsage,
  ParsedLegacyUsage,
  ParsedModelUsageRow,
  ParsedPlanInfo,
  ParsedSandUsageStatus,
  ParsedFilteredUsageEvents,
  ParsedStripeProfile,
  ParsedUsageCallEvent,
  ParsedUsageSummary,
} from "./types";

/** 從數字或顯示文案取出第一個百分比。文案裡沒有百分比時回傳 null，不把失敗當成 0。 */
export function parsePercent(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const marked = trimmed.match(/(\d+(?:\.\d+)?)\s*%/);
  if (marked?.[1]) return Number(marked[1]);
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  return null;
}

export function parseCurrentPeriodUsage(body: unknown): ParsedCurrentPeriodUsage {
  return {
    periodStart: parseIso(first(body, [["billingCycleStart"], ["periodStart"], ["billingCycle", "start"], ["cycleStart"]])),
    periodEnd: parseIso(first(body, [["billingCycleEnd"], ["periodEnd"], ["billingCycle", "end"], ["cycleEnd"]])),
    autoPercentUsed: parsePercent(first(body, [["autoPercentUsed"], ["planUsage", "autoPercentUsed"], ["autoUsage", "percentUsed"]])),
    apiPercentUsed: parsePercent(first(body, [["apiPercentUsed"], ["planUsage", "apiPercentUsed"], ["namedPercentUsed"]])),
    totalPercentUsed: parsePercent(first(body, [["totalPercentUsed"], ["planUsage", "totalPercentUsed"]])),
    includedSpend: parseMoney(first(body, [["includedSpend"], ["planUsage", "includedSpend"], ["planUsage", "includedSpendCents"]])),
    bonusSpend: parseMoney(first(body, [["bonusSpend"], ["planUsage", "bonusSpend"]])),
    totalSpend: parseMoney(first(body, [["totalSpend"], ["planUsage", "totalSpend"], ["planUsage", "totalSpendCents"]])),
    limit: parseMoney(first(body, [["limit"], ["planUsage", "limit"], ["planUsage", "spendLimit"], ["spendLimit"]])),
    onDemandEnabled: parseBoolean(first(body, [["onDemandEnabled"], ["onDemand", "enabled"], ["spendLimitUsage", "enabled"]])),
    individualUsed: parseMoney(first(body, [["individualUsed"], ["spendLimitUsage", "individualUsed"], ["onDemand", "individualUsed"]])),
    individualLimit: parseMoney(first(body, [["individualLimit"], ["spendLimitUsage", "individualLimit"], ["onDemand", "individualLimit"]])),
    pooledUsed: parseMoney(first(body, [["pooledUsed"], ["spendLimitUsage", "pooledUsed"], ["onDemand", "pooledUsed"]])),
    pooledLimit: parseMoney(first(body, [["pooledLimit"], ["spendLimitUsage", "pooledLimit"], ["onDemand", "pooledLimit"]])),
  };
}

export function parsePlanInfo(body: unknown): ParsedPlanInfo {
  const labeled = parseLabeledPrice(first(body, [["planInfo", "price"], ["price"], ["plan", "price"], ["monthlyPrice"]]));
  return {
    name: parseText(first(body, [["planInfo", "planName"], ["planName"], ["name"], ["plan", "name"]])),
    price: labeled?.money ?? parseMoney(first(body, [["planInfo", "includedAmountCents"], ["includedAmountCents"]])),
    interval:
      parseInterval(
        first(body, [
          ["planInfo", "includedUsagePeriod"],
          ["includedUsagePeriod"],
          ["interval"],
          ["billingInterval"],
          ["plan", "interval"],
        ]),
      ) ?? labeled?.interval ?? null,
    isMerged: parseBoolean(first(body, [["isMerged"], ["planInfo", "isMerged"], ["merged"]])),
    isUnified: parseBoolean(first(body, [["isUnified"], ["planInfo", "isUnified"], ["unified"]])),
  };
}

/** `usagePercent` 已是 0–100 百分比，不可再乘 100。顯示時由 `formatGrokPercent` 向上進位。 */
export function parseSandUsageStatus(body: unknown): ParsedSandUsageStatus {
  return {
    percentUsed: parsePercent(first(body, [["usagePercent"], ["percentUsed"], ["usage", "percent"]])),
    periodStart: parseIso(first(body, [["currentPeriodStart"], ["periodStart"]])),
    resetsAt: parseIso(first(body, [["nextResetTimestampUtc"], ["resetsAt"], ["nextReset"]])),
    hasAvailableUsage: parseBoolean(first(body, [["hasAvailableUsage"]])),
    isUnified: parseBoolean(first(body, [["isUnified"], ["unified"]])),
    planLabel: parseText(first(body, [["grokPlanLabel"], ["planLabel"], ["planName"], ["cursorPlanName"], ["label"]])),
  };
}

export function parseCreditGrants(body: unknown): ParsedCreditGrants {
  const list = first(body, [["grants"], ["creditGrants"], ["credits"], ["items"]]);
  const records = Array.isArray(body) ? body : Array.isArray(list) ? list : [];
  return { grants: records.map(parseCreditGrant) };
}

export function parseUsageSummary(body: unknown): ParsedUsageSummary {
  return {
    autoPercentUsed: parsePercent(first(body, [
      ["individualUsage", "plan", "autoPercentUsed"],
      ["autoPercentUsed"],
      ["auto", "percentUsed"],
      ["pools", "cursorModels", "percentUsed"],
    ])),
    apiPercentUsed: parsePercent(first(body, [
      ["individualUsage", "plan", "apiPercentUsed"],
      ["apiPercentUsed"],
      ["namedPercentUsed"],
      ["pools", "otherModels", "percentUsed"],
    ])),
    autoModelSelectedDisplayMessage: parseText(
      first(body, [["autoModelSelectedDisplayMessage"], ["autoMessage"], ["auto", "displayMessage"]]),
    ),
    namedModelSelectedDisplayMessage: parseText(
      first(body, [["namedModelSelectedDisplayMessage"], ["namedMessage"], ["named", "displayMessage"]]),
    ),
    planName: parseText(first(body, [["planName"], ["plan", "name"], ["membershipType"]])),
    periodStart: parseIso(first(body, [["billingCycleStart"], ["periodStart"]])),
    periodEnd: parseIso(first(body, [["billingCycleEnd"], ["periodEnd"]])),
    includedSpend: parseMoney(first(body, [["individualUsage", "plan", "breakdown", "included"], ["includedSpend"]])),
    bonusSpend: parseMoney(first(body, [["individualUsage", "plan", "breakdown", "bonus"], ["bonusSpend"]])),
    totalSpend: parseMoney(first(body, [["individualUsage", "plan", "breakdown", "total"], ["totalSpend"]])),
    limit: parseMoney(first(body, [["individualUsage", "plan", "limit"], ["limit"]])),
  };
}

export function parseLegacyUsage(body: unknown): ParsedLegacyUsage {
  return {
    planName: parseText(first(body, [["planName"], ["membershipType"]])),
    autoPercentUsed: parsePercent(first(body, [["autoPercentUsed"]])),
    apiPercentUsed: parsePercent(first(body, [["apiPercentUsed"]])),
    includedSpend: parseMoney(first(body, [["includedSpend"], ["totalSpend"]])),
  };
}

export function parseAggregatedUsageEvents(
  body: unknown,
  window?: { startMs: number; endMs: number },
): ParsedAggregatedUsageEvents {
  const record = asRecord(body);
  const listed = record ? record.aggregations : undefined;
  const rawRows = Array.isArray(listed) ? listed : Array.isArray(body) ? body : [];
  const rows = rawRows.filter((row) => asRecord(row) !== null).map(parseModelUsageRow);
  return {
    periodStart: window ? epochIso(window.startMs) : null,
    periodEnd: window ? epochIso(window.endMs) : null,
    totalInputTokens: tokenTotal(record, "totalInputTokens", rows, (row) => row.inputTokens),
    totalOutputTokens: tokenTotal(record, "totalOutputTokens", rows, (row) => row.outputTokens),
    totalCacheWriteTokens: tokenTotal(record, "totalCacheWriteTokens", rows, (row) => row.cacheWriteTokens),
    totalCacheReadTokens: tokenTotal(record, "totalCacheReadTokens", rows, (row) => row.cacheReadTokens),
    totalCost: parseCents(record?.totalCostCents) ?? sumRowCosts(rows),
    rows,
  };
}

export function parseFilteredUsageEvents(body: unknown): ParsedFilteredUsageEvents {
  const record = asRecord(body);
  const rawEvents = readUsageEvents(record);
  const events = rawEvents.flatMap((item, index) => {
    const row = asRecord(item);
    return row ? [parseUsageCallEvent(row, index)] : [];
  });
  const totalCount = record && "totalUsageEventsCount" in record
    ? parseTokenCount(record.totalUsageEventsCount) ?? rawEvents.length
    : rawEvents.length;
  return { totalCount, events };
}

export function parseStripeProfile(body: unknown): ParsedStripeProfile {
  return {
    membershipType: parseText(first(body, [["membershipType"], ["individualMembershipType"], ["subscriptionStatus"]])),
    planName: parseText(first(body, [["planName"], ["individualMembershipType"], ["membershipType"]])),
    price: parseMoney(first(body, [["price"], ["plan", "price"], ["monthlyPrice"]])),
    interval: parseInterval(first(body, [["interval"], ["billingInterval"]])),
    isMerged: parseBoolean(first(body, [["isMerged"], ["planAccess", "isMerged"]])),
  };
}

function readUsageEvents(record: Record<string, unknown> | null): unknown[] {
  if (!record) return [];
  if (Array.isArray(record.usageEventsDisplay)) return record.usageEventsDisplay;
  if (Array.isArray(record.usageEvents)) return record.usageEvents;
  return [];
}

function parseUsageCallEvent(row: Record<string, unknown>, index: number): ParsedUsageCallEvent {
  const tokenUsage = asRecord(row.tokenUsage);
  const timestamp = parseIso(row.timestamp);
  return {
    id: parseText(row.usageEventId) ?? `${timestamp ?? timestampFallback(row.timestamp)}-${index}`,
    timestamp,
    model: parseText(row.model) ?? "unknown",
    kind: parseText(row.kind) ?? "",
    conversationId: parseText(row.conversationId),
    inputTokens: parseTokenCount(tokenUsage?.inputTokens) ?? 0,
    outputTokens: parseTokenCount(tokenUsage?.outputTokens) ?? 0,
    cacheReadTokens: parseTokenCount(tokenUsage?.cacheReadTokens) ?? 0,
    cacheWriteTokens: parseTokenCount(tokenUsage?.cacheWriteTokens) ?? 0,
    maxMode: Boolean(row.maxMode),
    cost: parseCallCost(row, tokenUsage),
    tokenBased: typeof row.isTokenBasedCall === "boolean" ? row.isTokenBasedCall : null,
  };
}

/** `tokenUsage.totalCents` 有值時優先；缺席或無法解析時才用 `chargedCents`。兩者都沒有則為 null。 */
function parseCallCost(row: Record<string, unknown>, tokenUsage: Record<string, unknown> | null): Money | null {
  if (tokenUsage && tokenUsage.totalCents != null) {
    const fromUsage = parseCents(tokenUsage.totalCents);
    if (fromUsage) return fromUsage;
  }
  if (row.chargedCents != null) return parseCents(row.chargedCents);
  return null;
}

function timestampFallback(value: unknown): string {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "unknown";
}

function parseModelUsageRow(value: unknown): ParsedModelUsageRow {
  return {
    model: parseText(first(value, [["modelIntent"], ["model"], ["modelName"]])) ?? "unknown",
    inputTokens: parseTokenCount(first(value, [["inputTokens"]])) ?? 0,
    outputTokens: parseTokenCount(first(value, [["outputTokens"]])) ?? 0,
    cacheWriteTokens: parseTokenCount(first(value, [["cacheWriteTokens"]])) ?? 0,
    cacheReadTokens: parseTokenCount(first(value, [["cacheReadTokens"]])) ?? 0,
    cost: parseCents(first(value, [["totalCents"]])),
  };
}

function tokenTotal(
  record: Record<string, unknown> | null,
  key: string,
  rows: readonly ParsedModelUsageRow[],
  pick: (row: ParsedModelUsageRow) => number,
): number {
  if (record && key in record) {
    const parsed = parseTokenCount(record[key]);
    if (parsed != null) return parsed;
  }
  return rows.reduce((sum, row) => sum + pick(row), 0);
}

function sumRowCosts(rows: readonly ParsedModelUsageRow[]): Money | null {
  let cents = 0;
  let seen = false;
  for (const row of rows) {
    if (!row.cost) continue;
    cents += row.cost.cents;
    seen = true;
  }
  return seen ? { cents: roundCents(cents), currency: "USD" } : null;
}

/** 保留最多 6 位小數美分，避免 0.42 被收成 0，也避免二進位浮點殘留。 */
export function roundCents(value: number): number {
  if (!Number.isFinite(value)) return value;
  return Math.round(value * 1_000_000) / 1_000_000;
}

/** 列上的 token 接受數字或十進位整數字串；無效、負數與空值回 null。 */
function parseTokenCount(value: unknown): number | null {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) return null;
    return Math.round(value);
  }
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

/** `totalCents` 已是美分，可含小數。0.42 美分必須保留，不能先四捨五入成 0。 */
function parseCents(value: unknown): Money | null {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return { cents: roundCents(value), currency: "USD" };
  }
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? { cents: roundCents(parsed), currency: "USD" } : null;
}

function epochIso(ms: number): IsoDateTime | null {
  if (!Number.isFinite(ms)) return null;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function parseCreditGrant(value: unknown): ParsedCreditGrant {
  return {
    id: parseText(first(value, [["id"], ["grantId"], ["creditId"]])),
    label: parseText(first(value, [["label"], ["name"], ["description"], ["displayName"]])),
    remaining: parseMoney(first(value, [["remaining"], ["remainingCents"], ["remainingAmount"], ["balance"]])),
    total: parseMoney(first(value, [["total"], ["totalCents"], ["initialAmount"], ["amount"]])),
    expiresAt: parseIso(first(value, [["expiresAt"], ["expiry"], ["expirationDate"]])),
  };
}

export function parseMoney(value: unknown): Money | null {
  if (value == null || value === "") return null;
  if (typeof value === "object") {
    const record = asRecord(value);
    if (!record) return null;
    if (typeof record.cents === "number" && Number.isFinite(record.cents)) {
      return { cents: roundCents(record.cents), currency: "USD" };
    }
    if ("amount" in record) return parseMoney(record.amount);
    return null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim().replace(/^\$/, "").replace(/,/g, "");
    if (!trimmed || !/^-?\d+(?:\.\d+)?$/.test(trimmed)) return null;
    if (trimmed.includes(".")) {
      const dollars = Number(trimmed);
      return Number.isFinite(dollars) ? { cents: Math.round(dollars * 100), currency: "USD" } : null;
    }
    return { cents: Math.round(Number(trimmed)), currency: "USD" };
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return Number.isInteger(value)
      ? { cents: value, currency: "USD" }
      : { cents: Math.round(value * 100), currency: "USD" };
  }
  return null;
}

/** `$60/mo` 這類方案標價。數字是美元，interval 從後綴來。 */
function parseLabeledPrice(value: unknown): { money: Money; interval: PlanInterval | null } | null {
  if (typeof value !== "string") return null;
  const match = value.trim().match(/^\$?\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*(?:\/\s*(mo|month|yr|year|wk|week))?$/i);
  if (!match?.[1]) return null;
  const dollars = Number(match[1].replace(/,/g, ""));
  if (!Number.isFinite(dollars)) return null;
  return {
    money: { cents: Math.round(dollars * 100), currency: "USD" },
    interval: match[2] ? parseInterval(match[2]) : null,
  };
}

function parseIso(value: unknown): IsoDateTime | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = Math.abs(value) > 10_000_000_000 ? value : value * 1000;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^-?\d+$/.test(trimmed)) return parseIso(Number(trimmed));
    const date = new Date(trimmed);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  const record = asRecord(value);
  if (!record || !("seconds" in record || "nanos" in record)) return null;
  const seconds = typeof record.seconds === "string" || typeof record.seconds === "number" ? Number(record.seconds) : Number.NaN;
  const nanos = typeof record.nanos === "number" && Number.isFinite(record.nanos) ? record.nanos : 0;
  if (!Number.isFinite(seconds)) return null;
  return parseIso(seconds * 1000 + Math.trunc(nanos / 1_000_000));
}

function parseInterval(value: unknown): PlanInterval | null {
  if (typeof value !== "string") return null;
  const normalized = value.toLowerCase();
  if (normalized.includes("month") || normalized === "mo") return "month";
  if (normalized.includes("week") || normalized === "wk") return "week";
  return null;
}

function parseBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function parseText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function first(root: unknown, paths: readonly (readonly string[])[]): unknown {
  for (const path of paths) {
    const value = readPath(root, path);
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return undefined;
}

function readPath(root: unknown, path: readonly string[]): unknown {
  let current = root;
  for (const key of path) {
    const record = asRecord(current);
    if (!record || !(key in record)) return undefined;
    current = record[key];
  }
  return current;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}
