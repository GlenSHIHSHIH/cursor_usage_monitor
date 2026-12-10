import {
  DEFAULT_EXTENSION_CONFIG,
  DEFAULT_LAYOUT_STRUCTURE,
  DEFAULT_POLL_INTERVAL_SECONDS,
  DISPLAY_CURRENCIES,
  DISPLAY_LANGUAGES,
  FONT_SCALES,
  LAYOUT_PRESETS,
  MAX_POLL_INTERVAL_SECONDS,
  MIN_POLL_INTERVAL_SECONDS,
  THEME_ACCENTS,
  type DisplayCurrency,
  type DisplayLanguage,
  type ExtensionConfig,
  type FontScale,
  type LayoutPreset,
  type LayoutStructureConfig,
  type ThemeAccent,
} from "./types";

const LAYOUT_STRUCTURE_KEYS = [
  "showPacingMarker",
  "showRecentCallSummary",
  "showTrendChart",
  "showMonthlyChart",
  "showOnDemand",
  "showCreditGrants",
  "showRankings",
] as const satisfies readonly (keyof LayoutStructureConfig)[];

export function clampPollInterval(seconds: number): number {
  if (!Number.isFinite(seconds)) return DEFAULT_POLL_INTERVAL_SECONDS;
  return Math.min(MAX_POLL_INTERVAL_SECONDS, Math.max(MIN_POLL_INTERVAL_SECONDS, Math.round(seconds)));
}

export function sanitizeExtensionConfig(input: {
  readonly pollIntervalSeconds?: unknown;
  readonly language?: unknown;
  readonly currency?: unknown;
  readonly dualCurrency?: unknown;
  readonly themeAccent?: unknown;
  readonly fontScale?: unknown;
  readonly layoutPreset?: unknown;
  readonly structure?: unknown;
}): ExtensionConfig {
  const layoutPreset = isLayoutPreset(input.layoutPreset) ? input.layoutPreset : DEFAULT_EXTENSION_CONFIG.layoutPreset;
  return {
    pollIntervalSeconds:
      typeof input.pollIntervalSeconds === "number"
        ? clampPollInterval(input.pollIntervalSeconds)
        : DEFAULT_EXTENSION_CONFIG.pollIntervalSeconds,
    language: isDisplayLanguage(input.language) ? input.language : DEFAULT_EXTENSION_CONFIG.language,
    currency: isDisplayCurrency(input.currency) ? input.currency : DEFAULT_EXTENSION_CONFIG.currency,
    dualCurrency: typeof input.dualCurrency === "boolean" ? input.dualCurrency : DEFAULT_EXTENSION_CONFIG.dualCurrency,
    themeAccent: isThemeAccent(input.themeAccent) ? input.themeAccent : DEFAULT_EXTENSION_CONFIG.themeAccent,
    fontScale: isFontScale(input.fontScale) ? input.fontScale : DEFAULT_EXTENSION_CONFIG.fontScale,
    layoutPreset,
    structure: sanitizeLayoutStructure(input.structure, structureForPreset(layoutPreset)),
  };
}

export function isDisplayCurrency(value: unknown): value is DisplayCurrency {
  return typeof value === "string" && (DISPLAY_CURRENCIES as readonly string[]).includes(value);
}

export function isDisplayLanguage(value: unknown): value is DisplayLanguage {
  return typeof value === "string" && (DISPLAY_LANGUAGES as readonly string[]).includes(value);
}

export function isThemeAccent(value: unknown): value is ThemeAccent {
  return typeof value === "string" && (THEME_ACCENTS as readonly string[]).includes(value);
}

export function isFontScale(value: unknown): value is FontScale {
  return typeof value === "string" && (FONT_SCALES as readonly string[]).includes(value);
}

export function isLayoutPreset(value: unknown): value is LayoutPreset {
  return typeof value === "string" && (LAYOUT_PRESETS as readonly string[]).includes(value);
}

/**
 * 預設區塊開關。
 * `compact` 隱藏趨勢、月歷與排行，保留節奏、近期呼叫、On-Demand 與補助。
 * `standard`、`full` 與 `custom` 基準為全部顯示；`custom` 的個別開關由 `sanitizeLayoutStructure` 覆蓋。
 */
export function structureForPreset(preset: LayoutPreset): LayoutStructureConfig {
  if (preset === "compact") {
    return {
      showPacingMarker: true,
      showRecentCallSummary: true,
      showTrendChart: false,
      showMonthlyChart: false,
      showOnDemand: true,
      showCreditGrants: true,
      showRankings: false,
    };
  }
  return { ...DEFAULT_LAYOUT_STRUCTURE };
}

/** 只接受 boolean。缺欄或型別不符時沿用 `base`（預設全部顯示）。 */
export function sanitizeLayoutStructure(
  input: unknown,
  base: LayoutStructureConfig = DEFAULT_LAYOUT_STRUCTURE,
): LayoutStructureConfig {
  const source = isRecord(input) ? input : {};
  const next: { -readonly [K in keyof LayoutStructureConfig]: LayoutStructureConfig[K] } = { ...base };
  for (const key of LAYOUT_STRUCTURE_KEYS) {
    const value = source[key];
    if (typeof value === "boolean") next[key] = value;
  }
  return next;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
