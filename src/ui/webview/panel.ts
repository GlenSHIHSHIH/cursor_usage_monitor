import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import { isDisplayCurrency, isDisplayLanguage } from "../../core/config";
import type { IDashboardView } from "../../core/contracts";
import { resolveLanguage, type ResolvedLanguage } from "../../core/format";
import type { ErrorCode, ExchangeRateState, ExtensionConfig, UsageSnapshot } from "../../core/types";
import type { AuthDiagnosis } from "../../auth/types";
import {
  type ExtensionConfigUpdate,
  type ExtensionToWebviewMessage,
  type WebviewToExtensionMessage,
} from "./protocol";

export interface DashboardHandlers {
  refresh(): Promise<void>;
  openSettings(): void;
  syncIdeAuth(): Promise<void>;
  browserLogin(): Promise<void>;
  cancelBrowserLogin(): void;
  signOutBrowserAuth(): Promise<void>;
  updateConfig(patch: ExtensionConfigUpdate): Promise<void>;
  updateExchangeRates(): Promise<void>;
  ready(): void;
}

interface LatestViewState {
  config?: ExtensionConfig;
  exchangeRates?: ExchangeRateState;
  snapshot?: UsageSnapshot;
  diagnosis?: AuthDiagnosis;
  loading?: boolean;
  browserLoginActive?: boolean;
  error?: { code: ErrorCode; message: string };
}

export class DashboardView implements IDashboardView, vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;
  private panel: vscode.WebviewPanel | undefined;
  private viewMessage: vscode.Disposable | undefined;
  private viewLifecycle: vscode.Disposable | undefined;
  private panelMessage: vscode.Disposable | undefined;
  private panelLifecycle: vscode.Disposable | undefined;
  private readonly latest: LatestViewState = {};

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly handlers: DashboardHandlers,
  ) {}

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.viewMessage?.dispose();
    this.viewLifecycle?.dispose();
    this.viewMessage = undefined;
    this.viewLifecycle = undefined;
    this.view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };
    webviewView.webview.html = this.html(webviewView.webview);
    this.viewMessage = this.bind(webviewView.webview);
    this.viewLifecycle = webviewView.onDidDispose(() => {
      if (this.view !== webviewView) return;
      this.viewMessage?.dispose();
      this.viewMessage = undefined;
      this.viewLifecycle = undefined;
      this.view = undefined;
    });
  }

  /** 在作用中編輯器右側開啟或聚焦同一份儀表板。 */
  openInSidePanel(): void {
    if (this.panel) {
      this.panel.reveal(this.panel.viewColumn, false);
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      "cursorUsageMonitor.dashboardPanel",
      this.panelTitle(this.latest.config),
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false },
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [this.extensionUri],
      },
    );
    this.panel = panel;
    panel.iconPath = vscode.Uri.joinPath(this.extensionUri, "media", "icon.svg");
    panel.webview.html = this.html(panel.webview);
    this.panelMessage = this.bind(panel.webview);
    this.panelLifecycle = panel.onDidDispose(() => {
      this.panelMessage?.dispose();
      this.panelMessage = undefined;
      this.panelLifecycle = undefined;
      this.panel = undefined;
    });
  }

  reveal(): void {
    this.view?.show(true);
  }

  renderSnapshot(snapshot: UsageSnapshot): void {
    this.post({ type: "snapshot", snapshot });
  }

  renderConfig(config: ExtensionConfig): void {
    if (this.panel) this.panel.title = this.panelTitle(config);
    this.post({ type: "config", config });
  }

  renderExchangeRates(state: ExchangeRateState): void {
    this.post({ type: "exchangeRates", state });
  }

  renderDiagnosis(diagnosis: AuthDiagnosis): void {
    this.post({ type: "diagnosis", diagnosis });
  }

  renderLoading(active: boolean): void {
    this.post({ type: "loading", active });
  }

  renderBrowserLoginState(active: boolean): void {
    this.post({ type: "browserLoginState", active });
  }

  renderError(code: ErrorCode, message: string): void {
    this.post({ type: "error", code, message });
  }

  dispose(): void {
    this.viewMessage?.dispose();
    this.viewLifecycle?.dispose();
    this.panelMessage?.dispose();
    this.panelLifecycle?.dispose();
    this.viewMessage = undefined;
    this.viewLifecycle = undefined;
    this.panelMessage = undefined;
    this.panelLifecycle = undefined;
    const panel = this.panel;
    this.panel = undefined;
    this.view = undefined;
    panel?.dispose();
  }

  private bind(webview: vscode.Webview): vscode.Disposable {
    return webview.onDidReceiveMessage((message: unknown) => {
      if (!isInbound(message)) return;
      void this.dispatch(message, webview);
    });
  }

  private post(message: ExtensionToWebviewMessage): void {
    this.remember(message);
    this.broadcast(message);
  }

  private remember(message: ExtensionToWebviewMessage): void {
    switch (message.type) {
      case "snapshot":
        this.latest.snapshot = message.snapshot;
        delete this.latest.error;
        return;
      case "config":
        this.latest.config = message.config;
        return;
      case "exchangeRates":
        this.latest.exchangeRates = message.state;
        return;
      case "diagnosis":
        this.latest.diagnosis = message.diagnosis;
        return;
      case "loading":
        this.latest.loading = message.active;
        return;
      case "browserLoginState":
        this.latest.browserLoginActive = message.active;
        return;
      case "error":
        this.latest.error = { code: message.code, message: message.message };
        return;
      default:
        return;
    }
  }

  private broadcast(message: ExtensionToWebviewMessage): void {
    if (this.view) void this.view.webview.postMessage(message);
    if (this.panel) void this.panel.webview.postMessage(message);
  }

  private hydrate(webview: vscode.Webview): void {
    if (this.latest.config) void webview.postMessage({ type: "config", config: this.latest.config });
    if (this.latest.exchangeRates) void webview.postMessage({ type: "exchangeRates", state: this.latest.exchangeRates });
    if (this.latest.snapshot) void webview.postMessage({ type: "snapshot", snapshot: this.latest.snapshot });
    if (this.latest.diagnosis) void webview.postMessage({ type: "diagnosis", diagnosis: this.latest.diagnosis });
    if (this.latest.loading != null) void webview.postMessage({ type: "loading", active: this.latest.loading });
    if (this.latest.browserLoginActive != null) {
      void webview.postMessage({ type: "browserLoginState", active: this.latest.browserLoginActive });
    }
    if (this.latest.error) {
      void webview.postMessage({ type: "error", code: this.latest.error.code, message: this.latest.error.message });
    }
  }

  private async dispatch(message: WebviewToExtensionMessage, webview: vscode.Webview): Promise<void> {
    switch (message.type) {
      case "ready":
        this.hydrate(webview);
        this.handlers.ready();
        return;
      case "refresh":
        await this.handlers.refresh();
        return;
      case "openSettings":
        this.handlers.openSettings();
        return;
      case "syncIdeAuth":
        await this.handlers.syncIdeAuth();
        return;
      case "browserLogin":
        await this.handlers.browserLogin();
        return;
      case "cancelBrowserLogin":
        this.handlers.cancelBrowserLogin();
        return;
      case "signOutBrowserAuth":
        await this.handlers.signOutBrowserAuth();
        return;
      case "updateConfig":
        await this.handlers.updateConfig(sanitizePatch(message.config));
        return;
      case "updateExchangeRates":
        await this.handlers.updateExchangeRates();
        return;
      default:
        return;
    }
  }

  private panelTitle(config: ExtensionConfig | undefined): string {
    const language = resolveLanguage(config?.language ?? "auto", vscode.env.language);
    return PANEL_TITLES[language];
  }

  private html(webview: vscode.Webview): string {
    const nonce = randomBytes(16).toString("base64url");
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "dist", "webview.js"));
    const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "dist", "webview.css"));
    const csp = [
      "default-src 'none'",
      `style-src ${webview.cspSource}`,
      "style-src-attr 'unsafe-inline'",
      `script-src 'nonce-${nonce}'`,
    ].join("; ");
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link rel="stylesheet" href="${styleUri}" />
</head>
<body>
  <div id="root"></div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}

const PANEL_TITLES: Readonly<Record<ResolvedLanguage, string>> = {
  "zh-TW": "用量儀表板",
  "zh-CN": "用量仪表板",
  en: "Usage Dashboard",
  ja: "使用状況ダッシュボード",
  ko: "사용량 대시보드",
  es: "Panel de uso",
  fr: "Tableau d'utilisation",
  de: "Nutzungs-Dashboard",
  "pt-BR": "Painel de uso",
  ru: "Панель использования",
};

function sanitizePatch(patch: ExtensionConfigUpdate): ExtensionConfigUpdate {
  const next: {
    pollIntervalSeconds?: number;
    language?: ExtensionConfigUpdate["language"];
    currency?: ExtensionConfigUpdate["currency"];
  } = {};
  if (typeof patch.pollIntervalSeconds === "number") next.pollIntervalSeconds = patch.pollIntervalSeconds;
  if (isDisplayLanguage(patch.language)) next.language = patch.language;
  if (isDisplayCurrency(patch.currency)) next.currency = patch.currency;
  return next;
}

function isInbound(value: unknown): value is WebviewToExtensionMessage {
  if (!value || typeof value !== "object" || !("type" in value)) return false;
  const type = (value as { type?: unknown }).type;
  return (
    type === "ready" ||
    type === "refresh" ||
    type === "openSettings" ||
    type === "syncIdeAuth" ||
    type === "browserLogin" ||
    type === "cancelBrowserLogin" ||
    type === "signOutBrowserAuth" ||
    type === "updateExchangeRates" ||
    type === "updateConfig"
  );
}
