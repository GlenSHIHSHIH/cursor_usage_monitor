import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { AuthDiagnosis, AuthSource } from "../../../auth/types";
import { isDisplayLanguage } from "../../../core/config";
import { fallbackExchangeRateState, resolveEffectiveRate, type EffectiveRateMode } from "../../../core/exchange-rate";
import {
  callCacheHitRate,
  computeCyclePacingPercent,
  estimateCacheHitPercent,
  formatBytes,
  formatDualMoney,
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
import { filterPeriodModelUsage } from "../../../core/merge-snapshot";
import {
  DEFAULT_EXTENSION_CONFIG,
  DISPLAY_CURRENCIES,
  ErrorCode,
  FONT_SCALES,
  LAYOUT_PRESETS,
  STATS_RANGE_PRESETS,
  UsageSourceId,
  type AggregatedTokenUsage,
  type DisplayCurrency,
  type ExchangeRateState,
  type ExtensionConfig,
  type FontScale,
  type LayoutPreset,
  type LayoutStructureConfig,
  type LocalSessionsSnapshot,
  type ModelTokenUsage,
  type Money,
  type MonthlyHistoryReport,
  type MonthlyUsageBar,
  type OnDemandSnapshot,
  type PoolSnapshot,
  type StatsRankingItem,
  type StatsRangePreset,
  type StatsReport,
  type ThemeAccent,
  type UsageCallEvent,
  type UsageSnapshot,
  type UsageTrendPoint,
  type VersionUpdateState,
} from "../../../core/types";
import type { ExtensionToWebviewMessage } from "../protocol";
import { LANGUAGE_OPTIONS, messages, sourceLabel, type Copy } from "../../../locales";
import type { VsCodeApi } from "./vscode";

type DashboardTab = "live" | "stats" | "calls" | "controls";
type CallMode = "steps" | "summary";
type ControlSection = "general" | "structure" | "sessions" | "other";
type RankDimension = "model" | "session" | "project";
type RankMetric = "token" | "cost" | "calls";
type SessionSort = "recent" | "size";
type DualFormat = (money: Money | null) => { primary: string; secondary: string | null } | null;

const ACCENT_SWATCHES = [
  { id: "blue", color: "#3b82f6", ink: "#ffffff", label: "accentBlue" },
  { id: "emerald", color: "#10b981", ink: "#ffffff", label: "accentEmerald" },
  { id: "amber", color: "#f59e0b", ink: "#1c1404", label: "accentAmber" },
  { id: "purple", color: "#8b5cf6", ink: "#ffffff", label: "accentPurple" },
  { id: "cyan", color: "#06b6d4", ink: "#06262c", label: "accentCyan" },
  { id: "rose", color: "#f43f5e", ink: "#ffffff", label: "accentRose" },
] as const satisfies readonly { id: ThemeAccent; color: string; ink: string; label: keyof Copy }[];

const FONT_LABELS: Record<FontScale, keyof Copy> = { sm: "fontSm", md: "fontMd", lg: "fontLg", xl: "fontXl" };
const LAYOUT_LABELS: Record<LayoutPreset, keyof Copy> = {
  compact: "presetCompact",
  standard: "presetStandard",
  full: "presetFull",
  custom: "presetCustom",
};
const RANGE_LABELS: Record<StatsRangePreset, keyof Copy> = {
  cycle: "rangeCycle",
  today: "rangeToday",
  "1d": "range1d",
  "7d": "range7d",
  "14d": "range14d",
  "30d": "range30d",
  custom: "rangeCustom",
};
const STRUCTURE_FIELDS = [
  ["showPacingMarker", "showPacingMarker"],
  ["showRecentCallSummary", "showRecentCallSummary"],
  ["showTrendChart", "showTrendChart"],
  ["showMonthlyChart", "showMonthlyChart"],
  ["showOnDemand", "showOnDemand"],
  ["showCreditGrants", "showCreditGrants"],
  ["showRankings", "showRankings"],
] as const satisfies readonly (readonly [keyof LayoutStructureConfig, keyof Copy])[];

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
  const [statsReport, setStatsReport] = useState<StatsReport | null>(null);
  const [statsLoading, setStatsLoading] = useState(false);
  const [monthlyHistory, setMonthlyHistory] = useState<MonthlyHistoryReport | null>(null);
  const [localSessions, setLocalSessions] = useState<LocalSessionsSnapshot | null>(null);
  const [localSessionsLoading, setLocalSessionsLoading] = useState(false);
  const [versionUpdate, setVersionUpdate] = useState<VersionUpdateState | null>(null);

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
      } else if (message.type === "statsReport") {
        setStatsReport(message.report);
      } else if (message.type === "statsLoading") {
        setStatsLoading(message.active);
      } else if (message.type === "monthlyHistory") {
        setMonthlyHistory(message.history);
      } else if (message.type === "localSessions") {
        setLocalSessions(message.sessions);
      } else if (message.type === "localSessionsLoading") {
        setLocalSessionsLoading(message.active);
      } else if (message.type === "versionUpdate") {
        setVersionUpdate(message.state);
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
  const formatDual: DualFormat = (money) => formatDualMoney(money, config.currency, resolvedRate.rate, config.dualCurrency);
  const now = new Date();
  const signedIn = isSignedIn(diagnosis);
  const needsAuth = diagnosis !== null && !signedIn;
  const showSignedOut = diagnosis?.source === "none" || errorCode === ErrorCode.AuthRequired;

  return (
    <main class="app" data-accent={config.themeAccent} data-font-scale={config.fontScale}>
      <header class="topbar">
        <div class="identity min-w-0">
          <span class="capsule">{snapshot ? formatPlanBadge(snapshot, language, { currency: config.currency, rate: resolvedRate.rate }) : text.unavailable}</span>
          <AuthCapsule
            diagnosis={diagnosis}
            signedIn={signedIn}
            text={text}
            onSync={() => vscode.postMessage({ type: "syncIdeAuth" })}
          />
          {signedIn ? (
            <span class="capsule monitor-pill">
              <span class="status-dot ok" />
              {text.monitoring}
            </span>
          ) : null}
          {versionUpdate?.updateAvailable && versionUpdate.latestVersion ? (
            <button
              class="capsule update-capsule"
              type="button"
              disabled={versionUpdate.status === "installing"}
              aria-label={fillTemplate(text.updateToVersion, { version: versionUpdate.latestVersion })}
              onClick={() => vscode.postMessage({ type: "installUpdate" })}
            >
              ↓ v{versionUpdate.latestVersion}
            </button>
          ) : null}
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
          formatDual={formatDual}
          showRecent={config.structure.showRecentCallSummary}
          showPacing={config.structure.showPacingMarker}
          showOnDemand={config.structure.showOnDemand}
          showCredits={config.structure.showCreditGrants}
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
      {tab === "stats" ? (
        <StatsTab
          vscode={vscode}
          snapshot={snapshot}
          config={config}
          text={text}
          language={language}
          formatDual={formatDual}
          statsReport={statsReport}
          statsLoading={statsLoading}
          monthlyHistory={monthlyHistory}
        />
      ) : null}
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
          localSessions={localSessions}
          localSessionsLoading={localSessionsLoading}
          versionUpdate={versionUpdate}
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
  formatDual,
  showRecent,
  showPacing,
  showOnDemand,
  showCredits,
  signedOut,
}: {
  snapshot: UsageSnapshot | null;
  language: ResolvedLanguage;
  text: Copy;
  now: Date;
  formatAmount: FormatAmount;
  formatDual: DualFormat;
  showRecent: boolean;
  showPacing: boolean;
  showOnDemand: boolean;
  showCredits: boolean;
  signedOut: ComponentChildren;
}) {
  const spend = snapshot ? selectPeriodSpend(snapshot) : { cents: null, source: "none" as const };
  const spendDual = formatDual(spend.cents == null ? null : { cents: spend.cents, currency: "USD" });
  const spendText = spendDual?.primary ?? "--";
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
  const grants = showCredits ? snapshot?.creditGrants ?? null : null;
  const latestCall = snapshot?.callEvents?.events[0] ?? null;
  const latestCost = latestCall ? formatDual(latestCall.cost) : null;
  const cyclePace = showPacing
    ? computeCyclePacingPercent(now, snapshot?.cycle.periodStart ?? null, snapshot?.cycle.periodEnd ?? snapshot?.cycle.resetAt ?? null)
    : null;
  const grokPace = showPacing
    ? computeCyclePacingPercent(now, snapshot?.grokWeekly?.periodStart ?? null, snapshot?.grokWeekly?.resetsAt ?? null)
    : null;
  const pacingLabel = cyclePace == null ? null : text.pacingElapsed.replace("{percent}", formatPercent(cyclePace));
  const grokPacingLabel = grokPace == null ? null : text.pacingElapsed.replace("{percent}", formatPercent(grokPace));
  const windowHit = snapshot?.callEvents ? windowCacheHit(snapshot.callEvents.events) : null;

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
        <MetricCard label={text.periodSpend} value={spendText} hint={spendHint} tone="muted" secondary={spendDual?.secondary} />
      </section>
      {showRecent && latestCall ? (
        <section class="card">
          <h2>{text.recentCallTitle}</h2>
          <div class="recent-grid">
            <KpiTile label={text.lastCallCost} value={latestCost?.primary ?? "--"} hint={latestCost?.secondary} />
            <KpiTile label={text.lastCallModel} value={latestCall.model} />
            <KpiTile label={text.windowCalls} value={String(snapshot?.callEvents?.totalCount ?? 0)} />
            <KpiTile label={text.windowCacheHit} value={windowHit == null ? "--" : formatPercent(windowHit)} />
          </div>
        </section>
      ) : null}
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
          pacing={cyclePace}
          pacingLabel={pacingLabel}
        />
        <QuotaRow
          name={text.otherModels}
          amount={poolAmount(snapshot?.pools.otherModels ?? null, formatAmount)}
          meta={usageMeta(now, snapshot?.cycle.resetAt ?? null, snapshot?.pools.otherModels.percentUsed ?? null, language, text)}
          percent={snapshot?.pools.otherModels.percentUsed ?? null}
          pacing={cyclePace}
          pacingLabel={pacingLabel}
        />
        <QuotaRow
          name={text.grokWeekly}
          amount={snapshot?.grokWeekly ? snapshot.grokWeekly.planLabel ?? "" : "--"}
          meta={snapshot?.grokWeekly
            ? grokUsageMeta(now, snapshot.grokWeekly.resetsAt, snapshot.grokWeekly.percentUsed, language, text)
            : `${text.noQuota} · ${text.usedMeta.replace("{percent}", "--")}`}
          percent={snapshot?.grokWeekly?.percentUsed ?? null}
          pacing={grokPace}
          pacingLabel={grokPacingLabel}
        />
        {showOnDemand ? (
        <QuotaRow
          name={text.onDemand}
          amount={onDemandAmount(snapshot?.onDemand ?? null, text, formatAmount)}
          meta={usageMeta(now, snapshot?.cycle.resetAt ?? null, onDemandPercent(snapshot?.onDemand ?? null), language, text)}
          percent={onDemandPercent(snapshot?.onDemand ?? null)}
          pacing={cyclePace}
          pacingLabel={pacingLabel}
        />
        ) : null}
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

function StatsTab({
  vscode,
  snapshot,
  config,
  text,
  language,
  formatDual,
  statsReport,
  statsLoading,
  monthlyHistory,
}: {
  vscode: VsCodeApi;
  snapshot: UsageSnapshot | null;
  config: ExtensionConfig;
  text: Copy;
  language: ResolvedLanguage;
  formatDual: DualFormat;
  statsReport: StatsReport | null;
  statsLoading: boolean;
  monthlyHistory: MonthlyHistoryReport | null;
}) {
  const [range, setRange] = useState<StatsRangePreset>("cycle");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [dimension, setDimension] = useState<RankDimension>("model");
  const [rankMetric, setRankMetric] = useState<RankMetric>("token");
  const [year, setYear] = useState(() => new Date().getFullYear());
  const [selectedMonth, setSelectedMonth] = useState<number | null>(null);
  const usage = statsReport?.usage ?? snapshot?.modelUsage ?? null;

  useEffect(() => {
    if (statsReport != null) return;
    vscode.postMessage({ type: "queryStats", query: { range: "cycle" } });
  }, [statsReport, vscode]);

  useEffect(() => {
    if (!config.structure.showMonthlyChart || monthlyHistory != null) return;
    vscode.postMessage({ type: "queryMonthlyHistory", year: new Date().getFullYear() });
  }, [config.structure.showMonthlyChart, monthlyHistory, vscode]);

  const customStartMs = customStart ? new Date(`${customStart}T00:00:00`).getTime() : Number.NaN;
  const customEndMs = customEnd ? new Date(`${customEnd}T23:59:59.999`).getTime() : Number.NaN;
  const customValid = Number.isFinite(customStartMs) && Number.isFinite(customEndMs) && customStartMs < customEndMs;

  function selectRange(next: StatsRangePreset) {
    setRange(next);
    if (next === "custom") return;
    vscode.postMessage({ type: "queryStats", query: { range: next } });
  }

  function changeYear(next: number) {
    const latest = new Date().getFullYear() + 1;
    if (next < 2020 || next > latest) return;
    setYear(next);
    setSelectedMonth(null);
    vscode.postMessage({ type: "queryMonthlyHistory", year: next });
  }

  return (
    <div class={`stack${statsLoading ? " is-loading" : ""}`} role="tabpanel" aria-busy={statsLoading}>
      <section class="card">
        <div class="tabs range-bar" role="tablist" aria-label={text.statsRanges}>
          {STATS_RANGE_PRESETS.map((preset) => (
            <button
              key={preset}
              class="tab"
              type="button"
              role="tab"
              aria-selected={range === preset}
              onClick={() => selectRange(preset)}
            >
              {text[RANGE_LABELS[preset]]}
            </button>
          ))}
        </div>
        {range === "custom" ? (
          <form
            class="custom-range"
            onSubmit={(event) => {
              event.preventDefault();
              if (!customValid) return;
              vscode.postMessage({
                type: "queryStats",
                query: { range: "custom", customStartMs, customEndMs },
              });
            }}
          >
            <label>{text.rangeStart}
              <input type="date" value={customStart} aria-label={text.rangeStart} onInput={(event) => setCustomStart((event.currentTarget as HTMLInputElement).value)} />
            </label>
            <label>{text.rangeEnd}
              <input type="date" value={customEnd} aria-label={text.rangeEnd} onInput={(event) => setCustomEnd((event.currentTarget as HTMLInputElement).value)} />
            </label>
            <button class="primary" type="submit" disabled={!customValid}>{text.rangeApply}</button>
          </form>
        ) : null}
        {statsLoading ? <p class="loading-note">{text.statsLoading}</p> : null}
      </section>
      {usage == null ? <section class="card"><h2>{text.modelUsage}</h2><p class="empty">{text.modelUsageEmpty}</p></section> : (
        <TokenSummary usage={usage} text={text} formatDual={formatDual} callCount={statsReport?.totalCalls ?? null} />
      )}
      {config.structure.showTrendChart ? (
        <section class="card">
          <div class="trend-head">
            <h2>{text.trendTitle}</h2>
            {statsReport?.peakPoint ? (
              <span class="capsule peak-pill">
                {fillTemplate(text.peakPill, {
                  label: statsReport.peakPoint.label,
                  tokens: formatTokens(statsReport.peakPoint.totalTokens),
                })}
              </span>
            ) : null}
          </div>
          <TrendChart points={statsReport?.trend ?? []} text={text} language={language} formatDual={formatDual} />
        </section>
      ) : null}
      {config.structure.showRankings ? (
        <RankingsCard
          report={statsReport}
          text={text}
          formatDual={formatDual}
          dimension={dimension}
          metric={rankMetric}
          onDimension={setDimension}
          onMetric={setRankMetric}
        />
      ) : null}
      {config.structure.showMonthlyChart ? (
        <MonthlyCard
          history={monthlyHistory?.year === year ? monthlyHistory : null}
          pending={monthlyHistory?.year !== year}
          year={year}
          selectedMonth={selectedMonth}
          text={text}
          formatDual={formatDual}
          onYear={changeYear}
          onSelectMonth={setSelectedMonth}
        />
      ) : null}
    </div>
  );
}

function TokenSummary({
  usage,
  text,
  formatDual,
  callCount,
}: {
  usage: AggregatedTokenUsage;
  text: Copy;
  formatDual: DualFormat;
  callCount: number | null;
}) {
  const input = usage.totalInputTokens;
  const cache = usage.totalCacheReadTokens;
  const output = usage.totalOutputTokens;
  const mixTotal = input + cache + output;
  const share = (value: number) => (mixTotal > 0 ? (value / mixTotal) * 100 : 0);
  const hit = estimateCacheHitPercent(input, cache, usage.totalCacheWriteTokens);
  const cost = formatDual(usage.totalCost);
  const parts = [
    { key: "input", label: text.newInput, color: "#f97316", count: input, percent: share(input) },
    { key: "cache", label: text.cacheRead, color: "#10b981", count: cache, percent: share(cache) },
    { key: "output", label: text.outputTokens, color: "#38bdf8", count: output, percent: share(output) },
  ];
  return (
    <section class="card">
      <div class="summary-grid">
        <KpiTile
          label={text.totalTokens}
          value={formatTokens(usage.totalTokens)}
          hint={callCount == null ? null : fillTemplate(text.statsCalls, { count: String(callCount) })}
        />
        <KpiTile label={text.estimatedCost} value={cost?.primary ?? "--"} hint={cost?.secondary} />
        <KpiTile
          label={text.cacheHit}
          value={hit == null ? "--" : formatPercent(hit)}
          hint={fillTemplate(text.cachedTokens, { tokens: formatTokens(cache) })}
        />
      </div>
      <div class="mix-legend">
        {parts.map((part) => (
          <div class="mix-item" key={part.key}>
            <span class="mix-label"><i class="dot" style={{ background: part.color }} />{part.label}</span>
            <strong title={String(part.count)}>{formatTokens(part.count)}</strong>
            <span class="hint">{formatPercent(part.percent)}</span>
          </div>
        ))}
      </div>
      <div class="mix-bar" role="img" aria-label={text.tokenMix}>
        {parts.map((part) => (
          <span key={part.key} style={{ width: `${part.percent}%`, background: part.color }} />
        ))}
      </div>
      {usage.totalCacheWriteTokens > 0 ? <p class="hint">{text.cacheWrite} {formatTokens(usage.totalCacheWriteTokens)}</p> : null}
    </section>
  );
}

function buildSmoothTrendPaths(
  coords: readonly { x: number; y: number }[],
  baseline: number,
): { line: string; area: string } {
  if (coords.length < 2) return { line: "", area: "" };
  const xs = coords.map((coord) => coord.x);
  const ys = coords.map((coord) => coord.y);
  const slopes = monotoneTangents(xs, ys);
  let line = `M ${xs[0]!.toFixed(2)} ${ys[0]!.toFixed(2)}`;
  for (let index = 0; index < xs.length - 1; index += 1) {
    const x0 = xs[index]!;
    const y0 = ys[index]!;
    const x1 = xs[index + 1]!;
    const y1 = ys[index + 1]!;
    const dx = x1 - x0;
    if (dx === 0) {
      line += ` L ${x1.toFixed(2)} ${y1.toFixed(2)}`;
      continue;
    }
    const c1y = clampTrendY(y0 + (slopes[index] ?? 0) * dx / 3, y0, y1, baseline);
    const c2y = clampTrendY(y1 - (slopes[index + 1] ?? 0) * dx / 3, y0, y1, baseline);
    line += ` C ${(x0 + dx / 3).toFixed(2)} ${c1y.toFixed(2)} ${(x1 - dx / 3).toFixed(2)} ${c2y.toFixed(2)} ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  }
  const lastX = xs[xs.length - 1]!;
  const firstX = xs[0]!;
  const area = `${line} L ${lastX.toFixed(2)} ${baseline.toFixed(2)} L ${firstX.toFixed(2)} ${baseline.toFixed(2)} Z`;
  return { line, area };
}

function monotoneTangents(xs: readonly number[], ys: readonly number[]): number[] {
  const count = xs.length;
  const delta: number[] = [];
  for (let index = 0; index < count - 1; index += 1) {
    const dx = xs[index + 1]! - xs[index]!;
    delta.push(dx === 0 ? 0 : (ys[index + 1]! - ys[index]!) / dx);
  }
  const slopes = new Array<number>(count).fill(0);
  slopes[0] = delta[0] ?? 0;
  slopes[count - 1] = delta[count - 2] ?? 0;
  for (let index = 1; index < count - 1; index += 1) {
    const previous = delta[index - 1] ?? 0;
    const next = delta[index] ?? 0;
    slopes[index] = previous === 0 || next === 0 || previous > 0 !== next > 0 ? 0 : (previous + next) / 2;
  }
  for (let index = 0; index < count - 1; index += 1) {
    const slope = delta[index] ?? 0;
    if (slope === 0) {
      slopes[index] = 0;
      slopes[index + 1] = 0;
      continue;
    }
    const alpha = (slopes[index] ?? 0) / slope;
    const beta = (slopes[index + 1] ?? 0) / slope;
    const magnitude = alpha * alpha + beta * beta;
    if (magnitude > 9) {
      const scale = 3 / Math.sqrt(magnitude);
      slopes[index] = scale * alpha * slope;
      slopes[index + 1] = scale * beta * slope;
    }
  }
  return slopes;
}

function clampTrendY(value: number, y0: number, y1: number, baseline: number): number {
  const peak = Math.min(y0, y1);
  const floor = Math.min(baseline, Math.max(y0, y1));
  return Math.min(floor, Math.max(peak, value));
}

function trendLabelIndices(count: number): number[] {
  if (count <= 0) return [];
  const slots = Math.min(count, 6);
  if (slots === 1) return [0];
  const indices: number[] = [];
  for (let slot = 0; slot < slots; slot += 1) {
    const index = Math.round((slot * (count - 1)) / (slots - 1));
    if (indices[indices.length - 1] !== index) indices.push(index);
  }
  return indices;
}

function TrendChart({
  points,
  text,
  language,
  formatDual,
}: {
  points: readonly UsageTrendPoint[];
  text: Copy;
  language: ResolvedLanguage;
  formatDual: DualFormat;
}) {
  const [hover, setHover] = useState<number | null>(null);
  if (points.length === 0) return <p class="empty">{text.trendEmpty}</p>;
  const width = 640;
  const height = 192;
  const pad = { l: 48, r: 12, t: 16, b: 24 };
  const max = Math.max(1, ...points.map((point) => point.totalTokens));
  const innerW = width - pad.l - pad.r;
  const innerH = height - pad.t - pad.b;
  const coords = points.map((point, index) => {
    const x = pad.l + (points.length === 1 ? innerW / 2 : (index / (points.length - 1)) * innerW);
    const y = pad.t + (1 - point.totalTokens / max) * innerH;
    return { x, y, point };
  });
  const baseline = height - pad.b;
  const paths = buildSmoothTrendPaths(coords, baseline);
  const marker = points.length === 1 ? coords[0] : hover != null ? coords[hover] : undefined;
  const active = hover != null ? coords[hover] : undefined;
  const activeCost = active ? formatDual(active.point.cost) : null;
  const yTicks = [1, 2 / 3, 1 / 3, 0].map((ratio) => ({
    ratio,
    y: pad.t + (1 - ratio) * innerH,
    label: formatTokens(max * ratio),
  }));
  const xTicks = trendLabelIndices(points.length);
  return (
    <>
      <svg
        class="trend-chart"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={text.trendTitle}
        tabIndex={0}
        onFocus={() => setHover((current) => current ?? 0)}
        onBlur={() => setHover(null)}
        onMouseLeave={() => setHover(null)}
        onMouseMove={(event) => {
          const rect = (event.currentTarget as SVGSVGElement).getBoundingClientRect();
          if (rect.width <= 0 || innerW <= 0) return;
          const ratio = ((event.clientX - rect.left) / rect.width * width - pad.l) / innerW;
          if (!Number.isFinite(ratio)) return;
          const index = Math.round(ratio * (points.length - 1));
          setHover(Math.max(0, Math.min(points.length - 1, index)));
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          const delta = event.key === "ArrowRight" ? 1 : -1;
          setHover((current) => Math.max(0, Math.min(points.length - 1, (current ?? 0) + delta)));
        }}
      >
        <defs>
          <linearGradient id="usageTrendFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" style={{ stopColor: "var(--chart-stroke)", stopOpacity: "0.36" }} />
            <stop offset="60%" style={{ stopColor: "var(--chart-stroke)", stopOpacity: "0.12" }} />
            <stop offset="100%" style={{ stopColor: "var(--chart-stroke)", stopOpacity: "0" }} />
          </linearGradient>
        </defs>
        {yTicks.map((tick) => (
          <g key={tick.ratio}>
            <line
              x1={pad.l}
              x2={width - pad.r}
              y1={tick.y}
              y2={tick.y}
              style={{ stroke: "var(--bento-border)", strokeOpacity: "0.4", strokeDasharray: "3 4" }}
            />
            <text
              x={pad.l - 8}
              y={tick.y}
              style={{ fill: "var(--bento-muted)", fontSize: "11px", textAnchor: "end", dominantBaseline: "middle" }}
            >
              {tick.label}
            </text>
          </g>
        ))}
        {paths.area ? <path d={paths.area} fill="url(#usageTrendFill)" /> : null}
        {paths.line ? (
          <path
            d={paths.line}
            style={{ fill: "none", stroke: "var(--chart-stroke)", strokeWidth: "2.2", strokeLinejoin: "round", strokeLinecap: "round" }}
          />
        ) : null}
        {xTicks.map((index, slot) => {
          const item = coords[index];
          if (!item) return null;
          const anchor = xTicks.length === 1 ? "middle" : slot === 0 ? "start" : slot === xTicks.length - 1 ? "end" : "middle";
          return (
            <text
              key={item.point.bucketStart}
              x={item.x}
              y={height - 6}
              style={{ fill: "var(--bento-muted)", fontSize: "11px", textAnchor: anchor }}
            >
              {item.point.label}
            </text>
          );
        })}
        {marker ? (
          <g>
            <line
              x1={marker.x}
              x2={marker.x}
              y1={pad.t}
              y2={baseline}
              style={{ stroke: "var(--chart-stroke)", strokeOpacity: "0.45", strokeDasharray: "3 4" }}
            />
            <circle cx={marker.x} cy={marker.y} r={7} fill="var(--chart-stroke)" style={{ fillOpacity: "0.22" }} />
            <circle
              cx={marker.x}
              cy={marker.y}
              r={4}
              style={{ fill: "var(--chart-stroke)", stroke: "var(--bento-card, #fff)", strokeWidth: "2" }}
            />
          </g>
        ) : null}
      </svg>
      {active ? (
        <div class="trend-detail" aria-live="polite">
          <strong>{formatTimestamp(active.point.bucketStart, language)}</strong>
          <span>{text.hoverTokens} {formatTokens(active.point.totalTokens)}</span>
          <span>{text.hoverCost} {activeCost?.primary ?? "--"}{activeCost?.secondary ? ` ${activeCost.secondary}` : ""}</span>
          <span>{text.hoverCalls} {active.point.calls}</span>
        </div>
      ) : null}
    </>
  );
}

function RankingsCard({
  report,
  text,
  formatDual,
  dimension,
  metric,
  onDimension,
  onMetric,
}: {
  report: StatsReport | null;
  text: Copy;
  formatDual: DualFormat;
  dimension: RankDimension;
  metric: RankMetric;
  onDimension(next: RankDimension): void;
  onMetric(next: RankMetric): void;
}) {
  const source = dimension === "model"
    ? report?.modelRankings ?? []
    : dimension === "session"
      ? report?.sessionRankings ?? []
      : report?.projectRankings ?? [];
  const ranked = [...source].sort((left, right) => rankValue(right, metric) - rankValue(left, metric));
  const total = ranked.reduce((sum, item) => sum + Math.max(0, rankValue(item, metric)), 0);
  const dimensions: readonly { id: RankDimension; label: keyof Copy }[] = [
    { id: "model", label: "rankModel" },
    { id: "session", label: "rankSession" },
    { id: "project", label: "rankProject" },
  ];
  const metrics: readonly { id: RankMetric; label: keyof Copy }[] = [
    { id: "token", label: "sortToken" },
    { id: "cost", label: "sortCost" },
    { id: "calls", label: "sortCalls" },
  ];
  return (
    <section class="card">
      <h2>{text.rankingsTitle}</h2>
      <div class="section-tools">
        <div class="segmented" role="group" aria-label={text.rankingsTitle}>
          {dimensions.map((item) => (
            <button key={item.id} type="button" aria-pressed={dimension === item.id} onClick={() => onDimension(item.id)}>{text[item.label]}</button>
          ))}
        </div>
        <div class="segmented" role="group" aria-label={text.sortToken}>
          {metrics.map((item) => (
            <button key={item.id} type="button" aria-pressed={metric === item.id} onClick={() => onMetric(item.id)}>{text[item.label]}</button>
          ))}
        </div>
      </div>
      {ranked.length === 0 ? <p class="empty">{text.rankEmpty}</p> : (
        <div class="rank-list">
          {ranked.map((item, index) => {
            const value = Math.max(0, rankValue(item, metric));
            const share = total > 0 ? (value / total) * 100 : 0;
            return (
              <div class="rank-row" key={`${dimension}-${item.key}`}>
                <div class="rank-top">
                  <span class="rank-label" title={item.sublabel ?? item.label}>{index + 1}. {item.label}</span>
                  <span>{formatPercent(share)}</span>
                </div>
                <div class="track" aria-hidden="true">
                  <div class="fill fill-normal" style={{ width: `${Math.max(0, Math.min(100, share))}%` }} />
                </div>
                <div class="rank-meta">
                  <span title={String(item.totalTokens)}>{formatTokens(item.totalTokens)}</span>
                  <DualValue money={item.cost} formatDual={formatDual} />
                  <span>{fillTemplate(text.statsCalls, { count: String(item.calls) })}</span>
                </div>
                <div class="rank-break">
                  {text.breakdownLabel}: {formatTokens(item.inputTokens)} / {formatTokens(item.cacheReadTokens)} / {formatTokens(item.outputTokens)}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function MonthlyCard({
  history,
  pending,
  year,
  selectedMonth,
  text,
  formatDual,
  onYear,
  onSelectMonth,
}: {
  history: MonthlyHistoryReport | null;
  pending: boolean;
  year: number;
  selectedMonth: number | null;
  text: Copy;
  formatDual: DualFormat;
  onYear(year: number): void;
  onSelectMonth(month: number): void;
}) {
  const months = monthSeries(history);
  const useCost = months.some((month) => (month.totalCost?.cents ?? 0) > 0);
  const magnitude = (month: MonthlyUsageBar) => (useCost ? Math.max(0, month.totalCost?.cents ?? 0) : month.totalTokens);
  const max = Math.max(1, ...months.map(magnitude));
  const selected = months.find((month) => month.month === selectedMonth) ?? null;
  const latestYear = new Date().getFullYear() + 1;
  const axisLabel = (value: number) => (
    useCost ? formatDual({ cents: value, currency: "USD" })?.primary ?? "0" : formatTokens(value)
  );
  const yTicks = [max, (max * 2) / 3, max / 3, 0];
  return (
    <section class="card">
      <div class="trend-head">
        <h2>{text.monthlyTitle}</h2>
        <div class="year-switch">
          <button type="button" aria-label={text.monthlyPrev} disabled={year <= 2020} onClick={() => onYear(year - 1)}>‹</button>
          <strong>{year}</strong>
          <button type="button" aria-label={text.monthlyNext} disabled={year >= latestYear} onClick={() => onYear(year + 1)}>›</button>
        </div>
      </div>
      {pending ? <p class="loading-note">{text.statsLoading}</p> : null}
      <div class="month-board">
        <div class="month-y-rail" aria-hidden="true">
          <span class="month-cost" />
          <div class="month-y-scale">
            <span class="month-y-measure">{axisLabel(max)}</span>
            {yTicks.map((value, index) => (
              <span key={index} style={{ top: `${(index / 3) * 100}%` }}>{axisLabel(value)}</span>
            ))}
          </div>
          <span class="month-name" />
          <span class="month-token" />
        </div>
        <div class="month-stage">
          <div class="month-grid-col" aria-hidden="true">
            <span class="month-cost" />
            <span class="month-plot month-grid-plot">
              {yTicks.map((_, index) => <i key={index} style={{ top: `${(index / 3) * 100}%` }} />)}
            </span>
            <span class="month-name" />
            <span class="month-token" />
          </div>
          <div class="month-chart">
            {months.map((month) => {
              const dual = formatDual(month.totalCost);
              const height = magnitude(month) <= 0 ? 2 : Math.max(4, (magnitude(month) / max) * 100);
              return (
                <button
                  key={month.month}
                  class="month-col"
                  type="button"
                  aria-pressed={selectedMonth === month.month}
                  onClick={() => onSelectMonth(month.month)}
                  onMouseEnter={() => onSelectMonth(month.month)}
                >
                  <span class="month-cost" title={dual?.secondary ?? dual?.primary}>{dual?.primary ?? ""}</span>
                  <span class="month-plot"><span class="month-bar" style={{ height: `${height}%` }} /></span>
                  <span class="month-name">{month.month}</span>
                  <span class="month-token" title={String(month.totalTokens)}>{formatTokens(month.totalTokens)}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
      {selected ? (
        <div class="month-detail">
          <strong>{year}-{String(selected.month).padStart(2, "0")}</strong>
          <span>
            {formatTokens(selected.totalTokens)}
            {" · "}
            <DualValue money={selected.totalCost} formatDual={formatDual} />
            {selected.calls > 0 ? <>{" · "}{fillTemplate(text.statsCalls, { count: String(selected.calls) })}</> : null}
          </span>
          {selected.topModels.length === 0 ? <p class="empty">{text.monthlyEmpty}</p> : (
            <>
              <span class="hint">{text.monthlyModels}</span>
              {selected.topModels.map((model) => (
                <div class="month-model" key={model.model}>
                  <span title={model.model}>{model.model}</span>
                  <span>{formatTokens(model.totalTokens)} · <DualValue money={model.cost} formatDual={formatDual} /></span>
                </div>
              ))}
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}

function isZeroFreeCall(item: { readonly totalTokens: number; readonly cost: Money | null }): boolean {
  return item.totalTokens === 0 && (item.cost == null || item.cost.cents === 0);
}

function CallsTab({ snapshot, text, formatAmount }: { snapshot: UsageSnapshot | null; text: Copy; formatAmount: FormatAmount }) {
  const events = snapshot?.callEvents?.events ?? EMPTY_EVENTS;
  const failed = snapshot != null && snapshot.callEvents == null;
  const [mode, setMode] = useState<CallMode>("steps");
  const [conversationId, setConversationId] = useState(ALL_FILTER);
  const [modelName, setModelName] = useState(ALL_FILTER);
  const [hideZeroCalls, setHideZeroCalls] = useState(true);
  const hiddenZeroCount = events.filter(isZeroFreeCall).length;
  const visibleEvents = hideZeroCalls ? events.filter((event) => !isZeroFreeCall(event)) : events;
  const availableModels = modelChoices(visibleEvents, snapshot?.modelUsage ?? null, hideZeroCalls);

  useEffect(() => {
    if (conversationId !== ALL_FILTER && !visibleEvents.some((event) => conversationKey(event) === conversationId)) {
      setConversationId(ALL_FILTER);
    }
    if (modelName !== ALL_FILTER && !availableModels.includes(modelName)) {
      setModelName(ALL_FILTER);
    }
  }, [visibleEvents, availableModels, conversationId, modelName]);

  const filtered = visibleEvents.filter((event) => {
    if (conversationId !== ALL_FILTER && conversationKey(event) !== conversationId) return false;
    if (modelName !== ALL_FILTER && event.model !== modelName) return false;
    return true;
  });
  const periodModelUsage = filterPeriodModelUsage(snapshot?.modelUsage ?? null, events, filtered, {
    allFilter: ALL_FILTER,
    conversationId,
    modelName,
    hideZeroCalls,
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
              {conversationChoices(visibleEvents).map((item) => (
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
              {availableModels.map((name) => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
            <label class="check-line">
              <input
                type="checkbox"
                checked={hideZeroCalls}
                onChange={(event) => setHideZeroCalls((event.currentTarget as HTMLInputElement).checked)}
              />
              <span>{text.hideZeroCalls}{hiddenZeroCount > 0 ? ` (${hiddenZeroCount})` : ""}</span>
            </label>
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
        periodModelUsage
          ? <ModelShareCard usage={periodModelUsage} text={text} detailed limit={null} title={text.periodModelUsage} formatAmount={formatAmount} />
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

function KpiTile({ label, value, hint }: { label: string; value: string; hint?: string | null }) {
  return (
    <section class="card kpi-tile min-w-0">
      <h3>{label}</h3>
      <p class="kpi-value" title={value}>{value}</p>
      {hint ? <p class="hint">{hint}</p> : null}
    </section>
  );
}

function DualValue({ money, formatDual }: { money: Money | null; formatDual: DualFormat }) {
  const dual = formatDual(money);
  if (!dual) return <span>--</span>;
  return (
    <span>
      <span>{dual.primary}</span>
      {dual.secondary ? <span class="dual-secondary"> {dual.secondary}</span> : null}
    </span>
  );
}

function fillTemplate(template: string, values: Readonly<Record<string, string>>): string {
  let next = template;
  for (const [key, value] of Object.entries(values)) next = next.replaceAll(`{${key}}`, value);
  return next;
}

function windowCacheHit(events: readonly UsageCallEvent[]): number | null {
  let input = 0;
  let read = 0;
  let write = 0;
  for (const event of events) {
    input += event.inputTokens;
    read += event.cacheReadTokens;
    write += event.cacheWriteTokens;
  }
  return estimateCacheHitPercent(input, read, write);
}

function rankValue(item: StatsRankingItem, metric: RankMetric): number {
  if (metric === "cost") return item.cost?.cents ?? -1;
  if (metric === "calls") return item.calls;
  return item.totalTokens;
}

function monthSeries(history: MonthlyHistoryReport | null): MonthlyUsageBar[] {
  const source = history?.months ?? [];
  return Array.from({ length: 12 }, (_, index) => {
    const month = index + 1;
    return source.find((item) => item.month === month) ?? {
      month,
      totalTokens: 0,
      totalCost: null,
      calls: 0,
      topModels: [],
    };
  });
}

function SwitchControl({ pressed, label, hint, onToggle }: { pressed: boolean; label: string; hint?: string; onToggle(): void }) {
  return (
    <div class="setting-row">
      <div class="setting-copy">
        <strong>{label}</strong>
        {hint ? <span>{hint}</span> : null}
      </div>
      <button class="switch" type="button" role="switch" aria-checked={pressed} aria-label={label} onClick={onToggle}>
        <span class="switch-knob" />
      </button>
    </div>
  );
}

function CheckMark() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5 12.5 10 17.5 19 7" fill="none" stroke="currentColor" style={{ strokeWidth: "3", strokeLinecap: "round", strokeLinejoin: "round" }} />
    </svg>
  );
}

function CurrencySelect({ vscode, currency, text }: { vscode: VsCodeApi; currency: DisplayCurrency; text: Copy }) {
  return (
    <label class="field">{text.displayCurrency}
      <select
        value={currency}
        aria-label={text.displayCurrency}
        onChange={(event) => {
          const value = (event.currentTarget as HTMLSelectElement).value;
          if (isDisplayCurrencyValue(value)) vscode.postMessage({ type: "updateConfig", config: { currency: value } });
        }}
      >
        {DISPLAY_CURRENCIES.map((code) => <option key={code} value={code}>{code}</option>)}
      </select>
    </label>
  );
}

function LanguageSelect({ vscode, language, text }: { vscode: VsCodeApi; language: ExtensionConfig["language"]; text: Copy }) {
  return (
    <label class="field">{text.language}
      <select
        value={language}
        aria-label={text.language}
        onChange={(event) => {
          const value = (event.currentTarget as HTMLSelectElement).value;
          if (isDisplayLanguage(value)) vscode.postMessage({ type: "updateConfig", config: { language: value } });
        }}
      >
        <option value="auto">{text.auto}</option>
        {LANGUAGE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </label>
  );
}

function versionStatusText(state: VersionUpdateState | null, text: Copy): string {
  if (!state || state.status === "idle") return text.versionIdle;
  if (state.status === "checking") return text.versionChecking;
  if (state.status === "installing") return text.updatingVersion;
  if (state.status === "installed") return text.versionInstalled;
  if (state.status === "error") return text.versionError;
  if (state.updateAvailable) {
    return state.latestVersion ? `${text.versionAvailable} · v${state.latestVersion}` : text.versionAvailable;
  }
  if (state.status === "up_to_date") {
    return state.latestVersion ? `${text.versionUpToDate} · v${state.latestVersion}` : text.versionUpToDate;
  }
  return state.latestVersion ? `v${state.latestVersion}` : text.versionIdle;
}

function GeneralPanel({
  vscode,
  config,
  text,
  versionUpdate,
}: {
  vscode: VsCodeApi;
  config: ExtensionConfig;
  text: Copy;
  versionUpdate: VersionUpdateState | null;
}) {
  const dualRef = useRef(config.dualCurrency);
  const pendingDual = useRef<boolean | null>(null);
  const [dualCurrency, setDualCurrency] = useState(config.dualCurrency);
  useEffect(() => {
    if (pendingDual.current == null || config.dualCurrency === pendingDual.current) {
      pendingDual.current = null;
      dualRef.current = config.dualCurrency;
      setDualCurrency(config.dualCurrency);
      return;
    }
    dualRef.current = pendingDual.current;
    setDualCurrency(pendingDual.current);
  }, [config.dualCurrency]);
  return (
    <>
      <section class="card">
        <h2>{text.appearanceCard}</h2>
        <div class="settings-grid">
          <LanguageSelect vscode={vscode} language={config.language} text={text} />
          <CurrencySelect vscode={vscode} currency={config.currency} text={text} />
        </div>
        <div class="field-block">
          <SwitchControl
            pressed={dualCurrency}
            label={text.dualCurrency}
            hint={text.dualCurrencyHint}
            onToggle={() => {
              const next = !dualRef.current;
              dualRef.current = next;
              pendingDual.current = next;
              setDualCurrency(next);
              vscode.postMessage({ type: "updateConfig", config: { dualCurrency: next } });
            }}
          />
        </div>
        <div class="field-block">
          <span>{text.themeAccent}</span>
          <div class="swatch-row">
            <button type="button" aria-pressed={config.themeAccent === "host"} onClick={() => vscode.postMessage({ type: "updateConfig", config: { themeAccent: "host" } })}>
              {text.accentHost}
            </button>
            {ACCENT_SWATCHES.map((swatch) => (
              <button
                key={swatch.id}
                class="swatch"
                type="button"
                aria-label={text[swatch.label]}
                aria-pressed={config.themeAccent === swatch.id}
                style={{ background: swatch.color, color: swatch.ink }}
                onClick={() => vscode.postMessage({ type: "updateConfig", config: { themeAccent: swatch.id } })}
              >
                {config.themeAccent === swatch.id ? <CheckMark /> : null}
              </button>
            ))}
          </div>
        </div>
        <div class="field-block">
          <span>{text.fontScale}</span>
          <div class="segmented" role="group" aria-label={text.fontScale}>
            {FONT_SCALES.map((scale) => (
              <button
                key={scale}
                type="button"
                aria-pressed={config.fontScale === scale}
                onClick={() => vscode.postMessage({ type: "updateConfig", config: { fontScale: scale } })}
              >
                {text[FONT_LABELS[scale]]}
              </button>
            ))}
          </div>
        </div>
        <div class="field-block">
          <span>{text.layoutPreset}</span>
          <div class="segmented" role="group" aria-label={text.layoutPreset}>
            {LAYOUT_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                aria-pressed={config.layoutPreset === preset}
                onClick={() => vscode.postMessage({ type: "updateConfig", config: { layoutPreset: preset } })}
              >
                {text[LAYOUT_LABELS[preset]]}
              </button>
            ))}
          </div>
        </div>
      </section>
      <section class="card">
        <h2>{text.versionCard}</h2>
        <div class="kv">
          <div><span>{text.currentVersion}</span><strong>{versionUpdate?.currentVersion ?? "--"}</strong></div>
          <div><span>{text.latestVersion}</span><strong>{versionStatusText(versionUpdate, text)}</strong></div>
        </div>
        <div class="button-row">
          <button
            class="primary"
            type="button"
            disabled={versionUpdate?.status === "checking"}
            onClick={() => vscode.postMessage({ type: "checkUpdates", force: true })}
          >
            {versionUpdate?.status === "checking" ? text.versionChecking : text.checkUpdates}
          </button>
          {versionUpdate?.updateAvailable && versionUpdate.latestVersion ? (
            <button
              type="button"
              disabled={versionUpdate.status === "installing"}
              onClick={() => vscode.postMessage({ type: "installUpdate" })}
            >
              {versionUpdate.status === "installing"
                ? text.updatingVersion
                : fillTemplate(text.updateToVersion, { version: versionUpdate.latestVersion })}
            </button>
          ) : null}
        </div>
      </section>
    </>
  );
}

type MutableStructure = { -readonly [K in keyof LayoutStructureConfig]: boolean };

function StructurePanel({ vscode, config, text }: { vscode: VsCodeApi; config: ExtensionConfig; text: Copy }) {
  const structureRef = useRef(config.structure);
  const pendingRef = useRef<Partial<MutableStructure>>({});
  const [structure, setStructure] = useState(config.structure);
  useEffect(() => {
    if (config.layoutPreset !== "custom") {
      pendingRef.current = {};
      structureRef.current = config.structure;
      setStructure(config.structure);
      return;
    }
    const pending = pendingRef.current;
    let held = false;
    const merged: MutableStructure = { ...config.structure };
    for (const [key] of STRUCTURE_FIELDS) {
      const wanted = pending[key];
      if (typeof wanted !== "boolean") continue;
      if (config.structure[key] === wanted) {
        delete pending[key];
        continue;
      }
      merged[key] = wanted;
      held = true;
    }
    structureRef.current = held ? merged : config.structure;
    setStructure(structureRef.current);
  }, [config.structure, config.layoutPreset]);
  return (
    <section class="card">
      <h2>{text.structureCard}</h2>
      {STRUCTURE_FIELDS.map(([key, label]) => (
        <SwitchControl
          key={key}
          pressed={structure[key]}
          label={text[label]}
          onToggle={() => {
            const next = !structureRef.current[key];
            const updated: LayoutStructureConfig = { ...structureRef.current, [key]: next };
            structureRef.current = updated;
            pendingRef.current = { ...pendingRef.current, [key]: next };
            setStructure(updated);
            const patch: Partial<LayoutStructureConfig> = { [key]: next };
            vscode.postMessage({ type: "updateConfig", config: { layoutPreset: "custom", structure: patch } });
          }}
        />
      ))}
    </section>
  );
}

function IndeterminateCheckbox({
  checked,
  indeterminate,
  label,
  disabled,
  onChange,
}: {
  checked: boolean;
  indeterminate: boolean;
  label: string;
  disabled?: boolean;
  onChange(): void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate, checked]);
  return (
    <label class="check-line">
      <input ref={ref} type="checkbox" checked={checked} disabled={disabled} aria-label={label} onChange={onChange} />
      <span>{label}</span>
    </label>
  );
}

function SessionsPanel({
  vscode,
  sessions,
  loading,
  text,
  language,
}: {
  vscode: VsCodeApi;
  sessions: LocalSessionsSnapshot | null;
  loading: boolean;
  text: Copy;
  language: ResolvedLanguage;
}) {
  const [query, setQuery] = useState("");
  const [sortMode, setSortMode] = useState<SessionSort>("recent");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (sessions != null) return;
    vscode.postMessage({ type: "scanLocalSessions" });
  }, [sessions, vscode]);

  useEffect(() => {
    setSelected(new Set());
    setConfirming(false);
  }, [query]);

  useEffect(() => {
    if (!sessions) return;
    const live = new Set(sessions.sessions.filter((item) => item.deletable).map((item) => item.id));
    setSelected((current) => {
      const next = new Set([...current].filter((id) => live.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [sessions]);

  const needle = query.trim().toLowerCase();
  const visible = [...(sessions?.sessions ?? [])]
    .filter((item) => !needle || [item.title, item.projectName, item.projectSlug, item.id].some((field) => field.toLowerCase().includes(needle)))
    .sort((left, right) => (
      sortMode === "size"
        ? right.sizeBytes - left.sizeBytes || right.updatedAt.localeCompare(left.updatedAt)
        : right.updatedAt.localeCompare(left.updatedAt)
    ));
  const selectable = visible.filter((item) => item.deletable);
  const selectedVisible = selectable.filter((item) => selected.has(item.id)).length;
  const allChecked = selectable.length > 0 && selectedVisible === selectable.length;
  const selectedIds = [...selected];

  function toggleAll() {
    setConfirming(false);
    setSelected((current) => {
      const next = new Set(current);
      if (allChecked) {
        for (const item of selectable) next.delete(item.id);
      } else {
        for (const item of selectable) next.add(item.id);
      }
      return next;
    });
  }

  function toggleOne(id: string) {
    setConfirming(false);
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <section class="card">
      <div class="trend-head">
        <h2>{text.sessionsTitle}</h2>
        <button type="button" disabled={loading} onClick={() => vscode.postMessage({ type: "scanLocalSessions" })}>
          {text.sessionsRefresh}
        </button>
      </div>
      <p class="hint">
        {sessions
          ? fillTemplate(text.sessionsSummary, { count: String(sessions.totalCount), size: formatBytes(sessions.totalSizeBytes) })
          : text.sessionsLoading}
      </p>
      {loading ? <p class="loading-note">{text.sessionsLoading}</p> : null}
      <div class="session-tools">
        <input
          type="search"
          value={query}
          placeholder={text.sessionsSearch}
          aria-label={text.sessionsSearch}
          onInput={(event) => setQuery((event.currentTarget as HTMLInputElement).value)}
        />
        <select
          aria-label={text.sessionsSort}
          value={sortMode}
          onChange={(event) => setSortMode((event.currentTarget as HTMLSelectElement).value as SessionSort)}
        >
          <option value="recent">{text.sessionsSortRecent}</option>
          <option value="size">{text.sessionsSortSize}</option>
        </select>
      </div>
      <div class="session-tools">
        <IndeterminateCheckbox
          checked={allChecked}
          indeterminate={selectedVisible > 0 && !allChecked}
          label={text.sessionsSelectAll}
          disabled={selectable.length === 0}
          onChange={toggleAll}
        />
        {confirming ? (
          <div class="confirm-row">
            <button
              class="primary"
              type="button"
              onClick={() => {
                vscode.postMessage({ type: "deleteLocalSessions", ids: selectedIds });
                setConfirming(false);
                setSelected(new Set());
              }}
            >
              {fillTemplate(text.sessionsConfirm, { count: String(selectedIds.length) })}
            </button>
            <button type="button" onClick={() => setConfirming(false)}>{text.sessionsCancel}</button>
          </div>
        ) : (
          <button type="button" disabled={selectedIds.length === 0} onClick={() => setConfirming(true)}>
            {text.sessionsDelete}
          </button>
        )}
      </div>
      {sessions && visible.length === 0 ? (
        <p class="empty">{sessions.sessions.length === 0 ? text.sessionsEmpty : text.sessionsNoMatch}</p>
      ) : null}
      <div class="session-list">
        {visible.map((item) => (
          <label class="session-row" key={`${item.projectSlug}-${item.id}`}>
            <input type="checkbox" disabled={!item.deletable} checked={selected.has(item.id)} onChange={() => toggleOne(item.id)} />
            <span class="min-w-0">
              <span class="session-title" title={item.title}>{item.title || item.id}</span>
              <span class="hint">{item.projectName} · {formatTimestamp(item.updatedAt, language)}</span>
            </span>
            <span class="session-badges">
              <span class="pill">{formatBytes(item.sizeBytes)}</span>
              {item.subagentCount > 0 ? <span class="pill">{fillTemplate(text.sessionsSubagents, { count: String(item.subagentCount) })}</span> : null}
            </span>
          </label>
        ))}
      </div>
    </section>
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
  localSessions,
  localSessionsLoading,
  versionUpdate,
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
  localSessions: LocalSessionsSnapshot | null;
  localSessionsLoading: boolean;
  versionUpdate: VersionUpdateState | null;
  onUpdatingRates(active: boolean): void;
}) {
  const updated = exchangeRates.updatedAt ? formatTimestamp(exchangeRates.updatedAt, language) : text.rateNever;
  const [section, setSection] = useState<ControlSection>("general");
  const sections = [
    ["general", "subtabGeneral"],
    ["structure", "subtabStructure"],
    ["sessions", "subtabSessions"],
    ["other", "subtabOther"],
  ] as const satisfies readonly (readonly [ControlSection, keyof Copy])[];
  return (
    <div class="stack" role="tabpanel">
      <nav class="tabs" role="tablist" aria-label={text.controlsSections}>
        {sections.map(([id, label]) => (
          <button key={id} class="tab" type="button" role="tab" aria-selected={section === id} onClick={() => setSection(id)}>
            {text[label]}
          </button>
        ))}
      </nav>
      {section === "general" ? <GeneralPanel vscode={vscode} config={config} text={text} versionUpdate={versionUpdate} /> : null}
      {section === "structure" ? <StructurePanel vscode={vscode} config={config} text={text} /> : null}
      {section === "sessions" ? (
        <SessionsPanel vscode={vscode} sessions={localSessions} loading={localSessionsLoading} text={text} language={language} />
      ) : null}
      {section === "other" ? (
      <>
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
        <h2>{text.pollCard}</h2>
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
        </div>
      </section>
      </>
      ) : null}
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

function MetricCard({
  label,
  value,
  hint,
  tone,
  secondary,
}: {
  label: string;
  value: string;
  hint: string;
  tone: Tone;
  secondary?: string | null;
}) {
  return (
    <section class="card metric min-w-0">
      <h3 class="metric-label">{label}</h3>
      <p class={`metric-value tone-${tone}`} title={value}>{value}</p>
      {secondary ? <p class="dual-secondary">{secondary}</p> : null}
      <p class="hint">{hint}</p>
    </section>
  );
}

function QuotaRow({
  name,
  amount,
  meta,
  percent,
  pacing = null,
  pacingLabel = null,
}: {
  name: string;
  amount: string;
  meta: string;
  percent: number | null;
  pacing?: number | null;
  pacingLabel?: string | null;
}) {
  const tone = percentTone(percent);
  const width = percent == null ? 0 : Math.max(0, Math.min(percent, 100));
  const marker = pacing == null ? null : Math.max(0, Math.min(100, pacing));
  return (
    <div class="quota-row">
      <div class="quota-head">
        <div class="min-w-0">
          <div class="quota-name">{name}</div>
          {amount ? <div class="quota-amount">{amount}</div> : null}
        </div>
        <div class="quota-meta">{meta}</div>
      </div>
      <div class="track-wrap">
        <div class="track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined} aria-label={name}>
          <div class={`fill fill-${tone}`} style={{ width: `${width}%` }} />
        </div>
        {marker != null && pacingLabel ? <span class="pacing-marker" style={{ left: `${marker}%` }} title={pacingLabel} role="img" aria-label={pacingLabel} /> : null}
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
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" style={{ strokeWidth: "2", strokeLinecap: "round", strokeLinejoin: "round" }} aria-hidden="true">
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

function modelChoices(
  events: readonly UsageCallEvent[],
  modelUsage: AggregatedTokenUsage | null | undefined,
  hideZeroCalls = true,
): string[] {
  const models = new Set(events.map((event) => event.model));
  for (const item of modelUsage?.models ?? []) {
    if (hideZeroCalls && isZeroFreeCall(item)) continue;
    models.add(item.model);
  }
  return [...models].sort((left, right) => left.localeCompare(right));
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
