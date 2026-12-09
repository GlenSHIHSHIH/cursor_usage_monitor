import { readFile } from "node:fs/promises";
import { cursorCliAuthCandidates } from "./paths";
import type { ICliAuthReader, StoredAuthTokens } from "./types";

export interface CliAuthReaderOptions {
  readonly candidates?: readonly string[];
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
}

/** 讀取 Cursor CLI auth.json。缺檔、壞檔或沒有 access token 時返回 null，不拋出。 */
export class CliAuthReader implements ICliAuthReader {
  constructor(private readonly options: CliAuthReaderOptions = {}) {}

  async readAuthItems(): Promise<StoredAuthTokens | null> {
    const candidates =
      this.options.candidates ??
      cursorCliAuthCandidates(this.options.platform, this.options.env, this.options.home);
    for (const filePath of candidates) {
      const tokens = await readCliAuthFile(filePath);
      if (tokens) return tokens;
    }
    return null;
  }
}

async function readCliAuthFile(filePath: string): Promise<StoredAuthTokens | null> {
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
  const accessToken = parsed.accessToken;
  if (typeof accessToken !== "string" || accessToken.trim().length === 0) return null;
  const refreshToken = typeof parsed.refreshToken === "string" ? parsed.refreshToken : null;
  return { accessToken: accessToken.trim(), refreshToken };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
