/**
 * Phase 1 元件契約。這裡只有簽名，沒有合併、輪詢或畫面邏輯。
 */

import type {
  ApiResult,
  ParsedAggregatedUsageEvents,
  ParsedFilteredUsageEvents,
  ParsedCreditGrants,
  ParsedCurrentPeriodUsage,
  ParsedLegacyUsage,
  ParsedPlanInfo,
  ParsedSandUsageStatus,
  ParsedStripeProfile,
  ParsedUsageSummary,
} from "../api/types";
import type { AuthDiagnosis } from "../auth/types";
import type {
  DeleteSessionsResult,
  ErrorCode,
  ExchangeRateState,
  ExtensionConfig,
  IsoDateTime,
  LocalSessionsSnapshot,
  MonthlyHistoryReport,
  StatsQuery,
  StatsReport,
  ThresholdLevel,
  UsageSnapshot,
  VersionUpdateState,
} from "./types";

export const CommandId = {
  refresh: "cursorUsageMonitor.refresh",
  openDashboard: "cursorUsageMonitor.openDashboard",
  syncIdeAuth: "cursorUsageMonitor.syncIdeAuth",
  updateExchangeRates: "cursorUsageMonitor.updateExchangeRates",
} as const;

export type CommandId = (typeof CommandId)[keyof typeof CommandId];

export const ConfigKey = {
  pollIntervalSeconds: "cursorUsageMonitor.pollIntervalSeconds",
  language: "cursorUsageMonitor.language",
  currency: "cursorUsageMonitor.currency",
  showStatusBar: "cursorUsageMonitor.showStatusBar",
  dualCurrency: "cursorUsageMonitor.dualCurrency",
  themeAccent: "cursorUsageMonitor.themeAccent",
  fontScale: "cursorUsageMonitor.fontScale",
  layoutPreset: "cursorUsageMonitor.layoutPreset",
} as const;

export type ConfigKey = (typeof ConfigKey)[keyof typeof ConfigKey];

export const ViewId = {
  container: "cursorUsageMonitor",
  dashboard: "cursorUsageMonitor.dashboard",
} as const;

export type ViewId = (typeof ViewId)[keyof typeof ViewId];

export interface Disposable {
  dispose(): void;
}

/**
 * `ApiResult | null` 的 null 表示這次沒有發出該請求。
 * `ok: false` 表示有發出但失敗。
 */
export interface MergeInput {
  readonly fetchedAt: IsoDateTime;
  readonly previous: UsageSnapshot | null;
  readonly currentPeriodUsage: ApiResult<ParsedCurrentPeriodUsage> | null;
  readonly planInfo: ApiResult<ParsedPlanInfo> | null;
  readonly sandUsageStatus: ApiResult<ParsedSandUsageStatus> | null;
  readonly creditGrants: ApiResult<ParsedCreditGrants> | null;
  readonly usageSummary: ApiResult<ParsedUsageSummary> | null;
  readonly legacyUsage: ApiResult<ParsedLegacyUsage> | null;
  readonly stripeProfile: ApiResult<ParsedStripeProfile> | null;
  readonly aggregatedUsageEvents: ApiResult<ParsedAggregatedUsageEvents> | null;
  readonly filteredUsageEvents: ApiResult<ParsedFilteredUsageEvents> | null;
}

export interface ISnapshotMerger {
  /**
   * 合成一份不含憑證的 UsageSnapshot。
   * Cursor Models／Other Models 的百分比以 REST 為準；REST 缺失時才用 Connect。
   * 兩源都有值且相差超過一個百分點時採 REST，並把來源標成 degraded，禁止取平均。
   * Grok 403／404 得到 `grokWeekly: null`，其餘池保留。
   * Credit 失敗為 `creditGrants: null`；成功則為陣列，沒有補助時是空陣列。
   * `aggregatedUsageEvents` 失敗或未發出時 `modelUsage` 為 null；成功則填各模型消耗，當期無消耗時 `models` 為空陣列。
   * `filteredUsageEvents` 失敗或未發出時 `callEvents` 為 null；成功則填本頁呼叫明細，查詢窗沒有事件時 `events` 為空陣列。`totalCount` 取上游總筆數。
   * 兩源都失敗且 `previous` 存在時，回傳該快照並設 `stale: true`。
   * `sources` 必須包含每一個 UsageSourceId。
   */
  merge(input: MergeInput): UsageSnapshot;
}

/** 過期快照只存 UsageSnapshot。禁止一併寫入憑證。 */
export interface ISnapshotCache {
  load(): Promise<UsageSnapshot | null>;
  save(snapshot: UsageSnapshot): Promise<void>;
  clear(): Promise<void>;
}

export interface IUsagePoller extends Disposable {
  start(): void;
  /** 停用時清除輪詢計時器。同一時間只允許一輪刷新。 */
  stop(): void;
  applyConfig(config: ExtensionConfig): void;
  /** 進行中的刷新要併入同一輪，不另開請求。 */
  refresh(): Promise<UsageSnapshot>;
  getLatest(): UsageSnapshot | null;
  onDidUpdate(handler: (snapshot: UsageSnapshot) => void): Disposable;
}

export interface IStatusBarView extends Disposable {
  setVisible(visible: boolean): void;
  render(snapshot: UsageSnapshot | null, level: ThresholdLevel): void;
}

/**
 * 實作必須把這些呼叫編成 `ExtensionToWebviewMessage`，且不得附上憑證。
 * 進來的 Webview 命令由 Host 依 `WebviewToExtensionMessage` 分派。
 */
export interface IDashboardView extends Disposable {
  reveal(): void;
  renderSnapshot(snapshot: UsageSnapshot): void;
  renderConfig(config: ExtensionConfig): void;
  renderExchangeRates(state: ExchangeRateState): void;
  renderDiagnosis(diagnosis: AuthDiagnosis): void;
  renderLoading(active: boolean): void;
  renderError(code: ErrorCode, message: string): void;
}

/** 區間統計、趨勢與月歷。實作不得回傳憑證。 */
export interface IStatsService {
  queryStats(query: StatsQuery): Promise<StatsReport>;
  queryMonthlyHistory(year: number): Promise<MonthlyHistoryReport>;
}

/** 本機 transcript session 掃描與刪除。回傳只含 id 與計量，不含檔案內容。 */
export interface ILocalSessionService {
  scanSessions(): Promise<LocalSessionsSnapshot>;
  deleteSessions(ids: readonly string[]): Promise<DeleteSessionsResult>;
}

/** 版本檢查。`releaseUrl` 是公開發行頁，不是憑證。 */
export interface IVersionCheckService {
  checkForUpdates(currentVersion: string, force?: boolean): Promise<VersionUpdateState>;
}
