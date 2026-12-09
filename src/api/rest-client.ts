import { requestJson } from "../net/request";
import {
  DASHBOARD_REST_BASE_URL,
  DashboardRestPath,
  type ApiResult,
  type IDashboardRestClient,
  type ParsedLegacyUsage,
  type ParsedStripeProfile,
  type ParsedUsageSummary,
  type UpstreamRequestAuth,
} from "./types";
import { parseLegacyUsage, parseStripeProfile, parseUsageSummary } from "./parse-usage";
import { apiFail, apiOk } from "./result";

export class DashboardRestClient implements IDashboardRestClient {
  private retryAfterMs = 0;

  resetRetryAfter(): void {
    this.retryAfterMs = 0;
  }

  consumeRetryAfterMs(): number {
    const value = this.retryAfterMs;
    this.retryAfterMs = 0;
    return value;
  }

  getUsageSummary(auth: UpstreamRequestAuth): Promise<ApiResult<ParsedUsageSummary>> {
    return this.get(DashboardRestPath.usageSummary, auth, parseUsageSummary);
  }

  getLegacyUsage(auth: UpstreamRequestAuth): Promise<ApiResult<ParsedLegacyUsage>> {
    return this.get(DashboardRestPath.legacyUsage, auth, parseLegacyUsage);
  }

  getStripeProfile(auth: UpstreamRequestAuth): Promise<ApiResult<ParsedStripeProfile>> {
    return this.get(DashboardRestPath.stripeProfile, auth, parseStripeProfile);
  }

  private async get<T>(path: string, auth: UpstreamRequestAuth, parse: (body: unknown) => T): Promise<ApiResult<T>> {
    if (!auth.accessToken && !auth.sessionCookie) {
      return apiFail(null, "auth_required", "Authentication is required.");
    }
    const url = new URL(path, DASHBOARD_REST_BASE_URL).toString();
    const response = await requestJson(url, { method: "GET", headers: restHeaders(auth) });
    if ("error" in response) {
      return response.error === "timeout"
        ? apiFail(null, "timeout", "Request timed out.")
        : apiFail(null, "network", "Network request failed.");
    }
    if (response.retryAfterMs != null) this.retryAfterMs = Math.max(this.retryAfterMs, response.retryAfterMs);
    if (response.status === 429) return apiFail(429, "rate_limited", "Rate limited.");
    if (response.status === 403 || response.status === 404) {
      return apiFail(response.status, "unsupported", "Endpoint is not available for this account.");
    }
    if (response.status < 200 || response.status >= 300) return apiFail(response.status, "http", `HTTP ${response.status}`);
    return apiOk(response.status, parse(response.body));
  }
}

function restHeaders(auth: UpstreamRequestAuth): Record<string, string> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (auth.sessionCookie) {
    const trimmed = auth.sessionCookie.trim();
    headers.Cookie = trimmed.startsWith("WorkosCursorSessionToken=") ? trimmed : `WorkosCursorSessionToken=${trimmed}`;
    return headers;
  }
  if (auth.accessToken) headers.Authorization = `Bearer ${auth.accessToken}`;
  return headers;
}
