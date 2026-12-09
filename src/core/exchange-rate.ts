import { requestJson, type JsonResponse, type RequestFailure } from "../net/request";
import {
  DISPLAY_CURRENCIES,
  ErrorCode,
  UsageMonitorError,
  type DisplayCurrency,
  type ExchangeRateState,
  type IsoDateTime,
} from "./types";

/** 線上匯率不可用時的 1 USD 兌換價。 */
export const FALLBACK_EXCHANGE_RATES: Readonly<Record<DisplayCurrency, number>> = {
  USD: 1,
  TWD: 32.5,
  JPY: 150,
  CNY: 7.25,
  HKD: 7.8,
  EUR: 0.92,
  GBP: 0.79,
};

export const OPEN_ER_API_URL = "https://open.er-api.com/v6/latest/USD";
export const FRANKFURTER_URL = "https://api.frankfurter.app/latest?from=USD";

const EXCHANGE_RATE_STORAGE_KEY = "cursorUsageMonitor.exchangeRates";

export type EffectiveRateMode = "base" | "live" | "fallback";

export interface EffectiveRate {
  readonly rate: number;
  readonly mode: EffectiveRateMode;
}

export interface ExchangeRateStore {
  get<T>(key: string): T | undefined;
  update(key: string, value: ExchangeRateState | undefined): PromiseLike<void>;
}

export interface ExchangeRateFetcher {
  requestJson(url: string, init: RequestInit): Promise<JsonResponse | RequestFailure>;
}

export function fallbackExchangeRateState(updatedAt: IsoDateTime | null = null): ExchangeRateState {
  return {
    base: "USD",
    rates: { ...FALLBACK_EXCHANGE_RATES },
    updatedAt,
    source: "fallback",
  };
}

/** USD 固定為 1。其他幣別採用快照匯率；快照缺失時用內建備援。 */
export function resolveEffectiveRate(currency: DisplayCurrency, state: ExchangeRateState): EffectiveRate {
  if (currency === "USD") return { rate: 1, mode: "base" };
  const quoted = state.rates[currency];
  if (typeof quoted === "number" && Number.isFinite(quoted) && quoted > 0) {
    return { rate: quoted, mode: state.source === "live" ? "live" : "fallback" };
  }
  return { rate: FALLBACK_EXCHANGE_RATES[currency], mode: "fallback" };
}

export function parseOpenErApi(body: unknown): Readonly<Record<DisplayCurrency, number>> | null {
  if (!isRecord(body) || body.result !== "success") return null;
  if (body.base_code !== undefined && body.base_code !== "USD") return null;
  return completeRates(body.rates);
}

export function parseFrankfurter(body: unknown): Readonly<Record<DisplayCurrency, number>> | null {
  if (!isRecord(body)) return null;
  if (body.base !== undefined && body.base !== "USD") return null;
  return completeRates(body.rates);
}

export class ExchangeRateService {
  private current: ExchangeRateState;

  constructor(
    private readonly store: ExchangeRateStore,
    private readonly fetcher: ExchangeRateFetcher = { requestJson },
    private readonly now: () => Date = () => new Date(),
  ) {
    this.current = readStored(store) ?? fallbackExchangeRateState(null);
  }

  getState(): ExchangeRateState {
    return this.current;
  }

  /**
   * 先查 open.er-api，失敗再查 frankfurter。
   * `requestJson` 自帶 AbortController 逾時。兩者都失敗時保留既有快取或內建備援，並丟出錯誤。
   */
  async fetchLatest(): Promise<ExchangeRateState> {
    const rates =
      (await this.pull(OPEN_ER_API_URL, parseOpenErApi)) ?? (await this.pull(FRANKFURTER_URL, parseFrankfurter));
    if (!rates) {
      throw new UsageMonitorError(ErrorCode.UpstreamFailed, "Unable to update exchange rates.");
    }
    const state: ExchangeRateState = {
      base: "USD",
      rates,
      updatedAt: this.now().toISOString(),
      source: "live",
    };
    await this.store.update(EXCHANGE_RATE_STORAGE_KEY, state);
    this.current = state;
    return state;
  }

  private async pull(
    url: string,
    parse: (body: unknown) => Readonly<Record<DisplayCurrency, number>> | null,
  ): Promise<Readonly<Record<DisplayCurrency, number>> | null> {
    try {
      const response = await this.fetcher.requestJson(url, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      if ("error" in response || response.status < 200 || response.status >= 300) return null;
      return parse(response.body);
    } catch {
      return null;
    }
  }
}

function readStored(store: ExchangeRateStore): ExchangeRateState | null {
  return normalizeExchangeRateState(store.get(EXCHANGE_RATE_STORAGE_KEY));
}

function normalizeExchangeRateState(value: unknown): ExchangeRateState | null {
  if (!isRecord(value) || value.base !== "USD") return null;
  if (value.source !== "live" && value.source !== "fallback") return null;
  if (value.updatedAt !== null && typeof value.updatedAt !== "string") return null;
  const rates = completeRates(value.rates, { requireAll: true });
  if (!rates) return null;
  return {
    base: "USD",
    rates,
    updatedAt: value.updatedAt,
    source: value.source,
  };
}

function completeRates(value: unknown, options?: { readonly requireAll?: boolean }): Readonly<Record<DisplayCurrency, number>> | null {
  if (!isRecord(value)) return null;
  const resolved = {} as Record<DisplayCurrency, number>;
  let liveQuotes = 0;
  for (const currency of DISPLAY_CURRENCIES) {
    if (currency === "USD") {
      resolved.USD = 1;
      continue;
    }
    const rate = readPositiveRate(value[currency]);
    if (rate == null) {
      if (options?.requireAll) return null;
      resolved[currency] = FALLBACK_EXCHANGE_RATES[currency];
      continue;
    }
    resolved[currency] = rate;
    liveQuotes += 1;
  }
  if (!options?.requireAll && liveQuotes === 0) return null;
  return resolved;
}

function readPositiveRate(value: unknown): number | null {
  const rate = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  if (!Number.isFinite(rate) || rate <= 0) return null;
  return rate;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
