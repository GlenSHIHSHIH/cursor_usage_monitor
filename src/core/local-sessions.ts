import { lstat, open, readdir, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Dirent } from "node:fs";
import type { ILocalSessionService } from "./contracts";
import type { DeleteSessionsResult, LocalSessionItem, LocalSessionsSnapshot } from "./types";

const TITLE_BYTES = 8 * 1024;
const TITLE_LIMIT = 80;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface LocalSessionServiceOptions {
  readonly rootDir?: string;
  readonly now?: () => Date;
}

export function defaultCursorProjectsRoot(home: string = os.homedir()): string {
  return path.join(home, ".cursor", "projects");
}

/** 專案資料夾把路徑分隔符編成 `-`，顯示名稱取最後一段。 */
export function projectNameFromSlug(slug: string): string {
  const base = path.posix.basename(slug.replaceAll("\\", "/"));
  const segments = base.split("-").filter((segment) => segment.length > 0);
  const last = segments.at(-1) ?? base;
  return last.replaceAll("_", " ").trim() || "Cursor";
}

export class LocalSessionService implements ILocalSessionService {
  private readonly rootDir: string;
  private readonly now: () => Date;
  private readonly paths = new Map<string, string>();

  constructor(options: LocalSessionServiceOptions = {}) {
    this.rootDir = options.rootDir ?? defaultCursorProjectsRoot();
    this.now = options.now ?? (() => new Date());
  }

  async scanSessions(): Promise<LocalSessionsSnapshot> {
    const located = new Map<string, { item: LocalSessionItem; target: string; updatedMs: number }>();
    let projects: Dirent[] = [];
    try {
      projects = await readdir(this.rootDir, { withFileTypes: true });
    } catch {
      return this.emptySnapshot();
    }

    for (const project of projects) {
      if (project.isSymbolicLink() || !project.isDirectory() || !isSafeSegment(project.name)) continue;
      const transcripts = path.join(this.rootDir, project.name, "agent-transcripts");
      let entries: Dirent[] = [];
      try {
        entries = await readdir(transcripts, { withFileTypes: true });
      } catch {
        continue;
      }
      const directories = new Set<string>();
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory() && isSafeSessionId(entry.name)) directories.add(entry.name);
      }
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory() && directories.has(entry.name)) {
          await this.rememberDirectory(located, project.name, transcripts, entry.name);
          continue;
        }
        if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
        const id = entry.name.slice(0, -".jsonl".length);
        if (!isSafeSessionId(id) || directories.has(id)) continue;
        await this.rememberFile(located, project.name, path.join(transcripts, entry.name), id);
      }
    }

    const sessions = [...located.values()]
      .sort((left, right) => right.updatedMs - left.updatedMs || left.item.id.localeCompare(right.item.id))
      .map((entry) => entry.item);
    this.paths.clear();
    for (const entry of [...located.values()].sort((left, right) => left.updatedMs - right.updatedMs)) {
      this.paths.set(entry.item.id, entry.target);
    }
    return {
      scannedAt: this.now().toISOString(),
      totalCount: sessions.length,
      totalSizeBytes: sessions.reduce((sum, session) => sum + session.sizeBytes, 0),
      sessions,
    };
  }

  async deleteSessions(ids: readonly string[]): Promise<DeleteSessionsResult> {
    const deletedIds: string[] = [];
    const failedIds: string[] = [];
    let freedBytes = 0;
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) continue;
      seen.add(id);
      if (!isSafeSessionId(id)) {
        failedIds.push(id);
        continue;
      }
      const candidate = this.paths.get(id) ?? (await this.findSessionPath(id));
      if (!candidate) {
        failedIds.push(id);
        continue;
      }
      const target = await this.containedTarget(candidate);
      if (!target) {
        failedIds.push(id);
        continue;
      }
      try {
        const bytes = await measureTree(target);
        await rm(target, { recursive: true, force: true });
        this.paths.delete(id);
        deletedIds.push(id);
        freedBytes += bytes;
      } catch {
        failedIds.push(id);
      }
    }
    return { deletedIds, failedIds, freedBytes };
  }

  private emptySnapshot(): LocalSessionsSnapshot {
    this.paths.clear();
    return { scannedAt: this.now().toISOString(), totalCount: 0, totalSizeBytes: 0, sessions: [] };
  }

  private async rememberDirectory(
    located: Map<string, { item: LocalSessionItem; target: string; updatedMs: number }>,
    projectSlug: string,
    transcripts: string,
    id: string,
  ): Promise<void> {
    const dirPath = path.join(transcripts, id);
    const mainPath = path.join(dirPath, `${id}.jsonl`);
    const files: string[] = [];
    const hasMain = await isRegularFile(mainPath);
    if (hasMain) files.push(mainPath);
    const subagents = await listJsonlFiles(path.join(dirPath, "subagents"));
    files.push(...subagents);
    const measured = await measureFiles(files, dirPath);
    const item = sessionItem({
      id,
      projectSlug,
      title: hasMain ? await readTitle(mainPath, id) : id.slice(0, 8),
      updatedMs: measured.latestMs,
      sizeBytes: measured.bytes,
      subagentCount: subagents.length,
      messageCount: await countMessages(files),
    });
    this.keepNewer(located, item, dirPath, measured.latestMs);
  }

  private async rememberFile(
    located: Map<string, { item: LocalSessionItem; target: string; updatedMs: number }>,
    projectSlug: string,
    filePath: string,
    id: string,
  ): Promise<void> {
    const measured = await measureFiles([filePath], filePath);
    const item = sessionItem({
      id,
      projectSlug,
      title: await readTitle(filePath, id),
      updatedMs: measured.latestMs,
      sizeBytes: measured.bytes,
      subagentCount: 0,
      messageCount: await countMessages([filePath]),
    });
    this.keepNewer(located, item, filePath, measured.latestMs);
  }

  private keepNewer(
    located: Map<string, { item: LocalSessionItem; target: string; updatedMs: number }>,
    item: LocalSessionItem,
    target: string,
    updatedMs: number,
  ): void {
    const existing = located.get(item.id);
    if (existing && existing.updatedMs >= updatedMs) return;
    located.set(item.id, { item, target, updatedMs });
  }

  private async findSessionPath(id: string): Promise<string | null> {
    let projects: Dirent[] = [];
    try {
      projects = await readdir(this.rootDir, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const project of projects) {
      if (project.isSymbolicLink() || !project.isDirectory() || !isSafeSegment(project.name)) continue;
      const transcripts = path.join(this.rootDir, project.name, "agent-transcripts");
      const directory = path.join(transcripts, id);
      if (await isRealDirectory(directory)) return directory;
      const filePath = path.join(transcripts, `${id}.jsonl`);
      if (await isRegularFile(filePath)) return filePath;
    }
    return null;
  }

  private async containedTarget(target: string): Promise<string | null> {
    let rootReal: string;
    let targetReal: string;
    try {
      rootReal = await realpath(this.rootDir);
      targetReal = await realpath(target);
    } catch {
      return null;
    }
    const relative = path.relative(rootReal, targetReal);
    if (relative.startsWith("..") || path.isAbsolute(relative)) return null;
    const parts = relative.split(path.sep).filter((part) => part.length > 0);
    if (parts.length < 3 || parts[1] !== "agent-transcripts") return null;
    if (parts.some((part) => part === "." || part === ".." || part.includes("/") || part.includes("\\"))) return null;
    const leaf = parts[2] ?? "";
    const id = leaf.endsWith(".jsonl") ? leaf.slice(0, -".jsonl".length) : leaf;
    if (!isSafeSessionId(id)) return null;
    if (leaf.endsWith(".jsonl") && parts.length !== 3) return null;
    return targetReal;
  }
}

function sessionItem(input: {
  id: string;
  projectSlug: string;
  title: string;
  updatedMs: number;
  sizeBytes: number;
  subagentCount: number;
  messageCount: number;
}): LocalSessionItem {
  return {
    id: input.id,
    projectSlug: input.projectSlug,
    projectName: projectNameFromSlug(input.projectSlug),
    title: input.title.slice(0, TITLE_LIMIT),
    updatedAt: new Date(input.updatedMs || Date.now()).toISOString(),
    sizeBytes: input.sizeBytes,
    subagentCount: input.subagentCount,
    messageCount: input.messageCount,
    deletable: true,
  };
}

function isSafeSessionId(id: string): boolean {
  return UUID_PATTERN.test(id) && !id.includes("..") && !id.includes("/") && !id.includes("\\");
}

function isSafeSegment(name: string): boolean {
  return name.length > 0 && name.length <= 240 && !name.includes("..") && !name.includes("/") && !name.includes("\\") && name !== "." && name !== "..";
}

async function isRegularFile(filePath: string): Promise<boolean> {
  try {
    const info = await lstat(filePath);
    return info.isFile() && !info.isSymbolicLink();
  } catch {
    return false;
  }
}

async function isRealDirectory(dirPath: string): Promise<boolean> {
  try {
    const info = await lstat(dirPath);
    return info.isDirectory() && !info.isSymbolicLink();
  } catch {
    return false;
  }
}

async function listJsonlFiles(dirPath: string): Promise<string[]> {
  let entries: Dirent[] = [];
  try {
    entries = await readdir(dirPath, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => !entry.isSymbolicLink() && entry.isFile() && entry.name.endsWith(".jsonl") && isSafeSegment(entry.name))
    .map((entry) => path.join(dirPath, entry.name));
}

async function measureFiles(files: readonly string[], fallbackPath: string): Promise<{ bytes: number; latestMs: number }> {
  let bytes = 0;
  let latestMs = 0;
  for (const filePath of files) {
    try {
      const info = await lstat(filePath);
      if (info.isSymbolicLink() || !info.isFile()) continue;
      bytes += info.size;
      latestMs = Math.max(latestMs, info.mtimeMs);
    } catch {
      continue;
    }
  }
  if (latestMs === 0) {
    try {
      latestMs = (await lstat(fallbackPath)).mtimeMs;
    } catch {
      latestMs = Date.now();
    }
  }
  return { bytes, latestMs };
}

async function measureTree(target: string): Promise<number> {
  let info;
  try {
    info = await lstat(target);
  } catch {
    return 0;
  }
  if (info.isSymbolicLink()) return 0;
  if (info.isFile()) return info.size;
  if (!info.isDirectory()) return 0;
  let entries: Dirent[] = [];
  try {
    entries = await readdir(target, { withFileTypes: true });
  } catch {
    return 0;
  }
  let total = 0;
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    total += await measureTree(path.join(target, entry.name));
  }
  return total;
}

async function countMessages(files: readonly string[]): Promise<number> {
  let total = 0;
  for (const filePath of files) {
    try {
      const text = await readFile(filePath, "utf8");
      for (const line of text.split(/\r?\n/)) {
        if (line.trim().length > 0) total += 1;
      }
    } catch {
      continue;
    }
  }
  return total;
}

async function readTitle(filePath: string, id: string): Promise<string> {
  const fallback = id.slice(0, 8);
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(filePath, "r");
    const buffer = Buffer.alloc(TITLE_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, TITLE_BYTES, 0);
    const info = await handle.stat();
    let text = buffer.subarray(0, bytesRead).toString("utf8");
    if (info.size > TITLE_BYTES) {
      const lastNewline = text.lastIndexOf("\n");
      if (lastNewline >= 0) text = text.slice(0, lastNewline);
    }
    for (const line of text.split(/\r?\n/)) {
      const snippet = userSnippet(line);
      if (snippet) return snippet.slice(0, TITLE_LIMIT);
    }
  } catch {
    return fallback;
  } finally {
    await handle?.close().catch(() => undefined);
  }
  return fallback;
}

function userSnippet(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !isUserPayload(parsed)) return null;
  const text = firstText(parsed.message ?? parsed.content ?? parsed.text);
  if (!text) return null;
  return text.replace(/\s+/g, " ").trim();
}

function isUserPayload(value: Record<string, unknown>): boolean {
  if (value.role === "user" || value.type === "user") return true;
  return isRecord(value.message) && (value.message.role === "user" || value.message.type === "user");
}

function firstText(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const text = isRecord(item) && typeof item.text === "string" ? firstText(item.text) : firstText(item);
      if (text) return text;
    }
    return null;
  }
  if (!isRecord(value)) return null;
  if (typeof value.text === "string" && value.text.trim()) return value.text.trim();
  if ("content" in value) return firstText(value.content);
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
