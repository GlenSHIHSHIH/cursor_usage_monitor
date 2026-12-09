import { ErrorCode, UsageMonitorError } from "../core/types";
import { requestJson } from "../net/request";
import {
  OAUTH_TOKEN_URL,
  type ITokenRefresher,
  type TokenRefreshRequest,
  type TokenRefreshResult,
} from "./types";

export class TokenRefresher implements ITokenRefresher {
  constructor(private readonly now: () => number = Date.now) {}

  async refresh(request: TokenRefreshRequest): Promise<TokenRefreshResult> {
    const response = await requestJson(OAUTH_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "refresh_token",
        refresh_token: request.refreshToken,
      }),
    });
    if ("error" in response) {
      throw new UsageMonitorError(
        ErrorCode.RefreshFailed,
        response.error === "timeout" ? "Token refresh timed out." : "Token refresh failed.",
      );
    }
    if (response.status < 200 || response.status >= 300) {
      throw new UsageMonitorError(ErrorCode.RefreshFailed, `Token refresh failed with HTTP ${response.status}.`, {
        statusCode: response.status,
      });
    }
    const parsed = readRefreshPayload(response.body);
    if (!parsed) {
      throw new UsageMonitorError(ErrorCode.RefreshFailed, "Token refresh did not return an access token.");
    }
    const expiresAtMs =
      typeof parsed.expiresIn === "number" && Number.isFinite(parsed.expiresIn)
        ? this.now() + parsed.expiresIn * 1000
        : null;
    return {
      accessToken: parsed.accessToken,
      refreshToken: parsed.refreshToken,
      expiresAtMs,
    };
  }
}

function readRefreshPayload(body: unknown): { accessToken: string; refreshToken: string | null; expiresIn: number | null } | null {
  if (!body || typeof body !== "object") return null;
  const record = body as Record<string, unknown>;
  const accessToken = typeof record.access_token === "string" ? record.access_token : null;
  if (!accessToken) return null;
  const refreshToken = typeof record.refresh_token === "string" ? record.refresh_token : null;
  const expiresIn = typeof record.expires_in === "number" ? record.expires_in : null;
  return { accessToken, refreshToken, expiresIn };
}
