import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { AuthDiagnosis, AuthSource } from "../../../auth/types";
import { isDisplayLanguage } from "../../../core/config";
import { fallbackExchangeRateState, resolveEffectiveRate, type EffectiveRateMode } from "../../../core/exchange-rate";
import {
  callCacheHitRate,
  estimateCacheHitPercent,
  formatGrokPercent,
  formatGrokReset,
  formatMoney,
  formatPercent,
  formatWholePercent,
  formatPlanBadge,
  formatResetCountdown,
  formatShortDate,
  formatTimestamp,
  formatTokens,
  resolveLanguage,
  selectPeriodSpend,
  type ResolvedLanguage,
} from "../../../core/format";
import { thresholdLevel } from "../../../core/thresholds";
import {
  DEFAULT_EXTENSION_CONFIG,
  DISPLAY_CURRENCIES,
  ErrorCode,
  UsageSourceId,
  type AggregatedTokenUsage,
  type DisplayCurrency,
  type ExchangeRateState,
  type ExtensionConfig,
  type ModelTokenUsage,
  type Money,
  type OnDemandSnapshot,
  type PoolSnapshot,
  type UsageCallEvent,
  type UsageSnapshot,
} from "../../../core/types";
import type { ExtensionToWebviewMessage } from "../protocol";
import { LANGUAGE_OPTIONS, messages, sourceLabel, type Copy } from "../../../locales";
import type { VsCodeApi } from "./vscode";

type DashboardTab = "live" | "stats" | "calls" | "controls";
type CallMode = "steps" | "summary";

const ALL_FILTER = "all";
const NO_CONVERSATION = "__none__";
const EMPTY_EVENTS: readonly UsageCallEvent[] = [];
type Tone = "normal" | "warning" | "danger" | "muted";
type FormatAmount = (money: Money | null) => string | null;

export function App({ vscode }: { vscode: VsCodeApi }) {
  const [snapshot, setSnapshot] = useState<UsageSnapshot | null>(null);
  const [config, setConfig] = useState<ExtensionConfig>(DEFAULT_EXTENSION_CONFIG);
  const [diagnosis, setDiagnosis] = useState<AuthDiagnosis | null>(null);
  const [loading, setLoading] = useState(false);
  const [browserLoginActive, setBrowserLoginActive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<ErrorCode | null>(null);
  const errorCodeRef = useRef<ErrorCode | null>(null);
  const [pollSeconds, setPollSeconds] = useState(String(DEFAULT_EXTENSION_CONFIG.pollIntervalSeconds));
  const [exchangeRates, setExchangeRates] = useState<ExchangeRateState>(() => fallbackExchangeRateState(null));
  const [updatingRates, setUpdatingRates] = useState(false);
  const updatingRatesRef = useRef(false);
  const [tab, setTab] = useState<DashboardTab>("live");

  useEffect(() => {
    const onMessage = (event: MessageEvent<ExtensionToWebviewMessage>) => {
      const message = event.data;
      if (!message || typeof message !== "object" || !("type" in message)) return;
      if (message.type === "snapshot") {
        setSnapshot(message.snapshot);
        setError(null);
        errorCodeRef.current = null;
        setErrorCode(null);
      } else if (message.type === "config") {
        setConfig(message.config);
        setPollSeconds(String(message.config.pollIntervalSeconds));
      } else if (message.type === "exchangeRates") {
        setExchangeRates(message.state);
        if (updatingRatesRef.current) setError(null);
        updatingRatesRef.current = false;
        setUpdatingRates(false);
      } else if (message.type === "diagnosis") {
        setDiagnosis(message.diagnosis);
        if (message.diagnosis.source !== "none" && errorCodeRef.current === ErrorCode.AuthRequired) {
          errorCodeRef.current = null;
          setError(null);
          setErrorCode(null);
        }
      } else if (message.type === "loading") {
        setLoading(message.active);
      } else if (message.type === "browserLoginState") {
        setBrowserLoginActive(message.active);
      } else if (message.type === "error") {
        setError(message.message);
        errorCodeRef.current = message.code;
        setErrorCode(message.code);
        updatingRatesRef.current = false;
        setUpdatingRates(false);
      }
    };
    window.addEventListener("message", onMessage);
    vscode.postMessage({ type: "ready" });
    return () => window.removeEventListener("message", onMessage);
  }, [vscode]);

  const language = resolveLanguage(config.language, navigator.language);
  const text = messages(language);
  const resolvedRate = resolveEffectiveRate(config.currency, exchangeRates);
  const formatAmount: FormatAmount = (money) => formatMoney(money, config.currency, resolvedRate.rate);
  const now = new Date();
  const signedIn = isSignedIn(diagnosis);
  const needsAuth = diagnosis !== null && !signedIn;
  const showSignedOut = diagnosis?.source === "none" || errorCode === ErrorCode.AuthRequired;

  return (
    <main class="app">
      <header class="topbar">
        <div class="identity min-w-0">
          <span class="capsule">{snapshot ? formatPlanBadge(snapshot, language, { currency: config.currency, rate: resolvedRate.rate }) : text.unavailable}</span>
          <AuthCapsule
            diagnosis={diagnosis}
            signedIn={signedIn}
            text={text}
            onSync={() => vscode.postMessage({ type: "syncIdeAuth" })}
          />
          {snapshot?.stale ? <span class="capsule stale-pill">{text.stale}</span> : null}
          {snapshot ? <span class="hint">{text.synced} {formatTimestamp(snapshot.fetchedAt, language)}</span> : null}
        </div>
        <div class="header-actions">
          <button
            class="primary refresh-now"
            type="button"
            disabled={loading}
            aria-busy={loading}
            onClick={() => vscode.postMessage({ type: "refresh" })}
          >
            <RefreshIcon />
            <span>{loading ? text.refreshing : text.refresh}</span>
          </button>
          <button
            class={needsAuth ? "attention" : ""}
            type="button"
            disabled={loading}
            onClick={() => vscode.postMessage({ type: "syncIdeAuth" })}
          >
            {loading ? "…" : text.syncIdeAuth}
          </button>
        </div>
      </header>
      {error ? <p class="error-banner" role="alert">{error}</p> : null}
      <nav class="tabs" role="tablist" aria-label={text.tabsLabel}>
        <TabButton id="live" current={tab} label={text.tabLive} onSelect={setTab} />
        <TabButton id="stats" current={tab} label={text.tabStats} onSelect={setTab} />
        <TabButton id="calls" current={tab} label={`${text.tabCalls} (${callCountLabel(snapshot)})`} onSelect={setTab} />
        <TabButton id="controls" current={tab} label={text.tabControls} onSelect={setTab} />
      </nav>
      {tab === "live" ? (
        <LiveTab
          snapshot={snapshot}
          language={language}
          text={text}
          now={now}
          formatAmount={formatAmount}
          signedOut={showSignedOut ? (
            <SignedOutCard
              vscode={vscode}
              text={text}
              loading={loading}
              browserLoginActive={browserLoginActive}
              source={diagnosis?.source}
            />
          ) : null}
        />
      ) : null}
      {tab === "stats" ? <StatsTab snapshot={snapshot} text={text} formatAmount={formatAmount} /> : null}
      {tab === "calls" ? <CallsTab snapshot={snapshot} text={text} formatAmount={formatAmount} /> : null}
      {tab === "controls" ? (
        <ControlsTab
          vscode={vscode}
          snapshot={snapshot}
          config={config}
          diagnosis={diagnosis}
          loading={loading}
          language={language}
          text={text}
          pollSeconds={pollSeconds}
          onPollInput={setPollSeconds}
          exchangeRates={exchangeRates}
          rate={resolvedRate.rate}
          rateMode={resolvedRate.mode}
          updatingRates={updatingRates}
          browserLoginActive={browserLoginActive}
          onUpdatingRates={(active) => {
            updatingRatesRef.current = active;
            setUpdatingRates(active);
          }}
        />
      ) : null}
    </main>
  );
}

function LiveTab({
  snapshot,
  language,
  text,
  now,
  formatAmount,
  signedOut,
}: {
  snapshot: UsageSnapshot | null;
  language: ResolvedLanguage;
  text: Copy;
  now: Date;
  formatAmount: FormatAmount;
  signedOut: ComponentChildren;
}) {
  const spend = snapshot ? selectPeriodSpend(snapshot) : { cents: null, source: "none" as const };
  const spendText = spend.cents == null ? "--" : formatAmount({ cents: spend.cents, currency: "USD" }) ?? "--";
  const includedText = formatAmount(snapshot?.pools.overall.includedSpend ?? null);
  const bonusText = formatAmount(snapshot?.pools.overall.bonusSpend ?? null);
  const spendHint = spend.source === "totalSpend" && includedText && bonusText
    ? `${text.includedPlusBonus} ${includedText} + ${bonusText}`
    : spend.source === "totalSpend"
      ? text.totalSpendHint
      : spend.source === "includedSpend"
        ? text.includedSpendHint
        : spend.source === "modelUsage"
          ? text.modelSpendHint
          : text.spendUnknown;
  const grokPercent = snapshot?.grokWeekly?.percentUsed ?? null;
  const grokValue = snapshot?.grokWeekly && grokPercent != null ? formatGrokPercent(grokPercent) : "--";
  const start = formatShortDate(snapshot?.cycle.periodStart ?? null, language);
  const end = formatShortDate(snapshot?.cycle.periodEnd ?? snapshot?.cycle.resetAt ?? null, language);
  const grants = snapshot?.creditGrants ?? null;

  return (
    <div class="stack" role="tabpanel">
      {signedOut}
      {signedOut && !snapshot ? null : (
      <>
      <section class="metric-grid">
        <MetricCard
          label={text.cursorModels}
          value={formatWholePercent(snapshot?.pools.cursorModels.percentUsed ?? null)}
          hint={text.cursorHint}
          tone={percentTone(snapshot?.pools.cursorModels.percentUsed ?? null)}
        />
        <MetricCard
          label={text.otherModels}
          value={formatWholePercent(snapshot?.pools.otherModels.percentUsed ?? null)}
          hint={text.otherHint}
          tone={percentTone(snapshot?.pools.otherModels.percentUsed ?? null)}
        />
        <MetricCard label={text.grok} value={grokValue} hint={text.weekly} tone={percentTone(snapshot?.grokWeekly ? grokPercent : null)} />
        <MetricCard label={text.periodSpend} value={spendText} hint={spendHint} tone="muted" />
      </section>
      <section class="card">
        <div class="section-head">
          <h2>{text.quota}</h2>
          <span class="hint">{start && end ? `${start} – ${end}` : text.unavailable}</span>
        </div>
        <QuotaRow
          name={text.cursorModels}
          amount={poolAmount(snapshot?.pools.cursorModels ?? null, formatAmount)}
          meta={usageMeta(now, snapshot?.cycle.resetAt ?? null, snapshot?.pools.cursorModels.percentUsed ?? null, language, text)}
          percent={snapshot?.pools.cursorModels.percentUsed ?? null}
        />
        <QuotaRow
          name={text.otherModels}
          amount={poolAmount(snapshot?.pools.otherModels ?? null, formatAmount)}
          meta={usageMeta(now, snapshot?.cycle.resetAt ?? null, snapshot?.pools.otherModels.percentUsed ?? null, language, text)}
          percent={snapshot?.pools.otherModels.percentUsed ?? null}
        />
        <QuotaRow
          name={text.grokWeekly}
          amount={snapshot?.grokWeekly ? snapshot.grokWeekly.planLabel ?? "" : "--"}
          meta={snapshot?.grokWeekly
            ? grokUsageMeta(now, snapshot.grokWeekly.resetsAt, snapshot.grokWeekly.percentUsed, language, text)
            : `${text.noQuota} · ${text.usedMeta.replace("{percent}", "--")}`}
          percent={snapshot?.grokWeekly?.percentUsed ?? null}
        />
        <QuotaRow
          name={text.onDemand}
          amount={onDemandAmount(snapshot?.onDemand ?? null, text, formatAmount)}
          meta={usageMeta(now, snapshot?.cycle.resetAt ?? null, onDemandPercent(snapshot?.onDemand ?? null), language, text)}
          percent={onDemandPercent(snapshot?.onDemand ?? null)}
        />
      </section>
      {grants && grants.length > 0 ? (
        <section class="card">
          <h2>{text.credits}</h2>
          {grants.map((grant) => (
            <div class="quota-row" key={grant.id}>
              <div class="quota-head">
                <div class="min-w-0">
                  <div class="quota-name">{grant.label}</div>
                  <div class="quota-amount">{formatAmount(grant.remaining) ?? "--"}</div>
                </div>
                <div class="quota-meta">{grant.expiresAt ? formatResetCountdown(now, grant.expiresAt, language) : ""}</div>
              </div>
            </div>
          ))}
        </section>
      ) : null}
      </>
      )}
    </div>
  );
}

function StatsTab({ snapshot, text, formatAmount }: { snapshot: UsageSnapshot | null; text: Copy; formatAmount: FormatAmount }) {
  const usage = snapshot?.modelUsage ?? null;
  const hit = usage
    ? estimateCacheHitPercent(usage.totalInputTokens, usage.totalCacheReadTokens, usage.totalCacheWriteTokens)
    : null;
  return (
    <div class="stack" role="tabpanel">
      {usage == null ? <section class="card"><h2>{text.modelUsage}</h2><p class="empty">{text.modelUsageEmpty}</p></section> : (
        <>
          <section class="stat-grid">
            <StatTile label={text.totalTokens} value={formatTokens(usage.totalTokens)} />
            <StatTile label={text.inputTokens} value={formatTokens(usage.totalInputTokens)} />
            <StatTile label={text.outputTokens} value={formatTokens(usage.totalOutputTokens)} />
            <StatTile label={text.cacheRead} value={formatTokens(usage.totalCacheReadTokens)} />
            <StatTile label={text.cacheWrite} value={formatTokens(usage.totalCacheWriteTokens)} />
            <StatTile label={text.cacheHit} value={hit == null ? "--" : formatPercent(hit)} />
            <StatTile label={text.totalCost} value={formatAmount(usage.totalCost) ?? "--"} />
          </section>
          <ModelShareCard usage={usage} text={text} detailed={false} limit={6} title={text.topModels} formatAmount={formatAmount} />
        </>
      )}
    </div>
  );
}

function CallsTab({ snapshot, text, formatAmount }: { snapshot: UsageSnapshot | null; text: Copy; formatAmount: FormatAmount }) {
  const events = snapshot?.callEvents?.events ?? EMPTY_EVENTS;
  const failed = snapshot != null && snapshot.callEvents == null;
  const [mode, setMode] = useState<CallMode>("steps");
  const [conversationId, setConversationId] = useState(ALL_FILTER);
  const [modelName, setModelName] = useState(ALL_FILTER);

  useEffect(() => {
    if (conversationId !== ALL_FILTER && !events.some((event) => conversationKey(event) === conversationId)) {
      setConversationId(ALL_FILTER);
    }
    if (modelName !== ALL_FILTER && !events.some((event) => event.model === modelName)) {
      setModelName(ALL_FILTER);
    }
  }, [events, conversationId, modelName]);

  const filtered = events.filter((event) => {
    if (conversationId !== ALL_FILTER && conversationKey(event) !== conversationId) return false;
    if (modelName !== ALL_FILTER && event.model !== modelName) return false;
    return true;
  });
  const rows = stepRows(filtered);
  const rollups = rollupCalls(filtered);
  const summary = summarizeCalls(filtered);
  const totalCalls = snapshot?.callEvents?.totalCount ?? events.length;
  const pageHint = totalCalls > events.length
    ? text.latestCalls.replace("{shown}", String(events.length)).replace("{total}", String(totalCalls))
    : null;
  const emptyLabel = events.length === 0 ? text.callEventsEmpty : text.callFilterEmpty;

  return (
    <div class="stack" role="tabpanel">
      <section class="card">
        <div class="call-toolbar">
          <div class="tabs" role="tablist" aria-label={text.tabCalls}>
            <button class="tab" type="button" role="tab" aria-selected={mode === "steps"} onClick={() => setMode("steps")}>
              {text.stepView} ({filtered.length})
            </button>
            <button class="tab" type="button" role="tab" aria-selected={mode === "summary"} onClick={() => setMode("summary")}>
              {text.rollupView}
            </button>
          </div>
          <div class="call-filters">
            <select
              aria-label={text.allConversations}
              value={conversationId}
              onChange={(event) => setConversationId((event.currentTarget as HTMLSelectElement).value)}
            >
              <option value={ALL_FILTER}>{text.allConversations}</option>
              {conversationChoices(events).map((item) => (
                <option key={item.id} value={item.id}>
                  {item.id === NO_CONVERSATION ? text.noConversation : item.id.slice(0, 8)} ({item.count})
                </option>
              ))}
            </select>
            <select
              aria-label={text.allModels}
              value={modelName}
              onChange={(event) => setModelName((event.currentTarget as HTMLSelectElement).value)}
            >
              <option value={ALL_FILTER}>{text.allModels}</option>
              {modelChoices(events).map((name) => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
          </div>
        </div>
        <CallSummary summary={summary} text={text} formatAmount={formatAmount} />
        {pageHint ? <p class="hint">{pageHint}</p> : null}
        {mode === "steps" ? (
          failed ? <p class="empty">{text.callEventsFailed}</p>
            : rows.length === 0 ? <p class="empty">{emptyLabel}</p>
              : <CallTable rows={rows} text={text} formatAmount={formatAmount} />
        ) : (
          <>
            <h2 class="call-subtitle">{text.callRollup}</h2>
            {failed ? <p class="empty">{text.callEventsFailed}</p>
              : rollups.length === 0 ? <p class="empty">{emptyLabel}</p>
                : <RollupTable rows={rollups} text={text} formatAmount={formatAmount} />}
          </>
        )}
      </section>
      {mode === "summary" ? (
        snapshot?.modelUsage
          ? <ModelShareCard usage={snapshot.modelUsage} text={text} detailed limit={null} title={text.periodModelUsage} formatAmount={formatAmount} />
          : <section class="card"><h2>{text.periodModelUsage}</h2><p class="empty">{text.modelUsageEmpty}</p></section>
      ) : null}
    </div>
  );
}

function CallTable({ rows, text, formatAmount }: { rows: readonly StepRow[]; text: Copy; formatAmount: FormatAmount }) {
  return (
    <div class="call-table-wrap">
      <table class="call-table">
        <thead>
          <tr>
            <th>{text.colStep}</th>
            <th>{text.colTime}</th>
            <th>{text.colModel}</th>
            <th class="num">{text.totalTokens}</th>
            <th>{text.colTokenMix}</th>
            <th>{text.colCache}</th>
            <th class="num">{text.colCost}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const event = row.event;
            const mix = `${formatCompact(event.inputTokens)} / ${formatCompact(event.cacheWriteTokens)} / ${formatCompact(event.outputTokens)}`;
            return (
              <tr key={`${event.id}-${row.step}`}>
                <td>
                  <div class="step-cell">
                    <span class="step-no">#{row.step}</span>
                    <span class="model-chip" style={{ background: modelColor(event.model) }}>{modelShortLabel(event.model)}</span>
                  </div>
                </td>
                <td class="num">{formatClock(event.timestamp)}</td>
                <td class="model-full">
                  {event.model}
                  {event.tokenBased === false ? <span class="non-token">{text.nonToken}</span> : null}
                </td>
                <td class="num total-token" title={String(event.totalTokens)}>{formatTokens(event.totalTokens)}</td>
                <td class="num" title={`${event.inputTokens} / ${event.cacheWriteTokens} / ${event.outputTokens}`}>{mix}</td>
                <td class={`num ${cacheClass(event.cacheHitRate)}`}>{cacheText(event.cacheHitRate)}</td>
                <td class="num cost">{formatCallCost(event.cost, formatAmount)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function RollupTable({ rows, text, formatAmount }: { rows: readonly CallRollup[]; text: Copy; formatAmount: FormatAmount }) {
  return (
    <div class="call-table-wrap">
      <table class="call-table">
        <thead>
          <tr>
            <th>{text.colConversation}</th>
            <th>{text.colModel}</th>
            <th class="num">{text.colCalls}</th>
            <th class="num">{text.totalTokens}</th>
            <th>{text.colTokenMix}</th>
            <th>{text.colCache}</th>
            <th class="num">{text.colCost}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const rate = callCacheHitRate(row.inputTokens, row.cacheReadTokens, row.cacheWriteTokens);
            const mix = `${formatCompact(row.inputTokens)} / ${formatCompact(row.cacheWriteTokens)} / ${formatCompact(row.outputTokens)}`;
            const conversation = row.conversationId ? row.conversationId.slice(0, 8) : text.noConversation;
            return (
              <tr key={row.key}>
                <td class="model-full" title={row.conversationId ?? text.noConversation}>{conversation}</td>
                <td>
                  <div class="step-cell">
                    <span class="model-chip" style={{ background: modelColor(row.model) }}>{modelShortLabel(row.model)}</span>
                    <span class="model-full">{row.model}</span>
                  </div>
                </td>
                <td class="num">{row.count}</td>
                <td class="num total-token" title={String(row.totalTokens)}>{formatTokens(row.totalTokens)}</td>
                <td class="num" title={`${row.inputTokens} / ${row.cacheWriteTokens} / ${row.outputTokens}`}>{mix}</td>
                <td class={`num ${cacheClass(rate)}`}>{cacheText(rate)}</td>
                <td class="num cost">{formatCallCost(row.cost, formatAmount)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ControlsTab({
  vscode,
  snapshot,
  config,
  diagnosis,
  loading,
  language,
  text,
  pollSeconds,
  onPollInput,
  exchangeRates,
  rate,
  rateMode,
  updatingRates,
  browserLoginActive,
  onUpdatingRates,
}: {
  vscode: VsCodeApi;
  snapshot: UsageSnapshot | null;
  config: ExtensionConfig;
  diagnosis: AuthDiagnosis | null;
  loading: boolean;
  language: ResolvedLanguage;
  text: Copy;
  pollSeconds: string;
  onPollInput(value: string): void;
  exchangeRates: ExchangeRateState;
  rate: number;
  rateMode: EffectiveRateMode;
  updatingRates: boolean;
  browserLoginActive: boolean;
  onUpdatingRates(active: boolean): void;
}) {
  const updated = exchangeRates.updatedAt ? formatTimestamp(exchangeRates.updatedAt, language) : text.rateNever;
  return (
    <div class="stack" role="tabpanel">
      <section class="card">
        <h2>{text.currencyCard}</h2>
        <div class="settings-grid">
          <label class="field">{text.displayCurrency}
            <select
              value={config.currency}
              aria-label={text.displayCurrency}
              onChange={(event) => {
                const value = (event.currentTarget as HTMLSelectElement).value;
                if (isDisplayCurrencyValue(value)) {
                  vscode.postMessage({ type: "updateConfig", config: { currency: value } });
                }
              }}
            >
              {DISPLAY_CURRENCIES.map((code) => (
                <option key={code} value={code}>{code}</option>
              ))}
            </select>
          </label>
        </div>
        <div class="kv">
          <div>
            <span>{text.effectiveRate}</span>
            <strong>{formatRateQuote(config.currency, rate)}</strong>
          </div>
          <div>
            <span>{text.rateSource}</span>
            <span class={`pill ${rateModeClass(rateMode)}`}><span class="health">{rateModeText(rateMode, text)}</span></span>
          </div>
          <div>
            <span>{text.rateUpdated}</span>
            <strong>{updated}</strong>
          </div>
        </div>
        <div class="button-row">
          <button
            class="primary"
            type="button"
            disabled={updatingRates}
            aria-busy={updatingRates}
            onClick={() => {
              onUpdatingRates(true);
              vscode.postMessage({ type: "updateExchangeRates" });
            }}
          >
            {updatingRates ? text.updatingRates : text.updateRates}
          </button>
        </div>
      </section>
      <section class="card">
        <h2>{text.authCard}</h2>
        <div class="kv">
          <div><span>{text.sourceLabel}</span><strong>{sourceText(diagnosis?.source, text)}</strong></div>
          <div><span>{text.email}</span><strong>{diagnosis?.emailMasked ?? "--"}</strong></div>
          <div><span>{text.authStatus}</span><strong>{authStatusText(diagnosis, text)}</strong></div>
        </div>
        {diagnosis?.failureMessage ? <p class="empty">{diagnosis.failureMessage}</p> : null}
        <AuthActions
          vscode={vscode}
          text={text}
          loading={loading}
          browserLoginActive={browserLoginActive}
          source={diagnosis?.source}
        />
      </section>
      <section class="card">
        <h2>{text.endpoints}</h2>
        {snapshot ? (
          <div class="endpoint-list">
            {Object.values(UsageSourceId).map((id) => {
              const health = snapshot.sources[id].health;
              return (
                <span class={`pill ${health}`} key={id}>
                  <span>{sourceLabel(id)}</span>
                  <span class="health">{health}</span>
                </span>
              );
            })}
          </div>
        ) : <p class="empty">{text.unavailable}</p>}
      </section>
      <section class="card">
        <h2>{text.settingsTitle}</h2>
        <div class="settings-grid">
          <label class="field">{text.poll}
            <input
              type="number"
              min={15}
              max={900}
              value={pollSeconds}
              aria-label={text.poll}
              onInput={(event) => onPollInput((event.currentTarget as HTMLInputElement).value)}
              onChange={(event) => {
                const seconds = Number((event.currentTarget as HTMLInputElement).value);
                if (Number.isFinite(seconds)) vscode.postMessage({ type: "updateConfig", config: { pollIntervalSeconds: seconds } });
              }}
            />
            <span>{text.pollHint}</span>
          </label>
          <label class="field">{text.language}
            <select
              value={config.language}
              aria-label={text.language}
              onChange={(event) => {
                const value = (event.currentTarget as HTMLSelectElement).value;
                if (isDisplayLanguage(value)) {
                  vscode.postMessage({ type: "updateConfig", config: { language: value } });
                }
              }}
            >
              <option value="auto">{text.auto}</option>
              {LANGUAGE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
        </div>
      </section>
    </div>
  );
}

function TabButton({
  id,
  current,
  label,
  onSelect,
}: {
  id: DashboardTab;
  current: DashboardTab;
  label: string;
  onSelect(tab: DashboardTab): void;
}) {
  const selected = current === id;
  return (
    <button class="tab" type="button" role="tab" aria-selected={selected} onClick={() => onSelect(id)}>
      {label}
    </button>
  );
}

function SignedOutCard({
  vscode,
  text,
  loading,
  browserLoginActive,
  source,
}: {
  vscode: VsCodeApi;
  text: Copy;
  loading: boolean;
  browserLoginActive: boolean;
  source: AuthSource | undefined;
}) {
  return (
    <section class="card signed-out">
      <h2>{text.signedOutTitle}</h2>
      <p class="empty">{text.signedOutHint}</p>
      <AuthActions
        vscode={vscode}
        text={text}
        loading={loading}
        browserLoginActive={browserLoginActive}
        source={source}
      />
    </section>
  );
}

function AuthActions({
  vscode,
  text,
  loading,
  browserLoginActive,
  source,
}: {
  vscode: VsCodeApi;
  text: Copy;
  loading: boolean;
  browserLoginActive: boolean;
  source: AuthSource | undefined;
}) {
  return (
    <div class="button-row">
      <button type="button" disabled={loading || browserLoginActive} onClick={() => vscode.postMessage({ type: "syncIdeAuth" })}>
        {text.syncIdeAuth}
      </button>
      {browserLoginActive ? (
        <>
          <span class="hint">{text.browserLoginWaiting}</span>
          <button type="button" onClick={() => vscode.postMessage({ type: "cancelBrowserLogin" })}>
            {text.cancelBrowserLogin}
          </button>
        </>
      ) : (
        <button class="primary" type="button" disabled={loading} onClick={() => vscode.postMessage({ type: "browserLogin" })}>
          {text.browserLogin}
        </button>
      )}
      {source === "browser_oauth" ? (
        <button class="subtle" type="button" disabled={loading || browserLoginActive} onClick={() => vscode.postMessage({ type: "signOutBrowserAuth" })}>
          {text.signOutBrowserAuth}
        </button>
      ) : null}
    </div>
  );
}

function AuthCapsule({
  diagnosis,
  signedIn,
  text,
  onSync,
}: {
  diagnosis: AuthDiagnosis | null;
  signedIn: boolean;
  text: Copy;
  onSync(): void;
}) {
  if (!diagnosis) {
    return (
      <span class="status-pill">
        <span class="status-dot" />
        {text.checkingAuth}
      </span>
    );
  }
  const email = diagnosis.emailMasked ? ` · ${diagnosis.emailMasked}` : "";
  if (!signedIn) {
    return (
      <button class="status-pill action" type="button" onClick={onSync}>
        <span class="status-dot warn" />
        {text.signedOut}
      </button>
    );
  }
  return (
    <span class="status-pill">
      <span class="status-dot ok" />
      {text.connected} · {sourceText(diagnosis.source, text)}{email}
    </span>
  );
}

function MetricCard({ label, value, hint, tone }: { label: string; value: string; hint: string; tone: Tone }) {
  return (
    <section class="card metric min-w-0">
      <h3 class="metric-label">{label}</h3>
      <p class={`metric-value tone-${tone}`}>{value}</p>
      <p class="hint">{hint}</p>
    </section>
  );
}

function StatTile({ label, value }: { label: string; value: string }) {
  return (
    <section class="card min-w-0">
      <h3>{label}</h3>
      <p class="stat-value">{value}</p>
    </section>
  );
}

function QuotaRow({ name, amount, meta, percent }: { name: string; amount: string; meta: string; percent: number | null }) {
  const tone = percentTone(percent);
  const width = percent == null ? 0 : Math.max(0, Math.min(percent, 100));
  return (
    <div class="quota-row">
      <div class="quota-head">
        <div class="min-w-0">
          <div class="quota-name">{name}</div>
          {amount ? <div class="quota-amount">{amount}</div> : null}
        </div>
        <div class="quota-meta">{meta}</div>
      </div>
      <div class="track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined} aria-label={name}>
        <div class={`fill fill-${tone}`} style={{ width: `${width}%` }} />
      </div>
    </div>
  );
}

function ModelShareCard({
  usage,
  text,
  detailed,
  limit,
  title,
  formatAmount,
}: {
  usage: AggregatedTokenUsage;
  text: Copy;
  detailed: boolean;
  limit: number | null;
  title: string;
  formatAmount: FormatAmount;
}) {
  const ranked = rankModels(usage.models);
  const visible = limit == null ? ranked : ranked.slice(0, limit);
  const basis = usageShareBasis(usage);
  return (
    <section class="card">
      <h2>{title}</h2>
      {visible.length === 0 ? <p class="empty">{text.modelUsageNone}</p> : visible.map((model, index) => (
        <ModelBlock key={`${model.model}-${index}`} model={model} text={text} basis={basis} detailed={detailed} formatAmount={formatAmount} />
      ))}
    </section>
  );
}

function ModelBlock({
  model,
  text,
  basis,
  detailed,
  formatAmount,
}: {
  model: ModelTokenUsage;
  text: Copy;
  basis: { kind: "cost" | "tokens"; total: number };
  detailed: boolean;
  formatAmount: FormatAmount;
}) {
  const value = basis.kind === "cost" ? model.cost?.cents ?? 0 : model.totalTokens;
  const share = basis.total > 0 ? Math.max(0, Math.min(100, (value / basis.total) * 100)) : 0;
  return (
    <div class="model-block">
      <div class="model-head">
        <div class="min-w-0">
          <h3 class="model-name">{model.model}</h3>
          <p class="quota-amount">{formatTokens(model.totalTokens)}</p>
        </div>
        <p class="model-cost">{formatAmount(model.cost) ?? "--"}</p>
      </div>
      <div class="track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share)} aria-label={model.model}>
        <div class="fill fill-normal" style={{ width: `${share}%` }} />
      </div>
      {detailed ? (
        <div class="chips">
          <span class="chip">{text.inTokens} {formatTokens(model.inputTokens)}</span>
          <span class="chip">{text.outTokens} {formatTokens(model.outputTokens)}</span>
          <span class="chip">{text.cacheReadShort} {formatTokens(model.cacheReadTokens)}</span>
          <span class="chip">{text.cacheWriteShort} {formatTokens(model.cacheWriteTokens)}</span>
        </div>
      ) : null}
    </div>
  );
}

function RefreshIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <path d="M21 3v6h-6" />
    </svg>
  );
}

function isSignedIn(diagnosis: AuthDiagnosis | null): boolean {
  if (!diagnosis || diagnosis.source === "none") return false;
  return diagnosis.accessTokenPresent || diagnosis.sessionCookiePresent;
}

function authStatusText(diagnosis: AuthDiagnosis | null, text: Copy): string {
  if (!diagnosis) return text.sourceNone;
  if (diagnosis.refreshFailed) return text.authReSignIn;
  if (!isSignedIn(diagnosis)) return text.sourceNone;
  if (diagnosis.remainingMs != null && diagnosis.remainingMs <= 0) return text.authReSignIn;
  return text.authValid;
}

function sourceText(source: AuthSource | undefined, text: Copy): string {
  switch (source) {
    case "local_db":
      return text.sourceLocal;
    case "cursor_cli":
      return text.sourceCli;
    case "grok_bot":
      return text.sourceGrokBot;
    case "browser_oauth":
      return text.sourceBrowser;
    default:
      return text.sourceNone;
  }
}

function percentTone(percent: number | null): Tone {
  if (percent == null || !Number.isFinite(percent)) return "muted";
  return thresholdLevel(percent);
}

function usageMeta(
  now: Date,
  resetAt: string | null,
  percent: number | null,
  language: ResolvedLanguage,
  text: Copy,
): string {
  const reset = formatResetCountdown(now, resetAt, language);
  const used = percent == null ? "--" : formatWholePercent(percent);
  return `${reset} · ${text.usedMeta.replace("{percent}", used)}`;
}

function grokUsageMeta(
  now: Date,
  resetAt: string | null,
  percent: number | null,
  language: ResolvedLanguage,
  text: Copy,
): string {
  const reset = formatGrokReset(now, resetAt, language);
  const used = percent == null ? "--" : formatGrokPercent(percent);
  return `${reset} · ${text.usedMeta.replace("{percent}", used)}`;
}

function poolAmount(pool: PoolSnapshot | null, formatAmount: FormatAmount): string {
  if (!pool) return "";
  const spend = formatAmount(pool.includedSpend);
  const limit = formatAmount(pool.limit);
  const bonus = formatAmount(pool.bonusSpend);
  if (spend && limit) return bonus ? `${spend} / ${limit} + ${bonus}` : `${spend} / ${limit}`;
  return spend ?? limit ?? "";
}

function onDemandAmount(demand: OnDemandSnapshot | null, text: Copy, formatAmount: FormatAmount): string {
  if (!demand) return text.noLimit;
  const parts = [
    moneyPair(text.individual, demand.individualUsed, demand.individualLimit, formatAmount),
    moneyPair(text.pooled, demand.pooledUsed, demand.pooledLimit, formatAmount),
  ].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(" · ") : text.noLimit;
}

function moneyPair(label: string, used: Money | null, limit: Money | null, formatAmount: FormatAmount): string | null {
  if (!used && !limit) return null;
  return `${label} ${formatAmount(used) ?? "--"} / ${formatAmount(limit) ?? "--"}`;
}

function onDemandPercent(demand: OnDemandSnapshot | null): number | null {
  if (!demand) return null;
  const individual = moneyPercent(demand.individualUsed, demand.individualLimit);
  const pooled = moneyPercent(demand.pooledUsed, demand.pooledLimit);
  if (individual == null) return pooled;
  if (pooled == null) return individual;
  return Math.max(individual, pooled);
}

function moneyPercent(used: Money | null, limit: Money | null): number | null {
  if (!used || !limit || limit.cents <= 0) return null;
  return (used.cents / limit.cents) * 100;
}

function rankModels(models: readonly ModelTokenUsage[]): ModelTokenUsage[] {
  return [...models].sort((left, right) => {
    const cost = (right.cost?.cents ?? -1) - (left.cost?.cents ?? -1);
    if (cost !== 0) return cost;
    return right.totalTokens - left.totalTokens;
  });
}

function usageShareBasis(usage: AggregatedTokenUsage): { kind: "cost" | "tokens"; total: number } {
  if (usage.totalCost && usage.totalCost.cents > 0) return { kind: "cost", total: usage.totalCost.cents };
  return { kind: "tokens", total: usage.totalTokens };
}

interface StepRow {
  readonly event: UsageCallEvent;
  readonly step: number;
}

interface CallRollup {
  readonly key: string;
  readonly conversationId: string | null;
  readonly model: string;
  readonly count: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly totalTokens: number;
  readonly cost: Money | null;
}

interface CallSummaryData {
  readonly count: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly totalTokens: number;
  readonly cost: Money | null;
}

function conversationKey(event: UsageCallEvent): string {
  return event.conversationId ?? NO_CONVERSATION;
}

function conversationChoices(events: readonly UsageCallEvent[]): { id: string; count: number }[] {
  const groups = new Map<string, { count: number; latest: number }>();
  for (const event of events) {
    const id = conversationKey(event);
    const current = groups.get(id) ?? { count: 0, latest: 0 };
    groups.set(id, { count: current.count + 1, latest: Math.max(current.latest, eventTime(event)) });
  }
  return [...groups.entries()]
    .sort((left, right) => right[1].latest - left[1].latest || right[1].count - left[1].count)
    .map(([id, info]) => ({ id, count: info.count }));
}

function modelChoices(events: readonly UsageCallEvent[]): string[] {
  return [...new Set(events.map((event) => event.model))].sort((left, right) => left.localeCompare(right));
}

function stepRows(events: readonly UsageCallEvent[]): StepRow[] {
  const chronological = events.map((event, index) => ({ event, index }));
  chronological.sort((left, right) => {
    const delta = eventTime(left.event) - eventTime(right.event);
    return delta !== 0 ? delta : left.index - right.index;
  });
  return chronological.map((item, index) => ({ event: item.event, step: index + 1 })).reverse();
}

function rollupCalls(events: readonly UsageCallEvent[]): CallRollup[] {
  const grouped = new Map<string, CallRollup>();
  for (const event of events) {
    const key = `${event.conversationId ?? ""}\0${event.model}`;
    const current = grouped.get(key);
    if (!current) {
      grouped.set(key, {
        key,
        conversationId: event.conversationId,
        model: event.model,
        count: 1,
        inputTokens: event.inputTokens,
        outputTokens: event.outputTokens,
        cacheReadTokens: event.cacheReadTokens,
        cacheWriteTokens: event.cacheWriteTokens,
        totalTokens: event.totalTokens,
        cost: event.cost,
      });
      continue;
    }
    grouped.set(key, {
      ...current,
      count: current.count + 1,
      inputTokens: current.inputTokens + event.inputTokens,
      outputTokens: current.outputTokens + event.outputTokens,
      cacheReadTokens: current.cacheReadTokens + event.cacheReadTokens,
      cacheWriteTokens: current.cacheWriteTokens + event.cacheWriteTokens,
      totalTokens: current.totalTokens + event.totalTokens,
      cost: addMoney(current.cost, event.cost),
    });
  }
  return [...grouped.values()].sort((left, right) => {
    const byCost = (right.cost?.cents ?? -1) - (left.cost?.cents ?? -1);
    if (byCost !== 0) return byCost;
    return tokenTotal(right) - tokenTotal(left);
  });
}

function tokenTotal(row: Pick<CallRollup, "totalTokens">): number {
  return row.totalTokens;
}

function summarizeCalls(events: readonly UsageCallEvent[]): CallSummaryData {
  return events.reduce<CallSummaryData>((summary, event) => ({
    count: summary.count + 1,
    inputTokens: summary.inputTokens + event.inputTokens,
    outputTokens: summary.outputTokens + event.outputTokens,
    cacheReadTokens: summary.cacheReadTokens + event.cacheReadTokens,
    cacheWriteTokens: summary.cacheWriteTokens + event.cacheWriteTokens,
    totalTokens: summary.totalTokens + event.totalTokens,
    cost: addMoney(summary.cost, event.cost),
  }), {
    count: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
    cost: null,
  });
}

function CallSummary({
  summary,
  text,
  formatAmount,
}: {
  summary: CallSummaryData;
  text: Copy;
  formatAmount: FormatAmount;
}) {
  return (
    <div class="call-summary" aria-label={text.callSummary}>
      <div class="call-summary-item">
        <span>{text.summaryCount}</span>
        <strong>{summary.count}</strong>
      </div>
      <div class="call-summary-item emphasis">
        <span>{text.totalTokens}</span>
        <strong title={String(summary.totalTokens)}>{formatTokens(summary.totalTokens)}</strong>
      </div>
      <div class="call-summary-item">
        <span>{text.summaryIn}</span>
        <strong title={String(summary.inputTokens)}>{formatTokens(summary.inputTokens)}</strong>
      </div>
      <div class="call-summary-item">
        <span>{text.summaryCacheWrite}</span>
        <strong title={String(summary.cacheWriteTokens)}>{formatTokens(summary.cacheWriteTokens)}</strong>
      </div>
      <div class="call-summary-item">
        <span>{text.summaryCacheRead}</span>
        <strong title={String(summary.cacheReadTokens)}>{formatTokens(summary.cacheReadTokens)}</strong>
      </div>
      <div class="call-summary-item">
        <span>{text.summaryOut}</span>
        <strong title={String(summary.outputTokens)}>{formatTokens(summary.outputTokens)}</strong>
      </div>
      <div class="call-summary-item">
        <span>{text.totalCost}</span>
        <strong>{formatAmount(summary.cost) ?? "--"}</strong>
      </div>
    </div>
  );
}

function addMoney(left: Money | null, right: Money | null): Money | null {
  if (!left && !right) return null;
  return { cents: (left?.cents ?? 0) + (right?.cents ?? 0), currency: "USD" };
}

function eventTime(event: UsageCallEvent): number {
  const parsed = Date.parse(event.timestamp);
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "--";
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function formatCompact(count: number): string {
  if (!Number.isFinite(count)) return "0";
  const sign = count < 0 ? "-" : "";
  const absolute = Math.abs(count);
  if (absolute >= 1_000_000) return `${sign}${trimOneDecimal(Math.round(absolute / 100_000) / 10)}m`;
  if (absolute >= 1_000) return `${sign}${trimOneDecimal(Math.round(absolute / 100) / 10)}k`;
  return `${sign}${Math.round(absolute)}`;
}

function trimOneDecimal(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function callCountLabel(snapshot: UsageSnapshot | null): string {
  const events = snapshot?.callEvents;
  if (!events) return "0";
  if (events.totalCount > events.events.length) return `${events.events.length}/${events.totalCount}`;
  return String(events.events.length);
}

function formatCallCost(cost: Money | null, formatAmount: FormatAmount): string {
  return formatAmount(cost) ?? "--";
}

function isDisplayCurrencyValue(value: string): value is DisplayCurrency {
  return (DISPLAY_CURRENCIES as readonly string[]).includes(value);
}

function formatRateQuote(currency: DisplayCurrency, rate: number): string {
  return `1 USD = ${formatRateNumber(rate)} ${currency}`;
}

function formatRateNumber(rate: number): string {
  if (!Number.isFinite(rate)) return "--";
  const rounded = Math.round((rate + 1e-8) * 10000) / 10000;
  const trimmed = rounded.toFixed(4).replace(/(\.\d*?[1-9])0+$/, "$1").replace(/\.0+$/, "");
  if (!trimmed.includes(".")) return `${trimmed}.00`;
  const [whole, fraction = ""] = trimmed.split(".");
  return `${whole}.${fraction.padEnd(2, "0")}`;
}

function rateModeText(mode: EffectiveRateMode, text: Copy): string {
  if (mode === "live") return text.sourceLive;
  if (mode === "fallback") return text.sourceFallback;
  return text.sourceBase;
}

function rateModeClass(mode: EffectiveRateMode): string {
  if (mode === "live") return "ok";
  if (mode === "fallback") return "degraded";
  return "unsupported";
}

function cacheText(rate: number | null): string {
  if (rate == null) return "--";
  return formatPercent(rate);
}

function cacheClass(rate: number | null): string {
  if (rate == null) return "cache-none";
  if (rate <= 0) return "cache-zero";
  if (rate >= 50) return "cache-good";
  return "cache-mid";
}

function modelShortLabel(model: string): string {
  const lower = model.toLowerCase();
  const known: readonly (readonly [string, string])[] = [
    ["composer", "Composer"],
    ["sonnet", "Sonnet"],
    ["opus", "Opus"],
    ["haiku", "Haiku"],
    ["grok", "Grok"],
    ["gemini", "Gemini"],
    ["gpt", "GPT"],
    ["claude", "Claude"],
    ["cursor", "Cursor"],
  ];
  for (const [needle, label] of known) {
    if (lower.includes(needle)) return label;
  }
  const head = model.split(/[-_\s]/)[0] ?? model;
  return head.slice(0, 8) || "Model";
}

function modelColor(model: string): string {
  const palette = ["#7ee787", "#79c0ff", "#d2a8ff", "#ffa657", "#ff7b72", "#56d4dd", "#e3b341", "#f778ba"];
  let hash = 0;
  for (const char of model) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return palette[hash % palette.length] ?? palette[0];
}
