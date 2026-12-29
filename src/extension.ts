import { rm } from "node:fs/promises";
import path from "node:path";
import * as vscode from "vscode";
import { AuthProvider, isKeychainAuthFailure } from "./auth/auth-provider";
import { CursorBrowserLoginClient } from "./auth/browser-login";
import { VscodeBrowserAuthStore } from "./auth/browser-auth-store";
import { CliAuthReader } from "./auth/cli-auth";
import { GrokBotAuthReader } from "./auth/grok-bot-auth";
import { clearKeychainFailureCache } from "./auth/safe-storage";
import { StateDbReader } from "./auth/state-db";
import { TokenRefresher } from "./auth/refresh";
import { ConnectClient } from "./api/connect-client";
import { DashboardRestClient } from "./api/rest-client";
import { sanitizeExtensionConfig, structureForPreset } from "./core/config";
import { CommandId, ViewId } from "./core/contracts";
import { ExchangeRateService } from "./core/exchange-rate";
import { LocalSessionService } from "./core/local-sessions";
import { SnapshotCache } from "./core/cache";
import { resolveLanguage, type ResolvedLanguage } from "./core/format";
import { SnapshotMerger } from "./core/merge-snapshot";
import { UsagePoller } from "./core/poller";
import { redactSecrets } from "./core/redact";
import { StatsService } from "./core/stats-service";
import { highestThreshold } from "./core/thresholds";
import { ErrorCode, UsageMonitorError, type ExchangeRateState, type ExtensionConfig, type UsageSnapshot, type VersionUpdateState } from "./core/types";
import { UsageService } from "./core/usage-service";
import { downloadFileToTemp, isAllowedExternalUrl, VersionCheckService } from "./core/version-check";
import { StatusBarView } from "./ui/statusBar/status-bar";
import { DashboardView } from "./ui/webview/panel";
import type { ExtensionConfigUpdate } from "./ui/webview/protocol";

const LAYOUT_STRUCTURE_STATE_KEY = "cursorUsageMonitor.layoutStructure.v1";

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const output = vscode.window.createOutputChannel("Cursor Usage Monitor");
  const log = (line: string) => output.appendLine(redactSecrets(line));
  const browserAuthStore = new VscodeBrowserAuthStore(context.secrets);
  const browserLoginClient = new CursorBrowserLoginClient();
  let loginAbort: AbortController | null = null;
  let loginGeneration = 0;
  let browserLoginActive = false;
  let autoKeychainBrowserLoginAttempted = false;
  const auth = new AuthProvider({
    stateDb: new StateDbReader(),
    refresher: new TokenRefresher(),
    cliAuth: new CliAuthReader(),
    grokBotAuth: new GrokBotAuthReader(),
    browserAuthStore,
  });
  const cache = new SnapshotCache(context.globalState);
  const exchangeRates = new ExchangeRateService(context.globalState);
  let rateUpdate: Promise<void> | null = null;
  const connect = new ConnectClient();
  const service = new UsageService({
    auth,
    connect,
    rest: new DashboardRestClient(),
    merger: new SnapshotMerger(),
    cache,
  });
  const localSessions = new LocalSessionService();
  const statusBar = new StatusBarView();
  let current: UsageSnapshot | null = null;
  const stats = new StatsService({
    auth,
    connect,
    localSessions,
    getCurrentCycle: () => current?.cycle ?? null,
  });
  const versionCheck = new VersionCheckService();
  let latestUpdate: VersionUpdateState | null = null;
  let installingUpdate = false;

  const dashboard = new DashboardView(context.extensionUri, {
    refresh: async () => {
      await refresh(true);
    },
    openSettings: () => {
      void vscode.commands.executeCommand("workbench.action.openSettings", "cursorUsageMonitor");
    },
    syncIdeAuth: () => syncIdeAuth(),
    browserLogin: () => beginBrowserLogin(),
    cancelBrowserLogin: () => cancelBrowserLogin(),
    signOutBrowserAuth: () => signOutBrowserAuth(),
    updateConfig: (patch) => applyConfig(patch),
    updateExchangeRates: () => updateExchangeRates(),
    ready: () => {
      publishState();
      void versionCheck.checkForUpdates(readPackageVersion(context), false).then((state) => {
        latestUpdate = state;
        dashboard.renderVersionUpdate(state);
      });
    },
    queryStats: (query) => queryStats(query),
    queryMonthlyHistory: (year) => queryMonthlyHistory(year),
    scanLocalSessions: () => scanLocalSessions(),
    deleteLocalSessions: (ids) => deleteLocalSessions(ids),
    checkUpdates: (force) => checkUpdates(force),
    installUpdate: () => installUpdate(),
    openExternalUrl: (url) => openExternalUrl(url),
  });

  const poller = new UsagePoller({
    getConfig: () => readConfig(context),
    refreshOnce: () => service.refresh(),
    onError: (error) => reportFailure(error),
  });

  context.subscriptions.push(
    output,
    statusBar,
    dashboard,
    {
      dispose: () => {
        loginGeneration += 1;
        loginAbort?.abort();
        loginAbort = null;
        auth.clearMemory();
      },
    },
    vscode.window.registerWebviewViewProvider(ViewId.dashboard, dashboard, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand(CommandId.refresh, () => refresh(true)),
    vscode.commands.registerCommand(CommandId.openDashboard, () => openDashboard()),
    vscode.commands.registerCommand(CommandId.syncIdeAuth, () => syncIdeAuth()),
    vscode.commands.registerCommand(CommandId.updateExchangeRates, () => updateExchangeRates()),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration("cursorUsageMonitor")) return;
      const config = readConfig(context);
      statusBar.setVisible(readShowStatusBar());
      statusBar.applyPresentation(config, exchangeRates.getState(), vscode.env.language);
      poller.applyConfig(config);
      dashboard.renderConfig(config);
      if (current) {
        statusBar.render(current, highestThreshold(current));
      }
    }),
    poller.onDidUpdate((snapshot) => {
      current = snapshot;
      statusBar.render(snapshot, highestThreshold(snapshot));
      dashboard.renderSnapshot(snapshot);
    }),
    poller,
  );

  const initial = readConfig(context);
  statusBar.setVisible(readShowStatusBar());
  statusBar.applyPresentation(initial, exchangeRates.getState(), vscode.env.language);
  dashboard.renderConfig(initial);
  dashboard.renderExchangeRates(exchangeRates.getState());
  poller.applyConfig(initial);
  current = await cache.load();
  if (current) {
    statusBar.render(current, highestThreshold(current));
    dashboard.renderSnapshot(current);
  }
  poller.start();

  function publishState(): void {
    const config = readConfig(context);
    statusBar.applyPresentation(config, exchangeRates.getState(), vscode.env.language);
    dashboard.renderConfig(config);
    dashboard.renderExchangeRates(exchangeRates.getState());
    if (current) {
      statusBar.render(current, highestThreshold(current));
      dashboard.renderSnapshot(current);
    }
    void publishDiagnosis();
  }

  function updateExchangeRates(): Promise<void> {
    if (rateUpdate) return rateUpdate;
    const run = refreshExchangeRates().finally(() => {
      rateUpdate = null;
    });
    rateUpdate = run;
    return run;
  }

  async function refreshExchangeRates(): Promise<void> {
    const language = activeLanguage();
    const copy = HOST_MESSAGES[language];
    try {
      const state = await exchangeRates.fetchLatest();
      publishRates(state);
      void vscode.window.showInformationMessage(copy.ratesUpdated);
    } catch (error) {
      publishRates(exchangeRates.getState());
      const message = copy.ratesUpdateFailed;
      log(error instanceof Error ? error.message : message);
      dashboard.renderError(ErrorCode.UpstreamFailed, message);
      void vscode.window.showWarningMessage(message);
    }
  }

  function publishRates(state: ExchangeRateState): void {
    const config = readConfig(context);
    statusBar.applyPresentation(config, state, vscode.env.language);
    dashboard.renderExchangeRates(state);
    if (current) {
      statusBar.render(current, highestThreshold(current));
    }
  }

  async function publishDiagnosis(): Promise<void> {
    try {
      const diagnosis = await auth.diagnose();
      dashboard.renderDiagnosis(diagnosis);
      if (diagnosis.source !== "none") {
        autoKeychainBrowserLoginAttempted = false;
      } else if (
        isKeychainAuthFailure(diagnosis) &&
        !autoKeychainBrowserLoginAttempted &&
        !browserLoginActive
      ) {
        autoKeychainBrowserLoginAttempted = true;
        void beginBrowserLogin();
      }
    } catch (error) {
      reportFailure(error);
    }
  }

  async function refresh(manual: boolean): Promise<boolean> {
    if (manual) dashboard.renderLoading(true);
    try {
      await poller.refresh();
      return true;
    } catch (error) {
      reportFailure(error);
      return false;
    } finally {
      if (manual) dashboard.renderLoading(false);
    }
  }

  function reportFailure(error: unknown): void {
    const coded = error instanceof UsageMonitorError ? error : null;
    const message = coded ? coded.message : "Unable to refresh usage.";
    log(message);
    dashboard.renderError(coded?.code ?? ErrorCode.UpstreamFailed, message);
    if (!current) statusBar.renderProblem(coded?.code === ErrorCode.AuthRequired ? "signed-out" : "unavailable");
  }

  async function openDashboard(): Promise<void> {
    dashboard.openInSidePanel();
  }

  async function syncIdeAuth(): Promise<void> {
    const language = activeLanguage();
    const copy = HOST_MESSAGES[language];
    await openDashboard();
    dashboard.renderLoading(true);
    try {
      clearKeychainFailureCache();
      auth.clearMemory();
      const diagnosis = await auth.diagnose();
      dashboard.renderDiagnosis(diagnosis);
      const signedIn = diagnosis.source !== "none";
      if (!signedIn) {
        if (isKeychainAuthFailure(diagnosis)) {
          autoKeychainBrowserLoginAttempted = true;
          await beginBrowserLogin();
          return;
        }
        const message = copy.noLocalLogin;
        dashboard.renderError(ErrorCode.AuthRequired, message);
        void vscode.window.showInformationMessage(message);
        return;
      }
      autoKeychainBrowserLoginAttempted = false;
      const refreshed = await refresh(true);
      if (!refreshed) return;
      const email = diagnosis.emailMasked;
      const message = email ? copy.syncedAuthWithEmail(email) : copy.syncedAuth;
      void vscode.window.showInformationMessage(message);
    } catch (error) {
      reportFailure(error);
    } finally {
      dashboard.renderLoading(false);
    }
  }

  function setBrowserLoginActive(active: boolean): void {
    browserLoginActive = active;
    dashboard.renderBrowserLoginState(active);
  }

  async function beginBrowserLogin(): Promise<void> {
    loginAbort?.abort();
    const controller = new AbortController();
    loginAbort = controller;
    const generation = ++loginGeneration;
    try {
      const session = browserLoginClient.startLogin();
      await vscode.env.openExternal(vscode.Uri.parse(session.loginUrl));
      if (generation !== loginGeneration || controller.signal.aborted) return;
      setBrowserLoginActive(true);
      const result = await browserLoginClient.pollForResult(
        { uuid: session.uuid, verifier: session.verifier },
        controller.signal,
      );
      if (generation !== loginGeneration || controller.signal.aborted) return;
      await browserAuthStore.write({
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
        cachedEmail: null,
      });
      if (generation !== loginGeneration || controller.signal.aborted) {
        await browserAuthStore.clear().catch(() => undefined);
        return;
      }
      auth.clearMemory();
      await publishDiagnosis();
      await refresh(true);
    } catch (error) {
      if (generation !== loginGeneration || controller.signal.aborted) return;
      reportFailure(error);
    } finally {
      if (generation === loginGeneration) {
        if (loginAbort === controller) loginAbort = null;
        setBrowserLoginActive(false);
      }
    }
  }

  function cancelBrowserLogin(): void {
    loginGeneration += 1;
    loginAbort?.abort();
    loginAbort = null;
    setBrowserLoginActive(false);
  }

  async function signOutBrowserAuth(): Promise<void> {
    cancelBrowserLogin();
    try {
      await browserAuthStore.clear();
      auth.clearMemory();
      await publishDiagnosis();
      await refresh(true);
    } catch (error) {
      reportFailure(error);
    }
  }

  async function applyConfig(patch: ExtensionConfigUpdate): Promise<void> {
    const next = mergeConfigUpdate(readConfig(context), patch);
    await context.globalState.update(LAYOUT_STRUCTURE_STATE_KEY, next.structure);
    const config = vscode.workspace.getConfiguration("cursorUsageMonitor");
    const target = vscode.ConfigurationTarget.Global;
    if (patch.pollIntervalSeconds != null) await config.update("pollIntervalSeconds", next.pollIntervalSeconds, target);
    if (patch.language) await config.update("language", next.language, target);
    if (patch.currency) await config.update("currency", next.currency, target);
    if (patch.dualCurrency != null) await config.update("dualCurrency", next.dualCurrency, target);
    if (patch.themeAccent) await config.update("themeAccent", next.themeAccent, target);
    if (patch.fontScale) await config.update("fontScale", next.fontScale, target);
    if (patch.layoutPreset) await config.update("layoutPreset", next.layoutPreset, target);
    poller.applyConfig(next);
    statusBar.applyPresentation(next, exchangeRates.getState(), vscode.env.language);
    dashboard.renderConfig(next);
  }

  async function queryStats(query: Parameters<StatsService["queryStats"]>[0]): Promise<void> {
    dashboard.renderStatsLoading(true);
    try {
      dashboard.renderStatsReport(await stats.queryStats(query));
    } catch (error) {
      reportFailure(error);
    } finally {
      dashboard.renderStatsLoading(false);
    }
  }

  async function queryMonthlyHistory(year: number): Promise<void> {
    dashboard.renderStatsLoading(true);
    try {
      dashboard.renderMonthlyHistory(await stats.queryMonthlyHistory(year));
    } catch (error) {
      reportFailure(error);
    } finally {
      dashboard.renderStatsLoading(false);
    }
  }

  async function scanLocalSessions(): Promise<void> {
    dashboard.renderLocalSessionsLoading(true);
    try {
      dashboard.renderLocalSessions(await localSessions.scanSessions());
    } catch (error) {
      reportFailure(error);
    } finally {
      dashboard.renderLocalSessionsLoading(false);
    }
  }

  async function deleteLocalSessions(ids: readonly string[]): Promise<void> {
    dashboard.renderLocalSessionsLoading(true);
    try {
      const result = await localSessions.deleteSessions(ids);
      dashboard.renderLocalSessions(await localSessions.scanSessions());
      if (result.failedIds.length > 0) {
        dashboard.renderError(ErrorCode.UpstreamFailed, "Some sessions could not be deleted.");
      }
    } catch (error) {
      reportFailure(error);
    } finally {
      dashboard.renderLocalSessionsLoading(false);
    }
  }

  async function checkUpdates(force: boolean): Promise<void> {
    const state = await versionCheck.checkForUpdates(readPackageVersion(context), force);
    latestUpdate = state;
    dashboard.renderVersionUpdate(state);
  }

  async function installUpdate(): Promise<void> {
    if (installingUpdate) return;
    installingUpdate = true;
    let vsixPath: string | null = null;
    let state = latestUpdate;
    try {
      if (!state) {
        state = await versionCheck.checkForUpdates(readPackageVersion(context), false);
        latestUpdate = state;
      }
      if (!state.updateAvailable || !state.downloadUrl || !state.latestVersion) {
        if (state.releaseUrl) await openExternalUrl(state.releaseUrl);
        return;
      }
      const installing: VersionUpdateState = { ...state, status: "installing" };
      latestUpdate = installing;
      dashboard.renderVersionUpdate(installing);
      vsixPath = await downloadFileToTemp(state.downloadUrl, `cursor-usage-monitor-${state.latestVersion}.vsix`, { requireZip: true });
      await vscode.commands.executeCommand("workbench.extensions.installExtension", vscode.Uri.file(vsixPath));
      const installed: VersionUpdateState = { ...state, status: "installed", updateAvailable: false };
      latestUpdate = installed;
      dashboard.renderVersionUpdate(installed);
      const reloadLabel = activeLanguage().startsWith("zh") ? "立即重新載入" : "Reload Window";
      const installedMessage = activeLanguage().startsWith("zh")
        ? "更新已安裝，請重新載入視窗。"
        : "Update installed. Reload the window to finish.";
      const choice = await vscode.window.showInformationMessage(installedMessage, reloadLabel);
      if (choice === reloadLabel) await vscode.commands.executeCommand("workbench.action.reloadWindow");
    } catch (error) {
      if (state) {
        const failed: VersionUpdateState = { ...state, status: "error" };
        latestUpdate = failed;
        dashboard.renderVersionUpdate(failed);
      }
      const message = error instanceof Error ? error.message : "Unable to install the update.";
      log(message);
      const openLabel = activeLanguage().startsWith("zh") ? "開啟發行頁面" : "Open release page";
      const choice = state?.releaseUrl
        ? await vscode.window.showErrorMessage(message, openLabel)
        : await vscode.window.showErrorMessage(message);
      if (choice === openLabel && state?.releaseUrl) await openExternalUrl(state.releaseUrl);
    } finally {
      installingUpdate = false;
      if (vsixPath) await rm(path.dirname(vsixPath), { recursive: true, force: true });
    }
  }

  async function openExternalUrl(url: string): Promise<void> {
    if (!isAllowedExternalUrl(url)) {
      dashboard.renderError(ErrorCode.ConfigInvalid, "Link is not allowed.");
      return;
    }
    await vscode.env.openExternal(vscode.Uri.parse(url));
  }

  function activeLanguage(): ResolvedLanguage {
    return resolveLanguage(readConfig(context).language, vscode.env.language);
  }
}

export function deactivate(): void {
  // Subscriptions dispose the poller, views, and in-memory credentials.
}

interface HostMessages {
  readonly ratesUpdated: string;
  readonly ratesUpdateFailed: string;
  readonly noLocalLogin: string;
  readonly syncedAuth: string;
  readonly syncedAuthWithEmail: (email: string) => string;
}

const HOST_MESSAGES: Readonly<Record<ResolvedLanguage, HostMessages>> = {
  "zh-TW": {
    ratesUpdated: "已更新線上匯率",
    ratesUpdateFailed: "無法更新線上匯率，已保留先前匯率。",
    noLocalLogin: "未偵測到本機 Cursor 登入。請使用 Cursor IDE、CLI、Grok Bot 或瀏覽器登入。",
    syncedAuth: "已取得 Cursor 認證",
    syncedAuthWithEmail: (email) => `已取得 Cursor 認證（${email}）`,
  },
  "zh-CN": {
    ratesUpdated: "已更新在线汇率",
    ratesUpdateFailed: "无法更新在线汇率，已保留先前汇率。",
    noLocalLogin: "未检测到本地 Cursor 登录。请使用 Cursor IDE、CLI、Grok Bot 或浏览器登录。",
    syncedAuth: "已同步 Cursor 认证",
    syncedAuthWithEmail: (email) => `已同步 Cursor 认证（${email}）`,
  },
  en: {
    ratesUpdated: "Exchange rates updated",
    ratesUpdateFailed: "Unable to update exchange rates. The previous rates were kept.",
    noLocalLogin: "No local Cursor login was found. Sign in with Cursor IDE, CLI, Grok Bot, or the browser.",
    syncedAuth: "Synced Cursor auth",
    syncedAuthWithEmail: (email) => `Synced Cursor auth (${email})`,
  },
  ja: {
    ratesUpdated: "オンライン為替レートを更新しました",
    ratesUpdateFailed: "為替レートを更新できませんでした。以前のレートを保持しています。",
    noLocalLogin: "ローカルの Cursor ログイン情報が見つかりません。Cursor IDE、CLI、Grok Bot、またはブラウザでサインインしてください。",
    syncedAuth: "Cursor 認証を同期しました",
    syncedAuthWithEmail: (email) => `Cursor 認証を同期しました（${email}）`,
  },
  ko: {
    ratesUpdated: "온라인 환율이 업데이트되었습니다",
    ratesUpdateFailed: "환율을 업데이트할 수 없어 이전 환율을 유지했습니다.",
    noLocalLogin: "로컬 Cursor 로그인 정보를 찾지 못했습니다. Cursor IDE, CLI, Grok Bot 또는 브라우저로 로그인하세요.",
    syncedAuth: "Cursor 인증을 동기화했습니다",
    syncedAuthWithEmail: (email) => `Cursor 인증을 동기화했습니다 (${email})`,
  },
  es: {
    ratesUpdated: "Tipos de cambio actualizados",
    ratesUpdateFailed: "No se pudieron actualizar los tipos de cambio. Se mantuvieron los anteriores.",
    noLocalLogin: "No se encontró un inicio de sesión local de Cursor. Entra con Cursor IDE, CLI, Grok Bot o el navegador.",
    syncedAuth: "Autenticación de Cursor sincronizada",
    syncedAuthWithEmail: (email) => `Autenticación de Cursor sincronizada (${email})`,
  },
  fr: {
    ratesUpdated: "Taux de change mis à jour",
    ratesUpdateFailed: "Impossible de mettre à jour les taux de change. Les taux précédents ont été conservés.",
    noLocalLogin: "Aucune connexion locale à Cursor détectée. Connectez-vous via Cursor IDE, CLI, Grok Bot ou le navigateur.",
    syncedAuth: "Authentification Cursor synchronisée",
    syncedAuthWithEmail: (email) => `Authentification Cursor synchronisée (${email})`,
  },
  de: {
    ratesUpdated: "Wechselkurse aktualisiert",
    ratesUpdateFailed: "Wechselkurse konnten nicht aktualisiert werden. Vorherige Kurse wurden beibehalten.",
    noLocalLogin: "Keine lokale Cursor-Anmeldung gefunden. Melde dich über Cursor IDE, CLI, Grok Bot oder den Browser an.",
    syncedAuth: "Cursor-Authentifizierung synchronisiert",
    syncedAuthWithEmail: (email) => `Cursor-Authentifizierung synchronisiert (${email})`,
  },
  "pt-BR": {
    ratesUpdated: "Taxas de câmbio atualizadas",
    ratesUpdateFailed: "Não foi possível atualizar as taxas de câmbio. As taxas anteriores foram mantidas.",
    noLocalLogin: "Nenhum login local do Cursor foi encontrado. Entre com o Cursor IDE, CLI, Grok Bot ou o navegador.",
    syncedAuth: "Autenticação do Cursor sincronizada",
    syncedAuthWithEmail: (email) => `Autenticação do Cursor sincronizada (${email})`,
  },
  ru: {
    ratesUpdated: "Курсы валют обновлены",
    ratesUpdateFailed: "Не удалось обновить курсы валют. Сохранены предыдущие значения.",
    noLocalLogin: "Локальный вход в Cursor не найден. Войдите через Cursor IDE, CLI, Grok Bot или браузер.",
    syncedAuth: "Авторизация Cursor синхронизирована",
    syncedAuthWithEmail: (email) => `Авторизация Cursor синхронизирована (${email})`,
  },
};

function readConfig(context: vscode.ExtensionContext): ExtensionConfig {
  const config = vscode.workspace.getConfiguration("cursorUsageMonitor");
  return sanitizeExtensionConfig({
    pollIntervalSeconds: config.get<number>("pollIntervalSeconds"),
    language: config.get<string>("language"),
    currency: config.get<string>("currency"),
    dualCurrency: config.get<boolean>("dualCurrency"),
    themeAccent: config.get<string>("themeAccent"),
    fontScale: config.get<string>("fontScale"),
    layoutPreset: config.get<string>("layoutPreset"),
    structure: context.globalState.get(LAYOUT_STRUCTURE_STATE_KEY),
  });
}

function readPackageVersion(context: vscode.ExtensionContext): string {
  const version = (context.extension.packageJSON as { version?: unknown }).version;
  return typeof version === "string" && version.trim() ? version : "0.0.0";
}

function mergeConfigUpdate(current: ExtensionConfig, patch: ExtensionConfigUpdate): ExtensionConfig {
  const layoutPreset = patch.layoutPreset ?? current.layoutPreset;
  const presetChanged = patch.layoutPreset != null && patch.layoutPreset !== current.layoutPreset;
  const baseStructure = presetChanged && layoutPreset !== "custom" ? structureForPreset(layoutPreset) : current.structure;
  const structure =
    patch.structure != null
      ? { ...baseStructure, ...patch.structure }
      : presetChanged && layoutPreset !== "custom"
        ? undefined
        : baseStructure;
  return sanitizeExtensionConfig({
    pollIntervalSeconds: patch.pollIntervalSeconds ?? current.pollIntervalSeconds,
    language: patch.language ?? current.language,
    currency: patch.currency ?? current.currency,
    dualCurrency: patch.dualCurrency ?? current.dualCurrency,
    themeAccent: patch.themeAccent ?? current.themeAccent,
    fontScale: patch.fontScale ?? current.fontScale,
    layoutPreset,
    structure,
  });
}

function readShowStatusBar(): boolean {
  return vscode.workspace.getConfiguration("cursorUsageMonitor").get<boolean>("showStatusBar", true) !== false;
}
