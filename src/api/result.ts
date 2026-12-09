import type { ApiResult } from "./types";

export function apiOk<T>(statusCode: number, data: T): ApiResult<T> {
  return { ok: true, statusCode, data, errorClass: null, errorMessage: null };
}

export function apiFail<T>(statusCode: number | null, errorClass: string, errorMessage: string): ApiResult<T> {
  return { ok: false, statusCode, data: null, errorClass, errorMessage };
}
