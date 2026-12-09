import { REQUEST_TIMEOUT_MS } from "../core/types";

export interface JsonResponse {
  readonly status: number;
  readonly body: unknown;
  readonly retryAfterMs: number | null;
}

export type RequestFailure = {
  readonly error: "timeout" | "network";
};

export async function requestJson(url: string, init: RequestInit): Promise<JsonResponse | RequestFailure> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"));
    const text = await response.text();
    return { status: response.status, body: parseBody(text), retryAfterMs };
  } catch (error) {
    if (isAbortError(error)) return { error: "timeout" };
    return { error: "network" };
  } finally {
    clearTimeout(timer);
  }
}

function parseBody(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export function parseRetryAfter(header: string | null, nowMs = Date.now()): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const dateMs = Date.parse(header);
  if (Number.isNaN(dateMs)) return null;
  return Math.max(0, dateMs - nowMs);
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}
