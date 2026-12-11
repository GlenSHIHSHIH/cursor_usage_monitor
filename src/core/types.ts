/**
 * Phase 1 contract. UI、Status Bar 與快取只依賴這些型別。
 * 金額以整數美分表示，避免二進位浮點數。
 */

type ForbiddenSecretKey =
  | "accessToken"
  | "refreshToken"
  | "sessionCookie"
  | "authorization"
  | "Authorization"
  | "cookie"
  | "Cookie"
  | "token"
  | "Token";

type ForbiddenDeep<T> = T extends readonly (infer Item)[]
  ? ForbiddenDeep<Item>
  : T extends object
    ? {
        [K in keyof T]-?: K extends ForbiddenSecretKey ? K : ForbiddenDeep<T[K]>;
      }[keyof T]
    : never;

/** 編譯期拒絕 Token、Cookie、Authorization 欄位。違規時此別名無法實例化。 */
export type AssertSecretFree<
  T extends (ForbiddenDeep<T> extends never ? unknown : "contains a forbidden secret field"),
> = T;

export type IsoDateTime = string;

export interface Money {
  /**
   * 美分，可含小數。6000 表示 60.00 USD；0.42 表示 0.42 美分（$0.0042）。
   * 加總前不四捨五入成整數，只在顯示時進位。
   */
  readonly cents: number;
  readonly currency: "USD";
}

export type SourceHealth = "ok" | "degraded" | "failed" | "unsupported";

export type ThresholdLevel = "normal" | "warning" | "danger";

/** 使用率 < 70 為 normal，70–89 為 warning，>= 90 為 danger。 */
export const THRESHOLD_WARNING_PERCENT = 70;
export const THRESHOLD_DANGER_PERCENT = 90;

/** 兩源百分比相差超過 1 個百分點時，診斷標成 degraded，且不取平均。 */
export const SOURCE_DEGRADED_PERCENT_DELTA = 1;

export const MIN_POLL_INTERVAL_SECONDS = 15;
export const DEFAULT_POLL_INTERVAL_SECONDS = 60;
export const MAX_POLL_INTERVAL_SECONDS = 900;

export const REQUEST_TIMEOUT_MS = 10_000;
export const POLL_ROUND_BUDGET_MS = 15_000;
export const RATE_LIMIT_MAX_BACKOFF_MS = 5 * 60 * 1000;

export type PoolPercentSource = "rest" | "connect" | "display_message" | "unknown";

export type PlanInterval = "month" | "week" | "unknown";

export const SUPPORTED_LANGUAGES = [
  "zh-TW",
  "zh-CN",
  "en",
  "ja",
  "ko",
  "es",
  "fr",
  "de",
  "pt-BR",
  "ru",
] as const;

export const DISPLAY_LANGUAGES = ["auto", ...SUPPORTED_LANGUAGES] as const;

export type DisplayLanguage =
  | "auto"
  | "zh-TW"
  | "zh-CN"
  | "en"
  | "ja"
  | "ko"
  | "es"
  | "fr"
  | "de"
  | "pt-BR"
  | "ru";

export const DISPLAY_CURRENCIES = ["USD", "TWD", "JPY", "CNY", "HKD", "EUR", "GBP"] as const;

export type DisplayCurrency = (typeof DISPLAY_CURRENCIES)[number];

export const THEME_ACCENTS = ["host", "blue", "emerald", "amber", "purple", "cyan", "rose"] as const;

export type ThemeAccent = (typeof THEME_ACCENTS)[number];

export const FONT_SCALES = ["sm", "md", "lg", "xl"] as const;

export type FontScale = (typeof FONT_SCALES)[number];

export const LAYOUT_PRESETS = ["compact", "standard", "full", "custom"] as const;

export type LayoutPreset = (typeof LAYOUT_PRESETS)[number];

/** 儀表板區塊開關。缺省時全部顯示。 */
export interface LayoutStructureConfig {
  readonly showPacingMarker: boolean;
  readonly showRecentCallSummary: boolean;
  readonly showTrendChart: boolean;
  readonly showMonthlyChart: boolean;
  readonly showOnDemand: boolean;
  readonly showCreditGrants: boolean;
  readonly showRankings: boolean;
}

export const DEFAULT_LAYOUT_STRUCTURE = {
  showPacingMarker: true,
  showRecentCallSummary: true,
  showTrendChart: true,
  showMonthlyChart: true,
  showOnDemand: true,
  showCreditGrants: true,
  showRankings: true,
} as const satisfies LayoutStructureConfig;

/**
 * 以 USD 為基準的匯率快照。`rates[currency]` 表示 1 USD 可兌換的該幣別數量。
 * `source: "fallback"` 代表尚未成功取得線上匯率，數值來自內建備援。
 */
export interface ExchangeRateState {
  readonly base: "USD";
  readonly rates: Readonly<Record<DisplayCurrency, number>>;
  readonly updatedAt: IsoDateTime | null;
  readonly source: "live" | "fallback";
}

export interface ExtensionConfig {
  readonly pollIntervalSeconds: number;
  readonly language: DisplayLanguage;
  readonly currency: DisplayCurrency;
  /** `true` 時以 USD 為主金額，currency 不是 USD 時附上參考幣別，例如 `$65.06 ≈ NT$2,145`。 */
  readonly dualCurrency: boolean;
  readonly themeAccent: ThemeAccent;
  readonly fontScale: FontScale;
  readonly layoutPreset: LayoutPreset;
  readonly structure: LayoutStructureConfig;
}

export const DEFAULT_EXTENSION_CONFIG = {
  pollIntervalSeconds: DEFAULT_POLL_INTERVAL_SECONDS,
  language: "auto",
  currency: "USD",
  dualCurrency: true,
  themeAccent: "host",
  fontScale: "md",
  layoutPreset: "standard",
  structure: DEFAULT_LAYOUT_STRUCTURE,
} as const satisfies ExtensionConfig;

/**
 * `source` 是 `percentUsed` 的來源。
 * Team／Enterprise 只回顯示文案時為 `display_message`；花費欄位仍可單獨來自 Connect。
 */
export interface PoolSnapshot {
  readonly percentUsed: number | null;
  readonly source: PoolPercentSource;
  readonly includedSpend: Money | null;
  readonly bonusSpend: Money | null;
  /** 當期實際花費（內含 + 獎勵）。沒有上游總額時為 null，顯示層再退回 includedSpend。 */
  readonly totalSpend: Money | null;
  readonly limit: Money | null;
}

export interface GrokWeeklySnapshot {
  readonly percentUsed: number | null;
  readonly periodStart: IsoDateTime | null;
  readonly resetsAt: IsoDateTime | null;
  readonly hasAvailableUsage: boolean | null;
  /** 上游沒給時由合併器定為 false。池不存在時整個 `grokWeekly` 為 null，不靠這個欄位。 */
  readonly isUnified: boolean;
  readonly planLabel: string | null;
}

export interface OnDemandSnapshot {
  readonly enabled: boolean;
  readonly individualUsed: Money | null;
  readonly individualLimit: Money | null;
  readonly pooledUsed: Money | null;
  readonly pooledLimit: Money | null;
}

export interface CreditGrant {
  readonly id: string;
  readonly label: string;
  readonly remaining: Money;
  readonly total: Money | null;
  readonly expiresAt: IsoDateTime | null;
}

export interface SourceDiagnostic {
  readonly health: SourceHealth;
  readonly statusCode?: number;
  readonly errorClass?: string;
  /** 給使用者看的說明。寫入前必須已遮罩，不得含憑證。 */
  readonly message?: string;
}

export interface PlanSnapshot {
  readonly name: string | null;
  readonly price: Money | null;
  readonly interval: PlanInterval;
  readonly isMerged: boolean | null;
  readonly isUnified: boolean | null;
}

export interface BillingCycle {
  readonly periodStart: IsoDateTime | null;
  readonly periodEnd: IsoDateTime | null;
  readonly resetAt: IsoDateTime | null;
}

export const UsageSourceId = {
  connectCurrentPeriodUsage: "connect.currentPeriodUsage",
  connectPlanInfo: "connect.planInfo",
  connectSandUsageStatus: "connect.sandUsageStatus",
  connectCreditGrants: "connect.creditGrants",
  connectAggregatedUsageEvents: "connect.aggregatedUsageEvents",
  connectFilteredUsageEvents: "connect.filteredUsageEvents",
  restUsageSummary: "rest.usageSummary",
  restLegacyUsage: "rest.usage",
  restStripe: "rest.stripe",
} as const;

export type UsageSourceId = (typeof UsageSourceId)[keyof typeof UsageSourceId];

export type UsageSourceReport = Record<UsageSourceId, SourceDiagnostic>;

/** 單一模型在查詢窗內的 token 與費用。`cost === null` 表示上游沒給金額。 */
export interface ModelTokenUsage {
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheWriteTokens: number;
  readonly cacheReadTokens: number;
  readonly totalTokens: number;
  readonly cost: Money | null;
}

/**
 * 各模型 API token 消耗與費用合計。
 * 掛在 `UsageSnapshot.modelUsage` 時，`null` 表示端點失敗或尚未取得；
 * `models: []` 表示成功但當期無消耗。
 */
export interface AggregatedTokenUsage {
  readonly periodStart: IsoDateTime | null;
  readonly periodEnd: IsoDateTime | null;
  readonly totalInputTokens: number;
  readonly totalOutputTokens: number;
  readonly totalCacheWriteTokens: number;
  readonly totalCacheReadTokens: number;
  readonly totalTokens: number;
  readonly totalCost: Money | null;
  readonly models: readonly ModelTokenUsage[];
}

/**
 * 單次模型呼叫。
 * `id` 來自 `usageEventId`，`timestamp` 來自 epoch 毫秒字串。
 * `totalTokens` 與 `cacheHitRate` 由 token 欄位推導，不是上游原欄位。
 * `cost === null` 表示上游沒給 `chargedCents`。
 * 上游 JSON 省略 `maxMode` 時由合併器定為 false；省略 `cacheWriteTokens` 時定為 0。
 */
export interface UsageCallEvent {
  readonly id: string;
  readonly timestamp: IsoDateTime;
  readonly model: string;
  readonly kind: string;
  readonly conversationId: string | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly totalTokens: number;
  readonly cacheHitRate: number | null; // 0-100 百分比
  readonly cost: Money | null;
  readonly maxMode: boolean;
  /** `false` 表示上游 `isTokenBasedCall: false`，該筆沒有 tokenUsage。 */
  readonly tokenBased: boolean | null;
}

/**
 * 查詢窗內的呼叫明細。
 * `totalCount` 是上游總筆數，可大於本頁 `events.length`。
 */
export interface CallEventsSnapshot {
  readonly totalCount: number;
  readonly events: readonly UsageCallEvent[];
}

export const STATS_RANGE_PRESETS = ["cycle", "today", "1d", "7d", "14d", "30d", "custom"] as const;

export type StatsRangePreset = (typeof STATS_RANGE_PRESETS)[number];

export interface StatsQuery {
  readonly range: StatsRangePreset;
  readonly customStartMs?: number;
  readonly customEndMs?: number;
}

/** 一個時間桶的用量。`cost === null` 表示該桶沒有金額。 */
export interface UsageTrendPoint {
  readonly bucketStart: IsoDateTime;
  readonly label: string;
  readonly totalTokens: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly cost: Money | null;
  readonly calls: number;
}

export interface StatsRankingItem {
  readonly key: string;
  readonly label: string;
  readonly sublabel: string | null;
  readonly totalTokens: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly cost: Money | null;
  readonly calls: number;
}

export interface StatsReport {
  readonly range: StatsRangePreset;
  readonly periodStart: IsoDateTime;
  readonly periodEnd: IsoDateTime;
  readonly granularity: "hour" | "day";
  readonly fetchedAt: IsoDateTime;
  readonly usage: AggregatedTokenUsage;
  readonly totalCalls: number;
  readonly trend: readonly UsageTrendPoint[];
  readonly peakPoint: UsageTrendPoint | null;
  readonly modelRankings: readonly StatsRankingItem[];
  readonly sessionRankings: readonly StatsRankingItem[];
  readonly projectRankings: readonly StatsRankingItem[];
}

export interface MonthlyUsageBar {
  /** 1..12 */
  readonly month: number;
  readonly totalTokens: number;
  readonly totalCost: Money | null;
  readonly calls: number;
  readonly topModels: readonly {
    readonly model: string;
    readonly totalTokens: number;
    readonly cost: Money | null;
  }[];
}

export interface MonthlyHistoryReport {
  readonly year: number;
  readonly fetchedAt: IsoDateTime;
  readonly months: readonly MonthlyUsageBar[];
}

/**
 * 本機 transcript session。
 * `id` 是 UUID 或 transcript 檔名（不含路徑）。
 */
export interface LocalSessionItem {
  readonly id: string;
  readonly projectSlug: string;
  readonly projectName: string;
  readonly title: string;
  readonly updatedAt: IsoDateTime;
  readonly sizeBytes: number;
  readonly subagentCount: number;
  readonly messageCount: number;
  readonly deletable: boolean;
}

export interface LocalSessionsSnapshot {
  readonly scannedAt: IsoDateTime;
  readonly totalCount: number;
  readonly totalSizeBytes: number;
  readonly sessions: readonly LocalSessionItem[];
}

export interface DeleteSessionsResult {
  readonly deletedIds: readonly string[];
  readonly failedIds: readonly string[];
  readonly freedBytes: number;
}

export type VersionUpdateStatus = "idle" | "checking" | "up_to_date" | "update_available" | "installing" | "installed" | "error";

export interface VersionUpdateState {
  readonly currentVersion: string;
  readonly latestVersion: string | null;
  readonly updateAvailable: boolean;
  readonly releaseUrl: string;
  /** Open-VSX VSIX 下載位址。僅接受 open-vsx.org 的 https URL，否則為 null。 */
  readonly downloadUrl: string | null;
  readonly checkedAt: IsoDateTime | null;
  readonly status: VersionUpdateStatus;
}

/**
 * 正規化快照。Grok Bot 週配額放在 `grokWeekly`，不與 Cursor Models 加總。
 * `grokWeekly === null` 表示隱藏該池。
 * `creditGrants === null` 表示端點失敗並隱藏卡片；空陣列表示成功但沒有補助。
 * `modelUsage === null` 表示端點失敗或尚未取得；`models: []` 表示成功但當期無消耗。
 * `callEvents === null` 表示端點失敗或尚未取得；`events: []` 表示成功但查詢窗內沒有呼叫。
 */
export interface UsageSnapshot {
  readonly fetchedAt: IsoDateTime;
  readonly stale: boolean;
  readonly plan: PlanSnapshot;
  readonly cycle: BillingCycle;
  readonly pools: {
    readonly cursorModels: PoolSnapshot;
    readonly otherModels: PoolSnapshot;
    readonly overall: PoolSnapshot;
  };
  readonly grokWeekly: GrokWeeklySnapshot | null;
  readonly onDemand: OnDemandSnapshot;
  readonly creditGrants: readonly CreditGrant[] | null;
  readonly modelUsage: AggregatedTokenUsage | null;
  readonly callEvents: CallEventsSnapshot | null;
  readonly sources: UsageSourceReport;
}

export type UsageSnapshotIsSecretFree = AssertSecretFree<UsageSnapshot>;
export type ExtensionConfigIsSecretFree = AssertSecretFree<ExtensionConfig>;
export type ExchangeRateStateIsSecretFree = AssertSecretFree<ExchangeRateState>;
export type LayoutStructureConfigIsSecretFree = AssertSecretFree<LayoutStructureConfig>;
export type StatsQueryIsSecretFree = AssertSecretFree<StatsQuery>;
export type StatsReportIsSecretFree = AssertSecretFree<StatsReport>;
export type MonthlyHistoryReportIsSecretFree = AssertSecretFree<MonthlyHistoryReport>;
export type LocalSessionItemIsSecretFree = AssertSecretFree<LocalSessionItem>;
export type LocalSessionsSnapshotIsSecretFree = AssertSecretFree<LocalSessionsSnapshot>;
export type DeleteSessionsResultIsSecretFree = AssertSecretFree<DeleteSessionsResult>;
export type VersionUpdateStateIsSecretFree = AssertSecretFree<VersionUpdateState>;

export const ErrorCode = {
  AuthDbNotFound: "AUTH_DB_NOT_FOUND",
  AuthDbBusy: "AUTH_DB_BUSY",
  AuthDbReadFailed: "AUTH_DB_READ_FAILED",
  AuthRequired: "AUTH_REQUIRED",
  TokenMalformed: "TOKEN_MALFORMED",
  RefreshFailed: "REFRESH_FAILED",
  RequestTimeout: "REQUEST_TIMEOUT",
  RateLimited: "RATE_LIMITED",
  UpstreamFailed: "UPSTREAM_FAILED",
  SnapshotUnavailable: "SNAPSHOT_UNAVAILABLE",
  ConfigInvalid: "CONFIG_INVALID",
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

export interface UsageMonitorErrorJson {
  readonly name: "UsageMonitorError";
  readonly code: ErrorCode;
  readonly message: string;
  readonly statusCode: number | null;
}

export class UsageMonitorError extends Error {
  readonly code: ErrorCode;
  readonly statusCode: number | null;

  constructor(
    code: ErrorCode,
    message: string,
    options?: { readonly cause?: unknown; readonly statusCode?: number | null },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = "UsageMonitorError";
    this.code = code;
    this.statusCode = options?.statusCode ?? null;
    Object.setPrototypeOf(this, new.target.prototype);
  }

  /** 序列化結果只含代碼與說明，不帶出 cause。 */
  toJSON(): UsageMonitorErrorJson {
    return {
      name: "UsageMonitorError",
      code: this.code,
      message: this.message,
      statusCode: this.statusCode,
    };
  }
}
