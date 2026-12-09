/**
 * Phase 1 認證契約。
 * 憑證只出現在記憶體中的 AuthCredentials。
 * AuthDiagnosis 是可送進 Webview／日誌的遮罩結果。
 */

import type { AssertSecretFree, ErrorCode, UsageSourceId } from "../core/types";

export type AuthSource = "local_db" | "none";

export const OAUTH_TOKEN_URL = "https://api2.cursor.sh/oauth/token";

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
   * 只讀本機 state.vscdb，必要時以 refresh token 呼叫 oauth/token。
   * 沒有可用憑證時 resolve `source: "none"`，不對上游發配額請求。
   * 不寫回 state.vscdb。
   */
  getCredentials(): Promise<AuthCredentials>;
  /** 一律 resolve 遮罩報告，不把憑證放進拒絕原因。 */
  diagnose(): Promise<AuthDiagnosis>;
  clearMemory(): void;
}
