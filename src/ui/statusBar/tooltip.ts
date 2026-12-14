import { Buffer } from "node:buffer";
import {
  computeCyclePacingPercent,
  formatCountdown,
  formatGrokPercent,
  formatMoney,
  formatWholePercent,
  formatPlanBadge,
  formatTimestamp,
  formatTokens,
  selectPeriodSpend,
  type MoneyFormatOptions,
  type ResolvedLanguage,
} from "../../core/format";
import { thresholdLevel } from "../../core/thresholds";
import type { DisplayCurrency, Money, ThresholdLevel, UsageSnapshot } from "../../core/types";

interface TooltipCopy {
  readonly stale: string;
  readonly spend: string;
  readonly grokReset: string;
  readonly modelTokens: string;
  readonly synced: string;
  readonly individual: string;
  readonly pooled: string;
  readonly onDemand: string;
  readonly credit: string;
}

const TOOLTIP_COPY: Readonly<Record<ResolvedLanguage, TooltipCopy>> = {
  "zh-TW": {
    stale: "資料可能過期",
    spend: "花費",
    grokReset: "Grok 重置",
    modelTokens: "模型 Token",
    synced: "同步",
    individual: "個人",
    pooled: "Pooled",
    onDemand: "On-Demand",
    credit: "Credit",
  },
  "zh-CN": {
    stale: "数据可能过期",
    spend: "花费",
    grokReset: "Grok 重置",
    modelTokens: "模型 Token",
    synced: "同步",
    individual: "个人",
    pooled: "共享",
    onDemand: "On-Demand",
    credit: "Credit",
  },
  en: {
    stale: "Data may be stale",
    spend: "Spend",
    grokReset: "Grok reset",
    modelTokens: "Model tokens",
    synced: "Synced",
    individual: "Individual",
    pooled: "Pooled",
    onDemand: "On-Demand",
    credit: "Credit",
  },
  ja: {
    stale: "データが古い可能性があります",
    spend: "利用額",
    grokReset: "Grok リセット",
    modelTokens: "モデル Token",
    synced: "同期",
    individual: "個人",
    pooled: "共有",
    onDemand: "On-Demand",
    credit: "Credit",
  },
  ko: {
    stale: "데이터가 오래되었을 수 있음",
    spend: "사용 금액",
    grokReset: "Grok 재설정",
    modelTokens: "모델 Token",
    synced: "동기화",
    individual: "개인",
    pooled: "공유",
    onDemand: "On-Demand",
    credit: "Credit",
  },
  es: {
    stale: "Los datos pueden estar desactualizados",
    spend: "Gasto",
    grokReset: "Reinicio de Grok",
    modelTokens: "Tokens de modelo",
    synced: "Sincronizado",
    individual: "Individual",
    pooled: "Compartido",
    onDemand: "On-Demand",
    credit: "Crédito",
  },
  fr: {
    stale: "Les données sont peut-être obsolètes",
    spend: "Dépenses",
    grokReset: "Réinit. Grok",
    modelTokens: "Tokens par modèle",
    synced: "Synchronisé",
    individual: "Individuel",
    pooled: "Partagé",
    onDemand: "On-Demand",
    credit: "Crédit",
  },
  de: {
    stale: "Daten sind möglicherweise veraltet",
    spend: "Ausgaben",
    grokReset: "Grok-Reset",
    modelTokens: "Modell-Token",
    synced: "Synchronisiert",
    individual: "Einzeln",
    pooled: "Gemeinsam",
    onDemand: "On-Demand",
    credit: "Guthaben",
  },
  "pt-BR": {
    stale: "Os dados podem estar desatualizados",
    spend: "Gasto",
    grokReset: "Redefinição do Grok",
    modelTokens: "Tokens por modelo",
    synced: "Sincronizado",
    individual: "Individual",
    pooled: "Compartilhado",
    onDemand: "On-Demand",
    credit: "Crédito",
  },
  ru: {
    stale: "Данные могут быть устаревшими",
    spend: "Расход",
    grokReset: "Сброс Grok",
    modelTokens: "Токены моделей",
    synced: "Синхр.",
    individual: "Личный",
    pooled: "Общий",
    onDemand: "On-Demand",
    credit: "Кредит",
  },
};

export function formatTooltip(
  snapshot: UsageSnapshot,
  language: ResolvedLanguage,
  now: Date,
  display: MoneyFormatOptions = {},
): string {
  const copy = TOOLTIP_COPY[language];
  const currency = display.currency ?? "USD";
  const rate = display.rate ?? 1;
  const money = (value: Money | null) => formatMoney(value, currency, rate);
  const lines: string[] = [];
  if (snapshot.stale) lines.push(copy.stale);
  lines.push(formatPlanBadge(snapshot, language, { currency, rate }));
  lines.push(`Cursor Models ${formatWholePercent(snapshot.pools.cursorModels.percentUsed)}`);
  lines.push(`Other Models ${formatWholePercent(snapshot.pools.otherModels.percentUsed)}`);
  if (snapshot.grokWeekly) {
    lines.push(`Grok Bot ${formatGrokPercent(snapshot.grokWeekly.percentUsed)}`);
  }
  const period = selectPeriodSpend(snapshot);
  const spend = money(period.cents == null ? null : { cents: period.cents, currency: "USD" });
  const limit = money(snapshot.pools.overall.limit);
  if (spend || limit) {
    lines.push(`${copy.spend} ${spend ?? "—"} / ${limit ?? "—"}`);
  }
  appendOnDemand(lines, snapshot, copy, currency, rate);
  appendCredits(lines, snapshot, copy, currency, rate);
  if (snapshot.grokWeekly) {
    lines.push(`${copy.grokReset} ${formatCountdown(now, snapshot.grokWeekly.resetsAt, language)}`);
  }
  if (snapshot.modelUsage && snapshot.modelUsage.models.length > 0) {
    lines.push(copy.modelTokens);
    for (const model of snapshot.modelUsage.models.slice(0, 3)) {
      lines.push(`${model.model} · ${formatTokens(model.totalTokens)} · ${money(model.cost) ?? "—"}`);
    }
  }
  lines.push(`${copy.synced} ${formatTimestamp(snapshot.fetchedAt, language)}`);
  return lines.join("\n");
}

export interface TooltipPoolChartItem {
  readonly label: string;
  readonly percent: number | null;
  readonly level: ThresholdLevel;
  readonly pacingPercent: number | null;
  readonly resetText: string | null;
}

export interface TooltipModelBarItem {
  readonly name: string;
  readonly tokensText: string;
  readonly costText: string | null;
  readonly share: number;
  readonly family: "grok" | "gemini" | "claude" | "gpt" | "other";
}

export interface TooltipChartData {
  readonly staleText: string | null;
  readonly planBadge: string;
  readonly syncedText: string;
  readonly pools: readonly TooltipPoolChartItem[];
  readonly spendLabel: string;
  readonly spendValue: string | null;
  readonly spendSubtext: string | null;
  readonly extraTags: readonly string[];
  readonly modelsTitle: string;
  readonly models: readonly TooltipModelBarItem[];
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const SVG_WIDTH = 336;
const SVG_PAD = 14;
const SVG_INNER = SVG_WIDTH - SVG_PAD * 2;
const SVG_STYLE = "font-family: -apple-system, BlinkMacSystemFont, &quot;Segoe UI&quot;, &quot;PingFang TC&quot;, &quot;Noto Sans CJK TC&quot;, sans-serif; font-variant-numeric: tabular-nums;";

const LEVEL_COLOR: Readonly<Record<ThresholdLevel, string>> = {
  normal: "#4ade80",
  warning: "#fb923c",
  danger: "#f87171",
};

const FAMILY_COLOR: Readonly<Record<TooltipModelBarItem["family"], string>> = {
  grok: "#38bdf8",
  gemini: "#a78bfa",
  claude: "#fb923c",
  gpt: "#34d399",
  other: "#60a5fa",
};

export function buildTooltipChartData(
  snapshot: UsageSnapshot,
  language: ResolvedLanguage,
  now: Date,
  display: MoneyFormatOptions = {},
): TooltipChartData {
  const copy = TOOLTIP_COPY[language];
  const currency = display.currency ?? "USD";
  const rate = display.rate ?? 1;
  const money = (value: Money | null) => formatMoney(value, currency, rate);
  const cycleEnd = snapshot.cycle.periodEnd ?? snapshot.cycle.resetAt;
  const cyclePace = computeCyclePacingPercent(now, snapshot.cycle.periodStart, cycleEnd);
  const cycleReset = availableCountdown(now, snapshot.cycle.resetAt, language);
  const pools: TooltipPoolChartItem[] = [
    poolItem("Cursor Models", snapshot.pools.cursorModels.percentUsed, cyclePace, cycleReset),
    poolItem("Other Models", snapshot.pools.otherModels.percentUsed, cyclePace, cycleReset),
  ];
  if (snapshot.grokWeekly) {
    const resetsAt = snapshot.grokWeekly.resetsAt;
    const grokReset = availableCountdown(now, resetsAt, language);
    pools.push(poolItem(
      "Grok Bot",
      snapshot.grokWeekly.percentUsed,
      grokPacingPercent(now, resetsAt),
      grokReset ? `${copy.grokReset} ${grokReset}` : null,
    ));
  }
  const period = selectPeriodSpend(snapshot);
  const includedText = money(snapshot.pools.overall.includedSpend);
  const bonus = snapshot.pools.overall.bonusSpend;
  const bonusText = money(bonus);
  const limitText = money(snapshot.pools.overall.limit);
  let spendSubtext: string | null = null;
  if (includedText && bonusText && bonus && Number.isFinite(bonus.cents) && bonus.cents > 0) {
    spendSubtext = `${includedText} + ${bonusText}`;
  } else if (limitText) {
    spendSubtext = `/ ${limitText}`;
  }
  const tags = [
    onDemandLine(snapshot, copy, currency, rate),
    creditLine(snapshot, copy, currency, rate),
  ].filter((tag): tag is string => Boolean(tag));
  return {
    staleText: snapshot.stale ? copy.stale : null,
    planBadge: formatPlanBadge(snapshot, language, { currency, rate }),
    syncedText: `${copy.synced} ${formatTimestamp(snapshot.fetchedAt, language)}`,
    pools,
    spendLabel: copy.spend,
    spendValue: money(period.cents == null ? null : { cents: period.cents, currency: "USD" }),
    spendSubtext,
    extraTags: tags,
    modelsTitle: copy.modelTokens,
    models: chartModels(snapshot, money),
  };
}

export function formatTooltipSvg(data: TooltipChartData): string {
  const parts: string[] = [];
  const add = (chunk: string) => {
    if (chunk) parts.push(chunk);
  };
  let y = SVG_PAD;

  const badgeText = data.planBadge;
  const badgeWidth = Math.min(SVG_INNER * 0.62, Math.max(48, estimateTextWidth(badgeText, 11) + 18));
  add(svgRect(SVG_PAD, y, badgeWidth, 22, 11, "#23262f"));
  add(svgText(fitText(badgeText, badgeWidth - 18, 11), SVG_PAD + 9, y + 11, 11, "#e5e7eb", 600));
  add(svgText(
    fitText(data.syncedText, SVG_INNER - badgeWidth - 12, 11),
    SVG_WIDTH - SVG_PAD,
    y + 11,
    11,
    "#8b92a5",
    500,
    "end",
  ));
  y += 22;

  if (data.staleText) {
    y += 8;
    add(svgRect(SVG_PAD, y, SVG_INNER, 20, 6, "#3f2a12"));
    add(svgText(fitText(data.staleText, SVG_INNER - 16, 11), SVG_PAD + 8, y + 10, 11, "#fbbf24", 600));
    y += 20;
  }
  y += 12;

  data.pools.forEach((pool, index) => {
    const percentText = pool.label === "Grok Bot" ? formatGrokPercent(pool.percent) : formatWholePercent(pool.percent);
    const percentColor = pool.percent == null ? "#8b92a5" : LEVEL_COLOR[pool.level];
    const percentWidth = estimateTextWidth(percentText, 12) + 4;
    const resetWidth = pool.resetText ? estimateTextWidth(pool.resetText, 11) + 2 : 0;
    const rightReserve = percentWidth + (resetWidth > 0 ? resetWidth + 8 : 0) + 10;
    add(svgText(fitText(pool.label, SVG_INNER - rightReserve, 12), SVG_PAD, y + 7.5, 12, "#f1f5f9", 700));
    add(svgText(percentText, SVG_WIDTH - SVG_PAD, y + 7.5, 12, percentColor, 700, "end"));
    if (pool.resetText) {
      add(svgText(pool.resetText, SVG_WIDTH - SVG_PAD - percentWidth - 8, y + 7.5, 11, "#8b92a5", 500, "end"));
    }
    y += 19;
    add(svgRect(SVG_PAD, y, SVG_INNER, 6, 3, "#272a33", "track"));
    const fillWidth = quotaFillWidth(pool.percent);
    if (fillWidth > 0) {
      add(svgRect(SVG_PAD, y, fillWidth, 6, 3, LEVEL_COLOR[pool.level], "fill"));
    }
    add(pacingMarker(pool.pacingPercent, y));
    y += 6;
    y += index === data.pools.length - 1 ? 10 : 12;
  });

  const valueText = data.spendValue ?? "—";
  const subText = data.spendSubtext;
  const tagText = data.extraTags.join(" · ");
  const contentX = SVG_PAD + 10;
  const contentWidth = SVG_INNER - 20;
  const valueWidth = estimateTextWidth(valueText, 16);
  const subWidth = subText ? estimateTextWidth(subText, 12) : 0;
  const subInline = Boolean(subText) && valueWidth + 8 + subWidth <= contentWidth;
  let spendHeight = 8 + 13 + 2 + 20 + 8;
  if (subText && !subInline) spendHeight += 16;
  if (tagText) spendHeight += 20;
  const spendTop = y;
  add(svgRect(SVG_PAD, spendTop, SVG_INNER, spendHeight, 8, "#1f2128", undefined, "#2a2d36"));
  let spendY = spendTop + 8;
  add(svgText(data.spendLabel, contentX, spendY + 6.5, 11, "#94a3b8", 600));
  spendY += 15;
  add(svgText(valueText, contentX, spendY + 10, 16, "#f8fafc", 700));
  if (subText && subInline) {
    add(svgText(subText, contentX + valueWidth + 8, spendY + 10, 12, "#94a3b8", 500));
  }
  spendY += 20;
  if (subText && !subInline) {
    spendY += 2;
    add(svgText(fitText(subText, contentWidth, 12), contentX, spendY + 7, 12, "#94a3b8", 500));
    spendY += 14;
  }
  if (tagText) {
    spendY += 6;
    add(svgText(fitText(tagText, contentWidth, 11), contentX, spendY + 7, 11, "#cbd5e1", 500));
  }
  y += spendHeight;

  if (data.models.length > 0) {
    y += 12;
    add(svgText(data.modelsTitle, SVG_PAD, y + 7, 11, "#94a3b8", 600));
    y += 20;
    data.models.forEach((model, index) => {
      const meta = model.costText ? `${model.tokensText} · ${model.costText}` : model.tokensText;
      const metaWidth = estimateTextWidth(meta, 11);
      const name = truncateName(model.name, 24, SVG_INNER - metaWidth - 12, 12);
      add(svgText(name, SVG_PAD, y + 7, 12, "#f1f5f9", 600));
      add(svgText(meta, SVG_WIDTH - SVG_PAD, y + 7, 11, "#cbd5e1", 500, "end"));
      y += 17;
      add(svgRect(SVG_PAD, y, SVG_INNER, 5, 2.5, "#272a33", "track"));
      const barWidth = modelFillWidth(model.share);
      if (barWidth > 0) {
        add(svgRect(SVG_PAD, y, barWidth, 5, 2.5, FAMILY_COLOR[model.family], "model-bar"));
      }
      y += 5;
      if (index !== data.models.length - 1) y += 8;
    });
  }

  y += 12;
  const height = Math.ceil(y);
  const background = svgRect(0.5, 0.5, SVG_WIDTH - 1, Math.max(1, height - 1), 10, "#18191d", undefined, "#2d3039");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SVG_WIDTH}" height="${height}" viewBox="0 0 ${SVG_WIDTH} ${height}" role="img" aria-label="Cursor Usage" style="${SVG_STYLE}">${background}${parts.join("")}</svg>`;
}

export function formatTooltipMarkdown(
  snapshot: UsageSnapshot,
  language: ResolvedLanguage,
  now: Date,
  display: MoneyFormatOptions = {},
): { markdown: string; svg: string } {
  const svg = formatTooltipSvg(buildTooltipChartData(snapshot, language, now, display));
  const encoded = Buffer.from(svg, "utf8").toString("base64");
  const markdown = `![Cursor Usage](data:image/svg+xml;base64,${encoded})`;
  return { markdown, svg };
}

function appendOnDemand(
  lines: string[],
  snapshot: UsageSnapshot,
  copy: TooltipCopy,
  currency: DisplayCurrency,
  rate: number,
): void {
  const line = onDemandLine(snapshot, copy, currency, rate);
  if (line) lines.push(line);
}

function appendCredits(
  lines: string[],
  snapshot: UsageSnapshot,
  copy: TooltipCopy,
  currency: DisplayCurrency,
  rate: number,
): void {
  const line = creditLine(snapshot, copy, currency, rate);
  if (line) lines.push(line);
}

function onDemandLine(
  snapshot: UsageSnapshot,
  copy: TooltipCopy,
  currency: DisplayCurrency,
  rate: number,
): string | null {
  const parts = [
    moneyPair(copy.individual, snapshot.onDemand.individualUsed, snapshot.onDemand.individualLimit, currency, rate),
    moneyPair(copy.pooled, snapshot.onDemand.pooledUsed, snapshot.onDemand.pooledLimit, currency, rate),
  ].filter((part): part is string => Boolean(part));
  if (parts.length === 0) return null;
  return `${copy.onDemand} ${parts.join(" · ")}`;
}

function creditLine(
  snapshot: UsageSnapshot,
  copy: TooltipCopy,
  currency: DisplayCurrency,
  rate: number,
): string | null {
  const grants = snapshot.creditGrants;
  if (!grants || grants.length === 0) return null;
  const visible = grants.slice(0, 3).map((grant) => {
    const amount = formatMoney(grant.remaining, currency, rate) ?? "—";
    return `${grant.label} ${amount}`;
  });
  const extra = grants.length > 3 ? ` +${grants.length - 3}` : "";
  return `${copy.credit} ${visible.join(" · ")}${extra}`;
}

function moneyPair(
  label: string,
  used: Money | null,
  limit: Money | null,
  currency: DisplayCurrency,
  rate: number,
): string | null {
  if (!used && !limit) return null;
  return `${label} ${formatMoney(used, currency, rate) ?? "—"} / ${formatMoney(limit, currency, rate) ?? "—"}`;
}

function poolItem(
  label: string,
  percent: number | null,
  pacingPercent: number | null,
  resetText: string | null,
): TooltipPoolChartItem {
  const finite = percent != null && Number.isFinite(percent) ? percent : null;
  return {
    label,
    percent: finite,
    level: finite == null ? "normal" : thresholdLevel(finite),
    pacingPercent,
    resetText,
  };
}

function availableCountdown(now: Date, resetAt: string | null, language: ResolvedLanguage): string | null {
  if (!resetAt || !Number.isFinite(Date.parse(resetAt))) return null;
  return formatCountdown(now, resetAt, language);
}

function grokPacingPercent(now: Date, resetsAt: string | null): number | null {
  if (!resetsAt) return null;
  const end = Date.parse(resetsAt);
  const at = now.getTime();
  if (!Number.isFinite(end) || !Number.isFinite(at)) return null;
  const start = end - WEEK_MS;
  const elapsed = ((at - start) / WEEK_MS) * 100;
  if (!Number.isFinite(elapsed)) return null;
  return Math.min(100, Math.max(0, elapsed));
}

function chartModels(
  snapshot: UsageSnapshot,
  money: (value: Money | null) => string | null,
): TooltipModelBarItem[] {
  const top = snapshot.modelUsage?.models.slice(0, 3) ?? [];
  const maxTokens = top.reduce((max, model) => {
    const tokens = Number.isFinite(model.totalTokens) ? Math.max(0, model.totalTokens) : 0;
    return Math.max(max, tokens);
  }, 0);
  return top.map((model) => {
    const tokens = Number.isFinite(model.totalTokens) ? Math.max(0, model.totalTokens) : 0;
    const ratio = maxTokens > 0 ? tokens / maxTokens : 0;
    return {
      name: model.model,
      tokensText: formatTokens(tokens),
      costText: money(model.cost),
      share: Math.min(1, Math.max(0.06, ratio)),
      family: modelFamily(model.model),
    };
  });
}

function modelFamily(name: string): TooltipModelBarItem["family"] {
  const normalized = name.toLowerCase();
  if (normalized.includes("grok")) return "grok";
  if (normalized.includes("gemini")) return "gemini";
  if (
    normalized.includes("claude")
    || normalized.includes("sonnet")
    || normalized.includes("opus")
    || normalized.includes("haiku")
  ) {
    return "claude";
  }
  if (normalized.includes("gpt") || /(?:^|[^a-z])o[134](?:[^a-z]|$)/.test(normalized)) return "gpt";
  return "other";
}

function quotaFillWidth(percent: number | null): number {
  if (percent == null || !Number.isFinite(percent) || percent <= 0) return 0;
  if (percent >= 100) return SVG_INNER;
  return Math.min(SVG_INNER, Math.max(3, (percent / 100) * SVG_INNER));
}

function modelFillWidth(share: number): number {
  if (!Number.isFinite(share) || share <= 0) return 0;
  return Math.min(SVG_INNER, Math.max(4, Math.min(1, share) * SVG_INNER));
}

function pacingMarker(percent: number | null, barY: number): string {
  if (percent == null || !Number.isFinite(percent)) return "";
  const clamped = Math.min(100, Math.max(0, percent));
  const center = SVG_PAD + (clamped / 100) * SVG_INNER;
  const x = Math.min(SVG_WIDTH - 3, Math.max(1, center - 1));
  return `<rect x="${n(x)}" y="${n(barY - 2)}" width="2" height="10" rx="1" fill="#ffffff" data-role="pacing" shape-rendering="crispEdges"/>`;
}

function estimateTextWidth(value: string, fontSize: number): number {
  let width = 0;
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    width += code <= 0x00ff ? fontSize * 0.62 : fontSize * 1.02;
  }
  return Math.ceil(width);
}

function fitText(value: string, maxWidth: number, fontSize: number): string {
  if (estimateTextWidth(value, fontSize) <= maxWidth) return value;
  const chars = Array.from(value);
  let count = chars.length;
  while (count > 1) {
    count -= 1;
    const next = `${chars.slice(0, count).join("")}…`;
    if (estimateTextWidth(next, fontSize) <= maxWidth) return next;
  }
  return "…";
}

function truncateName(name: string, maxChars: number, maxWidth: number, fontSize: number): string {
  const chars = Array.from(name);
  const limited = chars.length > maxChars ? `${chars.slice(0, maxChars - 1).join("")}…` : name;
  return fitText(limited, maxWidth, fontSize);
}

function xmlEscape(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function n(value: number): string {
  if (!Number.isFinite(value)) return "0";
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function svgText(
  value: string,
  x: number,
  y: number,
  size: number,
  fill: string,
  weight: number,
  anchor: "start" | "end" = "start",
): string {
  if (!value) return "";
  return `<text x="${n(x)}" y="${n(y)}" fill="${fill}" font-size="${size}" font-weight="${weight}" text-anchor="${anchor}" dominant-baseline="central">${xmlEscape(value)}</text>`;
}

function svgRect(
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
  fill: string,
  role?: string,
  stroke?: string,
): string {
  if (width <= 0 || height <= 0) return "";
  const rx = Math.min(radius, width / 2, height / 2);
  const roleAttr = role ? ` data-role="${role}"` : "";
  const strokeAttr = stroke ? ` stroke="${stroke}" stroke-width="1"` : "";
  return `<rect x="${n(x)}" y="${n(y)}" width="${n(width)}" height="${n(height)}" rx="${n(rx)}" fill="${fill}"${roleAttr}${strokeAttr}/>`;
}
