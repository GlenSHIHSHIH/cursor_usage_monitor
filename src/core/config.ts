import {
  DEFAULT_EXTENSION_CONFIG,
  DEFAULT_POLL_INTERVAL_SECONDS,
  DISPLAY_CURRENCIES,
  DISPLAY_LANGUAGES,
  MAX_POLL_INTERVAL_SECONDS,
  MIN_POLL_INTERVAL_SECONDS,
  type DisplayCurrency,
  type DisplayLanguage,
  type ExtensionConfig,
} from "./types";

export function clampPollInterval(seconds: number): number {
  if (!Number.isFinite(seconds)) return DEFAULT_POLL_INTERVAL_SECONDS;
  return Math.min(MAX_POLL_INTERVAL_SECONDS, Math.max(MIN_POLL_INTERVAL_SECONDS, Math.round(seconds)));
}

export function sanitizeExtensionConfig(input: {
  readonly pollIntervalSeconds?: unknown;
  readonly language?: unknown;
  readonly currency?: unknown;
}): ExtensionConfig {
  return {
    pollIntervalSeconds:
      typeof input.pollIntervalSeconds === "number"
        ? clampPollInterval(input.pollIntervalSeconds)
        : DEFAULT_EXTENSION_CONFIG.pollIntervalSeconds,
    language: isDisplayLanguage(input.language) ? input.language : DEFAULT_EXTENSION_CONFIG.language,
    currency: isDisplayCurrency(input.currency) ? input.currency : DEFAULT_EXTENSION_CONFIG.currency,
  };
}

export function isDisplayCurrency(value: unknown): value is DisplayCurrency {
  return typeof value === "string" && (DISPLAY_CURRENCIES as readonly string[]).includes(value);
}

export function isDisplayLanguage(value: unknown): value is DisplayLanguage {
  return typeof value === "string" && (DISPLAY_LANGUAGES as readonly string[]).includes(value);
}
