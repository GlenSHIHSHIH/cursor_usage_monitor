/**
 * Webview 與 Extension Host 的訊息契約。
 * 訊息本體不得攜帶 Token、Cookie 或 Authorization。
 */

import type { AuthDiagnosis } from "../../auth/types";
import type {
  AssertSecretFree,
  DisplayCurrency,
  DisplayLanguage,
  ErrorCode,
  ExchangeRateState,
  ExtensionConfig,
  FontScale,
  LayoutPreset,
  LayoutStructureConfig,
  LocalSessionsSnapshot,
  MonthlyHistoryReport,
  StatsQuery,
  StatsReport,
  ThemeAccent,
  UsageSnapshot,
  VersionUpdateState,
} from "../../core/types";

export type ExtensionToWebviewMessage =
  | { readonly type: "snapshot"; readonly snapshot: UsageSnapshot }
  | { readonly type: "config"; readonly config: ExtensionConfig }
  | { readonly type: "exchangeRates"; readonly state: ExchangeRateState }
  | { readonly type: "diagnosis"; readonly diagnosis: AuthDiagnosis }
  | { readonly type: "loading"; readonly active: boolean }
  | { readonly type: "browserLoginState"; readonly active: boolean }
  | {
      readonly type: "error";
      readonly code: ErrorCode;
      /** 已遮罩的使用者說明。 */
      readonly message: string;
    }
  | { readonly type: "statsReport"; readonly report: StatsReport }
  | { readonly type: "statsLoading"; readonly active: boolean }
  | { readonly type: "monthlyHistory"; readonly history: MonthlyHistoryReport }
  | { readonly type: "localSessions"; readonly sessions: LocalSessionsSnapshot }
  | { readonly type: "localSessionsLoading"; readonly active: boolean }
  | { readonly type: "versionUpdate"; readonly state: VersionUpdateState };

export interface ExtensionConfigUpdate {
  readonly pollIntervalSeconds?: number;
  readonly language?: DisplayLanguage;
  readonly currency?: DisplayCurrency;
  readonly dualCurrency?: boolean;
  readonly themeAccent?: ThemeAccent;
  readonly fontScale?: FontScale;
  readonly layoutPreset?: LayoutPreset;
  readonly structure?: Partial<LayoutStructureConfig>;
}

export type WebviewToExtensionMessage =
  | { readonly type: "ready" }
  | { readonly type: "refresh" }
  | { readonly type: "openSettings" }
  | { readonly type: "syncIdeAuth" }
  | { readonly type: "browserLogin" }
  | { readonly type: "cancelBrowserLogin" }
  | { readonly type: "signOutBrowserAuth" }
  | { readonly type: "updateExchangeRates" }
  | { readonly type: "updateConfig"; readonly config: ExtensionConfigUpdate }
  | { readonly type: "queryStats"; readonly query: StatsQuery }
  | { readonly type: "queryMonthlyHistory"; readonly year: number }
  | { readonly type: "scanLocalSessions" }
  | { readonly type: "deleteLocalSessions"; readonly ids: readonly string[] }
  | { readonly type: "checkUpdates"; readonly force?: boolean }
  | { readonly type: "installUpdate" }
  | { readonly type: "openExternalUrl"; readonly url: string };

export type ExtensionMessagesAreSecretFree = AssertSecretFree<ExtensionToWebviewMessage>;
export type WebviewCommandsAreSecretFree = AssertSecretFree<WebviewToExtensionMessage>;
export type ConfigUpdateIsSecretFree = AssertSecretFree<ExtensionConfigUpdate>;
