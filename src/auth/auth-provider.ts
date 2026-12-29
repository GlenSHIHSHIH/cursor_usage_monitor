import { redactSecrets } from "../core/redact";
import {
  ErrorCode,
  UsageMonitorError,
  type ErrorCode as ErrorCodeName,
  type UsageSourceId,
} from "../core/types";
import { synthesizeSessionCookie } from "./cookie";
import { decodeJwtClaims, maskEmail, maskSecret, userIdFromSub } from "./jwt";
import { cursorStateDbCandidates } from "./paths";
import { ENCRYPTED_TOKEN_DECRYPT_FAILED_MESSAGE } from "./state-db";
import {
  ACCESS_TOKEN_REFRESH_WINDOW_MS,
  type AuthCredentials,
  type AuthDiagnosis,
  type AuthEndpointStatus,
  type AuthSource,
  type CredentialProbe,
  type IAuthProvider,
  type IBrowserAuthStore,
  type ICliAuthReader,
  type IGrokBotAuthReader,
  type IStateDbReader,
  type ITokenRefresher,
} from "./types";

export interface UpstreamProbe {
  readonly bearerOutcome: CredentialProbe;
  readonly cookieOutcome: CredentialProbe;
  readonly endpoints: Readonly<Partial<Record<UsageSourceId, AuthEndpointStatus>>>;
}

export interface AuthProviderDeps {
  readonly stateDb: IStateDbReader;
  readonly refresher: ITokenRefresher;
  readonly now?: () => number;
  readonly listPaths?: () => readonly string[];
  readonly cliAuth?: ICliAuthReader;
  readonly grokBotAuth?: IGrokBotAuthReader;
  readonly browserAuthStore?: IBrowserAuthStore;
}

const EMPTY_CREDENTIALS: AuthCredentials = {
  accessToken: null,
  refreshToken: null,
  sessionCookie: null,
  userId: null,
  source: "none",
  expiresAtMs: null,
};

export function isKeychainAuthFailure(
  diagnosis: Pick<AuthDiagnosis, "source" | "failureCode" | "failureMessage">,
): boolean {
  return (
    diagnosis.source === "none" &&
    diagnosis.failureCode === ErrorCode.AuthDbReadFailed &&
    diagnosis.failureMessage === ENCRYPTED_TOKEN_DECRYPT_FAILED_MESSAGE
  );
}

export class AuthProvider implements IAuthProvider {
  private memory: AuthCredentials | null = null;
  private refreshFailed = false;
  private cookieWasSynthesized = false;
  private cachedEmail: string | null = null;
  private bearerOutcome: CredentialProbe = "not_tried";
  private cookieOutcome: CredentialProbe = "not_tried";
  private endpoints: AuthDiagnosis["endpoints"] = {};
  private failureCode: ErrorCodeName | null = null;
  private failureMessage: string | null = null;

  constructor(private readonly deps: AuthProviderDeps) {}

  async getCredentials(): Promise<AuthCredentials> {
    this.failureCode = null;
    this.failureMessage = null;
    const cached = this.freshMemory();
    if (cached) return cached;
    const credentials =
      (await this.fromStateDb()) ??
      (await this.fromReader("cursor_cli", this.deps.cliAuth)) ??
      (await this.fromReader("grok_bot", this.deps.grokBotAuth)) ??
      (await this.fromBrowserStore()) ??
      EMPTY_CREDENTIALS;
    if (credentials.source === "none") this.cookieWasSynthesized = false;
    this.memory = credentials.source === "none" ? null : credentials;
    return credentials;
  }

  async diagnose(): Promise<AuthDiagnosis> {
    this.clearMemory();
    let credentials = EMPTY_CREDENTIALS;
    try {
      credentials = await this.getCredentials();
    } catch (error) {
      this.failureCode = error instanceof UsageMonitorError ? error.code : ErrorCode.AuthDbReadFailed;
      this.failureMessage =
        error instanceof UsageMonitorError ? redactSecrets(error.message) : "Authentication could not be diagnosed.";
    }
    if (credentials.source === "none" && !this.failureCode) {
      this.failureCode = ErrorCode.AuthRequired;
      this.failureMessage = "Sign in to Cursor.";
    }
    const claims = credentials.accessToken ? decodeJwtClaims(credentials.accessToken) : null;
    const now = this.now();
    return {
      source: credentials.source,
      accessTokenPresent: Boolean(credentials.accessToken),
      refreshTokenPresent: Boolean(credentials.refreshToken),
      sessionCookiePresent: Boolean(credentials.sessionCookie),
      accessTokenLength: credentials.accessToken ? credentials.accessToken.length : null,
      jwtDecodable: Boolean(claims),
      expiresAtMs: credentials.expiresAtMs,
      remainingMs: credentials.expiresAtMs == null ? null : credentials.expiresAtMs - now,
      subMasked: claims?.sub ? maskSecret(claims.sub) : null,
      emailMasked: maskOptionalEmail(claims?.email ?? this.cachedEmail),
      cookieSynthesized: this.cookieWasSynthesized && Boolean(credentials.sessionCookie),
      refreshFailed: this.refreshFailed,
      bearerOutcome: this.bearerOutcome,
      cookieOutcome: this.cookieOutcome,
      attemptedDbPaths: this.deps.listPaths?.() ?? cursorStateDbCandidates(),
      endpoints: this.endpoints,
      failureCode: credentials.source === "none" ? this.failureCode : null,
      failureMessage: credentials.source === "none" ? this.failureMessage : null,
    };
  }

  noteUpstream(probe: UpstreamProbe): void {
    this.bearerOutcome = probe.bearerOutcome;
    this.cookieOutcome = probe.cookieOutcome;
    this.endpoints = probe.endpoints;
  }

  clearMemory(): void {
    this.memory = null;
    this.cachedEmail = null;
    this.cookieWasSynthesized = false;
  }

  private freshMemory(): AuthCredentials | null {
    const cached = this.memory;
    if (!cached || cached.source === "none" || !cached.accessToken) return null;
    if (needsRefresh(cached.expiresAtMs, this.now())) return null;
    return cached;
  }

  private async fromStateDb(): Promise<AuthCredentials | null> {
    try {
      const items = await this.deps.stateDb.readAuthItems();
      if (!items.accessToken) return null;
      return await this.credentialsFromTokens("local_db", items.accessToken, items.refreshToken, items.cachedEmail);
    } catch (error) {
      if (error instanceof UsageMonitorError && error.code === ErrorCode.AuthDbNotFound) return null;
      this.captureFailure(error);
      return null;
    }
  }

  private async fromReader(
    source: "cursor_cli" | "grok_bot",
    reader: ICliAuthReader | IGrokBotAuthReader | undefined,
  ): Promise<AuthCredentials | null> {
    if (!reader) return null;
    try {
      const tokens = await reader.readAuthItems();
      if (!tokens?.accessToken) return null;
      return await this.credentialsFromTokens(source, tokens.accessToken, tokens.refreshToken, tokens.cachedEmail ?? null);
    } catch (error) {
      this.captureFailure(error);
      return null;
    }
  }

  private async fromBrowserStore(): Promise<AuthCredentials | null> {
    const store = this.deps.browserAuthStore;
    if (!store) return null;
    try {
      const tokens = await store.read();
      if (!tokens?.accessToken) return null;
      return await this.credentialsFromTokens(
        "browser_oauth",
        tokens.accessToken,
        tokens.refreshToken,
        tokens.cachedEmail ?? null,
      );
    } catch (error) {
      this.captureFailure(error);
      return null;
    }
  }

  private async credentialsFromTokens(
    source: Exclude<AuthSource, "none">,
    accessToken: string,
    refreshToken: string | null,
    cachedEmail: string | null,
  ): Promise<AuthCredentials | null> {
    const remembered =
      this.memory?.source === source && this.memory.accessToken && this.memory.refreshToken === refreshToken
        ? this.memory
        : null;
    if (remembered && !needsRefresh(remembered.expiresAtMs, this.now())) {
      this.cachedEmail = cachedEmail;
      return remembered;
    }

    let token = accessToken;
    let nextRefresh = refreshToken;
    let expiresAtMs = expiryFromToken(token);
    this.refreshFailed = false;
    if (needsRefresh(expiresAtMs, this.now()) && nextRefresh) {
      try {
        const refreshed = await this.deps.refresher.refresh({ refreshToken: nextRefresh });
        token = refreshed.accessToken;
        nextRefresh = refreshed.refreshToken ?? nextRefresh;
        expiresAtMs = refreshed.expiresAtMs ?? expiryFromToken(token);
        this.refreshFailed = false;
        if (source === "browser_oauth") await this.persistBrowserTokens(token, nextRefresh, cachedEmail);
      } catch (error) {
        this.refreshFailed = true;
        this.captureFailure(error, ErrorCode.RefreshFailed);
        if (expiresAtMs != null && expiresAtMs <= this.now()) return null;
      }
    }
    this.cachedEmail = cachedEmail;
    return this.pack(source, token, nextRefresh, expiresAtMs);
  }

  private async persistBrowserTokens(
    accessToken: string,
    refreshToken: string | null,
    cachedEmail: string | null,
  ): Promise<void> {
    const store = this.deps.browserAuthStore;
    if (!store) return;
    try {
      await store.write({ accessToken, refreshToken, cachedEmail });
    } catch {
      // 寫回失敗時仍使用已刷新的記憶體憑證，避免用量查詢中斷。
    }
  }

  private pack(
    source: Exclude<AuthSource, "none">,
    accessToken: string,
    refreshToken: string | null,
    expiresAtMs: number | null,
  ): AuthCredentials {
    const claims = decodeJwtClaims(accessToken);
    const userId = claims?.sub ? userIdFromSub(claims.sub) : null;
    const sessionCookie = userId ? synthesizeSessionCookie(userId, accessToken) : null;
    this.cookieWasSynthesized = Boolean(sessionCookie);
    return { accessToken, refreshToken, sessionCookie, userId, source, expiresAtMs };
  }

  private captureFailure(error: unknown, fallback: ErrorCodeName = ErrorCode.AuthDbReadFailed): void {
    if (error instanceof UsageMonitorError) {
      this.failureCode = error.code;
      this.failureMessage = redactSecrets(error.message);
      return;
    }
    this.failureCode = fallback;
    this.failureMessage = "Authentication could not be read.";
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }
}

function needsRefresh(expiresAtMs: number | null, now: number): boolean {
  if (expiresAtMs == null) return false;
  return expiresAtMs - now < ACCESS_TOKEN_REFRESH_WINDOW_MS;
}

function expiryFromToken(token: string): number | null {
  const exp = decodeJwtClaims(token)?.exp;
  return typeof exp === "number" ? exp * 1000 : null;
}

function maskOptionalEmail(email: string | null): string | null {
  return email ? maskEmail(email) : null;
}
