import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import { isDisplayCurrency, isDisplayLanguage, isFontScale, isLayoutPreset, isThemeAccent } from "../../core/config";
import type { IDashboardView } from "../../core/contracts";
import { resolveLanguage, type ResolvedLanguage } from "../../core/format";
import {
  STATS_RANGE_PRESETS,
  type ErrorCode,
  type ExchangeRateState,
  type ExtensionConfig,
  type LayoutStructureConfig,
  type LocalSessionsSnapshot,
  type MonthlyHistoryReport,
  type StatsQuery,
  type StatsReport,
  type UsageSnapshot,
  type VersionUpdateState,
} from "../../core/types";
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
  queryStats(query: StatsQuery): Promise<void>;
  queryMonthlyHistory(year: number): Promise<void>;
  scanLocalSessions(): Promise<void>;
  deleteLocalSessions(ids: readonly string[]): Promise<void>;
  checkUpdates(force: boolean): Promise<void>;
  installUpdate(): Promise<void>;
  openExternalUrl(url: string): Promise<void>;
}

interface LatestViewState {
  config?: ExtensionConfig;
  exchangeRates?: ExchangeRateState;
  snapshot?: UsageSnapshot;
  diagnosis?: AuthDiagnosis;
  loading?: boolean;
  browserLoginActive?: boolean;
  error?: { code: ErrorCode; message: string };
  statsReport?: StatsReport;
  statsLoading?: boolean;
  monthlyHistory?: MonthlyHistoryReport;
  localSessions?: LocalSessionsSnapshot;
  localSessionsLoading?: boolean;
  versionUpdate?: VersionUpdateState;
}

export class DashboardView implements IDashboardView, vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;
  private panel: vscode.WebviewPanel | undefined;
  private viewMessage: vscode.Disposable | undefined;
  private viewLifecycle: vscode.Disposable | undefined;
  private panelMessage: vscode.Disposable | undefined;
  private panelLifecycle: vscode.Disposable | undefined;
  private readonly latest: LatestViewState = {};
  private configChain: Promise<void> = Promise.resolve();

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
    panel.iconPath = vscode.Uri.joinPath(this.extensionUri, "media", "icon.png");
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

  renderStatsReport(report: StatsReport): void {
    this.post({ type: "statsReport", report });
  }

  renderStatsLoading(active: boolean): void {
    this.post({ type: "statsLoading", active });
  }

  renderMonthlyHistory(history: MonthlyHistoryReport): void {
    this.post({ type: "monthlyHistory", history });
  }

  renderLocalSessions(sessions: LocalSessionsSnapshot): void {
    this.post({ type: "localSessions", sessions });
  }

  renderLocalSessionsLoading(active: boolean): void {
    this.post({ type: "localSessionsLoading", active });
  }

  renderVersionUpdate(state: VersionUpdateState): void {
    this.post({ type: "versionUpdate", state });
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
      const command = normalizeCommand(message);
      if (!command) return;
      void this.dispatch(command, webview);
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
      case "statsReport":
        this.latest.statsReport = message.report;
        return;
      case "statsLoading":
        this.latest.statsLoading = message.active;
        return;
      case "monthlyHistory":
        this.latest.monthlyHistory = message.history;
        return;
      case "localSessions":
        this.latest.localSessions = message.sessions;
        return;
      case "localSessionsLoading":
        this.latest.localSessionsLoading = message.active;
        return;
      case "versionUpdate":
        this.latest.versionUpdate = message.state;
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
    if (this.latest.statsReport) void webview.postMessage({ type: "statsReport", report: this.latest.statsReport });
    if (this.latest.statsLoading != null) void webview.postMessage({ type: "statsLoading", active: this.latest.statsLoading });
    if (this.latest.monthlyHistory) void webview.postMessage({ type: "monthlyHistory", history: this.latest.monthlyHistory });
    if (this.latest.localSessions) void webview.postMessage({ type: "localSessions", sessions: this.latest.localSessions });
    if (this.latest.localSessionsLoading != null) {
      void webview.postMessage({ type: "localSessionsLoading", active: this.latest.localSessionsLoading });
    }
    if (this.latest.versionUpdate) void webview.postMessage({ type: "versionUpdate", state: this.latest.versionUpdate });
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
      case "updateConfig": {
        const patch = sanitizePatch(message.config);
        this.configChain = this.configChain
          .catch(() => undefined)
          .then(() => this.handlers.updateConfig(patch));
        await this.configChain;
        return;
      }
      case "updateExchangeRates":
        await this.handlers.updateExchangeRates();
        return;
      case "queryStats":
        await this.handlers.queryStats(message.query);
        return;
      case "queryMonthlyHistory":
        await this.handlers.queryMonthlyHistory(message.year);
        return;
      case "scanLocalSessions":
        await this.handlers.scanLocalSessions();
        return;
      case "deleteLocalSessions":
        await this.handlers.deleteLocalSessions(message.ids);
        return;
      case "checkUpdates":
        await this.handlers.checkUpdates(message.force === true);
        return;
      case "installUpdate":
        await this.handlers.installUpdate();
        return;
      case "openExternalUrl":
        await this.handlers.openExternalUrl(message.url);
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

const STRUCTURE_KEYS = [
  "showPacingMarker",
  "showRecentCallSummary",
  "showTrendChart",
  "showMonthlyChart",
  "showOnDemand",
  "showCreditGrants",
  "showRankings",
] as const satisfies readonly (keyof LayoutStructureConfig)[];

function sanitizePatch(patch: ExtensionConfigUpdate): ExtensionConfigUpdate {
  const next: { -readonly [K in keyof ExtensionConfigUpdate]?: ExtensionConfigUpdate[K] } = {};
  if (typeof patch.pollIntervalSeconds === "number" && Number.isFinite(patch.pollIntervalSeconds)) {
    next.pollIntervalSeconds = patch.pollIntervalSeconds;
  }
  if (isDisplayLanguage(patch.language)) next.language = patch.language;
  if (isDisplayCurrency(patch.currency)) next.currency = patch.currency;
  if (typeof patch.dualCurrency === "boolean") next.dualCurrency = patch.dualCurrency;
  if (isThemeAccent(patch.themeAccent)) next.themeAccent = patch.themeAccent;
  if (isFontScale(patch.fontScale)) next.fontScale = patch.fontScale;
  if (isLayoutPreset(patch.layoutPreset)) next.layoutPreset = patch.layoutPreset;
  const structure = readStructure(patch.structure);
  if (structure) next.structure = structure;
  return next;
}

function readStructure(value: unknown): Partial<LayoutStructureConfig> | undefined {
  if (!isRecord(value)) return undefined;
  const next: { -readonly [K in keyof LayoutStructureConfig]?: boolean } = {};
  let found = false;
  for (const key of STRUCTURE_KEYS) {
    const item = value[key];
    if (typeof item !== "boolean") continue;
    next[key] = item;
    found = true;
  }
  return found ? next : undefined;
}

function normalizeCommand(value: unknown): WebviewToExtensionMessage | null {
  if (!isRecord(value) || typeof value.type !== "string") return null;
  switch (value.type) {
    case "ready":
    case "refresh":
    case "openSettings":
    case "syncIdeAuth":
    case "browserLogin":
    case "cancelBrowserLogin":
    case "signOutBrowserAuth":
    case "updateExchangeRates":
    case "scanLocalSessions":
    case "installUpdate":
      return { type: value.type };
    case "updateConfig":
      return isRecord(value.config) ? { type: "updateConfig", config: value.config as ExtensionConfigUpdate } : null;
    case "queryStats":
      return isStatsQuery(value.query) ? { type: "queryStats", query: value.query } : null;
    case "queryMonthlyHistory":
      return typeof value.year === "number" && Number.isFinite(value.year) ? { type: "queryMonthlyHistory", year: value.year } : null;
    case "deleteLocalSessions":
      return isStringList(value.ids) ? { type: "deleteLocalSessions", ids: value.ids } : null;
    case "checkUpdates":
      if (value.force != null && typeof value.force !== "boolean") return null;
      return value.force == null ? { type: "checkUpdates" } : { type: "checkUpdates", force: value.force };
    case "openExternalUrl":
      return typeof value.url === "string" && value.url.length > 0 && value.url.length <= 2048
        ? { type: "openExternalUrl", url: value.url }
        : null;
    default:
      return null;
  }
}

function isStatsQuery(value: unknown): value is StatsQuery {
  if (!isRecord(value) || typeof value.range !== "string") return false;
  if (!(STATS_RANGE_PRESETS as readonly string[]).includes(value.range)) return false;
  if (value.customStartMs != null && (typeof value.customStartMs !== "number" || !Number.isFinite(value.customStartMs))) return false;
  if (value.customEndMs != null && (typeof value.customEndMs !== "number" || !Number.isFinite(value.customEndMs))) return false;
  return true;
}

function isStringList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.length <= 500 && value.every((item) => typeof item === "string");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
