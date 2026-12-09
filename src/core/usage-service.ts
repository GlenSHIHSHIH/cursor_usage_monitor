import type { ConnectClient } from "../api/connect-client";
import type { DashboardRestClient } from "../api/rest-client";
import type { ApiResult, UpstreamRequestAuth } from "../api/types";
import { AuthProvider } from "../auth/auth-provider";
import type { AuthCredentials, AuthEndpointStatus, CredentialProbe } from "../auth/types";
import type { ISnapshotCache, ISnapshotMerger } from "./contracts";
import type { RefreshRound } from "./poller";
import { redactSecrets } from "./redact";
import { ErrorCode, POLL_ROUND_BUDGET_MS, UsageMonitorError, UsageSourceId } from "./types";

export interface UsageServiceDeps {
  readonly auth: AuthProvider;
  readonly connect: ConnectClient;
  readonly rest: DashboardRestClient;
  readonly merger: ISnapshotMerger;
  readonly cache: ISnapshotCache;
  readonly now?: () => Date;
}

export class UsageService {
  constructor(private readonly deps: UsageServiceDeps) {}

  async refresh(): Promise<RefreshRound> {
    let credentials: AuthCredentials;
    try {
      credentials = await this.deps.auth.getCredentials();
    } catch (error) {
      const previous = await this.deps.cache.load();
      if (previous) return { snapshot: { ...previous, stale: true }, retryAfterMs: null };
      throw toSafeError(error);
    }

    if (credentials.source === "none" || (!credentials.accessToken && !credentials.sessionCookie)) {
      const previous = await this.deps.cache.load();
      if (previous) return { snapshot: { ...previous, stale: true }, retryAfterMs: null };
      throw new UsageMonitorError(ErrorCode.AuthRequired, "Sign in to Cursor.");
    }

    const auth: UpstreamRequestAuth = {
      accessToken: credentials.accessToken,
      sessionCookie: credentials.sessionCookie,
    };
    this.deps.connect.resetRetryAfter();
    this.deps.rest.resetRetryAfter();
    const previous = await this.deps.cache.load();
    const now = this.deps.now?.() ?? new Date();
    const [currentPeriodUsage, planInfo, sandUsageStatus, creditGrants, usageSummary, legacyUsage, stripeProfile] =
      await Promise.all([
        withinBudget(this.deps.connect.getCurrentPeriodUsage(auth)),
        withinBudget(this.deps.connect.getPlanInfo(auth)),
        withinBudget(this.deps.connect.getSandUsageStatus(auth)),
        withinBudget(this.deps.connect.getClientVisibleCreditGrants(auth)),
        withinBudget(this.deps.rest.getUsageSummary(auth)),
        withinBudget(this.deps.rest.getLegacyUsage(auth)),
        withinBudget(this.deps.rest.getStripeProfile(auth)),
      ]);
    const usageWindow = usageEventsWindow(currentPeriodUsage, now.getTime());
    const [aggregatedUsageEvents, filteredUsageEvents] = await Promise.all([
      withinBudget(this.deps.connect.getAggregatedUsageEvents(auth, usageWindow)),
      withinBudget(
        this.deps.connect.getFilteredUsageEvents(auth, {
          startMs: usageWindow.startMs,
          endMs: usageWindow.endMs,
          page: 1,
          pageSize: 100,
        }),
      ),
    ]);

    const results = [
      currentPeriodUsage,
      planInfo,
      sandUsageStatus,
      creditGrants,
      usageSummary,
      legacyUsage,
      stripeProfile,
      aggregatedUsageEvents,
      filteredUsageEvents,
    ];
    this.deps.auth.noteUpstream({
      bearerOutcome: probe(Boolean(credentials.accessToken), results),
      cookieOutcome: probe(Boolean(credentials.sessionCookie), results),
      endpoints: {
        [UsageSourceId.connectCurrentPeriodUsage]: endpointStatus(currentPeriodUsage),
        [UsageSourceId.connectPlanInfo]: endpointStatus(planInfo),
        [UsageSourceId.connectSandUsageStatus]: endpointStatus(sandUsageStatus),
        [UsageSourceId.connectCreditGrants]: endpointStatus(creditGrants),
        [UsageSourceId.connectAggregatedUsageEvents]: endpointStatus(aggregatedUsageEvents),
        [UsageSourceId.connectFilteredUsageEvents]: endpointStatus(filteredUsageEvents),
        [UsageSourceId.restUsageSummary]: endpointStatus(usageSummary),
        [UsageSourceId.restLegacyUsage]: endpointStatus(legacyUsage),
        [UsageSourceId.restStripe]: endpointStatus(stripeProfile),
      },
    });

    const snapshot = this.deps.merger.merge({
      fetchedAt: now.toISOString(),
      previous,
      currentPeriodUsage,
      planInfo,
      sandUsageStatus,
      creditGrants,
      usageSummary,
      legacyUsage,
      stripeProfile,
      aggregatedUsageEvents,
      filteredUsageEvents,
    });
    await this.deps.cache.save(snapshot);
    const retryAfterMs = Math.max(this.deps.connect.consumeRetryAfterMs(), this.deps.rest.consumeRetryAfterMs());
    return { snapshot, retryAfterMs: retryAfterMs > 0 ? retryAfterMs : null };
  }
}

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * 事件查詢窗對齊當期計費週期。
 * `endMs` 用週期結束（即使在未來）；並行實測與「現在」查到的 token／金額相同，
 * 週期已結束時則不會把下一期呼叫算進來。
 */
export function usageEventsWindow(
  currentPeriodUsage: ApiResult<{ periodStart: string | null; periodEnd: string | null }> | null,
  nowMs: number,
): { startMs: number; endMs: number } {
  const data = currentPeriodUsage?.ok ? currentPeriodUsage.data : null;
  const startMs = parseEpoch(data?.periodStart) ?? nowMs - THIRTY_DAYS_MS;
  const cycleEnd = parseEpoch(data?.periodEnd);
  const endMs = cycleEnd != null && cycleEnd > startMs ? cycleEnd : nowMs;
  return { startMs, endMs };
}

function parseEpoch(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

async function withinBudget<T>(work: Promise<ApiResult<T>>): Promise<ApiResult<T> | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<ApiResult<T> | null>((resolve, reject) => {
      timer = setTimeout(() => resolve(null), POLL_ROUND_BUDGET_MS);
      work.then(resolve, reject);
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function probe(sent: boolean, results: readonly (ApiResult<unknown> | null)[]): CredentialProbe {
  if (!sent) return "not_tried";
  const attempted = results.filter((result): result is ApiResult<unknown> => result != null);
  if (attempted.length === 0) return "not_tried";
  return attempted.some((result) => result.ok) ? "success" : "failed";
}

function endpointStatus(result: ApiResult<unknown> | null): AuthEndpointStatus | undefined {
  if (!result || result.ok) return result?.ok ? { statusCode: result.statusCode } : undefined;
  return {
    ...(result.statusCode != null ? { statusCode: result.statusCode } : {}),
    errorClass: result.errorClass,
  };
}

function toSafeError(error: unknown): UsageMonitorError {
  if (error instanceof UsageMonitorError) {
    return new UsageMonitorError(error.code, redactSecrets(error.message), { statusCode: error.statusCode });
  }
  return new UsageMonitorError(ErrorCode.UpstreamFailed, "Usage refresh failed.");
}
