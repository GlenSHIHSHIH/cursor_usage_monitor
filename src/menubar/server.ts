import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ConnectClient } from "../api/connect-client";
import { DashboardRestClient } from "../api/rest-client";
import { AuthProvider } from "../auth/auth-provider";
import { TokenRefresher } from "../auth/refresh";
import { StateDbReader } from "../auth/state-db";
import type { AuthDiagnosis } from "../auth/types";
import { SnapshotCache } from "../core/cache";
import { isDisplayCurrency, isDisplayLanguage, sanitizeExtensionConfig } from "../core/config";
import { ExchangeRateService } from "../core/exchange-rate";
import { formatStatusCapsule, resolveLanguage, type ResolvedLanguage } from "../core/format";
import { SnapshotMerger } from "../core/merge-snapshot";
import { UsagePoller } from "../core/poller";
import { redactSecrets } from "../core/redact";
import { highestThreshold } from "../core/thresholds";
import {
  ErrorCode,
  UsageMonitorError,
  type ExchangeRateState,
  type ExtensionConfig,
  type ThresholdLevel,
  type UsageSnapshot,
} from "../core/types";
import { UsageService } from "../core/usage-service";
import type {
  ExtensionConfigUpdate,
  ExtensionToWebviewMessage,
  WebviewToExtensionMessage,
} from "../ui/webview/protocol";
import { FileStateStore } from "./state-store";

const MAX_COMMAND_BODY_BYTES = 64 * 1024;
const SSE_KEEPALIVE_MS = 25_000;

export interface MenuBarStatusResponse {
  readonly title: string;
  readonly level: ThresholdLevel;
  readonly language: ResolvedLanguage;
}

interface MenuBarServerMessages {
  readonly noLocalLogin: string;
  readonly ratesUpdateFailed: string;
  readonly statusSignIn: string;
  readonly statusOffline: string;
}

const SERVER_MESSAGES: Readonly<Record<ResolvedLanguage, MenuBarServerMessages>> = {
  "zh-TW": {
    noLocalLogin: "未偵測到本機 Cursor 登入憑證。請先在 Cursor IDE 登入。",
    ratesUpdateFailed: "無法更新線上匯率，已保留先前匯率。",
    statusSignIn: "Cursor 需登入",
    statusOffline: "Cursor 離線",
  },
  "zh-CN": {
    noLocalLogin: "未检测到本地 Cursor 登录凭证。请先在 Cursor IDE 登录。",
    ratesUpdateFailed: "无法更新在线汇率，已保留先前汇率。",
    statusSignIn: "Cursor 需登录",
    statusOffline: "Cursor 离线",
  },
  en: {
    noLocalLogin: "No local Cursor IDE login was found. Sign in to Cursor first.",
    ratesUpdateFailed: "Unable to update exchange rates. The previous rates were kept.",
    statusSignIn: "Cursor Sign-in",
    statusOffline: "Cursor Offline",
  },
  ja: {
    noLocalLogin: "ローカルの Cursor ログイン情報が見つかりません。先に Cursor IDE でサインインしてください。",
    ratesUpdateFailed: "為替レートを更新できませんでした。以前のレートを保持しています。",
    statusSignIn: "Cursor 要ログイン",
    statusOffline: "Cursor オフライン",
  },
  ko: {
    noLocalLogin: "로컬 Cursor 로그인 자격 증명을 찾을 수 없습니다. 먼저 Cursor IDE에서 로그인하세요.",
    ratesUpdateFailed: "환율을 업데이트할 수 없어 이전 환율을 유지했습니다.",
    statusSignIn: "Cursor 로그인 필요",
    statusOffline: "Cursor 오프라인",
  },
  es: {
    noLocalLogin: "No se encontró un inicio de sesión local de Cursor IDE. Inicia sesión en Cursor primero.",
    ratesUpdateFailed: "No se pudieron actualizar los tipos de cambio. Se mantuvieron los anteriores.",
    statusSignIn: "Cursor: Iniciar sesión",
    statusOffline: "Cursor sin conexión",
  },
  fr: {
    noLocalLogin: "Aucune connexion locale à Cursor IDE détectée. Connectez-vous d'abord à Cursor.",
    ratesUpdateFailed: "Impossible de mettre à jour les taux de change. Les taux précédents ont été conservés.",
    statusSignIn: "Cursor : Connexion",
    statusOffline: "Cursor hors ligne",
  },
  de: {
    noLocalLogin: "Keine lokale Cursor IDE-Anmeldung gefunden. Melde dich zuerst in Cursor an.",
    ratesUpdateFailed: "Wechselkurse konnten nicht aktualisiert werden. Vorherige Kurse wurden beibehalten.",
    statusSignIn: "Cursor: Anmelden",
    statusOffline: "Cursor offline",
  },
  "pt-BR": {
    noLocalLogin: "Nenhum login local do Cursor IDE foi encontrado. Entre no Cursor primeiro.",
    ratesUpdateFailed: "Não foi possível atualizar as taxas de câmbio. As taxas anteriores foram mantidas.",
    statusSignIn: "Cursor: Entrar",
    statusOffline: "Cursor offline",
  },
  ru: {
    noLocalLogin: "Локальный вход в Cursor IDE не найден. Сначала войдите в Cursor.",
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
  readonly authProvider?: AuthProvider;
  readonly connectClient?: ConnectClient;
  readonly restClient?: DashboardRestClient;
  readonly exchangeRateService?: ExchangeRateService;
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
  const auth =
    options.authProvider ??
    new AuthProvider({
      stateDb: new StateDbReader(),
      refresher: new TokenRefresher(),
    });
  const exchangeRates = options.exchangeRateService ?? new ExchangeRateService(store);
  const service = new UsageService({
    auth,
    connect: options.connectClient ?? new ConnectClient(),
    rest: options.restClient ?? new DashboardRestClient(),
    merger: new SnapshotMerger(),
    cache,
  });

  const hostLocale = options.hostLocale ?? resolveHostLocale();
  let config: ExtensionConfig = store.getConfig();
  let current: UsageSnapshot | null = await cache.load();
  let latestDiagnosis: AuthDiagnosis | null = null;
  let latestLoading = false;
  let latestError: { code: ErrorCode; message: string } | null = null;
  let rateUpdate: Promise<void> | null = null;
  let diagnosisUpdate: Promise<void> | null = null;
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
    if (latestError) {
      writeSse(client, { type: "error", code: latestError.code, message: latestError.message });
    }
  }

  function broadcastCurrentState(): void {
    broadcast({ type: "config", config });
    broadcast({ type: "exchangeRates", state: exchangeRates.getState() });
    if (latestDiagnosis) broadcast({ type: "diagnosis", diagnosis: latestDiagnosis });
    if (current) broadcast({ type: "snapshot", snapshot: current });
    broadcast({ type: "loading", active: latestLoading });
    if (latestError) {
      broadcast({ type: "error", code: latestError.code, message: latestError.message });
    }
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

  async function publishDiagnosis(): Promise<void> {
    if (diagnosisUpdate) return diagnosisUpdate;
    const run = (async () => {
      try {
        const diagnosis = await auth.diagnose();
        latestDiagnosis = diagnosis;
        broadcast({ type: "diagnosis", diagnosis });
      } catch (error) {
        reportFailure(error);
      }
    })().finally(() => {
      diagnosisUpdate = null;
    });
    diagnosisUpdate = run;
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
      auth.clearMemory();
      const diagnosis = await auth.diagnose();
      latestDiagnosis = diagnosis;
      broadcast({ type: "diagnosis", diagnosis });
      const signedInLocally =
        diagnosis.source === "local_db" && (diagnosis.accessTokenPresent || diagnosis.sessionCookiePresent);
      if (!signedInLocally) {
        const message = SERVER_MESSAGES[language].noLocalLogin;
        latestError = { code: ErrorCode.AuthRequired, message };
        broadcast({ type: "error", code: ErrorCode.AuthRequired, message });
        return;
      }
      await refresh(true);
    } catch (error) {
      reportFailure(error);
    } finally {
      setLoading(false);
    }
  }

  async function applyConfig(patch: ExtensionConfigUpdate): Promise<void> {
    const next = sanitizeExtensionConfig({
      pollIntervalSeconds: patch.pollIntervalSeconds ?? config.pollIntervalSeconds,
      language: patch.language ?? config.language,
      currency: patch.currency ?? config.currency,
    });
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
      case "updateConfig":
        await applyConfig(sanitizePatch(message.config));
        return;
      case "updateExchangeRates":
        await updateExchangeRates();
        return;
      case "openSettings":
        return;
    }
  }

  function buildStatus(): MenuBarStatusResponse {
    const language = activeLanguage();
    if (current) {
      return {
        title: formatStatusCapsule(current),
        level: highestThreshold(current),
        language,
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
      if (!isInboundCommand(parsedBody.value)) {
        sendJson(res, 400, { error: "invalid_command" });
        return;
      }
      await handleCommand(parsedBody.value);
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

function isInboundCommand(value: unknown): value is WebviewToExtensionMessage {
  if (!value || typeof value !== "object" || !("type" in value)) return false;
  const type = (value as { type?: unknown }).type;
  return (
    type === "ready" ||
    type === "refresh" ||
    type === "openSettings" ||
    type === "syncIdeAuth" ||
    type === "updateExchangeRates" ||
    type === "updateConfig"
  );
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
