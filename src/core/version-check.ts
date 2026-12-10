import { requestJson, type JsonResponse, type RequestFailure } from "../net/request";
import type { IVersionCheckService } from "./contracts";
import type { VersionUpdateState } from "./types";

export const OPEN_VSX_VERSION_URL = "https://open-vsx.org/api/GlenShih/cursor-usage-monitor";
export const OPEN_VSX_RELEASE_URL = "https://open-vsx.org/extension/GlenShih/cursor-usage-monitor";

const CACHE_MS = 6 * 60 * 60 * 1000;
const ALLOWED_EXTERNAL_HOSTS = new Set(["open-vsx.org", "github.com", "ko-fi.com", "cursor.com"]);

export interface VersionCheckServiceDeps {
  readonly requestJson?: (url: string, init: RequestInit) => Promise<JsonResponse | RequestFailure>;
  readonly now?: () => Date;
}

interface CachedVersion {
  readonly at: number;
  readonly state: VersionUpdateState;
}

export class VersionCheckService implements IVersionCheckService {
  private cache: CachedVersion | null = null;

  constructor(private readonly deps: VersionCheckServiceDeps = {}) {}

  async checkForUpdates(currentVersion: string, force = false): Promise<VersionUpdateState> {
    const now = this.deps.now?.() ?? new Date();
    if (!force && this.cache && now.getTime() - this.cache.at < CACHE_MS) return this.cache.state;
    const state = await this.fetch(currentVersion, now);
    this.cache = { at: now.getTime(), state };
    return state;
  }

  private async fetch(currentVersion: string, now: Date): Promise<VersionUpdateState> {
    try {
      const fetcher = this.deps.requestJson ?? requestJson;
      const response = await fetcher(OPEN_VSX_VERSION_URL, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      if ("error" in response || response.status < 200 || response.status >= 300) return errorState(currentVersion, now);
      const latestVersion = readLatestVersion(response.body);
      if (!latestVersion) return errorState(currentVersion, now);
      const updateAvailable = compareSemver(latestVersion, currentVersion) > 0;
      return {
        currentVersion,
        latestVersion,
        updateAvailable,
        releaseUrl: OPEN_VSX_RELEASE_URL,
        checkedAt: now.toISOString(),
        status: updateAvailable ? "update_available" : "up_to_date",
      };
    } catch {
      return errorState(currentVersion, now);
    }
  }
}

export function isAllowedExternalUrl(value: string): boolean {
  if (value.length === 0 || value.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username !== "" || url.password !== "") return false;
  return ALLOWED_EXTERNAL_HOSTS.has(url.hostname);
}

export function compareSemver(left: string, right: string): number {
  const a = semverParts(left);
  const b = semverParts(right);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

function semverParts(version: string): number[] {
  const cleaned = version.trim().replace(/^v/i, "").split("-")[0] ?? "";
  if (!cleaned) return [0];
  return cleaned.split(".").map((part) => {
    const match = /^(\d+)/.exec(part);
    return match ? Number(match[1]) : 0;
  });
}

function readLatestVersion(body: unknown): string | null {
  if (!isRecord(body) || typeof body.version !== "string") return null;
  const version = body.version.trim();
  if (!/^\d+(\.\d+){0,3}([-+].*)?$/.test(version)) return null;
  return version;
}

function errorState(currentVersion: string, now: Date): VersionUpdateState {
  return {
    currentVersion,
    latestVersion: null,
    updateAvailable: false,
    releaseUrl: OPEN_VSX_RELEASE_URL,
    checkedAt: now.toISOString(),
    status: "error",
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
