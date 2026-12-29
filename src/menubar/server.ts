import { execFile } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { copyFile, mkdir, readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ConnectClient } from "../api/connect-client";
import { DashboardRestClient } from "../api/rest-client";
import { AuthProvider, isKeychainAuthFailure } from "../auth/auth-provider";
import { KeychainBrowserAuthStore } from "../auth/browser-auth-store";
import { CursorBrowserLoginClient } from "../auth/browser-login";
import { CliAuthReader } from "../auth/cli-auth";
import { GrokBotAuthReader } from "../auth/grok-bot-auth";
import { TokenRefresher } from "../auth/refresh";
import { clearKeychainFailureCache } from "../auth/safe-storage";
import { StateDbReader } from "../auth/state-db";
import type { AuthDiagnosis, IBrowserAuthStore, IBrowserLoginClient } from "../auth/types";
import { SnapshotCache } from "../core/cache";
import { isDisplayCurrency, isDisplayLanguage, isFontScale, isLayoutPreset, isThemeAccent, sanitizeExtensionConfig, structureForPreset } from "../core/config";
import type { ILocalSessionService, IVersionCheckService } from "../core/contracts";
import { ExchangeRateService, resolveEffectiveRate } from "../core/exchange-rate";
import { formatStatusCapsule, resolveLanguage, type MoneyFormatOptions, type ResolvedLanguage } from "../core/format";
import { LocalSessionService } from "../core/local-sessions";
import { SnapshotMerger } from "../core/merge-snapshot";
import { UsagePoller } from "../core/poller";
import { redactSecrets } from "../core/redact";
import { StatsService } from "../core/stats-service";
import { highestThreshold } from "../core/thresholds";
import {
  ErrorCode,
  STATS_RANGE_PRESETS,
  UsageMonitorError,
  type ExchangeRateState,
  type ExtensionConfig,
  type LayoutStructureConfig,
  type LocalSessionsSnapshot,
  type MonthlyHistoryReport,
  type StatsQuery,
  type StatsReport,
  type ThresholdLevel,
  type UsageSnapshot,
  type VersionUpdateState,
} from "../core/types";
import { UsageService } from "../core/usage-service";
import { downloadFileToTemp, isAllowedDownloadUrl, isAllowedExternalUrl, VersionCheckService } from "../core/version-check";
import { buildTooltipChartData, formatTooltip, type TooltipModelBarItem } from "../ui/statusBar/tooltip";
import type {
  ExtensionConfigUpdate,
  ExtensionToWebviewMessage,
  WebviewToExtensionMessage,
} from "../ui/webview/protocol";
import { FileStateStore } from "./state-store";

function buildHudSummary(
  snapshot: UsageSnapshot,
  language: ResolvedLanguage,
  now: Date,
  display: MoneyFormatOptions,
): MenuBarHudSummary {
  const chart = buildTooltipChartData(snapshot, language, now, display);
  return {
    plan: snapshot.plan.name ?? undefined,
    spendText: chart.spendValue ?? undefined,
    metrics: chart.pools.map((pool) => ({
      label: pool.label,
      percent: pool.percent != null && Number.isFinite(pool.percent) ? pool.percent : null,
      level: pool.level,
      pacingPercent: pool.pacingPercent,
      resetText: pool.resetText,
    })),
    planBadge: chart.planBadge,
    syncedText: chart.syncedText,
    staleText: chart.staleText,
    spendLabel: chart.spendLabel,
    spendSubtext: chart.spendSubtext,
    extraTags: chart.extraTags,
    modelsTitle: chart.modelsTitle,
    models: chart.models,
  };
}

const MAX_COMMAND_BODY_BYTES = 64 * 1024;
const SSE_KEEPALIVE_MS = 25_000;
const execFileAsync = promisify(execFile);

export interface MenuBarHudMetric {
  readonly label: string;
  readonly percent: number | null;
  readonly level: ThresholdLevel;
  readonly pacingPercent: number | null;
  readonly resetText: string | null;
}

export interface MenuBarHudSummary {
  readonly plan?: string;
  readonly spendText?: string;
  readonly metrics: readonly MenuBarHudMetric[];
  readonly planBadge: string;
  readonly syncedText: string;
  readonly staleText: string | null;
  readonly spendLabel: string;
  readonly spendSubtext: string | null;
  readonly extraTags: readonly string[];
  readonly modelsTitle: string;
  readonly models: readonly TooltipModelBarItem[];
}

export interface MenuBarStatusResponse {
  readonly title: string;
  readonly level: ThresholdLevel;
  readonly language: ResolvedLanguage;
  readonly tooltip?: string;
  readonly hud?: MenuBarHudSummary;
}

interface MenuBarServerMessages {
  readonly noLocalLogin: string;
  readonly ratesUpdateFailed: string;
  readonly statusSignIn: string;
  readonly statusOffline: string;
}

const SERVER_MESSAGES: Readonly<Record<ResolvedLanguage, MenuBarServerMessages>> = {
  "zh-TW": {
    noLocalLogin: "未偵測到本機 Cursor 登入。請使用 Cursor IDE、CLI、Grok Bot 或瀏覽器登入。",
    ratesUpdateFailed: "無法更新線上匯率，已保留先前匯率。",
    statusSignIn: "Cursor 需登入",
    statusOffline: "Cursor 離線",
  },
  "zh-CN": {
    noLocalLogin: "未检测到本地 Cursor 登录。请使用 Cursor IDE、CLI、Grok Bot 或浏览器登录。",
    ratesUpdateFailed: "无法更新在线汇率，已保留先前汇率。",
    statusSignIn: "Cursor 需登录",
    statusOffline: "Cursor 离线",
  },
  en: {
    noLocalLogin: "No local Cursor login was found. Sign in with Cursor IDE, CLI, Grok Bot, or the browser.",
    ratesUpdateFailed: "Unable to update exchange rates. The previous rates were kept.",
    statusSignIn: "Cursor Sign-in",
    statusOffline: "Cursor Offline",
  },
  ja: {
    noLocalLogin: "ローカルの Cursor ログイン情報が見つかりません。Cursor IDE、CLI、Grok Bot、またはブラウザでサインインしてください。",
    ratesUpdateFailed: "為替レートを更新できませんでした。以前のレートを保持しています。",
    statusSignIn: "Cursor 要ログイン",
    statusOffline: "Cursor オフライン",
  },
  ko: {
    noLocalLogin: "로컬 Cursor 로그인 정보를 찾지 못했습니다. Cursor IDE, CLI, Grok Bot 또는 브라우저로 로그인하세요.",
    ratesUpdateFailed: "환율을 업데이트할 수 없어 이전 환율을 유지했습니다.",
    statusSignIn: "Cursor 로그인 필요",
    statusOffline: "Cursor 오프라인",
  },
  es: {
    noLocalLogin: "No se encontró un inicio de sesión local de Cursor. Entra con Cursor IDE, CLI, Grok Bot o el navegador.",
    ratesUpdateFailed: "No se pudieron actualizar los tipos de cambio. Se mantuvieron los anteriores.",
    statusSignIn: "Cursor: Iniciar sesión",
    statusOffline: "Cursor sin conexión",
  },
  fr: {
    noLocalLogin: "Aucune connexion locale à Cursor détectée. Connectez-vous via Cursor IDE, CLI, Grok Bot ou le navigateur.",
    ratesUpdateFailed: "Impossible de mettre à jour les taux de change. Les taux précédents ont été conservés.",
    statusSignIn: "Cursor : Connexion",
    statusOffline: "Cursor hors ligne",
  },
  de: {
    noLocalLogin: "Keine lokale Cursor-Anmeldung gefunden. Melde dich über Cursor IDE, CLI, Grok Bot oder den Browser an.",
    ratesUpdateFailed: "Wechselkurse konnten nicht aktualisiert werden. Vorherige Kurse wurden beibehalten.",
    statusSignIn: "Cursor: Anmelden",
    statusOffline: "Cursor offline",
  },
  "pt-BR": {
    noLocalLogin: "Nenhum login local do Cursor foi encontrado. Entre com o Cursor IDE, CLI, Grok Bot ou o navegador.",
    ratesUpdateFailed: "Não foi possível atualizar as taxas de câmbio. As taxas anteriores foram mantidas.",
    statusSignIn: "Cursor: Entrar",
    statusOffline: "Cursor offline",
  },
  ru: {
    noLocalLogin: "Локальный вход в Cursor не найден. Войдите через Cursor IDE, CLI, Grok Bot или браузер.",
    ratesUpdateFailed: "Не удалось обновить курсы валют. Сохранены предыдущие значения.",
    statusSignIn: "Cursor: Вход",
    statusOffline: "Cursor не в сети",
  },
};

export interface MenuBarServerOptions {
  readonly statePath?: string;
  readonly assetDir?: string;
  readonly hostLocale?: string;
  readonly watchStdin?: boolean;
  readonly startPoller?: boolean;
  readonly autoBrowserLoginOnKeychainError?: boolean;
  readonly authProvider?: AuthProvider;
  readonly browserAuthStore?: IBrowserAuthStore;
  readonly browserLoginClient?: IBrowserLoginClient;
  readonly openExternalUrl?: (url: string) => Promise<void>;
  readonly connectClient?: ConnectClient;
  readonly restClient?: DashboardRestClient;
  readonly exchangeRateService?: ExchangeRateService;
  readonly currentVersion?: string;
  readonly localSessionService?: ILocalSessionService;
  readonly versionCheckService?: IVersionCheckService;
}

export interface MenuBarServerHandle {
  readonly server: Server;
  readonly port: number;
  readonly token: string;
  readonly close: () => Promise<void>;
}

export async function startMenuBarServer(options: MenuBarServerOptions = {}): Promise<MenuBarServerHandle> {
  const token = randomBytes(32).toString("hex");
  const store = new FileStateStore(options.statePath);
  const cache = new SnapshotCache(store);
  const fallbackFilePath = options.statePath
    ? path.join(path.dirname(options.statePath), "browser-auth.json")
    : undefined;
  const browserAuthStore = options.browserAuthStore ?? new KeychainBrowserAuthStore({ fallbackFilePath });
  const browserLoginClient = options.browserLoginClient ?? new CursorBrowserLoginClient();
  const openExternal = options.openExternalUrl ?? openSystemBrowser;
  const autoBrowserLoginOnKeychainError = options.autoBrowserLoginOnKeychainError ?? true;
  let loginAbort: AbortController | null = null;
  let loginGeneration = 0;
  let latestBrowserLogin = false;
  let autoKeychainBrowserLoginAttempted = false;
  const auth =
    options.authProvider ??
    new AuthProvider({
      stateDb: new StateDbReader(),
      refresher: new TokenRefresher(),
      cliAuth: new CliAuthReader(),
      grokBotAuth: new GrokBotAuthReader(),
      browserAuthStore,
    });
  const exchangeRates = options.exchangeRateService ?? new ExchangeRateService(store);
  const connect = options.connectClient ?? new ConnectClient();
  const service = new UsageService({
    auth,
    connect,
    rest: options.restClient ?? new DashboardRestClient(),
    merger: new SnapshotMerger(),
    cache,
  });
  const localSessions = options.localSessionService ?? new LocalSessionService();
  const versionCheck = options.versionCheckService ?? new VersionCheckService();
  const currentVersion = options.currentVersion ?? readInstalledVersion();

  const hostLocale = options.hostLocale ?? resolveHostLocale();
  let config: ExtensionConfig = store.getConfig();
  let current: UsageSnapshot | null = await cache.load();
  let latestDiagnosis: AuthDiagnosis | null = null;
  let latestLoading = false;
  let latestError: { code: ErrorCode; message: string } | null = null;
  let latestStats: StatsReport | null = null;
  let latestStatsLoading: boolean | null = null;
  let latestMonthly: MonthlyHistoryReport | null = null;
  let latestSessions: LocalSessionsSnapshot | null = null;
  let latestSessionsLoading: boolean | null = null;
  let latestVersion: VersionUpdateState | null = null;
  let installingUpdate = false;
  const stats = new StatsService({
    auth,
    connect,
    localSessions,
    getCurrentCycle: () => current?.cycle ?? null,
  });
  let rateUpdate: Promise<void> | null = null;
  let configWrite: Promise<void> = Promise.resolve();
  let diagnosisTail: Promise<void> = Promise.resolve();
  let initialRoundCompleted = current !== null;

  const sseClients = new Set<ServerResponse>();
  const assetDir = resolveAssetDir(options.assetDir);

  const poller = new UsagePoller({
    getConfig: () => config,
    refreshOnce: () => service.refresh(),
    onError: (error) => reportFailure(error),
  });

  poller.applyConfig(config);
  poller.onDidUpdate((snapshot) => {
    initialRoundCompleted = true;
    current = snapshot;
    latestError = null;
    broadcast({ type: "snapshot", snapshot });
  });

  function activeLanguage(): ResolvedLanguage {
    return resolveLanguage(config.language, hostLocale);
  }

  function broadcast(message: ExtensionToWebviewMessage): void {
    const payload = `data: ${JSON.stringify(message)}\n\n`;
    for (const client of sseClients) {
      if (client.writableEnded || client.destroyed) {
        sseClients.delete(client);
        continue;
      }
      client.write(payload);
    }
  }

  function sendInitialState(client: ServerResponse): void {
    writeSse(client, { type: "config", config });
    writeSse(client, { type: "exchangeRates", state: exchangeRates.getState() });
    if (latestDiagnosis) writeSse(client, { type: "diagnosis", diagnosis: latestDiagnosis });
    if (current) writeSse(client, { type: "snapshot", snapshot: current });
    writeSse(client, { type: "loading", active: latestLoading });
    writeSse(client, { type: "browserLoginState", active: latestBrowserLogin });
    if (latestError) {
      writeSse(client, { type: "error", code: latestError.code, message: latestError.message });
    }
    if (latestStats) writeSse(client, { type: "statsReport", report: latestStats });
    if (latestStatsLoading != null) writeSse(client, { type: "statsLoading", active: latestStatsLoading });
    if (latestMonthly) writeSse(client, { type: "monthlyHistory", history: latestMonthly });
    if (latestSessions) writeSse(client, { type: "localSessions", sessions: latestSessions });
    if (latestSessionsLoading != null) writeSse(client, { type: "localSessionsLoading", active: latestSessionsLoading });
    if (latestVersion) writeSse(client, { type: "versionUpdate", state: latestVersion });
  }

  function broadcastCurrentState(): void {
    broadcast({ type: "config", config });
    broadcast({ type: "exchangeRates", state: exchangeRates.getState() });
    if (latestDiagnosis) broadcast({ type: "diagnosis", diagnosis: latestDiagnosis });
    if (current) broadcast({ type: "snapshot", snapshot: current });
    broadcast({ type: "loading", active: latestLoading });
    broadcast({ type: "browserLoginState", active: latestBrowserLogin });
    if (latestError) {
      broadcast({ type: "error", code: latestError.code, message: latestError.message });
    }
    if (latestStats) broadcast({ type: "statsReport", report: latestStats });
    if (latestStatsLoading != null) broadcast({ type: "statsLoading", active: latestStatsLoading });
    if (latestMonthly) broadcast({ type: "monthlyHistory", history: latestMonthly });
    if (latestSessions) broadcast({ type: "localSessions", sessions: latestSessions });
    if (latestSessionsLoading != null) broadcast({ type: "localSessionsLoading", active: latestSessionsLoading });
    if (latestVersion) broadcast({ type: "versionUpdate", state: latestVersion });
  }

  function setLoading(active: boolean): void {
    latestLoading = active;
    broadcast({ type: "loading", active });
  }

  function reportFailure(error: unknown): void {
    initialRoundCompleted = true;
    const coded = error instanceof UsageMonitorError ? error : null;
    const rawMessage = coded ? coded.message : "Unable to refresh usage.";
    const safeMessage = redactSecrets(rawMessage);
    const code = coded?.code ?? ErrorCode.UpstreamFailed;
    latestError = { code, message: safeMessage };
    broadcast({ type: "error", code, message: safeMessage });
  }

  function publishDiagnosis(): Promise<void> {
    const run = diagnosisTail.then(async () => {
      try {
        const diagnosis = await auth.diagnose();
        latestDiagnosis = diagnosis;
        broadcast({ type: "diagnosis", diagnosis });
        if (diagnosis.source !== "none") {
          autoKeychainBrowserLoginAttempted = false;
        } else if (
          autoBrowserLoginOnKeychainError &&
          isKeychainAuthFailure(diagnosis) &&
          !autoKeychainBrowserLoginAttempted &&
          !latestBrowserLogin
        ) {
          autoKeychainBrowserLoginAttempted = true;
          void beginBrowserLogin();
        }
      } catch (error) {
        reportFailure(error);
      }
    });
    diagnosisTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function refresh(manual: boolean): Promise<boolean> {
    if (manual) setLoading(true);
    try {
      await poller.refresh();
      return true;
    } catch (error) {
      reportFailure(error);
      return false;
    } finally {
      if (manual) setLoading(false);
    }
  }

  async function syncIdeAuth(): Promise<void> {
    const language = activeLanguage();
    setLoading(true);
    try {
      clearKeychainFailureCache();
      auth.clearMemory();
      const diagnosis = await auth.diagnose();
      latestDiagnosis = diagnosis;
      broadcast({ type: "diagnosis", diagnosis });
      const signedIn = diagnosis.source !== "none";
      if (!signedIn) {
        if (isKeychainAuthFailure(diagnosis)) {
          autoKeychainBrowserLoginAttempted = true;
          await beginBrowserLogin();
          return;
        }
        const message = SERVER_MESSAGES[language].noLocalLogin;
        latestError = { code: ErrorCode.AuthRequired, message };
        broadcast({ type: "error", code: ErrorCode.AuthRequired, message });
        return;
      }
      autoKeychainBrowserLoginAttempted = false;
      await refresh(true);
    } catch (error) {
      reportFailure(error);
    } finally {
      setLoading(false);
    }
  }

  function setBrowserLoginActive(active: boolean): void {
    latestBrowserLogin = active;
    broadcast({ type: "browserLoginState", active });
  }

  async function beginBrowserLogin(): Promise<void> {
    loginAbort?.abort();
    const controller = new AbortController();
    loginAbort = controller;
    const generation = ++loginGeneration;
    try {
      const session = browserLoginClient.startLogin();
      await openExternal(session.loginUrl);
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
    const next = mergeConfigUpdate(config, patch);
    config = next;
    await store.saveConfig(next);
    poller.applyConfig(next);
    broadcast({ type: "config", config: next });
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
    try {
      const state: ExchangeRateState = await exchangeRates.fetchLatest();
      broadcast({ type: "exchangeRates", state });
    } catch {
      broadcast({ type: "exchangeRates", state: exchangeRates.getState() });
      const message = SERVER_MESSAGES[language].ratesUpdateFailed;
      latestError = { code: ErrorCode.UpstreamFailed, message };
      broadcast({ type: "error", code: ErrorCode.UpstreamFailed, message });
    }
  }

  async function handleCommand(message: WebviewToExtensionMessage): Promise<void> {
    switch (message.type) {
      case "ready":
        broadcastCurrentState();
        void publishDiagnosis();
        return;
      case "refresh":
        await refresh(true);
        return;
      case "syncIdeAuth":
        await syncIdeAuth();
        return;
      case "browserLogin":
        await beginBrowserLogin();
        return;
      case "cancelBrowserLogin":
        cancelBrowserLogin();
        return;
      case "signOutBrowserAuth":
        await signOutBrowserAuth();
        return;
      case "updateConfig": {
        const patch = sanitizePatch(message.config);
        configWrite = configWrite.catch(() => undefined).then(() => applyConfig(patch));
        await configWrite;
        return;
      }
      case "updateExchangeRates":
        await updateExchangeRates();
        return;
      case "openSettings":
        return;
      case "queryStats":
        await publishStats(message.query);
        return;
      case "queryMonthlyHistory":
        await publishMonthlyHistory(message.year);
        return;
      case "scanLocalSessions":
        await publishLocalSessions();
        return;
      case "deleteLocalSessions":
        await removeLocalSessions(message.ids);
        return;
      case "checkUpdates":
        await publishVersion(message.force === true);
        return;
      case "installUpdate":
        await installMenuBarUpdate();
        return;
      case "openExternalUrl":
        await openAllowedUrl(message.url);
        return;
      default:
        return;
    }
  }

  async function publishStats(query: StatsQuery): Promise<void> {
    latestStatsLoading = true;
    broadcast({ type: "statsLoading", active: true });
    try {
      const report = await stats.queryStats(query);
      latestStats = report;
      broadcast({ type: "statsReport", report });
    } catch (error) {
      reportFailure(error);
    } finally {
      latestStatsLoading = false;
      broadcast({ type: "statsLoading", active: false });
    }
  }

  async function publishMonthlyHistory(year: number): Promise<void> {
    latestStatsLoading = true;
    broadcast({ type: "statsLoading", active: true });
    try {
      const history = await stats.queryMonthlyHistory(year);
      latestMonthly = history;
      broadcast({ type: "monthlyHistory", history });
    } catch (error) {
      reportFailure(error);
    } finally {
      latestStatsLoading = false;
      broadcast({ type: "statsLoading", active: false });
    }
  }

  async function publishLocalSessions(): Promise<void> {
    latestSessionsLoading = true;
    broadcast({ type: "localSessionsLoading", active: true });
    try {
      const sessions = await localSessions.scanSessions();
      latestSessions = sessions;
      broadcast({ type: "localSessions", sessions });
    } catch (error) {
      reportFailure(error);
    } finally {
      latestSessionsLoading = false;
      broadcast({ type: "localSessionsLoading", active: false });
    }
  }

  async function removeLocalSessions(ids: readonly string[]): Promise<void> {
    latestSessionsLoading = true;
    broadcast({ type: "localSessionsLoading", active: true });
    try {
      const result = await localSessions.deleteSessions(ids);
      const sessions = await localSessions.scanSessions();
      latestSessions = sessions;
      broadcast({ type: "localSessions", sessions });
      if (result.failedIds.length > 0) {
        const message = "Some sessions could not be deleted.";
        latestError = { code: ErrorCode.UpstreamFailed, message };
        broadcast({ type: "error", code: ErrorCode.UpstreamFailed, message });
      }
    } catch (error) {
      reportFailure(error);
    } finally {
      latestSessionsLoading = false;
      broadcast({ type: "localSessionsLoading", active: false });
    }
  }

  async function publishVersion(force: boolean): Promise<void> {
    const state = await versionCheck.checkForUpdates(currentVersion, force);
    latestVersion = state;
    broadcast({ type: "versionUpdate", state });
  }

  async function installMenuBarUpdate(): Promise<void> {
    if (installingUpdate) return;
    installingUpdate = true;
    let state = latestVersion;
    let downloaded: string | null = null;
    try {
      if (!state) {
        state = await versionCheck.checkForUpdates(currentVersion, false);
        latestVersion = state;
      }
      const zipUrl = state.latestVersion ? macOsReleaseZipUrl(state.latestVersion) : null;
      if (!state.updateAvailable || !zipUrl || !isAllowedDownloadUrl(zipUrl)) {
        await openAllowedUrl(state.releaseUrl);
        return;
      }
      const installing: VersionUpdateState = { ...state, status: "installing" };
      latestVersion = installing;
      broadcast({ type: "versionUpdate", state: installing });
      downloaded = await downloadFileToTemp(zipUrl, `Cursor-Usage-Monitor-v${state.latestVersion}.zip`, { requireZip: true });
      const destDir = path.join(homedir(), "Downloads");
      await mkdir(destDir, { recursive: true });
      const destPath = path.join(destDir, `Cursor-Usage-Monitor-v${state.latestVersion}.zip`);
      await copyFile(downloaded, destPath);
      await execFileAsync("open", ["-R", destPath]);
      const installed: VersionUpdateState = { ...state, status: "installed", updateAvailable: false };
      latestVersion = installed;
      broadcast({ type: "versionUpdate", state: installed });
    } catch {
      if (state) {
        latestVersion = state;
        broadcast({ type: "versionUpdate", state });
        await openAllowedUrl(state.releaseUrl);
      }
    } finally {
      installingUpdate = false;
      if (downloaded) await rm(path.dirname(downloaded), { recursive: true, force: true });
    }
  }

  async function openAllowedUrl(url: string): Promise<void> {
    if (!isAllowedExternalUrl(url)) {
      const message = "Link is not allowed.";
      latestError = { code: ErrorCode.ConfigInvalid, message };
      broadcast({ type: "error", code: ErrorCode.ConfigInvalid, message });
      return;
    }
    try {
      await openExternal(url);
    } catch (error) {
      reportFailure(error);
    }
  }

  function buildStatus(): MenuBarStatusResponse {
    const language = activeLanguage();
    if (current) {
      const resolvedRate = resolveEffectiveRate(config.currency, exchangeRates.getState());
      const now = new Date();
      const display = { currency: config.currency, rate: resolvedRate.rate };
      const tooltip = formatTooltip(current, language, now, display);
      return {
        title: formatStatusCapsule(current),
        level: highestThreshold(current),
        language,
        tooltip,
        hud: buildHudSummary(current, language, now, display),
      };
    }
    if (!initialRoundCompleted && !latestError) {
      return { title: "Cursor …", level: "normal", language };
    }
    if (latestError?.code === ErrorCode.AuthRequired) {
      return {
        title: SERVER_MESSAGES[language].statusSignIn,
        level: "normal",
        language,
      };
    }
    if (latestError) {
      return {
        title: SERVER_MESSAGES[language].statusOffline,
        level: "normal",
        language,
      };
    }
    return { title: "Cursor …", level: "normal", language };
  }

  const keepaliveTimer = setInterval(() => {
    for (const client of sseClients) {
      if (client.writableEnded || client.destroyed) {
        sseClients.delete(client);
        continue;
      }
      client.write(": keepalive\n\n");
    }
  }, SSE_KEEPALIVE_MS);
  keepaliveTimer.unref();

  const server = createServer((req, res) => {
    void handleHttpRequest(req, res).catch(() => {
      if (!res.headersSent) {
        sendJson(res, 500, { error: "internal_error" });
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });

  async function handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = parsedUrl.pathname;

    if (method === "GET" && pathname === "/") {
      const queryToken = parsedUrl.searchParams.get("token");
      if (!isValidToken(queryToken, token)) {
        sendJson(res, 401, { error: "unauthorized" });
        return;
      }
      const html = renderIndexHtml(token);
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(html);
      return;
    }

    if (method === "GET" && pathname === "/webview.js") {
      await serveAsset(res, path.join(assetDir, "webview.js"), "application/javascript; charset=utf-8");
      return;
    }

    if (method === "GET" && pathname === "/webview.css") {
      await serveAsset(res, path.join(assetDir, "webview.css"), "text/css; charset=utf-8");
      return;
    }

    if (method === "GET" && pathname === "/status") {
      const queryToken = parsedUrl.searchParams.get("token");
      if (!isValidToken(queryToken, token)) {
        sendJson(res, 401, { error: "unauthorized" });
        return;
      }
      sendJson(res, 200, buildStatus());
      return;
    }

    if (method === "GET" && pathname === "/events") {
      const queryToken = parsedUrl.searchParams.get("token");
      if (!isValidToken(queryToken, token)) {
        sendJson(res, 401, { error: "unauthorized" });
        return;
      }
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      res.write(": connected\n\n");
      sseClients.add(res);
      req.on("close", () => {
        sseClients.delete(res);
      });
      sendInitialState(res);
      if (!latestDiagnosis) void publishDiagnosis();
      return;
    }

    if (method === "POST" && pathname === "/command") {
      const headerToken = readHeaderToken(req);
      if (!isValidToken(headerToken, token)) {
        sendJson(res, 401, { error: "unauthorized" });
        return;
      }
      const parsedBody = await readJsonBody(req);
      if (!parsedBody.ok) {
        sendJson(res, parsedBody.statusCode, { error: parsedBody.error });
        return;
      }
      const command = normalizeCommand(parsedBody.value);
      if (!command) {
        sendJson(res, 400, { error: "invalid_command" });
        return;
      }
      await handleCommand(command);
      sendJson(res, 200, { ok: true });
      return;
    }

    sendJson(res, 404, { error: "not_found" });
  }

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(0, "127.0.0.1");
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Menu bar server failed to bind an ephemeral port on 127.0.0.1.");
  }

  if (options.startPoller !== false) {
    poller.start();
    void publishDiagnosis();
  }

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    clearInterval(keepaliveTimer);
    loginGeneration += 1;
    loginAbort?.abort();
    loginAbort = null;
    poller.dispose();
    auth.clearMemory();
    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        // Ignore already-closed SSE connections.
      }
    }
    sseClients.clear();
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  };

  return {
    server,
    port: address.port,
    token,
    close,
  };
}

function macOsReleaseZipUrl(version: string): string | null {
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) return null;
  return `https://github.com/GlenSHIHSHIH/cursor_usage_monitor/releases/download/v${version}/Cursor-Usage-Monitor-macOS.zip`;
}

async function openSystemBrowser(url: string): Promise<void> {
  if (process.platform === "darwin") {
    await execFileAsync("/usr/bin/open", [url]);
    return;
  }
  if (process.platform === "win32") {
    await execFileAsync("cmd", ["/c", "start", "", url], { windowsHide: true });
    return;
  }
  await execFileAsync("xdg-open", [url]);
}

function writeSse(client: ServerResponse, message: ExtensionToWebviewMessage): void {
  if (client.writableEnded || client.destroyed) return;
  client.write(`data: ${JSON.stringify(message)}\n\n`);
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

async function serveAsset(res: ServerResponse, filePath: string, contentType: string): Promise<void> {
  try {
    const content = await readFile(filePath);
    res.writeHead(200, {
      "Content-Type": contentType,
      "Cache-Control": "no-store",
    });
    res.end(content);
  } catch {
    sendJson(res, 404, { error: "asset_not_found" });
  }
}

function readHeaderToken(req: IncomingMessage): string | null {
  const raw = req.headers["x-session-token"];
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw) && raw.length > 0) return raw[0] ?? null;
  return null;
}

function isValidToken(provided: string | null | undefined, expected: string): boolean {
  if (!provided) return false;
  const providedBuf = Buffer.from(provided, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (providedBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(providedBuf, expectedBuf);
}

async function readJsonBody(
  req: IncomingMessage,
): Promise<{ readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly statusCode: number; readonly error: string }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const finish = (
      result:
        | { readonly ok: true; readonly value: unknown }
        | { readonly ok: false; readonly statusCode: number; readonly error: string },
    ) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    req.on("data", (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
      totalBytes += buf.length;
      if (totalBytes > MAX_COMMAND_BODY_BYTES) {
        finish({ ok: false, statusCode: 413, error: "payload_too_large" });
        req.destroy();
        return;
      }
      chunks.push(buf);
    });

    req.on("end", () => {
      if (settled) return;
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (!text) {
        finish({ ok: false, statusCode: 400, error: "empty_body" });
        return;
      }
      try {
        finish({ ok: true, value: JSON.parse(text) });
      } catch {
        finish({ ok: false, statusCode: 400, error: "invalid_json" });
      }
    });

    req.on("error", () => {
      finish({ ok: false, statusCode: 400, error: "stream_error" });
    });
  });
}

function renderIndexHtml(token: string): string {
  const nonce = randomBytes(16).toString("base64url");
  const bridgeScript = `window.__CURSOR_USAGE_BRIDGE__ = ${JSON.stringify({ token })};`;
  const csp = [
    "default-src 'none'",
    "style-src 'self' 'unsafe-inline'",
    "style-src-attr 'unsafe-inline'",
    `script-src 'self' 'nonce-${nonce}'`,
    "connect-src 'self'",
  ].join("; ");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Cursor Usage Monitor</title>
  <style>
    :root {
      color-scheme: dark;
      --vscode-editor-background: #18181b;
      --vscode-sideBar-background: #18181b;
      --vscode-editorWidget-background: #222226;
      --vscode-widget-border: #323238;
      --vscode-foreground: #f4f4f5;
      --vscode-descriptionForeground: #a1a1aa;
      --vscode-button-background: #3b82f6;
      --vscode-button-foreground: #ffffff;
      --vscode-button-secondaryBackground: #27272a;
      --vscode-button-secondaryForeground: #f4f4f5;
      --vscode-focusBorder: #3b82f6;
      --vscode-input-background: #1f1f23;
      --vscode-input-foreground: #f4f4f5;
      --vscode-input-border: #323238;
      --vscode-testing-iconPassed: #4ade80;
      --vscode-editorWarning-foreground: #fbbf24;
      --vscode-errorForeground: #f87171;
      --vscode-font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", sans-serif;
      --vscode-font-size: 13px;
    }
    html, body {
      background: #18181b;
      color: #f4f4f5;
      -webkit-font-smoothing: antialiased;
    }
  </style>
  <link rel="stylesheet" href="/webview.css" />
</head>
<body>
  <div id="root"></div>
  <script nonce="${nonce}">${bridgeScript}</script>
  <script nonce="${nonce}" src="/webview.js"></script>
</body>
</html>`;
}

function resolveAssetDir(explicit?: string): string {
  if (explicit) return explicit;
  const beside = path.dirname(fileURLToPath(import.meta.url));
  if (existsSync(path.join(beside, "webview.js")) && existsSync(path.join(beside, "webview.css"))) {
    return beside;
  }
  return path.join(process.cwd(), "dist");
}

function resolveHostLocale(): string {
  return (
    process.env.LC_ALL ||
    process.env.LANG ||
    Intl.DateTimeFormat().resolvedOptions().locale ||
    "en"
  );
}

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readInstalledVersion(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const bundled = readBundleShortVersion(path.join(here, "..", "Info.plist"));
  if (bundled) return bundled;
  const candidates = [
    path.join(here, "../../package.json"),
    path.join(here, "../package.json"),
    path.join(process.cwd(), "package.json"),
  ];
  for (const candidate of candidates) {
    const version = readPackageVersion(candidate);
    if (version) return version;
  }
  return "0.0.0";
}

function readBundleShortVersion(plistPath: string): string | null {
  try {
    if (!existsSync(plistPath)) return null;
    const xml = readFileSync(plistPath, "utf8");
    const match = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]*)<\/string>/.exec(xml);
    const version = match?.[1]?.trim();
    return version ? version : null;
  } catch {
    return null;
  }
}

function readPackageVersion(packagePath: string): string | null {
  try {
    if (!existsSync(packagePath)) return null;
    const parsed: unknown = JSON.parse(readFileSync(packagePath, "utf8"));
    if (!isRecord(parsed) || typeof parsed.version !== "string") return null;
    const version = parsed.version.trim();
    return version ? version : null;
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const handle = await startMenuBarServer();
  process.stdout.write(`${JSON.stringify({ port: handle.port, token: handle.token, status: "ready" })}\n`);

  let exiting = false;
  const shutdown = () => {
    if (exiting) return;
    exiting = true;
    const forceExit = setTimeout(() => process.exit(0), 500);
    forceExit.unref();
    void handle.close().finally(() => {
      process.exit(0);
    });
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  process.stdin.resume();
  process.stdin.on("end", shutdown);
  process.stdin.on("close", shutdown);
}

if (!process.env.VITEST) {
  void main().catch((error: unknown) => {
    const safeMessage = redactSecrets(error instanceof Error ? error.message : "Failed to start menubar server.");
    process.stderr.write(`${safeMessage}\n`);
    process.exit(1);
  });
}
