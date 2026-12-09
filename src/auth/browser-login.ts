import { createHash, randomBytes, randomUUID } from "node:crypto";
import { ErrorCode, UsageMonitorError } from "../core/types";
import {
  CURSOR_BROWSER_LOGIN_BASE_URL,
  CURSOR_BROWSER_POLL_URL,
  type BrowserLoginResult,
  type BrowserLoginSession,
  type IBrowserLoginClient,
} from "./types";

const DEFAULT_TIMEOUT_MS = 3 * 60 * 1000;
const BACKOFF_BASE_MS = 1_000;
const BACKOFF_FACTOR = 1.2;
const BACKOFF_CAP_MS = 5_000;
const MAX_CONSECUTIVE_ERRORS = 3;

export interface CursorBrowserLoginClientOptions {
  readonly fetchImpl?: typeof fetch;
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  readonly now?: () => number;
  readonly timeoutMs?: number;
}

/** 內建 Cursor Browser PKCE。錯誤訊息不得包含 verifier 或 token。 */
export class CursorBrowserLoginClient implements IBrowserLoginClient {
  constructor(private readonly options: CursorBrowserLoginClientOptions = {}) {}

  startLogin(): BrowserLoginSession {
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const uuid = randomUUID();
    const loginUrl =
      `${CURSOR_BROWSER_LOGIN_BASE_URL}?challenge=${encodeURIComponent(challenge)}` +
      `&uuid=${encodeURIComponent(uuid)}&mode=login&redirectTarget=cli`;
    return { uuid, verifier, challenge, loginUrl };
  }

  async pollForResult(
    session: Pick<BrowserLoginSession, "uuid" | "verifier">,
    signal?: AbortSignal,
  ): Promise<BrowserLoginResult> {
    const started = this.now();
    const timeoutMs = this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let attempt = 0;
    let consecutiveErrors = 0;

    while (true) {
      this.throwIfAborted(signal);
      if (this.now() - started >= timeoutMs) {
        throw new UsageMonitorError(ErrorCode.AuthRequired, "Browser sign-in timed out.");
      }

      let response: Response;
      try {
        response = await this.fetchImpl()(pollUrl(session), {
          method: "GET",
          headers: { "Content-Type": "application/json" },
          signal,
        });
      } catch (error) {
        if (isAbort(error, signal)) {
          throw new UsageMonitorError(ErrorCode.AuthRequired, "Browser sign-in was cancelled.");
        }
        consecutiveErrors += 1;
        if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
          throw new UsageMonitorError(ErrorCode.AuthRequired, "Browser sign-in failed.");
        }
        await this.wait(backoffDelay(attempt), signal);
        attempt += 1;
        continue;
      }

      if (response.status === 404) {
        consecutiveErrors = 0;
        await this.wait(backoffDelay(attempt), signal);
        attempt += 1;
        continue;
      }

      if (response.status === 200) {
        const parsed = await readLoginResult(response);
        if (parsed) return parsed;
      }

      consecutiveErrors += 1;
      if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
        throw new UsageMonitorError(ErrorCode.AuthRequired, "Browser sign-in failed.");
      }
      await this.wait(backoffDelay(attempt), signal);
      attempt += 1;
    }
  }

  private fetchImpl(): typeof fetch {
    return this.options.fetchImpl ?? fetch;
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  private async wait(ms: number, signal?: AbortSignal): Promise<void> {
    this.throwIfAborted(signal);
    const sleep = this.options.sleep ?? defaultSleep;
    try {
      await sleep(ms, signal);
    } catch (error) {
      if (isAbort(error, signal)) {
        throw new UsageMonitorError(ErrorCode.AuthRequired, "Browser sign-in was cancelled.");
      }
      throw new UsageMonitorError(ErrorCode.AuthRequired, "Browser sign-in failed.");
    }
    this.throwIfAborted(signal);
  }

  private throwIfAborted(signal?: AbortSignal): void {
    if (signal?.aborted) {
      throw new UsageMonitorError(ErrorCode.AuthRequired, "Browser sign-in was cancelled.");
    }
  }
}

function pollUrl(session: Pick<BrowserLoginSession, "uuid" | "verifier">): string {
  return (
    `${CURSOR_BROWSER_POLL_URL}?uuid=${encodeURIComponent(session.uuid)}` +
    `&verifier=${encodeURIComponent(session.verifier)}`
  );
}

function backoffDelay(attempt: number): number {
  return Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * BACKOFF_FACTOR ** attempt);
}

async function readLoginResult(response: Response): Promise<BrowserLoginResult | null> {
  try {
    const body: unknown = await response.json();
    if (!isRecord(body)) return null;
    const accessToken = body.accessToken;
    if (typeof accessToken !== "string" || accessToken.length === 0) return null;
    const refreshToken = body.refreshToken;
    return {
      accessToken,
      refreshToken: typeof refreshToken === "string" ? refreshToken : null,
    };
  } catch {
    return null;
  }
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function abortError(): Error {
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
}

function isAbort(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return error instanceof Error && error.name === "AbortError";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
