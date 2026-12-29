import { execFile } from "node:child_process";
import { constants, existsSync } from "node:fs";
import { access, copyFile, mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import initSqlJs, { type SqlJsDatabase } from "sql.js";
import { ErrorCode, UsageMonitorError } from "../core/types";
import { cursorStateDbPath } from "./paths";
import { decryptCursorSafeStorage, isCursorSafeStorage, readCursorSafeStoragePassword } from "./safe-storage";
import { STATE_DB_READ_SQL, StateDbKey, type IStateDbReader, type StateDbAuthItems } from "./types";

const require = createRequire(import.meta.url);

const DEFAULT_MAX_SQLJS_BYTES = 32 * 1024 * 1024;
const SQLITE_EXEC_TIMEOUT_MS = 5_000;
const SQLITE_MAX_BUFFER_BYTES = 2 * 1024 * 1024;
const FIELD_SEPARATOR = "\u001f";
export const ENCRYPTED_TOKEN_DECRYPT_FAILED_MESSAGE =
  "Cursor access token is encrypted and could not be decrypted.";
const TOO_LARGE_FOR_SQLJS_MESSAGE =
  "Authentication database is too large for in-memory fallback; install the sqlite3 CLI.";
const AUTH_ITEMS_SQL =
  "SELECT key, value FROM ItemTable WHERE key IN ('cursorAuth/accessToken', 'cursorAuth/refreshToken', 'cursorAuth/cachedEmail', 'cursorAuth/stripeMembershipType')";

const SQLITE3_CANDIDATES =
  process.platform === "win32" ? [] : ["/usr/bin/sqlite3", "/opt/homebrew/bin/sqlite3", "/usr/local/bin/sqlite3"];

export interface StateDbReaderOptions {
  readonly databasePath?: string;
  readonly wasmPath?: string;
  /** sql.js 備援可接受的最大檔案位元組數。預設 32 MiB。 */
  readonly maxSqlJsBytes?: number;
  /** 測試用：略過 sqlite3 CLI，直接評估 sql.js 備援。 */
  readonly preferSqlJs?: boolean;
  /** 測試用：指定 sqlite3 執行檔，以便模擬 CLI 不存在。 */
  readonly sqlite3Path?: string;
  /** 測試用：注入 safeStorage 密碼，避免單元測試讀取登入鑰匙圈。 */
  readonly readSafeStoragePassword?: () => Promise<string | null>;
}

type SqliteOutputFormat = "json" | "separator";

export class StateDbReader implements IStateDbReader {
  constructor(private readonly options: StateDbReaderOptions = {}) {}

  async readAuthItems(): Promise<StateDbAuthItems> {
    const databasePath = this.options.databasePath ?? cursorStateDbPath();
    try {
      await access(databasePath);
    } catch {
      throw new UsageMonitorError(ErrorCode.AuthDbNotFound, "Cursor authentication database was not found.");
    }

    if (!this.options.preferSqlJs) {
      try {
        const sqlite3Path = this.options.sqlite3Path ?? (await resolveSqlite3Command());
        return await this.revealAuthItems(await readAuthItemsWithSqliteCli(databasePath, sqlite3Path));
      } catch (error) {
        if (error instanceof UsageMonitorError) throw error;
      }
    }

    // 超過上限時禁止把資料庫讀進 WASM，避免重新整理把數 GB 檔案載入記憶體。
    const size = await fileSize(databasePath);
    const maxSqlJsBytes = this.options.maxSqlJsBytes ?? DEFAULT_MAX_SQLJS_BYTES;
    if (size > maxSqlJsBytes) {
      throw new UsageMonitorError(ErrorCode.AuthDbReadFailed, TOO_LARGE_FOR_SQLJS_MESSAGE);
    }
    return this.revealAuthItems(await this.readAuthItemsWithSqlJs(databasePath));
  }

  private async revealAuthItems(items: StateDbAuthItems): Promise<StateDbAuthItems> {
    if (!isEncrypted(items.accessToken) && !isEncrypted(items.refreshToken)) return items;
    const readPassword = this.options.readSafeStoragePassword ?? readCursorSafeStoragePassword;
    const password = await readPassword();
    if (!password) {
      throw new UsageMonitorError(ErrorCode.AuthDbReadFailed, ENCRYPTED_TOKEN_DECRYPT_FAILED_MESSAGE);
    }
    return {
      ...items,
      accessToken: revealStoredSecret(items.accessToken, password),
      refreshToken: revealStoredSecret(items.refreshToken, password),
    };
  }

  private async readAuthItemsWithSqlJs(databasePath: string): Promise<StateDbAuthItems> {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "cursor-usage-monitor-"));
    let database: SqlJsDatabase | null = null;
    try {
      await copyWithRetry(databasePath, tempDir);
      const copied = path.join(tempDir, path.basename(databasePath));
      const wasmPath = this.options.wasmPath ?? resolveSqlWasm();
      const sql = await initSqlJs({ locateFile: () => wasmPath });
      database = new sql.Database(await readFile(copied));
      return {
        accessToken: readItem(database, StateDbKey.accessToken),
        refreshToken: readItem(database, StateDbKey.refreshToken),
        cachedEmail: readItem(database, StateDbKey.cachedEmail),
        stripeMembershipType: readItem(database, StateDbKey.stripeMembershipType),
      };
    } catch (error) {
      if (error instanceof UsageMonitorError) throw error;
      throw new UsageMonitorError(ErrorCode.AuthDbReadFailed, "Authentication database could not be read.");
    } finally {
      try {
        database?.close();
      } catch {
        // Closing a failed handle must not hide the original error.
      }
      await rm(tempDir, { recursive: true, force: true });
    }
  }
}

function isEncrypted(value: string | null): boolean {
  return Boolean(value && isCursorSafeStorage(value));
}

function revealStoredSecret(value: string | null, password: string): string | null {
  if (!value || !isCursorSafeStorage(value)) return value;
  const plain = decryptCursorSafeStorage(value, password);
  if (!plain) {
    throw new UsageMonitorError(ErrorCode.AuthDbReadFailed, ENCRYPTED_TOKEN_DECRYPT_FAILED_MESSAGE);
  }
  return plain;
}

export function unwrapStoredValue(raw: string): string | null {
  let value = raw.trim();
  if (!value) return null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (!(value.startsWith('"') && value.endsWith('"'))) break;
    try {
      const parsed: unknown = JSON.parse(value);
      if (typeof parsed !== "string") break;
      value = parsed.trim();
    } catch {
      break;
    }
  }
  return value || null;
}

async function readAuthItemsWithSqliteCli(databasePath: string, sqlite3Path: string): Promise<StateDbAuthItems> {
  try {
    return await querySqlite(databasePath, sqlite3Path, "json");
  } catch (error) {
    if (isEnoent(error) || !isJsonUnsupported(error)) throw error;
    return querySqlite(databasePath, sqlite3Path, "separator");
  }
}

async function querySqlite(
  databasePath: string,
  sqlite3Path: string,
  format: SqliteOutputFormat,
): Promise<StateDbAuthItems> {
  try {
    const stdout = await execSqlite(databasePath, sqlite3Path, format, false);
    return parseSqliteOutput(stdout, format);
  } catch (error) {
    if (!isLockedError(error)) throw error;
    const stdout = await execSqlite(databasePath, sqlite3Path, format, true);
    return parseSqliteOutput(stdout, format);
  }
}

function execSqlite(
  databasePath: string,
  sqlite3Path: string,
  format: SqliteOutputFormat,
  immutable: boolean,
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      sqlite3Path,
      sqliteArgs(databasePath, format, immutable),
      {
        timeout: SQLITE_EXEC_TIMEOUT_MS,
        maxBuffer: SQLITE_MAX_BUFFER_BYTES,
        encoding: "utf8",
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(new SqliteCliError(exitCodeOf(error), asText(stderr).slice(0, 2_000)));
          return;
        }
        resolve(asText(stdout));
      },
    );
  });
}

function sqliteArgs(databasePath: string, format: SqliteOutputFormat, immutable: boolean): string[] {
  const args = ["-readonly", "-batch", "-noinit"];
  if (format === "json") args.push("-json");
  else args.push("-noheader", "-separator", FIELD_SEPARATOR);
  args.push("-cmd", ".timeout 2000", sqliteFileUri(databasePath, immutable), AUTH_ITEMS_SQL);
  return args;
}

function sqliteFileUri(databasePath: string, immutable: boolean): string {
  const query = immutable ? "mode=ro&immutable=1" : "mode=ro";
  const normalized = path.resolve(databasePath).replaceAll("\\", "/");
  const encodedPath = normalized
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  const prefix = encodedPath.startsWith("/") ? "file:" : "file:///";
  return `${prefix}${encodedPath}?${query}`;
}

function parseSqliteOutput(stdout: string, format: SqliteOutputFormat): StateDbAuthItems {
  return format === "json" ? itemsFromJson(stdout) : itemsFromSeparator(stdout);
}

function itemsFromJson(stdout: string): StateDbAuthItems {
  const trimmed = stdout.trim();
  if (!trimmed) return emptyItems();
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error("sqlite3 JSON output could not be parsed.");
  }
  if (!Array.isArray(parsed)) throw new Error("sqlite3 JSON output was not an array.");
  const map = new Map<string, string | null>();
  for (const row of parsed) {
    if (!isRecord(row) || typeof row.key !== "string") continue;
    const text = cellToString(row.value);
    map.set(row.key, text == null ? null : unwrapStoredValue(text));
  }
  return itemsFromMap(map);
}

function itemsFromSeparator(stdout: string): StateDbAuthItems {
  const map = new Map<string, string | null>();
  for (const line of stdout.replaceAll("\r\n", "\n").split("\n")) {
    if (!line) continue;
    const splitAt = line.indexOf(FIELD_SEPARATOR);
    if (splitAt < 0) continue;
    const key = line.slice(0, splitAt);
    map.set(key, unwrapStoredValue(line.slice(splitAt + 1)));
  }
  return itemsFromMap(map);
}

function itemsFromMap(map: ReadonlyMap<string, string | null>): StateDbAuthItems {
  return {
    accessToken: map.get(StateDbKey.accessToken) ?? null,
    refreshToken: map.get(StateDbKey.refreshToken) ?? null,
    cachedEmail: map.get(StateDbKey.cachedEmail) ?? null,
    stripeMembershipType: map.get(StateDbKey.stripeMembershipType) ?? null,
  };
}

function emptyItems(): StateDbAuthItems {
  return itemsFromMap(new Map());
}

class SqliteCliError extends Error {
  readonly exitCode: string | number | undefined;
  readonly stderr: string;

  constructor(exitCode: string | number | undefined, stderr: string) {
    super("sqlite3 query failed.");
    this.name = "SqliteCliError";
    this.exitCode = exitCode;
    this.stderr = stderr;
  }
}

function isEnoent(error: unknown): boolean {
  return error instanceof SqliteCliError && error.exitCode === "ENOENT";
}

function isLockedError(error: unknown): boolean {
  return error instanceof SqliteCliError && /database is locked|database is busy/i.test(error.stderr);
}

function isJsonUnsupported(error: unknown): boolean {
  return error instanceof SqliteCliError && /unknown option: -json|unrecognized option: -json/i.test(error.stderr);
}

function exitCodeOf(error: { code?: string | number | null }): string | number | undefined {
  const code = error.code;
  return typeof code === "string" || typeof code === "number" ? code : undefined;
}

function asText(value: string | Buffer | undefined | null): string {
  if (typeof value === "string") return value;
  if (Buffer.isBuffer(value)) return value.toString("utf8");
  return "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function resolveSqlite3Command(): Promise<string> {
  for (const candidate of SQLITE3_CANDIDATES) {
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Try the next known sqlite3 install location.
    }
  }
  return "sqlite3";
}

async function fileSize(databasePath: string): Promise<number> {
  try {
    return (await stat(databasePath)).size;
  } catch {
    throw new UsageMonitorError(ErrorCode.AuthDbReadFailed, "Authentication database could not be read.");
  }
}

async function copyWithRetry(sourcePath: string, destDir: string): Promise<void> {
  try {
    await copySnapshot(sourcePath, destDir);
  } catch {
    await rm(destDir, { recursive: true, force: true });
    await mkdir(destDir, { recursive: true });
    try {
      await copySnapshot(sourcePath, destDir);
    } catch {
      throw new UsageMonitorError(ErrorCode.AuthDbBusy, "Authentication database is busy.");
    }
  }
}

async function copySnapshot(sourcePath: string, destDir: string): Promise<void> {
  const dest = path.join(destDir, path.basename(sourcePath));
  await copyFile(sourcePath, dest);
  for (const suffix of ["-wal", "-shm"] as const) {
    const sidecar = `${sourcePath}${suffix}`;
    try {
      await access(sidecar);
      await copyFile(sidecar, `${dest}${suffix}`);
    } catch {
      // WAL and SHM are optional.
    }
  }
}

function readItem(database: SqlJsDatabase, key: string): string | null {
  const statement = database.prepare(STATE_DB_READ_SQL);
  try {
    statement.bind([key]);
    if (!statement.step()) return null;
    const row = statement.getAsObject();
    const value = row.value ?? row.Value;
    const text = cellToString(value);
    return text == null ? null : unwrapStoredValue(text);
  } finally {
    statement.free();
  }
}

function cellToString(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (value instanceof Uint8Array) return new TextDecoder().decode(value);
  return null;
}

export function resolveSqlWasm(): string {
  const beside = path.join(path.dirname(fileURLToPath(import.meta.url)), "sql-wasm.wasm");
  if (existsSync(beside)) return beside;
  return require.resolve("sql.js/dist/sql-wasm.wasm");
}
