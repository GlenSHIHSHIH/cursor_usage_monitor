import { readFile } from "node:fs/promises";
import { grokBotSecretsPath } from "./paths";
import { CURSOR_SAFE_STORAGE_PREFIX, decryptElectronSafeStorageV10, readKeychainPassword } from "./safe-storage";
import type { IGrokBotAuthReader, StoredAuthTokens } from "./types";

const GROK_BOT_KEYCHAIN_SERVICE = "Grok Bot Safe Storage";

export interface GrokBotAuthReaderOptions {
  readonly secretsPath?: string;
  readonly readPassword?: () => Promise<string | null>;
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
}

interface GrokAccount {
  readonly accessToken?: string;
  readonly refreshToken?: string;
  readonly profile?: string;
}

/**
 * 讀取 Grok Bot sand-secrets.json 的 cursor-accounts。
 * 檔案、鑰匙圈或帳號缺失時返回 null，不拋出。
 */
export class GrokBotAuthReader implements IGrokBotAuthReader {
  constructor(private readonly options: GrokBotAuthReaderOptions = {}) {}

  async readAuthItems(): Promise<StoredAuthTokens | null> {
    try {
      return await this.read();
    } catch {
      return null;
    }
  }

  private async read(): Promise<StoredAuthTokens | null> {
    const filePath =
      this.options.secretsPath ??
      grokBotSecretsPath(this.options.platform, this.options.env, this.options.home);
    let text: string;
    try {
      text = await readFile(filePath, "utf8");
    } catch {
      return null;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return null;
    }
    if (!isRecord(parsed)) return null;
    const account = selectAccount(parsed["cursor-accounts"]);
    if (!account?.accessToken) return null;

    const password = await this.passwordIfNeeded(account);
    const accessToken = revealSecret(account.accessToken, password);
    if (!accessToken) return null;
    const refreshToken = account.refreshToken ? revealSecret(account.refreshToken, password) : null;
    const cachedEmail = emailFromProfile(account.profile, password);
    return {
      accessToken,
      refreshToken,
      ...(cachedEmail ? { cachedEmail } : {}),
    };
  }

  private async passwordIfNeeded(account: GrokAccount): Promise<string | null> {
    if (!needsPassword(account.accessToken) && !needsPassword(account.refreshToken) && !needsPassword(account.profile)) {
      return null;
    }
    const readPassword = this.options.readPassword ?? (() => readKeychainPassword(GROK_BOT_KEYCHAIN_SERVICE));
    try {
      return await readPassword();
    } catch {
      return null;
    }
  }
}

function selectAccount(value: unknown): GrokAccount | null {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return null;
    }
  }
  if (!isRecord(parsed) || !isRecord(parsed.accounts)) return null;
  const accounts = parsed.accounts;
  const active = typeof parsed.active === "string" ? parsed.active : "";
  const activeRecord = active ? accounts[active] : undefined;
  const preferred = isRecord(activeRecord) ? toAccount(activeRecord) : null;
  if (preferred?.accessToken) return preferred;
  for (const key of Object.keys(accounts)) {
    const record = accounts[key];
    if (!isRecord(record)) continue;
    const account = toAccount(record);
    if (account?.accessToken) return account;
  }
  return null;
}

function toAccount(record: Record<string, unknown>): GrokAccount | null {
  const accessToken = stringField(record, "cursor-access-token");
  if (!accessToken) return null;
  return {
    accessToken,
    refreshToken: stringField(record, "cursor-refresh-token") ?? undefined,
    profile: stringField(record, "cursor-account-profile") ?? undefined,
  };
}

function revealSecret(value: string, password: string | null): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("eyJ")) return trimmed;
  if (!password) return null;
  return decryptElectronSafeStorageV10(stripSafeStoragePrefix(trimmed), password);
}

function emailFromProfile(profile: string | undefined, password: string | null): string | null {
  if (!profile) return null;
  const trimmed = profile.trim();
  if (!trimmed) return null;
  const jsonText = trimmed.startsWith("{")
    ? trimmed
    : password
      ? decryptElectronSafeStorageV10(stripSafeStoragePrefix(trimmed), password)
      : null;
  if (!jsonText) return null;
  try {
    const parsed: unknown = JSON.parse(jsonText);
    if (!isRecord(parsed)) return null;
    const email = parsed.email ?? parsed.cachedEmail;
    return typeof email === "string" && email.includes("@") ? email : null;
  } catch {
    return null;
  }
}

function needsPassword(value: string | undefined): boolean {
  if (!value) return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith("eyJ") || trimmed.startsWith("{")) return false;
  return true;
}

function stripSafeStoragePrefix(value: string): string {
  return value.startsWith(CURSOR_SAFE_STORAGE_PREFIX) ? value.slice(CURSOR_SAFE_STORAGE_PREFIX.length) : value;
}

function stringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
