import type { ISnapshotCache } from "./contracts";
import { UsageSourceId, type UsageSnapshot } from "./types";

const SNAPSHOT_KEY = "cursorUsageMonitor.snapshot";

export interface SnapshotStateStore {
  get<T>(key: string): T | undefined;
  update(key: string, value: UsageSnapshot | undefined): Thenable<void>;
}

export class SnapshotCache implements ISnapshotCache {
  constructor(private readonly store: SnapshotStateStore) {}

  async load(): Promise<UsageSnapshot | null> {
    const stored = this.store.get<unknown>(SNAPSHOT_KEY);
    return isUsageSnapshot(stored) ? stored : null;
  }

  async save(snapshot: UsageSnapshot): Promise<void> {
    await this.store.update(SNAPSHOT_KEY, snapshot);
  }

  async clear(): Promise<void> {
    await this.store.update(SNAPSHOT_KEY, undefined);
  }
}

function isUsageSnapshot(value: unknown): value is UsageSnapshot {
  if (!isRecord(value)) return false;
  if (typeof value.fetchedAt !== "string" || typeof value.stale !== "boolean") return false;
  const sources = value.sources;
  if (!isRecord(value.plan) || !isRecord(value.cycle) || !isRecord(value.pools) || !isRecord(sources)) return false;
  return Object.values(UsageSourceId).every((id) => isRecord(sources[id]));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
