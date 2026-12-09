/**
 * Phase 1 上游契約。Parsed* 是寬鬆正規化結果：缺欄位為 null，未知欄位不進入這些型別。
 */

import type {
  AssertSecretFree,
  IsoDateTime,
  Money,
  PlanInterval,
} from "../core/types";

export const CONNECT_RPC_BASE_URL = "https://api2.cursor.sh/aiserver.v1.DashboardService/";

export const ConnectRpcMethod = {
  getCurrentPeriodUsage: "GetCurrentPeriodUsage",
  getPlanInfo: "GetPlanInfo",
  getSandUsageStatus: "GetSandUsageStatus",
  getClientVisibleCreditGrants: "GetClientVisibleCreditGrants",
  getAggregatedUsageEvents: "GetAggregatedUsageEvents",
  getFilteredUsageEvents: "GetFilteredUsageEvents",
} as const;

export type ConnectRpcMethod = (typeof ConnectRpcMethod)[keyof typeof ConnectRpcMethod];

export const DASHBOARD_REST_BASE_URL = "https://cursor.com";

export const DashboardRestPath = {
  usageSummary: "/api/usage-summary",
  legacyUsage: "/api/usage",
  stripeProfile: "/api/auth/stripe",
} as const;

export type DashboardRestPath = (typeof DashboardRestPath)[keyof typeof DashboardRestPath];

/**
 * 單次上游呼叫的記憶體憑證。
 * 不是快取、也不是 Webview 訊息；禁止寫入日誌或 globalState。
 */
export interface UpstreamRequestAuth {
  readonly accessToken: string | null;
  readonly sessionCookie: string | null;
}

export type ApiResult<T> =
  | {
      readonly ok: true;
      readonly statusCode: number;
      readonly data: T;
      readonly errorClass: null;
      readonly errorMessage: null;
    }
  | {
      readonly ok: false;
      readonly statusCode: number | null;
      readonly data: null;
      readonly errorClass: string;
      readonly errorMessage: string;
    };

export interface ParsedCurrentPeriodUsage {
  readonly periodStart: IsoDateTime | null;
  readonly periodEnd: IsoDateTime | null;
  readonly autoPercentUsed: number | null;
  readonly apiPercentUsed: number | null;
  readonly totalPercentUsed: number | null;
  readonly includedSpend: Money | null;
  readonly bonusSpend: Money | null;
  /** `planUsage.totalSpend`。內含用盡後仍會加上 bonus，這才是當期實際花費。 */
  readonly totalSpend: Money | null;
  readonly limit: Money | null;
  readonly onDemandEnabled: boolean | null;
  readonly individualUsed: Money | null;
  readonly individualLimit: Money | null;
  readonly pooledUsed: Money | null;
  readonly pooledLimit: Money | null;
}

export interface ParsedPlanInfo {
  readonly name: string | null;
  readonly price: Money | null;
  readonly interval: PlanInterval | null;
  readonly isMerged: boolean | null;
  readonly isUnified: boolean | null;
}

export interface ParsedSandUsageStatus {
  readonly percentUsed: number | null;
  readonly periodStart: IsoDateTime | null;
  readonly resetsAt: IsoDateTime | null;
  readonly hasAvailableUsage: boolean | null;
  readonly isUnified: boolean | null;
  readonly planLabel: string | null;
}

export interface ParsedCreditGrant {
  readonly id: string | null;
  readonly label: string | null;
  readonly remaining: Money | null;
  readonly total: Money | null;
  readonly expiresAt: IsoDateTime | null;
}

export interface ParsedCreditGrants {
  readonly grants: readonly ParsedCreditGrant[];
}

export interface ParsedUsageSummary {
  readonly autoPercentUsed: number | null;
  readonly apiPercentUsed: number | null;
  readonly autoModelSelectedDisplayMessage: string | null;
  readonly namedModelSelectedDisplayMessage: string | null;
  readonly planName: string | null;
  readonly periodStart?: IsoDateTime | null;
  readonly periodEnd?: IsoDateTime | null;
  readonly includedSpend?: Money | null;
  readonly bonusSpend?: Money | null;
  readonly totalSpend?: Money | null;
  readonly limit?: Money | null;
}

export interface ParsedLegacyUsage {
  readonly planName: string | null;
  readonly autoPercentUsed: number | null;
  readonly apiPercentUsed: number | null;
  readonly includedSpend: Money | null;
}

export interface ParsedStripeProfile {
  readonly membershipType: string | null;
  readonly planName: string | null;
  readonly price: Money | null;
  readonly interval: PlanInterval | null;
  readonly isMerged: boolean | null;
}

/** `GetAggregatedUsageEvents` 的查詢窗，單位為 Unix epoch 毫秒。 */
export interface AggregatedUsageWindow {
  readonly startMs: number;
  readonly endMs: number;
}

/**
 * `GetFilteredUsageEvents` 的查詢窗，單位為 Unix epoch 毫秒。
 * 送出時 `startMs`／`endMs` 轉成字串欄位 `startDate`／`endDate`。
 */
export interface FilteredUsageEventsQuery {
  readonly startMs: number;
  readonly endMs: number;
  readonly page?: number;
  readonly pageSize?: number;
}

export interface ParsedModelUsageRow {
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheWriteTokens: number;
  readonly cacheReadTokens: number;
  readonly cost: Money | null;
}

export interface ParsedAggregatedUsageEvents {
  readonly periodStart: IsoDateTime | null;
  readonly periodEnd: IsoDateTime | null;
  readonly totalInputTokens: number;
  readonly totalOutputTokens: number;
  readonly totalCacheWriteTokens: number;
  readonly totalCacheReadTokens: number;
  readonly totalCost: Money | null;
  readonly rows: readonly ParsedModelUsageRow[];
}

/**
 * 單筆 `usageEventsDisplay`。缺欄位為 null，身分欄位不進入此型別。
 * `id` ← `usageEventId`；`timestamp` ← epoch 毫秒字串。
 * token 欄位 ← `tokenUsage`；非 token 呼叫沒有該物件。
 * `cacheWriteTokens` 只在部分 `tokenUsage` 出現。
 * `maxMode` 可能被上游 JSON 省略。
 * `cost` ← `tokenUsage.totalCents`（美分，保留小數），缺席時才用 `chargedCents`。
 * `tokenBased` ← `isTokenBasedCall`。上游省略時為 null。
 */
export interface ParsedUsageCallEvent {
  readonly id: string | null;
  readonly timestamp: IsoDateTime | null;
  readonly model: string | null;
  readonly kind: string | null;
  readonly conversationId: string | null;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cacheReadTokens: number | null;
  readonly cacheWriteTokens: number | null;
  readonly maxMode: boolean | null;
  readonly cost: Money | null;
  readonly tokenBased: boolean | null;
}

/** 本頁 `usageEventsDisplay`。`totalCount` ← `totalUsageEventsCount`。 */
export interface ParsedFilteredUsageEvents {
  readonly totalCount: number | null;
  readonly events: readonly ParsedUsageCallEvent[];
}

export type ParsedPayloadsAreSecretFree = AssertSecretFree<
  | ParsedCurrentPeriodUsage
  | ParsedPlanInfo
  | ParsedSandUsageStatus
  | ParsedCreditGrants
  | ParsedUsageSummary
  | ParsedLegacyUsage
  | ParsedStripeProfile
  | ParsedAggregatedUsageEvents
  | ParsedUsageCallEvent
  | ParsedFilteredUsageEvents
>;

export interface IConnectClient {
  getCurrentPeriodUsage(auth: UpstreamRequestAuth): Promise<ApiResult<ParsedCurrentPeriodUsage>>;
  getPlanInfo(auth: UpstreamRequestAuth): Promise<ApiResult<ParsedPlanInfo>>;
  getSandUsageStatus(auth: UpstreamRequestAuth): Promise<ApiResult<ParsedSandUsageStatus>>;
  getClientVisibleCreditGrants(auth: UpstreamRequestAuth): Promise<ApiResult<ParsedCreditGrants>>;
  getAggregatedUsageEvents(
    auth: UpstreamRequestAuth,
    window: AggregatedUsageWindow,
  ): Promise<ApiResult<ParsedAggregatedUsageEvents>>;
  getFilteredUsageEvents(
    auth: UpstreamRequestAuth,
    query: FilteredUsageEventsQuery,
  ): Promise<ApiResult<ParsedFilteredUsageEvents>>;
}

export interface IDashboardRestClient {
  getUsageSummary(auth: UpstreamRequestAuth): Promise<ApiResult<ParsedUsageSummary>>;
  getLegacyUsage(auth: UpstreamRequestAuth): Promise<ApiResult<ParsedLegacyUsage>>;
  getStripeProfile(auth: UpstreamRequestAuth): Promise<ApiResult<ParsedStripeProfile>>;
}
