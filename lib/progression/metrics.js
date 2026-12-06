// lib/progression/metrics.js
// Pure read-side numbers for the Progress tab: activity windows with a trend
// against the previous period, the weekly-goal completion rate, and a short
// weekly series. No storage, no network, no clock — everything is a function of
// (dayMap, todayKey, config), so it is deterministic and cheap to test.
//
// Honesty rules (the whole point of this module):
//   * A comparison is only offered when the PREVIOUS window is fully covered by
//     the data we hold; otherwise `trend` is null and `trendReason` says why.
//     Never a divide-by-zero, never "+∞%", never NaN.
//   * A completion rate counts only weeks that are over AND fully covered, and
//     always reports its numerator and denominator.
//   * Nothing here awards or stores anything.
import { eachDay, addDays, weekStartKey, isValidDateKey } from "./dateKeys.js";
import { coverageStartOf, targetForWeek } from "./streaks.js";

export const WINDOWS = Object.freeze([7, 30, 90, 365]);
export const COMPLETION_WEEKS = 12;
export const SERIES_WEEKS = 12;

const countOf = (dayMap, key) => {
  const c = dayMap?.[key]?.count;
  return typeof c === "number" && Number.isFinite(c) && c > 0 ? c : 0;
};

function sumRange(dayMap, from, to) {
  let total = 0;
  let activeDays = 0;
  for (const key of eachDay(from, to)) {
    const c = countOf(dayMap, key);
    total += c;
    if (c > 0) activeDays++;
  }
  return { total, activeDays };
}

/**
 * One window ending today (inclusive) of `days` days, compared with the `days`
 * days before it.
 *
 * @returns {{days:number, from:string, to:string, total:number, activeDays:number,
 *   previous:{from:string,to:string,total:number,activeDays:number}|null,
 *   trend:{direction:"up"|"down"|"flat", pct:number}|null,
 *   trendReason:"no-history"|"no-baseline"|null,
 *   covered:boolean}}
 */
export function windowStats(dayMap, { todayKey, days, coverageStartKey = coverageStartOf(dayMap) }) {
  if (!isValidDateKey(todayKey)) throw new Error(`todayKey must be a YYYY-MM-DD date key, got ${todayKey}`);
  if (!Number.isInteger(days) || days < 1) throw new Error(`days must be a positive integer, got ${days}`);
  const from = addDays(todayKey, -(days - 1));
  const cur = sumRange(dayMap, from, todayKey);
  // `covered`: the data reaches back to the start of this window (a 365-day
  // window on a 3-week-old cache is a partial picture, and says so).
  const covered = coverageStartKey !== null && coverageStartKey <= from;
  const prevTo = addDays(from, -1);
  const prevFrom = addDays(prevTo, -(days - 1));
  const base = { days, from, to: todayKey, ...cur, covered };
  if (coverageStartKey === null || coverageStartKey > prevFrom) {
    return { ...base, previous: null, trend: null, trendReason: "no-history" };
  }
  const prev = sumRange(dayMap, prevFrom, prevTo);
  const previous = { from: prevFrom, to: prevTo, ...prev };
  if (prev.total === 0) return { ...base, previous, trend: null, trendReason: "no-baseline" };
  const pct = Math.round(((cur.total - prev.total) / prev.total) * 100);
  const direction = cur.total === prev.total ? "flat" : cur.total > prev.total ? "up" : "down";
  return { ...base, previous, trend: { direction, pct: Math.abs(pct) }, trendReason: null };
}

/**
 * Of the last `weeks` COMPLETED weeks that the data fully covers, how many met
 * the target in force that week. Returns { met, total, weeks } where `total`
 * is the denominator; total 0 means "nothing to judge yet" (callers show a dash).
 * The week in progress is never counted, nor is a week the data only partly covers.
 */
export function completionRate(dayMap, { todayKey, config, weeks = COMPLETION_WEEKS, coverageStartKey = coverageStartOf(dayMap) }) {
  if (!isValidDateKey(todayKey)) throw new Error(`todayKey must be a YYYY-MM-DD date key, got ${todayKey}`);
  const out = { met: 0, total: 0, weeks: [] };
  if (coverageStartKey === null) return out;
  const thisWeek = weekStartKey(todayKey);
  for (let i = weeks; i >= 1; i--) {
    const ws = addDays(thisWeek, -7 * i);
    if (ws < coverageStartKey) continue; // starts before our data: partial week
    const { activeDays } = sumRange(dayMap, ws, addDays(ws, 6));
    const target = targetForWeek(config, ws);
    const met = activeDays >= target;
    out.weeks.push({ weekStart: ws, activeDays, target, met });
    out.total++;
    if (met) out.met++;
  }
  return out;
}

/**
 * Active days per week for the last `weeks` weeks including the current one,
 * oldest first. `partial` marks the week in progress and any week that starts
 * before our data does, so a chart can draw them differently.
 */
export function weeklySeries(dayMap, { todayKey, weeks = SERIES_WEEKS, coverageStartKey = coverageStartOf(dayMap) }) {
  if (!isValidDateKey(todayKey)) throw new Error(`todayKey must be a YYYY-MM-DD date key, got ${todayKey}`);
  const thisWeek = weekStartKey(todayKey);
  const out = [];
  for (let i = weeks - 1; i >= 0; i--) {
    const ws = addDays(thisWeek, -7 * i);
    const end = addDays(ws, 6);
    const { activeDays } = sumRange(dayMap, ws, end > todayKey ? todayKey : end);
    const partial = i === 0 || coverageStartKey === null || ws < coverageStartKey;
    out.push({ weekStart: ws, activeDays, partial });
  }
  return out;
}

/** Everything the Progress tab shows from activity data, in one call. */
export function progressMetrics(dayMap, { todayKey, config }) {
  const coverageStartKey = coverageStartOf(dayMap);
  return {
    windows: WINDOWS.map((days) => windowStats(dayMap, { todayKey, days, coverageStartKey })),
    completion: completionRate(dayMap, { todayKey, config, coverageStartKey }),
    series: weeklySeries(dayMap, { todayKey, coverageStartKey }),
  };
}
