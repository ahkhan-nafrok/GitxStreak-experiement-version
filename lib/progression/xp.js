// lib/progression/xp.js
// The XP Engine, as pure functions. There is no event bus: XP is DERIVED.
// `deriveAwards` looks at the day map + config and returns every award that
// the data currently justifies, each with a stable idempotency key. The store
// appends only keys it hasn't seen. Re-running with the same data yields the
// same keys, so polling, re-fetching, restarts and concurrent windows can
// never double-pay — idempotency is a property of the keys, not of timing.
//
// Policy (explicit, per design §5.5 / §10.1):
//   * No retroactive XP: only days on/after `trackingStartKey` are considered.
//   * One award per (rule, subject). Different rules may stack on the same day;
//     within a rule nothing repeats (weekly = per ISO week, run = per streak).
//   * Nothing counts volume: a day pays once however many commits it holds, so
//     the weekly ceiling is 7 active days plus one weekly reward.
//   * The weekly reward scales with the target in force that week (capped at
//     3), so lowering the target never pays more.
//   * A rule added after tracking began only counts days from when it arrived
//     (`ruleStart`), the same live-only principle as `trackingStartKey`.
//   * `RULES_VERSION` is stamped on every ledger entry; changing an amount
//     never rewrites old entries.

import { addDays, maxKey } from "./dateKeys.js";
import { activeDayKeys, dailyRuns, weeklyTargetHits, targetForWeek } from "./streaks.js";

export const RULES_VERSION = 4;

export const RULES = Object.freeze({
  "first-active-day": { category: "consistency", amount: 5 },
  "active-day": { category: "consistency", amount: 2, since: 2 },
  // `amount` is the full reward; targets listed in `amountByTarget` earn less.
  "weekly-target": { category: "consistency", amount: 20, amountByTarget: Object.freeze({ 1: 7, 2: 13 }) },
  "daily-streak-7": { category: "consistency", amount: 20, runLength: 7 },
  "first-tracked-repo": { category: "building", amount: 15 },
  // Phase 6 (D-20): at most ONE per day however many tracked repos were touched, so tracking
  // ten repos is not a multiplier. Needs repo-aware activity switched on (D-21).
  "tracked-update": { category: "building", amount: 5, since: 3 },
  // Phase 9 (D-31): the reward is copied from the challenge's immutable definition at enrollment,
  // so `amount` here is only a placeholder and never read for payment. One entry per challenge.
  "challenge-complete": { category: "commitment", amount: 0, since: 4 },
});

/** Level curve: reaching level L+1 from L costs base + step*(L-1) XP (decision D-01). */
export const DEFAULT_CURVE = Object.freeze({ base: 50, step: 10 });

export const weeklyRewardFor = (target) =>
  RULES["weekly-target"].amountByTarget[target] ?? RULES["weekly-target"].amount;

export function levelFromXp(xp, curve = DEFAULT_CURVE) {
  const total = Number.isFinite(xp) && xp > 0 ? Math.floor(xp) : 0;
  let level = 1;
  let spent = 0;
  for (let guard = 0; guard < 100_000; guard++) {
    const cost = curve.base + curve.step * (level - 1);
    if (total < spent + cost) {
      const into = total - spent;
      return { level, xpIntoLevel: into, xpForNext: cost, pct: into / cost, totalAtLevelStart: spent };
    }
    spent += cost;
    level++;
  }
  throw new Error("levelFromXp: curve never terminates");
}

export function balanceOf(ledger) {
  let sum = 0;
  for (const e of ledger || []) if (Number.isFinite(e?.amount)) sum += e.amount;
  return sum;
}

const candidate = (ruleId, subject, occurredOn, detail = {}, amount = RULES[ruleId].amount) => ({
  key: subject ? `${ruleId}:${subject}` : ruleId,
  ruleId,
  ruleVersion: RULES_VERSION,
  category: RULES[ruleId].category,
  amount,
  occurredOn,
  detail,
});

/**
 * @param {object} input
 * @param {Record<string,{count:number}>} input.dayMap
 * @param {string} input.todayKey               UTC "today"
 * @param {string} input.trackingStartKey       first day that may earn XP
 * @param {{weeklyTarget:number,targetHistory?:Array,dailyEnabled:boolean,dailyEnabledSinceKey:string|null}} input.config
 * @param {number} input.trackedRepoCount
 * @param {string[]} [input.preclaimed]         one-time rules already satisfied at onboarding
 * @param {Array} [input.existing]              current ledger (only used to recognise an already-paid streak run)
 * @param {Record<string,string>} [input.ruleStart] first eligible day for rules added after tracking began
 * @param {{days:Record<string,string[]>}|null} [input.repoActivity] repo ids with commits per day (Phase 6)
 * @param {Array<{repoId:string,sinceKey:string|null}>} [input.trackedRepos] tracked repos with a known id
 * @returns {Array} candidates, deterministic order (date, then key)
 */
export function deriveAwards({ dayMap, todayKey, trackingStartKey, config, trackedRepoCount, preclaimed = [], existing = [], ruleStart = {}, repoActivity = null, trackedRepos = [], challengeCompletions = [] }) {
  const out = [];

  // 1. First active day (one-time).
  const live = activeDayKeys(dayMap, { todayKey, fromKey: trackingStartKey });
  if (live.length > 0) out.push(candidate("first-active-day", null, live[0]));

  // 2. Every distinct active day.
  const activeDayFrom = maxKey(trackingStartKey, ruleStart["active-day"] || trackingStartKey);
  for (const day of live) {
    if (day >= activeDayFrom) out.push(candidate("active-day", day, day));
  }

  // 3. Weekly target, once per ISO week, judged by that week's target.
  const targetFor = (weekStart) => targetForWeek(config, weekStart);
  for (const hit of weeklyTargetHits(dayMap, { targetFor, todayKey, fromKey: trackingStartKey })) {
    // `detail` must depend only on WHAT was earned, never on WHEN we noticed it
    // (e.g. no "days so far" count), or the same award would serialize differently
    // for a daily user and a once-a-month user.
    const detail = { weekId: hit.weekId, target: hit.target };
    out.push(candidate("weekly-target", hit.weekId, hit.reachedOn, detail, weeklyRewardFor(hit.target)));
  }

  // 4. Seven-day daily streak — only while the optional daily streak is enabled,
  //    and only counting days since it was enabled (no fabricated continuity).
  if (config?.dailyEnabled) {
    const from = maxKey(trackingStartKey, config.dailyEnabledSinceKey || trackingStartKey);
    const need = RULES["daily-streak-7"].runLength;
    // A paid run is identified by the first-`need`-day window it was paid for.
    // If GitHub later backfills an earlier day, the run's start moves; matching
    // by overlap keeps it the same run instead of paying twice.
    const paid = existing
      .filter((e) => e?.ruleId === "daily-streak-7" && e.detail?.startKey)
      .map((e) => ({ s: e.detail.startKey, e: addDays(e.detail.startKey, need - 1) }));
    for (const run of dailyRuns(activeDayKeys(dayMap, { todayKey, fromKey: from }))) {
      if (run.length < need) continue;
      const winEnd = addDays(run.startKey, need - 1);
      if (paid.some((p) => p.s <= run.endKey && run.startKey <= p.e)) continue;
      out.push(candidate("daily-streak-7", run.startKey, winEnd, { startKey: run.startKey, endKey: winEnd }));
    }
  }

  // 5. First tracked repository (one-time, skipped if it already existed at onboarding).
  if (trackedRepoCount > 0 && !preclaimed.includes("first-tracked-repo")) {
    out.push(candidate("first-tracked-repo", null, todayKey));
  }

  // 6. A commit to a tracked repository (Phase 6, one per day, opt-in). Counts only days that are
  //    (a) on/after tracking began, the rule arrived and repo-aware XP was switched on, (b) on/after
  //    the repo itself was added, and (c) active on GitHub's own calendar. Commit data comes from the
  //    user's own contributions, so other people's commits in a tracked repo cannot pay.
  if (config?.enrichmentEnabled && repoActivity?.days && trackedRepos.length > 0) {
    const from = maxKey(maxKey(trackingStartKey, ruleStart["tracked-update"] || trackingStartKey), config.enrichmentEnabledSinceKey || trackingStartKey);
    for (const day of Object.keys(repoActivity.days).sort()) {
      if (day < from || day > todayKey || !(dayMap[day]?.count > 0)) continue;
      const earned = repoActivity.days[day].some((id) => trackedRepos.some((t) => t.repoId === id && (!t.sinceKey || day >= t.sinceKey)));
      if (earned) out.push(candidate("tracked-update", day, day));
    }
  }

  // 7. Challenge completions (Phase 9). The reward and the facts come from the instance's own frozen
  //    definition, never from the rule table, and the key is the instance id, so a win pays exactly once.
  //    A completion dated before tracking began is ignored (no retroactive XP).
  for (const c of challengeCompletions) {
    if (!c || typeof c.id !== "string" || !Number.isInteger(c.reward) || c.reward < 1 || c.reward > 100) continue;
    if (!(c.completedOn >= trackingStartKey) || c.completedOn > todayKey) continue;
    out.push(candidate("challenge-complete", c.id, c.completedOn, { template: c.template, target: c.target, windowDays: c.windowDays }, c.reward));
  }

  out.sort((a, b) => (a.occurredOn === b.occurredOn ? (a.key < b.key ? -1 : 1) : a.occurredOn < b.occurredOn ? -1 : 1));
  return out;
}

/** Human-readable reason, rendered from the entry (not stored) so the ledger stays small and wording can improve. */
export function explainAward(entry) {
  const d = entry?.detail || {};
  switch (entry?.ruleId) {
    case "first-active-day":
      return `First active day since GITSTREAK started tracking (${entry.occurredOn}).`;
    case "active-day":
      return `Active day on ${entry.occurredOn}.`;
    case "weekly-target":
      return `Weekly target met: ${d.target ?? "?"} active day${d.target === 1 ? "" : "s"} in ${d.weekId ?? "that week"}.`;
    case "daily-streak-7":
      return `7 active days in a row, starting ${d.startKey ?? entry.occurredOn}.`;
    case "first-tracked-repo":
      return "Started tracking your first repository.";
    case "tracked-update":
      return `Committed to a repository you track on ${entry.occurredOn}.`;
    case "challenge-complete":
      return `Completed a challenge: ${d.target ?? "?"} ${d.template === "project-days" ? "active days on a tracked project" : "active days"} in ${d.windowDays ?? "?"} days.`;
    default:
      return `Awarded under rule ${entry?.ruleId ?? "unknown"} (v${entry?.ruleVersion ?? "?"}).`;
  }
}
