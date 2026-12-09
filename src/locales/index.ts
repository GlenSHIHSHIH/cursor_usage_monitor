import type { ResolvedLanguage } from "../core/format";
import { UsageSourceId, type UsageSourceId as SourceId } from "../core/types";
import { de } from "./de";
import { en, type Copy } from "./en";
import { es } from "./es";
import { fr } from "./fr";
import { ja } from "./ja";
import { ko } from "./ko";
import { ptBR } from "./pt-BR";
import { ru } from "./ru";
import { zhCN } from "./zh-CN";
import { zhTW } from "./zh-TW";

export type { Copy };

const copy: Readonly<Record<ResolvedLanguage, Copy>> = {
  "zh-TW": zhTW,
  "zh-CN": zhCN,
  en,
  ja,
  ko,
  es,
  fr,
  de,
  "pt-BR": ptBR,
  ru,
};

export const LANGUAGE_OPTIONS: readonly { readonly value: ResolvedLanguage; readonly label: string }[] = [
  { value: "zh-TW", label: "繁體中文" },
  { value: "zh-CN", label: "简体中文" },
  { value: "en", label: "English" },
  { value: "ja", label: "日本語" },
  { value: "ko", label: "한국어" },
  { value: "es", label: "Español" },
  { value: "fr", label: "Français" },
  { value: "de", label: "Deutsch" },
  { value: "pt-BR", label: "Português (BR)" },
  { value: "ru", label: "Русский" },
];

export function messages(language: ResolvedLanguage): Copy {
  return copy[language];
}

const sourceNames: Record<SourceId, string> = {
  [UsageSourceId.connectCurrentPeriodUsage]: "GetCurrentPeriodUsage",
  [UsageSourceId.connectPlanInfo]: "GetPlanInfo",
  [UsageSourceId.connectSandUsageStatus]: "GetSandUsageStatus",
  [UsageSourceId.connectAggregatedUsageEvents]: "GetAggregatedUsageEvents",
  [UsageSourceId.connectFilteredUsageEvents]: "GetFilteredUsageEvents",
  [UsageSourceId.restUsageSummary]: "usage-summary",
  [UsageSourceId.connectCreditGrants]: "GetClientVisibleCreditGrants",
  [UsageSourceId.restLegacyUsage]: "usage",
  [UsageSourceId.restStripe]: "stripe",
};

export function sourceLabel(id: SourceId): string {
  return sourceNames[id];
}
