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
import {
  ACCESS_TOKEN_REFRESH_WINDOW_MS,
  type AuthCredentials,
  type AuthDiagnosis,
  type AuthEndpointStatus,
  type CredentialProbe,
  type IAuthProvider,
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
}

const EMPTY_CREDENTIALS: AuthCredentials = {
  accessToken: null,
  refreshToken: null,
  sessionCookie: null,
  userId: null,
  source: "none",
  expiresAtMs: null,
};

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
    const credentials = (await this.fromLocal()) ?? EMPTY_CREDENTIALS;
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

  private async fromLocal(): Promise<AuthCredentials | null> {
    const cached = this.memory;
    if (cached?.source === "local_db" && cached.accessToken && !needsRefresh(cached.expiresAtMs, this.now())) {
      return cached;
    }
    try {
      const items = await this.deps.stateDb.readAuthItems();
      this.cachedEmail = items.cachedEmail;
      if (items.accessToken) {
        const local = await this.credentialsFromLocal(items.accessToken, items.refreshToken);
        if (local) return local;
      }
    } catch (error) {
      this.captureFailure(error);
    }
    this.cookieWasSynthesized = false;
    return null;
  }

  private async credentialsFromLocal(
    accessToken: string,
    refreshToken: string | null,
  ): Promise<AuthCredentials | null> {
    const remembered =
      this.memory?.source === "local_db" && this.memory.refreshToken === refreshToken ? this.memory : null;
    if (remembered && !needsRefresh(remembered.expiresAtMs, this.now())) return remembered;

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
      } catch (error) {
        this.refreshFailed = true;
        this.captureFailure(error, ErrorCode.RefreshFailed);
        if (expiresAtMs != null && expiresAtMs <= this.now()) return null;
      }
    }
    return this.pack(token, nextRefresh, expiresAtMs);
  }

  private pack(accessToken: string, refreshToken: string | null, expiresAtMs: number | null): AuthCredentials {
    const claims = decodeJwtClaims(accessToken);
    const userId = claims?.sub ? userIdFromSub(claims.sub) : null;
    const sessionCookie = userId ? synthesizeSessionCookie(userId, accessToken) : null;
    this.cookieWasSynthesized = Boolean(sessionCookie);
    return { accessToken, refreshToken, sessionCookie, userId, source: "local_db", expiresAtMs };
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
