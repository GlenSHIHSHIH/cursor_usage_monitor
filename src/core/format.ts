import {
  SUPPORTED_LANGUAGES,
  type DisplayCurrency,
  type DisplayLanguage,
  type IsoDateTime,
  type Money,
  type PlanInterval,
  type UsageSnapshot,
} from "./types";

export type ResolvedLanguage = Exclude<DisplayLanguage, "auto">;

const FORTY_EIGHT_HOURS_MS = 48 * 60 * 60 * 1000;

const INTL_LOCALES: Readonly<Record<ResolvedLanguage, string>> = {
  "zh-TW": "zh-TW",
  "zh-CN": "zh-CN",
  en: "en-US",
  ja: "ja-JP",
  ko: "ko-KR",
  es: "es-ES",
  fr: "fr-FR",
  de: "de-DE",
  "pt-BR": "pt-BR",
  ru: "ru-RU",
};

interface FormatCopy {
  readonly unknownPlan: string;
  readonly monthUnit: string;
  readonly weekUnit: string;
  readonly resetUnknown: string;
  readonly countdownUnknown: string;
  readonly resetsSoon: string;
  readonly zeroHoursMinutes: string;
  readonly formatResetIn: (days: number, hours: number) => string;
  readonly formatHoursMinutes: (hours: number, minutes: number) => string;
  readonly formatDays: (days: number) => string;
  readonly formatGrokAmount: (date: string, amount: number, unit: "day" | "hour") => string;
  readonly formatGrokSoon: (date: string) => string;
}

const FORMAT_COPY: Readonly<Record<ResolvedLanguage, FormatCopy>> = {
  "zh-TW": {
    unknownPlan: "方案未知",
    monthUnit: "月",
    weekUnit: "週",
    resetUnknown: "重設時間未知",
    countdownUnknown: "重置時間未知",
    resetsSoon: "即將重設",
    zeroHoursMinutes: "0小時 0分",
    formatResetIn: (days, hours) => `${days}天 ${hours}小時後重設`,
    formatHoursMinutes: (hours, minutes) => `${hours}小時 ${minutes}分`,
    formatDays: (days) => `${days} 天`,
    formatGrokAmount: (date, amount, unit) => `${date} 重設 (${amount} ${unit === "day" ? "天" : "小時"})`,
    formatGrokSoon: (date) => `${date} 重設 (即將重設)`,
  },
  "zh-CN": {
    unknownPlan: "方案未知",
    monthUnit: "月",
    weekUnit: "周",
    resetUnknown: "重置时间未知",
    countdownUnknown: "重置时间未知",
    resetsSoon: "即将重置",
    zeroHoursMinutes: "0小时 0分",
    formatResetIn: (days, hours) => `${days}天 ${hours}小时后重置`,
    formatHoursMinutes: (hours, minutes) => `${hours}小时 ${minutes}分`,
    formatDays: (days) => `${days} 天`,
    formatGrokAmount: (date, amount, unit) => `${date} 重置 (${amount} ${unit === "day" ? "天" : "小时"})`,
    formatGrokSoon: (date) => `${date} 重置 (即将重置)`,
  },
  en: {
    unknownPlan: "Unknown plan",
    monthUnit: "mo",
    weekUnit: "wk",
    resetUnknown: "Reset time unknown",
    countdownUnknown: "Reset time unknown",
    resetsSoon: "Resets soon",
    zeroHoursMinutes: "0h 0m",
    formatResetIn: (days, hours) => `Resets in ${days}d ${hours}h`,
    formatHoursMinutes: (hours, minutes) => `${hours}h ${minutes}m`,
    formatDays: (days) => `${days}d`,
    formatGrokAmount: (date, amount, unit) => {
      const noun = unit === "day" ? (amount === 1 ? "day" : "days") : amount === 1 ? "hour" : "hours";
      return `Resets ${date} (${amount} ${noun} left)`;
    },
    formatGrokSoon: (date) => `Resets ${date} (soon)`,
  },
  ja: {
    unknownPlan: "プラン不明",
    monthUnit: "月",
    weekUnit: "週",
    resetUnknown: "リセット日時不明",
    countdownUnknown: "リセット日時不明",
    resetsSoon: "まもなくリセット",
    zeroHoursMinutes: "0時間 0分",
    formatResetIn: (days, hours) => `${days}日 ${hours}時間後にリセット`,
    formatHoursMinutes: (hours, minutes) => `${hours}時間 ${minutes}分`,
    formatDays: (days) => `${days} 日`,
    formatGrokAmount: (date, amount, unit) => `${date} リセット (残り ${amount} ${unit === "day" ? "日" : "時間"})`,
    formatGrokSoon: (date) => `${date} リセット (まもなく)`,
  },
  ko: {
    unknownPlan: "요금제 알 수 없음",
    monthUnit: "월",
    weekUnit: "주",
    resetUnknown: "재설정 시간 알 수 없음",
    countdownUnknown: "재설정 시간 알 수 없음",
    resetsSoon: "곧 재설정",
    zeroHoursMinutes: "0시간 0분",
    formatResetIn: (days, hours) => `${days}일 ${hours}시간 후 재설정`,
    formatHoursMinutes: (hours, minutes) => `${hours}시간 ${minutes}분`,
    formatDays: (days) => `${days}일`,
    formatGrokAmount: (date, amount, unit) => `${date} 재설정 (${amount}${unit === "day" ? "일" : "시간"} 남음)`,
    formatGrokSoon: (date) => `${date} 재설정 (곧 재설정)`,
  },
  es: {
    unknownPlan: "Plan desconocido",
    monthUnit: "mes",
    weekUnit: "sem.",
    resetUnknown: "Hora de reinicio desconocida",
    countdownUnknown: "Hora de reinicio desconocida",
    resetsSoon: "Se reinicia pronto",
    zeroHoursMinutes: "0h 0m",
    formatResetIn: (days, hours) => `Se reinicia en ${days}d ${hours}h`,
    formatHoursMinutes: (hours, minutes) => `${hours}h ${minutes}m`,
    formatDays: (days) => `${days}d`,
    formatGrokAmount: (date, amount, unit) => {
      const noun = unit === "day" ? (amount === 1 ? "día" : "días") : amount === 1 ? "hora" : "horas";
      return `Se reinicia el ${date} (${amount} ${noun} restantes)`;
    },
    formatGrokSoon: (date) => `Se reinicia el ${date} (pronto)`,
  },
  fr: {
    unknownPlan: "Forfait inconnu",
    monthUnit: "mois",
    weekUnit: "sem.",
    resetUnknown: "Heure de réinitialisation inconnue",
    countdownUnknown: "Heure de réinitialisation inconnue",
    resetsSoon: "Réinitialisation imminente",
    zeroHoursMinutes: "0h 0m",
    formatResetIn: (days, hours) => `Réinit. dans ${days}j ${hours}h`,
    formatHoursMinutes: (hours, minutes) => `${hours}h ${minutes}m`,
    formatDays: (days) => `${days}j`,
    formatGrokAmount: (date, amount, unit) => {
      const noun = unit === "day" ? (amount === 1 ? "jour" : "jours") : amount === 1 ? "heure" : "heures";
      return `Réinitialisation le ${date} (${amount} ${noun})`;
    },
    formatGrokSoon: (date) => `Réinitialisation le ${date} (bientôt)`,
  },
  de: {
    unknownPlan: "Unbekannter Tarif",
    monthUnit: "Monat",
    weekUnit: "Wo.",
    resetUnknown: "Zurücksetzungszeit unbekannt",
    countdownUnknown: "Zurücksetzungszeit unbekannt",
    resetsSoon: "Wird bald zurückgesetzt",
    zeroHoursMinutes: "0Std 0Min",
    formatResetIn: (days, hours) => `Zurücksetzung in ${days}T ${hours}Std`,
    formatHoursMinutes: (hours, minutes) => `${hours}Std ${minutes}Min`,
    formatDays: (days) => `${days}T`,
    formatGrokAmount: (date, amount, unit) => {
      const noun = unit === "day" ? (amount === 1 ? "Tag" : "Tage") : amount === 1 ? "Std." : "Std.";
      return `Zurücksetzung am ${date} (noch ${amount} ${noun})`;
    },
    formatGrokSoon: (date) => `Zurücksetzung am ${date} (bald)`,
  },
  "pt-BR": {
    unknownPlan: "Plano desconhecido",
    monthUnit: "mês",
    weekUnit: "sem.",
    resetUnknown: "Horário de redefinição desconhecido",
    countdownUnknown: "Horário de redefinição desconhecido",
    resetsSoon: "Redefine em breve",
    zeroHoursMinutes: "0h 0m",
    formatResetIn: (days, hours) => `Redefine em ${days}d ${hours}h`,
    formatHoursMinutes: (hours, minutes) => `${hours}h ${minutes}m`,
    formatDays: (days) => `${days}d`,
    formatGrokAmount: (date, amount, unit) => {
      const noun = unit === "day" ? (amount === 1 ? "dia" : "dias") : amount === 1 ? "hora" : "horas";
      return `Redefine em ${date} (${amount} ${noun} restantes)`;
    },
    formatGrokSoon: (date) => `Redefine em ${date} (em breve)`,
  },
  ru: {
    unknownPlan: "Неизвестный тариф",
    monthUnit: "мес.",
    weekUnit: "нед.",
    resetUnknown: "Время сброса неизвестно",
    countdownUnknown: "Время сброса неизвестно",
    resetsSoon: "Скоро сброс",
    zeroHoursMinutes: "0ч 0м",
    formatResetIn: (days, hours) => `Сброс через ${days}д ${hours}ч`,
    formatHoursMinutes: (hours, minutes) => `${hours}ч ${minutes}м`,
    formatDays: (days) => `${days}д`,
    formatGrokAmount: (date, amount, unit) => `Сброс ${date} (осталось ${amount} ${unit === "day" ? "дн." : "ч."})`,
    formatGrokSoon: (date) => `Сброс ${date} (скоро)`,
  },
};

export function resolveLanguage(language: DisplayLanguage, hostLocale: string): ResolvedLanguage {
  if (language !== "auto" && (SUPPORTED_LANGUAGES as readonly string[]).includes(language)) {
    return language;
  }
  const normalized = hostLocale.trim().toLowerCase().replace(/_/g, "-").split(".")[0] ?? "";
  if (normalized.startsWith("zh")) {
    if (
      normalized.startsWith("zh-tw") ||
      normalized.startsWith("zh-hk") ||
      normalized.startsWith("zh-mo") ||
      normalized.includes("-hant")
    ) {
      return "zh-TW";
    }
    return "zh-CN";
  }
  if (normalized.startsWith("ja")) return "ja";
  if (normalized.startsWith("ko")) return "ko";
  if (normalized.startsWith("es")) return "es";
  if (normalized.startsWith("fr")) return "fr";
  if (normalized.startsWith("de")) return "de";
  if (normalized.startsWith("pt")) return "pt-BR";
  if (normalized.startsWith("ru")) return "ru";
  return "en";
}

export function formatUsd(money: Money | null): string | null {
  return formatMoney(money, "USD", 1);
}

const CURRENCY_SYMBOLS: Readonly<Record<DisplayCurrency, string>> = {
  USD: "$",
  TWD: "NT$",
  JPY: "¥",
  CNY: "CN¥",
  HKD: "HK$",
  EUR: "€",
  GBP: "£",
};

export interface MoneyFormatOptions {
  readonly currency?: DisplayCurrency;
  readonly rate?: number;
}

/**
 * 將 USD 美分依匯率換成選定幣別。
 * 未滿 1 美元的金額保留最多 4 位小數（0.42 美分 → $0.0042，4.2 美分 → $0.042），避免顯示成 $0.00。
 * TWD／JPY 在金額 >= 10 時用整數或 1 位小數，小於 10 時保留 2 位小數。
 * 其餘幣別固定 2 位小數。USD 一律以 1 倍顯示。
 */
export function formatMoney(money: Money | null, currency: DisplayCurrency = "USD", rate = 1): string | null {
  if (!money || !Number.isFinite(money.cents)) return null;
  const effectiveRate = currency === "USD" ? 1 : Number.isFinite(rate) && rate > 0 ? rate : 1;
  const sign = money.cents < 0 ? "-" : "";
  const converted = (Math.abs(money.cents) * effectiveRate) / 100;
  if (!Number.isFinite(converted)) return null;
  const body = currency === "USD"
    ? formatUsdAmount(converted)
    : currency === "TWD" || currency === "JPY"
      ? formatMajorAmount(converted)
      : formatScaled(converted, 2);
  return `${sign}${CURRENCY_SYMBOLS[currency]}${body}`;
}

/**
 * 雙幣別顯示。
 * `money == null` 時回傳 null。
 * `dualCurrency` 且顯示幣別不是 USD 時，主金額為美元，次金額為 `≈` 加上換算結果。
 * 其餘情況主金額為選定幣別，沒有次金額。
 */
export function formatDualMoney(
  money: Money | null,
  currency: DisplayCurrency,
  rate: number,
  dualCurrency: boolean,
): { primary: string; secondary: string | null } | null {
  if (money == null) return null;
  if (dualCurrency && currency !== "USD") {
    const converted = formatMoney(money, currency, rate);
    return {
      primary: formatMoney(money, "USD", 1) ?? "--",
      secondary: converted ? `≈ ${converted}` : null,
    };
  }
  return {
    primary: formatMoney(money, currency, rate) ?? "--",
    secondary: null,
  };
}

function formatUsdAmount(absDollars: number): string {
  const digits = absDollars > 0 && absDollars < 1 ? (absDollars < 0.0001 ? 6 : 4) : 2;
  const text = formatScaled(absDollars, digits);
  return digits === 2 ? text : trimFraction(text, 2);
}

function trimFraction(text: string, minDigits: number): string {
  const match = /^([^.]*)\.(\d+)$/.exec(text);
  if (!match?.[1] || match[2] == null) return text;
  const trimmed = match[2].replace(/0+$/, "");
  return `${match[1]}.${trimmed.padEnd(minDigits, "0")}`;
}

function formatMajorAmount(value: number): string {
  if (value > 0 && value < 0.01) return trimFraction(formatScaled(value, 4), 2);
  if (value < 10) return formatScaled(value, 2);
  const tenths = scale(value, 1) / 10;
  if (Number.isInteger(tenths)) return formatScaled(tenths, 0);
  return formatScaled(tenths, 1);
}

function formatScaled(value: number, digits: number): string {
  const factor = 10 ** digits;
  const scaled = scale(value, digits);
  const whole = Math.floor(scaled / factor);
  const grouped = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  if (digits === 0) return grouped;
  const fraction = String(scaled % factor).padStart(digits, "0");
  return `${grouped}.${fraction}`;
}

function scale(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor + 1e-8);
}

export function formatPercent(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const rounded = Math.round(value * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `${text}%`;
}

/** 用量文案與官網句子一致：0–100 的百分比四捨五入成整數，例如 14.67 → 15%。 */
export function formatWholePercent(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${Math.round(value)}%`;
}

/**
 * Grok Bot 百分比，對齊 cursor.com「Weekly usage 1% used」。
 *
 * 實機 `GetSandUsageStatus`（2026-12-08）回傳 `usagePercent = 0.260484`
 * （落在 0.01–0.99，且尚未到 0.5）。官網同時顯示 1%。
 * `Math.round(0.260484)` 會得到 0，所以不是用量升到 0.5 之後的四捨五入，
 * 而是大於 0 的用量向上進位。因此這裡一律 `Math.ceil`：
 * 0 → 0%，0.073604 / 0.260484 → 1%，1.2 → 2%，13.4 → 14%。
 */
export function formatGrokPercent(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (value <= 0) return "0%";
  return `${Math.ceil(value)}%`;
}

/**
 * 快取命中率。實機 `inputTokens` 是未命中的輸入，不是含 cache read 的總輸入。
 * 公式：cacheRead / (input + cacheRead + cacheWrite)。用量統計與呼叫明細共用。
 * 分母為 0 時無法估算。
 */
export function estimateCacheHitPercent(
  inputTokens: number,
  cacheReadTokens: number,
  cacheWriteTokens = 0,
): number | null {
  if (!Number.isFinite(inputTokens) || !Number.isFinite(cacheReadTokens) || !Number.isFinite(cacheWriteTokens)) return null;
  const denominator = inputTokens + cacheReadTokens + cacheWriteTokens;
  if (denominator <= 0) return null;
  return (cacheReadTokens / denominator) * 100;
}

/** 與 `estimateCacheHitPercent` 相同公式，四捨五入到小數一位。 */
export function callCacheHitRate(inputTokens: number, cacheReadTokens: number, cacheWriteTokens: number): number | null {
  const ratio = estimateCacheHitPercent(inputTokens, cacheReadTokens, cacheWriteTokens);
  if (ratio == null) return null;
  return Math.round(ratio * 10) / 10;
}

export type PeriodSpendSource = "totalSpend" | "includedSpend" | "modelUsage" | "none";

/**
 * 當期花費優先採用官方 totalSpend（內含 + 獎勵）。
 * 沒有總額但有獎勵時，把 includedSpend 與 bonusSpend 相加。
 * 再沒有才退回 includedSpend，最後才用模型 totalCost。
 */
export function selectPeriodSpend(snapshot: UsageSnapshot): {
  readonly cents: number | null;
  readonly source: PeriodSpendSource;
} {
  const overall = snapshot.pools.overall;
  const explicit = overall.totalSpend;
  if (explicit && Number.isFinite(explicit.cents)) return { cents: explicit.cents, source: "totalSpend" };
  const included = overall.includedSpend;
  const bonus = overall.bonusSpend;
  if (included && bonus && Number.isFinite(included.cents) && Number.isFinite(bonus.cents) && bonus.cents > 0) {
    return { cents: included.cents + bonus.cents, source: "totalSpend" };
  }
  if (included && Number.isFinite(included.cents)) return { cents: included.cents, source: "includedSpend" };
  const modelCost = snapshot.modelUsage?.totalCost;
  if (modelCost && Number.isFinite(modelCost.cents)) return { cents: modelCost.cents, source: "modelUsage" };
  return { cents: null, source: "none" };
}

export function formatTokens(count: number): string {
  if (!Number.isFinite(count)) return "0";
  const sign = count < 0 ? "-" : "";
  const absolute = Math.abs(count);
  if (absolute >= 1_000_000) return `${sign}${(Math.round(absolute / 100_000) / 10).toFixed(1)}M`;
  if (absolute >= 1_000) return `${sign}${(Math.round(absolute / 100) / 10).toFixed(1)}K`;
  return `${sign}${Math.round(absolute)}`;
}

/**
 * `[startIso, endIso]` 在 `now` 的已過百分比，夾在 0..100。
 * 缺時間、無法解析，或結束時間不大於開始時間時回傳 null。
 */
export function computeCyclePacingPercent(now: Date, startIso: string | null, endIso: string | null): number | null {
  if (!startIso || !endIso) return null;
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  const at = now.getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(at) || end <= start) return null;
  const elapsed = ((at - start) / (end - start)) * 100;
  if (!Number.isFinite(elapsed)) return null;
  return Math.min(100, Math.max(0, elapsed));
}

/** 位元組。未滿 1 KB 為整數 B；KB／MB 一位小數；GB 以上兩位小數。 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) return "0 B";
  const sign = bytes < 0 ? "-" : "";
  const absolute = Math.abs(bytes);
  if (absolute < 1024) return `${sign}${Math.round(absolute)} B`;
  const units = ["KB", "MB", "GB", "TB"] as const;
  let value = absolute / 1024;
  let index = 0;
  while (index < units.length - 1) {
    const digits = index >= 2 ? 2 : 1;
    if (Number(value.toFixed(digits)) < 1024) break;
    value /= 1024;
    index += 1;
  }
  const digits = index >= 2 ? 2 : 1;
  return `${sign}${value.toFixed(digits)} ${units[index]}`;
}

export function formatStatusCapsule(snapshot: UsageSnapshot): string {
  const parts = [
    `C:${formatWholePercent(snapshot.pools.cursorModels.percentUsed)}`,
    `O:${formatWholePercent(snapshot.pools.otherModels.percentUsed)}`,
  ];
  if (snapshot.grokWeekly) parts.push(`G:${formatGrokPercent(snapshot.grokWeekly.percentUsed)}`);
  return parts.join(" · ");
}

export function formatPlanBadge(
  snapshot: UsageSnapshot,
  language: ResolvedLanguage,
  display: MoneyFormatOptions = {},
): string {
  const name = snapshot.plan.name;
  const price = formatMoney(snapshot.plan.price, display.currency ?? "USD", display.rate ?? 1);
  const interval = formatInterval(snapshot.plan.interval, language);
  const pricePart = price && interval ? `${price}/${interval}` : price;
  if (!name && !pricePart) return FORMAT_COPY[language].unknownPlan;
  return [name, pricePart].filter((part): part is string => Boolean(part)).join(" · ");
}

/**
 * Grok Bot 配額列重設文案，對齊官網短日期加剩餘時間。
 * 中文：`12月15日 重設 (7 天)`；英文：`Resets Dec 15 (7 days left)`。
 * 剩餘以本地日曆天計算；同一天內改顯示小時。不足 1 小時或已到期則標成即將重設。
 */
export function formatGrokReset(now: Date, resetAt: IsoDateTime | null, language: ResolvedLanguage): string {
  const copy = FORMAT_COPY[language];
  const date = formatShortDate(resetAt, language);
  if (!resetAt || !date) return copy.resetUnknown;
  const target = new Date(resetAt);
  if (Number.isNaN(target.getTime())) return copy.resetUnknown;
  const remainingMs = target.getTime() - now.getTime();
  if (remainingMs <= 0) return copy.formatGrokSoon(date);
  const days = calendarDayDiff(now, target);
  if (days >= 1) return copy.formatGrokAmount(date, days, "day");
  const hours = Math.floor(remainingMs / 3_600_000);
  if (hours >= 1) return copy.formatGrokAmount(date, hours, "hour");
  return copy.formatGrokSoon(date);
}

/** 「X天 X小時後重設」；未知或已到期時回傳短語，不回傳負數。 */
export function formatResetCountdown(now: Date, resetAt: IsoDateTime | null, language: ResolvedLanguage): string {
  const copy = FORMAT_COPY[language];
  if (!resetAt) return copy.resetUnknown;
  const target = new Date(resetAt);
  if (Number.isNaN(target.getTime())) return copy.resetUnknown;
  const remainingMs = target.getTime() - now.getTime();
  if (remainingMs <= 0) return copy.resetsSoon;
  const totalHours = Math.floor(remainingMs / 3_600_000);
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return copy.formatResetIn(days, hours);
}

export function formatCountdown(now: Date, resetAt: IsoDateTime | null, language: ResolvedLanguage): string {
  const copy = FORMAT_COPY[language];
  if (!resetAt) return copy.countdownUnknown;
  const target = new Date(resetAt);
  if (Number.isNaN(target.getTime())) return copy.countdownUnknown;
  const remainingMs = target.getTime() - now.getTime();
  if (remainingMs <= 0) return copy.zeroHoursMinutes;
  const days = calendarDayDiff(now, target);
  if (remainingMs < FORTY_EIGHT_HOURS_MS || days <= 0) {
    const totalMinutes = Math.floor(remainingMs / 60_000);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return copy.formatHoursMinutes(hours, minutes);
  }
  return copy.formatDays(days);
}

export function formatShortDate(iso: IsoDateTime | null, language: ResolvedLanguage): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  if (language === "zh-TW" || language === "zh-CN" || language === "ja") {
    const { month, day } = localYmd(date);
    return `${month}月${day}日`;
  }
  if (language === "en") {
    const { day } = localYmd(date);
    const monthName = new Intl.DateTimeFormat("en-US", { month: "short" }).format(date);
    return `${monthName} ${day}`;
  }
  return new Intl.DateTimeFormat(INTL_LOCALES[language], {
    month: "short",
    day: "numeric",
  }).format(date);
}

export function formatTimestamp(iso: IsoDateTime, language: ResolvedLanguage): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(INTL_LOCALES[language], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function calendarDayDiff(from: Date, to: Date): number {
  const start = localYmd(from);
  const end = localYmd(to);
  const startUtc = Date.UTC(start.year, start.month - 1, start.day);
  const endUtc = Date.UTC(end.year, end.month - 1, end.day);
  return Math.round((endUtc - startUtc) / 86_400_000);
}

function formatInterval(interval: PlanInterval, language: ResolvedLanguage): string | null {
  if (interval === "month") return FORMAT_COPY[language].monthUnit;
  if (interval === "week") return FORMAT_COPY[language].weekUnit;
  return null;
}

function localYmd(date: Date): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value);
  return { year: pick("year"), month: pick("month"), day: pick("day") };
}
