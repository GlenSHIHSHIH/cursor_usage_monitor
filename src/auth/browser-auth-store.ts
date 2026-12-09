import { execFile } from "node:child_process";
import type { IBrowserAuthStore, StoredAuthTokens } from "./types";

export const BROWSER_OAUTH_SECRET_KEY = "cursorUsageMonitor.browserOAuthTokens";
export const BROWSER_OAUTH_KEYCHAIN_SERVICE = "Cursor Usage Monitor";
export const BROWSER_OAUTH_KEYCHAIN_ACCOUNT = "browser-oauth";

const SECURITY_BIN = "/usr/bin/security";
/** `security` 在項目不存在時的結束代碼。 */
const SECURITY_ITEM_NOT_FOUND = 44;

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
}

/** IDE：把瀏覽器登入權杖放進 VS Code SecretStorage。 */
export class VscodeBrowserAuthStore implements IBrowserAuthStore {
  constructor(
    private readonly secrets: SecretStorageLike,
    private readonly key = BROWSER_OAUTH_SECRET_KEY,
  ) {}

  async read(): Promise<StoredAuthTokens | null> {
    try {
      const raw = await this.secrets.get(this.key);
      if (!raw) return null;
      return parseStoredAuthTokens(raw);
    } catch {
      return null;
    }
  }

  async write(tokens: StoredAuthTokens): Promise<void> {
    await this.secrets.store(this.key, JSON.stringify(serializeTokens(tokens)));
  }

  async clear(): Promise<void> {
    await this.secrets.delete(this.key);
  }
}

/**
 * macOS Menu Bar：用 `/usr/bin/security` 存取登入鑰匙圈。
 * 非 darwin 時讀取返回 null，寫入與清除為 no-op。權杖不得進 state.json 或 stdout／stderr。
 */
export class KeychainBrowserAuthStore implements IBrowserAuthStore {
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
    if (result.code !== 0) return null;
    return parseStoredAuthTokens(result.stdout.trim());
  }

  async write(tokens: StoredAuthTokens): Promise<void> {
    if (!this.isDarwin()) return;
    const result = await this.run([
      "add-generic-password",
      "-U",
      "-s",
      BROWSER_OAUTH_KEYCHAIN_SERVICE,
      "-a",
      BROWSER_OAUTH_KEYCHAIN_ACCOUNT,
      "-w",
      JSON.stringify(serializeTokens(tokens)),
    ]);
    if (result.code !== 0) {
      throw new Error("Unable to store browser sign-in.");
    }
  }

  async clear(): Promise<void> {
    if (!this.isDarwin()) return;
    const result = await this.run([
      "delete-generic-password",
      "-s",
      BROWSER_OAUTH_KEYCHAIN_SERVICE,
      "-a",
      BROWSER_OAUTH_KEYCHAIN_ACCOUNT,
    ]);
    if (result.code !== 0 && result.code !== SECURITY_ITEM_NOT_FOUND) {
      throw new Error("Unable to remove browser sign-in.");
    }
  }

  private isDarwin(): boolean {
    return (this.options.platform ?? process.platform) === "darwin";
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
      { timeout: 5_000, maxBuffer: 1024 * 1024, encoding: "utf8", windowsHide: true },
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
