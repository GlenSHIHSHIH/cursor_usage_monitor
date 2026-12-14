import * as vscode from "vscode";
import { resolveEffectiveRate } from "../../core/exchange-rate";
import { formatStatusCapsule, resolveLanguage, type ResolvedLanguage } from "../../core/format";
import { CommandId, type IStatusBarView } from "../../core/contracts";
import type { DisplayCurrency, DisplayLanguage, ExchangeRateState, ExtensionConfig, ThresholdLevel, UsageSnapshot } from "../../core/types";
import { formatTooltipMarkdown } from "./tooltip";

interface StatusBarProblemCopy {
  readonly signedOutText: string;
  readonly unavailableText: string;
  readonly signedOutTooltip: string;
  readonly unavailableTooltip: string;
}

const PROBLEM_COPY: Readonly<Record<ResolvedLanguage, StatusBarProblemCopy>> = {
  "zh-TW": {
    signedOutText: "$(graph) 需要登入",
    unavailableText: "$(graph) 無法更新",
    signedOutTooltip: "尚未取得 Cursor 認證。",
    unavailableTooltip: "目前沒有可顯示的用量。",
  },
  "zh-CN": {
    signedOutText: "$(graph) 需要登录",
    unavailableText: "$(graph) 无法更新",
    signedOutTooltip: "尚未获取 Cursor 认证。",
    unavailableTooltip: "当前没有可显示的用量。",
  },
  en: {
    signedOutText: "$(graph) Sign in required",
    unavailableText: "$(graph) Unable to update",
    signedOutTooltip: "Cursor credentials are not available.",
    unavailableTooltip: "No usage data is available.",
  },
  ja: {
    signedOutText: "$(graph) ログインが必要",
    unavailableText: "$(graph) 更新できません",
    signedOutTooltip: "Cursor の認証情報が取得できません。",
    unavailableTooltip: "表示できる使用状況データがありません。",
  },
  ko: {
    signedOutText: "$(graph) 로그인 필요",
    unavailableText: "$(graph) 업데이트 불가",
    signedOutTooltip: "Cursor 인증 정보를 사용할 수 없습니다.",
    unavailableTooltip: "표시할 사용량 데이터가 없습니다.",
  },
  es: {
    signedOutText: "$(graph) Inicia sesión",
    unavailableText: "$(graph) No disponible",
    signedOutTooltip: "Las credenciales de Cursor no están disponibles.",
    unavailableTooltip: "No hay datos de uso disponibles.",
  },
  fr: {
    signedOutText: "$(graph) Connexion requise",
    unavailableText: "$(graph) Mise à jour impossible",
    signedOutTooltip: "Les identifiants Cursor ne sont pas disponibles.",
    unavailableTooltip: "Aucune donnée d'utilisation disponible.",
  },
  de: {
    signedOutText: "$(graph) Anmeldung nötig",
    unavailableText: "$(graph) Nicht verfügbar",
    signedOutTooltip: "Cursor-Anmeldedaten sind nicht verfügbar.",
    unavailableTooltip: "Keine Nutzungsdaten verfügbar.",
  },
  "pt-BR": {
    signedOutText: "$(graph) Login necessário",
    unavailableText: "$(graph) Indisponível",
    signedOutTooltip: "As credenciais do Cursor não estão disponíveis.",
    unavailableTooltip: "Nenhum dado de uso disponível.",
  },
  ru: {
    signedOutText: "$(graph) Требуется вход",
    unavailableText: "$(graph) Ошибка обновления",
    signedOutTooltip: "Учётные данные Cursor недоступны.",
    unavailableTooltip: "Данные об использовании недоступны.",
  },
};

export const STATUS_BAR_PRIORITY = 1000;

export class StatusBarView implements IStatusBarView {
  private readonly item: vscode.StatusBarItem;
  private language: ResolvedLanguage = "en";
  private currency: DisplayCurrency = "USD";
  private rate = 1;
  private visible = true;

  constructor(private readonly now: () => Date = () => new Date()) {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, STATUS_BAR_PRIORITY);
    this.item.command = CommandId.openDashboard;
    this.item.show();
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    if (visible) {
      this.item.show();
    } else {
      this.item.hide();
    }
  }

  setLocale(language: DisplayLanguage, hostLocale: string): void {
    this.language = resolveLanguage(language, hostLocale);
  }

  applyPresentation(config: ExtensionConfig, rates: ExchangeRateState, hostLocale: string): void {
    this.setLocale(config.language, hostLocale);
    const resolved = resolveEffectiveRate(config.currency, rates);
    this.currency = config.currency;
    this.rate = resolved.rate;
  }

  render(snapshot: UsageSnapshot | null, level: ThresholdLevel): void {
    if (!snapshot) {
      this.renderProblem("unavailable");
      return;
    }
    this.item.text = `$(graph) ${formatStatusCapsule(snapshot)}`;
    const md = new vscode.MarkdownString(formatTooltipMarkdown(snapshot, this.language, this.now(), {
      currency: this.currency,
      rate: this.rate,
    }).markdown);
    md.isTrusted = true;
    md.supportHtml = true;
    this.item.tooltip = md;
    this.applyLevel(level);
    if (this.visible) {
      this.item.show();
    }
  }

  renderProblem(kind: "signed-out" | "unavailable"): void {
    const copy = PROBLEM_COPY[this.language];
    this.item.text = kind === "signed-out" ? copy.signedOutText : copy.unavailableText;
    this.item.tooltip = kind === "signed-out" ? copy.signedOutTooltip : copy.unavailableTooltip;
    this.applyLevel("normal");
    if (this.visible) {
      this.item.show();
    }
  }

  dispose(): void {
    this.item.dispose();
  }

  private applyLevel(level: ThresholdLevel): void {
    if (level === "warning") {
      this.item.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
      this.item.color = new vscode.ThemeColor("statusBarItem.warningForeground");
      return;
    }
    if (level === "danger") {
      this.item.backgroundColor = new vscode.ThemeColor("statusBarItem.errorBackground");
      this.item.color = new vscode.ThemeColor("statusBarItem.errorForeground");
      return;
    }
    this.item.backgroundColor = undefined;
    this.item.color = undefined;
  }
}
