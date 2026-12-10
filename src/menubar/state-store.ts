import { existsSync, readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { SnapshotStateStore } from "../core/cache";
import { sanitizeExtensionConfig } from "../core/config";
import type { ExchangeRateStore } from "../core/exchange-rate";
import { DEFAULT_EXTENSION_CONFIG, type ExchangeRateState, type ExtensionConfig, type UsageSnapshot } from "../core/types";

const CONFIG_STORAGE_KEY = "cursorUsageMonitor.config";

export function defaultMenuBarStatePath(home: string = os.homedir()): string {
  return path.join(home, "Library", "Application Support", "CursorUsageMonitor", "state.json");
}

export class FileStateStore implements SnapshotStateStore, ExchangeRateStore {
  private readonly data: Record<string, unknown>;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string = defaultMenuBarStatePath()) {
    this.data = loadInitialState(filePath);
  }

  get<T>(key: string): T | undefined {
    return this.data[key] as T | undefined;
  }

  update(key: string, value: UsageSnapshot | ExchangeRateState | ExtensionConfig | undefined): Promise<void> {
    if (value === undefined) {
      delete this.data[key];
    } else {
      this.data[key] = value;
    }
    return this.persist();
  }

  getConfig(): ExtensionConfig {
    const raw = this.get<unknown>(CONFIG_STORAGE_KEY);
    if (!isRecord(raw)) return { ...DEFAULT_EXTENSION_CONFIG };
    return sanitizeExtensionConfig({
      pollIntervalSeconds: raw.pollIntervalSeconds,
      language: raw.language,
      currency: raw.currency,
      dualCurrency: raw.dualCurrency,
      themeAccent: raw.themeAccent,
      fontScale: raw.fontScale,
      layoutPreset: raw.layoutPreset,
      structure: raw.structure,
    });
  }

  saveConfig(config: ExtensionConfig): Promise<void> {
    return this.update(CONFIG_STORAGE_KEY, sanitizeExtensionConfig(config));
  }

  private persist(): Promise<void> {
    const snapshot = JSON.stringify(this.data, null, 2);
    const next = this.writeQueue.then(async () => {
      const dir = path.dirname(this.filePath);
      await mkdir(dir, { recursive: true });
      const tempPath = `${this.filePath}.${process.pid}.tmp`;
      await writeFile(tempPath, snapshot, { encoding: "utf8", mode: 0o600 });
      await rename(tempPath, this.filePath);
    });
    // Keep the write queue healthy even if one flush fails.
    this.writeQueue = next.catch(() => undefined);
    return next;
  }
}

function loadInitialState(filePath: string): Record<string, unknown> {
  if (!existsSync(filePath)) return {};
  try {
    const raw = readFileSync(filePath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? { ...parsed } : {};
  } catch {
    return {};
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
