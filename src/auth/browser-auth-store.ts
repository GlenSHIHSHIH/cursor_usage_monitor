import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { IBrowserAuthStore, StoredAuthTokens } from "./types";

export const BROWSER_OAUTH_SECRET_KEY = "cursorUsageMonitor.browserOAuthTokens";
export const BROWSER_OAUTH_KEYCHAIN_SERVICE = "Cursor Usage Monitor";
export const BROWSER_OAUTH_KEYCHAIN_ACCOUNT = "browser-oauth";

const SECURITY_BIN = "/usr/bin/security";

export function defaultBrowserAuthFallbackPath(home: string = os.homedir()): string {
  return path.join(home, "Library", "Application Support", "CursorUsageMonitor", "browser-auth.json");
}

/** 對應 vscode.SecretStorage 的最小表面。 */
export interface SecretStorageLike {
  get(key: string): PromiseLike<string | undefined>;
  store(key: string, value: string): PromiseLike<void>;
  delete(key: string): PromiseLike<void>;
}

export interface KeychainCommandResult {
  readonly code: number;
  readonly stdout: string;
}

export interface KeychainBrowserAuthStoreOptions {
  readonly platform?: NodeJS.Platform;
  readonly run?: (args: readonly string[]) => Promise<KeychainCommandResult>;
  readonly fallbackFilePath?: string;
}

/** IDE：把瀏覽器登入權杖放進 VS Code SecretStorage，寫讀失敗時降級至工作階段記憶體。 */
export class VscodeBrowserAuthStore implements IBrowserAuthStore {
  private memoryFallback: StoredAuthTokens | null = null;

  constructor(
    private readonly secrets: SecretStorageLike,
    private readonly key = BROWSER_OAUTH_SECRET_KEY,
  ) {}

  async read(): Promise<StoredAuthTokens | null> {
    try {
      const raw = await this.secrets.get(this.key);
      if (raw) return parseStoredAuthTokens(raw);
    } catch {
      // SecretStorage 異常時降級使用記憶體暫存。
    }
    return this.memoryFallback ? { ...this.memoryFallback } : null;
  }

  async write(tokens: StoredAuthTokens): Promise<void> {
    const serialized = serializeTokens(tokens);
    try {
      await this.secrets.store(this.key, JSON.stringify(serialized));
      this.memoryFallback = null;
    } catch {
      this.memoryFallback = serialized;
    }
  }

  async clear(): Promise<void> {
    this.memoryFallback = null;
    try {
      await this.secrets.delete(this.key);
    } catch {
      // 忽略刪除失敗，避免阻擋登出。
    }
  }
}

/**
 * macOS Menu Bar：分層存取瀏覽器登入權杖（Keychain → 獨立 0o600 檔案 → 記憶體）。
 * 非 darwin 時讀取返回 null，寫入與清除為 no-op。權杖不得進 state.json 或 stdout／stderr。
 */
export class KeychainBrowserAuthStore implements IBrowserAuthStore {
  private memoryFallback: StoredAuthTokens | null = null;

  constructor(private readonly options: KeychainBrowserAuthStoreOptions = {}) {}

  async read(): Promise<StoredAuthTokens | null> {
    if (!this.isDarwin()) return null;
    const result = await this.run([
      "find-generic-password",
      "-s",
      BROWSER_OAUTH_KEYCHAIN_SERVICE,
      "-a",
      BROWSER_OAUTH_KEYCHAIN_ACCOUNT,
      "-w",
    ]);
    if (result.code === 0) {
      const parsed = parseStoredAuthTokens(result.stdout.trim());
      if (parsed) return parsed;
    }
    const fromFile = await this.readFallbackFile();
    if (fromFile) return fromFile;
    return this.memoryFallback ? { ...this.memoryFallback } : null;
  }

  async write(tokens: StoredAuthTokens): Promise<void> {
    if (!this.isDarwin()) return;
    const serialized = serializeTokens(tokens);
    const payload = JSON.stringify(serialized);
    let result = await this.run([
      "add-generic-password",
      "-U",
      "-s",
      BROWSER_OAUTH_KEYCHAIN_SERVICE,
      "-a",
      BROWSER_OAUTH_KEYCHAIN_ACCOUNT,
      "-w",
      payload,
    ]);
    if (result.code !== 0) {
      await this.run([
        "delete-generic-password",
        "-s",
        BROWSER_OAUTH_KEYCHAIN_SERVICE,
        "-a",
        BROWSER_OAUTH_KEYCHAIN_ACCOUNT,
      ]);
      result = await this.run([
        "add-generic-password",
        "-s",
        BROWSER_OAUTH_KEYCHAIN_SERVICE,
        "-a",
        BROWSER_OAUTH_KEYCHAIN_ACCOUNT,
        "-w",
        payload,
      ]);
    }
    if (result.code === 0) {
      this.memoryFallback = null;
      await rm(this.fallbackPath(), { force: true }).catch(() => undefined);
      return;
    }
    this.memoryFallback = serialized;
    await this.writeFallbackFile(payload);
  }

  async clear(): Promise<void> {
    if (!this.isDarwin()) return;
    this.memoryFallback = null;
    await rm(this.fallbackPath(), { force: true }).catch(() => undefined);
    await this.run([
      "delete-generic-password",
      "-s",
      BROWSER_OAUTH_KEYCHAIN_SERVICE,
      "-a",
      BROWSER_OAUTH_KEYCHAIN_ACCOUNT,
    ]).catch(() => undefined);
  }

  private isDarwin(): boolean {
    return (this.options.platform ?? process.platform) === "darwin";
  }

  private fallbackPath(): string {
    return this.options.fallbackFilePath ?? defaultBrowserAuthFallbackPath();
  }

  private async readFallbackFile(): Promise<StoredAuthTokens | null> {
    try {
      const raw = await readFile(this.fallbackPath(), "utf8");
      return parseStoredAuthTokens(raw);
    } catch {
      return null;
    }
  }

  private async writeFallbackFile(payload: string): Promise<void> {
    const targetPath = this.fallbackPath();
    const dir = path.dirname(targetPath);
    const tempPath = path.join(
      dir,
      `.${path.basename(targetPath)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
    );
    try {
      await mkdir(dir, { recursive: true });
      await writeFile(tempPath, payload, { encoding: "utf8", mode: 0o600 });
      await chmod(tempPath, 0o600);
      await rename(tempPath, targetPath);
    } catch {
      await rm(tempPath, { force: true }).catch(() => undefined);
    }
  }

  private run(args: readonly string[]): Promise<KeychainCommandResult> {
    return (this.options.run ?? runSecurity)(args);
  }
}

export function parseStoredAuthTokens(raw: string): StoredAuthTokens | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const accessToken = parsed.accessToken;
  if (typeof accessToken !== "string" || accessToken.length === 0) return null;
  const refreshToken = typeof parsed.refreshToken === "string" ? parsed.refreshToken : null;
  const cachedEmail = parsed.cachedEmail;
  if (typeof cachedEmail === "string" || cachedEmail === null) {
    return { accessToken, refreshToken, cachedEmail };
  }
  return { accessToken, refreshToken };
}

function serializeTokens(tokens: StoredAuthTokens): StoredAuthTokens {
  return {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    ...(tokens.cachedEmail !== undefined ? { cachedEmail: tokens.cachedEmail } : {}),
  };
}

function runSecurity(args: readonly string[]): Promise<KeychainCommandResult> {
  return new Promise((resolve) => {
    execFile(
      SECURITY_BIN,
      [...args],
      { timeout: 10_000, maxBuffer: 1024 * 1024, encoding: "utf8", windowsHide: true },
      (error, stdout) => {
        if (!error) {
          resolve({ code: 0, stdout: String(stdout ?? "") });
          return;
        }
        const exitCode = typeof (error as { code?: unknown }).code === "number" ? (error as { code: number }).code : 1;
        resolve({ code: exitCode, stdout: String(stdout ?? "") });
      },
    );
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
