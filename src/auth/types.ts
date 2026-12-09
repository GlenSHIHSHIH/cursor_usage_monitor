/**
 * Phase 1 認證契約。
 * 憑證只出現在記憶體中的 AuthCredentials／StoredAuthTokens，或經 IBrowserAuthStore 進入 SecretStorage／Keychain。
 * AuthDiagnosis 是可送進 Webview／日誌的遮罩結果。
 */

import type { AssertSecretFree, ErrorCode, UsageSourceId } from "../core/types";

/**
 * 本機認證來源，依序回退：
 * Cursor IDE (`local_db`) → Cursor CLI (`cursor_cli`) → Grok Bot (`grok_bot`) → Browser OAuth (`browser_oauth`)。
 * 都沒有可用憑證時為 `none`。
 */
export type AuthSource = "local_db" | "cursor_cli" | "grok_bot" | "browser_oauth" | "none";

export const OAUTH_TOKEN_URL = "https://api2.cursor.sh/oauth/token";

/** 內建官方瀏覽器 PKCE 登入頁。 */
export const CURSOR_BROWSER_LOGIN_BASE_URL = "https://cursor.com/loginDeepControl";

/** 內建官方瀏覽器 PKCE 輪詢端點。 */
export const CURSOR_BROWSER_POLL_URL = "https://api2.cursor.sh/auth/poll";

/** access token 距 exp 少於 5 分鐘，或已經過期，且有 refresh token 時才刷新。 */
export const ACCESS_TOKEN_REFRESH_WINDOW_MS = 5 * 60 * 1000;

export const STATE_DB_READ_SQL = "SELECT value FROM ItemTable WHERE key = ?";

export const StateDbKey = {
  accessToken: "cursorAuth/accessToken",
  refreshToken: "cursorAuth/refreshToken",
  cachedEmail: "cursorAuth/cachedEmail",
  stripeMembershipType: "cursorAuth/stripeMembershipType",
} as const;

export type StateDbKey = (typeof StateDbKey)[keyof typeof StateDbKey];

export interface JwtClaims {
  readonly sub?: string;
  readonly exp?: number;
  readonly iat?: number;
  readonly email?: string;
}

/** 記憶體中的憑證。禁止寫入 globalState、Webview、日誌或匯出檔。 */
export interface AuthCredentials {
  readonly accessToken: string | null;
  readonly refreshToken: string | null;
  readonly sessionCookie: string | null;
  readonly userId: string | null;
  readonly source: AuthSource;
  readonly expiresAtMs: number | null;
}

export type CredentialProbe = "success" | "failed" | "not_tried";

export interface AuthEndpointStatus {
  readonly statusCode?: number;
  readonly errorClass?: string;
}

/**
 * 遮罩後的診斷報告。
 * 允許 Token 是否存在、長度、到期時間、sub 前 4 碼與後 4 碼、來源與端點狀態。
 * 禁止完整 Token、Refresh Token、Cookie、Authorization 標頭與 state.vscdb 列值。
 */
export interface AuthDiagnosis {
  readonly source: AuthSource;
  readonly accessTokenPresent: boolean;
  readonly refreshTokenPresent: boolean;
  readonly sessionCookiePresent: boolean;
  readonly accessTokenLength: number | null;
  readonly jwtDecodable: boolean;
  readonly expiresAtMs: number | null;
  readonly remainingMs: number | null;
  readonly subMasked: string | null;
  readonly emailMasked: string | null;
  readonly cookieSynthesized: boolean;
  readonly refreshFailed: boolean;
  readonly bearerOutcome: CredentialProbe;
  readonly cookieOutcome: CredentialProbe;
  readonly attemptedDbPaths: readonly string[];
  readonly endpoints: Readonly<Partial<Record<UsageSourceId, AuthEndpointStatus>>>;
  readonly failureCode: ErrorCode | null;
  readonly failureMessage: string | null;
}

export type AuthDiagnosisIsSecretFree = AssertSecretFree<AuthDiagnosis>;

/** ItemTable 讀取結果。呼叫端不得記錄這些欄位。 */
export interface StateDbAuthItems {
  readonly accessToken: string | null;
  readonly refreshToken: string | null;
  readonly cachedEmail: string | null;
  readonly stripeMembershipType: string | null;
}

export interface IStateDbReader {
  /**
   * 唯讀查詢 state.vscdb 的認證欄位，禁止對原檔寫入。
   * 主路徑使用 sqlite3 CLI；僅小檔且 CLI 不可用時才複製到暫存後以 sql.js 讀取。
   */
  readAuthItems(): Promise<StateDbAuthItems>;
}

/**
 * 可持久化的 access / refresh token。
 * 只允許進入 SecretStorage 或系統 Keychain，禁止進入 Webview、日誌、globalState 與匯出檔。
 */
export interface StoredAuthTokens {
  readonly accessToken: string;
  readonly refreshToken: string | null;
  readonly cachedEmail?: string | null;
}

/** 讀取 Cursor CLI 本機登入憑證。沒有可用憑證時 resolve null。 */
export interface ICliAuthReader {
  readAuthItems(): Promise<StoredAuthTokens | null>;
}

/** 讀取 Grok Bot 本機登入憑證。沒有可用憑證時 resolve null。 */
export interface IGrokBotAuthReader {
  readAuthItems(): Promise<StoredAuthTokens | null>;
}

/**
 * 瀏覽器 PKCE 登入後的權杖存放，並支援登出清除。
 * IDE 使用 VS Code SecretStorage；Menu Bar app 使用 macOS Keychain。
 */
export interface IBrowserAuthStore {
  read(): Promise<StoredAuthTokens | null>;
  write(tokens: StoredAuthTokens): Promise<void>;
  clear(): Promise<void>;
}

/**
 * `loginDeepControl` PKCE 工作階段。
 * `verifier` 只留在 Extension Host／Menu Bar process，不得送進 Webview 或日誌。
 * `loginUrl` 必須以 {@link CURSOR_BROWSER_LOGIN_BASE_URL} 為起點。
 */
export interface BrowserLoginSession {
  readonly uuid: string;
  readonly verifier: string;
  readonly challenge: string;
  readonly loginUrl: string;
}

/** 輪詢 {@link CURSOR_BROWSER_POLL_URL} 成功後的權杖。呼叫端不得記錄這些欄位。 */
export interface BrowserLoginResult {
  readonly accessToken: string;
  readonly refreshToken: string | null;
}

export interface IBrowserLoginClient {
  /** 建立 PKCE 工作階段。不開網路、不寫入儲存。 */
  startLogin(): BrowserLoginSession;
  /**
   * 以 uuid 與 verifier 輪詢官方 poll 端點。
   * `signal` abort 時必須停止輪詢並 reject。
   */
  pollForResult(
    session: Pick<BrowserLoginSession, "uuid" | "verifier">,
    signal?: AbortSignal,
  ): Promise<BrowserLoginResult>;
}

export interface TokenRefreshRequest {
  readonly refreshToken: string;
}

export interface TokenRefreshResult {
  readonly accessToken: string;
  readonly refreshToken: string | null;
  readonly expiresAtMs: number | null;
}

export interface ITokenRefresher {
  /**
   * POST {@link OAUTH_TOKEN_URL}。
   * 請求體欄位留待 Phase 1 實機刷新成功後以測試固定檔凍結，此介面不預先宣告未驗證表單欄位。
   * 失敗時 reject UsageMonitorError，代碼為 REFRESH_FAILED。
   */
  refresh(request: TokenRefreshRequest): Promise<TokenRefreshResult>;
}

export interface IAuthProvider {
  /**
   * 依 {@link AuthSource} 順序讀取本機憑證：`local_db` → `cursor_cli` → `grok_bot` → `browser_oauth`。
   * 必要時以 refresh token 呼叫 oauth/token。
   * 沒有可用憑證時 resolve `source: "none"`，不對上游發配額請求。
   * 不寫回 state.vscdb。Browser OAuth 權杖只經 {@link IBrowserAuthStore} 存放與清除。
   */
  getCredentials(): Promise<AuthCredentials>;
  /** 一律 resolve 遮罩報告，不把憑證放進拒絕原因。 */
  diagnose(): Promise<AuthDiagnosis>;
  clearMemory(): void;
}
