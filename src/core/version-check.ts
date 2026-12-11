import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { requestJson, type JsonResponse, type RequestFailure } from "../net/request";
import type { IVersionCheckService } from "./contracts";
import type { VersionUpdateState } from "./types";

export const OPEN_VSX_VERSION_URL = "https://open-vsx.org/api/GlenShih/cursor-usage-monitor";
export const OPEN_VSX_RELEASE_URL = "https://open-vsx.org/extension/GlenShih/cursor-usage-monitor";

const CACHE_MS = 6 * 60 * 60 * 1000;
const DEFAULT_DOWNLOAD_BYTES = 50 * 1024 * 1024;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 60_000;
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04] as const;
const ALLOWED_EXTERNAL_HOSTS = new Set(["open-vsx.org", "github.com", "ko-fi.com", "cursor.com"]);
const ALLOWED_DOWNLOAD_HOSTS = new Set([
  "open-vsx.org",
  "openvsx.eclipsecontent.org", // Open VSX file CDN reached by redirect
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
]);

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
        downloadUrl: readOpenVsxDownloadUrl(response.body),
        checkedAt: now.toISOString(),
        status: updateAvailable ? "update_available" : "up_to_date",
      };
    } catch {
      return errorState(currentVersion, now);
    }
  }
}

export function isAllowedExternalUrl(value: string): boolean {
  const url = parseHttpsUrl(value);
  return url != null && ALLOWED_EXTERNAL_HOSTS.has(url.hostname);
}

export function isAllowedDownloadUrl(value: string): boolean {
  const url = parseHttpsUrl(value);
  return url != null && ALLOWED_DOWNLOAD_HOSTS.has(url.hostname);
}

export async function downloadFileToTemp(
  url: string,
  filename: string,
  options?: { maxBytes?: number; timeoutMs?: number; requireZip?: boolean },
): Promise<string> {
  if (!isAllowedDownloadUrl(url)) throw new Error("Download URL is not allowed.");
  const maxBytes = options?.maxBytes ?? DEFAULT_DOWNLOAD_BYTES;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS;
  const dir = await mkdtemp(path.join(tmpdir(), "cursor-usage-monitor-update-"));
  const filePath = path.join(dir, safeDownloadName(filename));
  try {
    const response = await fetchAllowed(url, timeoutMs);
    if (!response.ok) throw new Error(`Download failed (${response.status}).`);
    if (response.url && !isAllowedDownloadUrl(response.url)) throw new Error("Download URL is not allowed.");
    const declared = Number(response.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > maxBytes) throw new Error("Download exceeds size limit.");
    const bytes = await readLimitedBody(response, maxBytes);
    if (options?.requireZip && !hasZipMagic(bytes)) throw new Error("Download is not a zip file.");
    await writeFile(filePath, bytes);
    return filePath;
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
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
    downloadUrl: null,
    checkedAt: now.toISOString(),
    status: "error",
  };
}

function parseHttpsUrl(value: string): URL | null {
  if (value.length === 0 || value.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "") return null;
  return url;
}

function readOpenVsxDownloadUrl(body: unknown): string | null {
  if (!isRecord(body) || !isRecord(body.files) || typeof body.files.download !== "string") return null;
  if (!isAllowedDownloadUrl(body.files.download)) return null;
  return new URL(body.files.download).hostname === "open-vsx.org" ? body.files.download : null;
}

function safeDownloadName(filename: string): string {
  const base = path.basename(filename).replace(/[^A-Za-z0-9._-]/g, "_");
  return base && base !== "." && base !== ".." ? base : "download.bin";
}

async function fetchAllowed(startUrl: string, timeoutMs: number): Promise<Response> {
  let current = startUrl;
  for (let hop = 0; hop < 5; hop += 1) {
    if (!isAllowedDownloadUrl(current)) throw new Error("Download URL is not allowed.");
    const response = await fetch(current, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status < 300 || response.status >= 400) return response;
    const location = response.headers.get("location");
    if (!location) throw new Error("Redirect missing location.");
    current = new URL(location, current).href;
  }
  throw new Error("Too many redirects.");
}

async function readLimitedBody(response: Response, maxBytes: number): Promise<Buffer> {
  if (!response.body) throw new Error("Download has no body.");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      received += value.byteLength;
      if (received > maxBytes) throw new Error("Download exceeds size limit.");
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

function hasZipMagic(bytes: Buffer): boolean {
  return bytes.length >= ZIP_MAGIC.length && ZIP_MAGIC.every((byte, index) => bytes[index] === byte);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
