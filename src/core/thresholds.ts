import {
  THRESHOLD_DANGER_PERCENT,
  THRESHOLD_WARNING_PERCENT,
  type ThresholdLevel,
  type UsageSnapshot,
} from "./types";

export function thresholdLevel(percent: number): ThresholdLevel {
  if (percent >= THRESHOLD_DANGER_PERCENT) return "danger";
  if (percent >= THRESHOLD_WARNING_PERCENT) return "warning";
  return "normal";
}

const LEVEL_RANK: Record<ThresholdLevel, number> = {
  normal: 0,
  warning: 1,
  danger: 2,
};

export function highestThreshold(snapshot: UsageSnapshot | null): ThresholdLevel {
  if (!snapshot) return "normal";
  const percents = [
    snapshot.pools.cursorModels.percentUsed,
    snapshot.pools.otherModels.percentUsed,
    snapshot.pools.overall.percentUsed,
    snapshot.grokWeekly?.percentUsed ?? null,
  ].filter((value): value is number => value != null && Number.isFinite(value));
  let level: ThresholdLevel = "normal";
  for (const percent of percents) {
    const next = thresholdLevel(percent);
    if (LEVEL_RANK[next] > LEVEL_RANK[level]) level = next;
  }
  return level;
}
