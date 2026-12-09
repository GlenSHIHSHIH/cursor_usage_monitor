import {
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
import type { DisplayCurrency, Money, UsageSnapshot } from "../../core/types";

interface TooltipCopy {
  readonly stale: string;
  readonly spend: string;
  readonly billingCycle: string;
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
    billingCycle: "計費週期",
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
    billingCycle: "计费周期",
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
    billingCycle: "Billing cycle",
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
    billingCycle: "請求サイクル",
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
    billingCycle: "결제 주기",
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
    billingCycle: "Ciclo de facturación",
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
    billingCycle: "Cycle de facturation",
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
    billingCycle: "Abrechnungszeitraum",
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
    billingCycle: "Ciclo de cobrança",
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
    billingCycle: "Расчётный период",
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
  lines.push(
    [
      `C ${formatWholePercent(snapshot.pools.cursorModels.percentUsed)}`,
      `O ${formatWholePercent(snapshot.pools.otherModels.percentUsed)}`,
      snapshot.grokWeekly ? `G ${formatGrokPercent(snapshot.grokWeekly.percentUsed)}` : null,
    ]
      .filter((part): part is string => Boolean(part))
      .join(" · "),
  );
  const period = selectPeriodSpend(snapshot);
  const spend = money(period.cents == null ? null : { cents: period.cents, currency: "USD" });
  const limit = money(snapshot.pools.overall.limit);
  if (spend || limit) {
    lines.push(`${copy.spend} ${spend ?? "—"} / ${limit ?? "—"}`);
  }
  appendOnDemand(lines, snapshot, copy, currency, rate);
  appendCredits(lines, snapshot, copy, currency, rate);
  lines.push(`${copy.billingCycle} ${formatCountdown(now, snapshot.cycle.resetAt, language)}`);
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

function appendOnDemand(
  lines: string[],
  snapshot: UsageSnapshot,
  copy: TooltipCopy,
  currency: DisplayCurrency,
  rate: number,
): void {
  const parts = [
    moneyPair(copy.individual, snapshot.onDemand.individualUsed, snapshot.onDemand.individualLimit, currency, rate),
    moneyPair(copy.pooled, snapshot.onDemand.pooledUsed, snapshot.onDemand.pooledLimit, currency, rate),
  ].filter((part): part is string => Boolean(part));
  if (parts.length === 0) return;
  lines.push(`${copy.onDemand} ${parts.join(" · ")}`);
}

function appendCredits(
  lines: string[],
  snapshot: UsageSnapshot,
  copy: TooltipCopy,
  currency: DisplayCurrency,
  rate: number,
): void {
  const grants = snapshot.creditGrants;
  if (!grants || grants.length === 0) return;
  const visible = grants.slice(0, 3).map((grant) => {
    const amount = formatMoney(grant.remaining, currency, rate) ?? "—";
    return `${grant.label} ${amount}`;
  });
  const extra = grants.length > 3 ? ` +${grants.length - 3}` : "";
  lines.push(`${copy.credit} ${visible.join(" · ")}${extra}`);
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
