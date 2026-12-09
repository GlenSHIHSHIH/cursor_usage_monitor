import { requestJson } from "../net/request";
import {
  CONNECT_RPC_BASE_URL,
  ConnectRpcMethod,
  type AggregatedUsageWindow,
  type ApiResult,
  type FilteredUsageEventsQuery,
  type IConnectClient,
  type ParsedAggregatedUsageEvents,
  type ParsedFilteredUsageEvents,
  type ParsedCreditGrants,
  type ParsedCurrentPeriodUsage,
  type ParsedPlanInfo,
  type ParsedSandUsageStatus,
  type UpstreamRequestAuth,
} from "./types";
import {
  parseAggregatedUsageEvents,
  parseCreditGrants,
  parseFilteredUsageEvents,
  parseCurrentPeriodUsage,
  parsePlanInfo,
  parseSandUsageStatus,
} from "./parse-usage";
import { apiFail, apiOk } from "./result";

export class ConnectClient implements IConnectClient {
  private retryAfterMs = 0;

  resetRetryAfter(): void {
    this.retryAfterMs = 0;
  }

  consumeRetryAfterMs(): number {
    const value = this.retryAfterMs;
    this.retryAfterMs = 0;
    return value;
  }

  getCurrentPeriodUsage(auth: UpstreamRequestAuth): Promise<ApiResult<ParsedCurrentPeriodUsage>> {
    return this.post(ConnectRpcMethod.getCurrentPeriodUsage, auth, parseCurrentPeriodUsage);
  }

  getPlanInfo(auth: UpstreamRequestAuth): Promise<ApiResult<ParsedPlanInfo>> {
    return this.post(ConnectRpcMethod.getPlanInfo, auth, parsePlanInfo);
  }

  getSandUsageStatus(auth: UpstreamRequestAuth): Promise<ApiResult<ParsedSandUsageStatus>> {
    return this.post(ConnectRpcMethod.getSandUsageStatus, auth, parseSandUsageStatus);
  }

  getClientVisibleCreditGrants(auth: UpstreamRequestAuth): Promise<ApiResult<ParsedCreditGrants>> {
    return this.post(ConnectRpcMethod.getClientVisibleCreditGrants, auth, parseCreditGrants);
  }

  getAggregatedUsageEvents(
    auth: UpstreamRequestAuth,
    usageWindow: AggregatedUsageWindow,
  ): Promise<ApiResult<ParsedAggregatedUsageEvents>> {
    const body = JSON.stringify({
      teamId: 0,
      startDate: String(usageWindow.startMs),
      endDate: String(usageWindow.endMs),
    });
    return this.post(
      ConnectRpcMethod.getAggregatedUsageEvents,
      auth,
      (payload) => parseAggregatedUsageEvents(payload, usageWindow),
      body,
    );
  }

  getFilteredUsageEvents(
    auth: UpstreamRequestAuth,
    query: FilteredUsageEventsQuery,
  ): Promise<ApiResult<ParsedFilteredUsageEvents>> {
    const body = JSON.stringify({
      page: query.page ?? 1,
      pageSize: query.pageSize ?? 100,
      startDate: String(query.startMs),
      endDate: String(query.endMs),
    });
    return this.post(ConnectRpcMethod.getFilteredUsageEvents, auth, parseFilteredUsageEvents, body);
  }

  private async post<T>(
    method: string,
    auth: UpstreamRequestAuth,
    parse: (body: unknown) => T,
    body = "{}",
  ): Promise<ApiResult<T>> {
    if (!auth.accessToken && !auth.sessionCookie) {
      return apiFail(null, "auth_required", "Authentication is required.");
    }
    const url = new URL(method, CONNECT_RPC_BASE_URL).toString();
    const response = await requestJson(url, {
      method: "POST",
      headers: connectHeaders(auth),
      body,
    });
    return this.toResult(response, parse);
  }

  private toResult<T>(
    response: Awaited<ReturnType<typeof requestJson>>,
    parse: (body: unknown) => T,
  ): ApiResult<T> {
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

function connectHeaders(auth: UpstreamRequestAuth): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Connect-Protocol-Version": "1",
  };
  if (auth.accessToken) headers.Authorization = `Bearer ${auth.accessToken}`;
  if (auth.sessionCookie) headers.Cookie = normalizeCookie(auth.sessionCookie);
  return headers;
}

function normalizeCookie(cookie: string): string {
  const trimmed = cookie.trim();
  if (trimmed.startsWith("WorkosCursorSessionToken=")) return trimmed;
  return `WorkosCursorSessionToken=${trimmed}`;
}
