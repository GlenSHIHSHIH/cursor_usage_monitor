import type { Disposable, IUsagePoller } from "./contracts";
import { clampPollInterval } from "./config";
import {
  DEFAULT_EXTENSION_CONFIG,
  RATE_LIMIT_MAX_BACKOFF_MS,
  UsageSourceId,
  type ExtensionConfig,
  type UsageSnapshot,
} from "./types";

export interface RefreshRound {
  readonly snapshot: UsageSnapshot;
  readonly retryAfterMs: number | null;
}

export interface UsagePollerOptions {
  getConfig(): ExtensionConfig;
  refreshOnce(): Promise<RefreshRound>;
  onError?(error: unknown): void;
}

const BACKOFF_BASE_MS = 15_000;

export class UsagePoller implements IUsagePoller {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inflight: Promise<UsageSnapshot> | null = null;
  private latest: UsageSnapshot | null = null;
  private readonly listeners = new Set<(snapshot: UsageSnapshot) => void>();
  private stopped = true;
  private backoffMs = 0;
  private rateAttempt = 0;
  private config: ExtensionConfig = DEFAULT_EXTENSION_CONFIG;

  constructor(private readonly options: UsagePollerOptions) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.config = this.options.getConfig();
    this.schedule(0);
  }

  stop(): void {
    this.stopped = true;
    this.clearTimer();
  }

  dispose(): void {
    this.stop();
    this.listeners.clear();
  }

  applyConfig(config: ExtensionConfig): void {
    this.config = {
      ...config,
      pollIntervalSeconds: clampPollInterval(config.pollIntervalSeconds),
    };
    if (!this.stopped && this.timer) {
      this.clearTimer();
      this.schedule(this.nextDelay());
    }
  }

  refresh(): Promise<UsageSnapshot> {
    if (this.inflight) return this.inflight;
    const run = this.execute().finally(() => {
      this.inflight = null;
      this.scheduleNext();
    });
    this.inflight = run;
    return run;
  }

  getLatest(): UsageSnapshot | null {
    return this.latest;
  }

  onDidUpdate(handler: (snapshot: UsageSnapshot) => void): Disposable {
    this.listeners.add(handler);
    return { dispose: () => this.listeners.delete(handler) };
  }

  private async execute(): Promise<UsageSnapshot> {
    const round = await this.options.refreshOnce();
    this.latest = round.snapshot;
    this.noteBackoff(round);
    for (const listener of this.listeners) {
      try {
        listener(round.snapshot);
      } catch {
        this.options.onError?.(new Error("Snapshot listener failed."));
      }
    }
    return round.snapshot;
  }

  private noteBackoff(round: RefreshRound): void {
    const limited = round.retryAfterMs != null || hasRateLimit(round.snapshot);
    if (!limited) {
      this.rateAttempt = 0;
      this.backoffMs = 0;
      return;
    }
    this.rateAttempt += 1;
    const exponential = Math.min(BACKOFF_BASE_MS * 2 ** (this.rateAttempt - 1), RATE_LIMIT_MAX_BACKOFF_MS);
    const requested = round.retryAfterMs == null ? exponential : Math.min(round.retryAfterMs, RATE_LIMIT_MAX_BACKOFF_MS);
    this.backoffMs = round.retryAfterMs == null ? exponential : requested;
  }

  private scheduleNext(): void {
    if (this.stopped) return;
    this.schedule(this.nextDelay());
  }

  private nextDelay(): number {
    return Math.max(this.config.pollIntervalSeconds * 1000, this.backoffMs);
  }

  private schedule(delay: number): void {
    this.clearTimer();
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.refresh().catch((error: unknown) => this.options.onError?.(error));
    }, delay);
  }

  private clearTimer(): void {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = null;
  }
}

function hasRateLimit(snapshot: UsageSnapshot): boolean {
  return Object.values(UsageSourceId).some((id) => snapshot.sources[id].statusCode === 429);
}
