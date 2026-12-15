// lib/historyDimensions.js
// Phase 7: turns a stored baseline (lib/history.js) into independent FACTS
// ("dimensions") and one-time recognition badges. PURE and deterministic: the
// same history + the same BADGE_RULES always give the same answer, so nothing
// here is stored; it is derived when read.
//
// Rules this file holds itself to:
//   - Dimensions stay separate. Account age and observed activity are two facts,
//     never blended into one "experience" number.
//   - Every badge carries its evidence (real dates and counts).
//   - A badge that more data could take away is withheld until coverage is complete;
//     one that more data can only strengthen may show from a partial read.
//   - Wording recognises history on GitHub. It never claims skill or experience.
//   - Thresholds are PROVISIONAL (decision D-10/D-26): placeholders until measured
//     on more accounts. They live in one frozen table with a version.
import { activeDayKeys } from "./history.js";
import { dailyRuns } from "./progression/streaks.js";
import { diffDays, isoWeekId } from "./progression/dateKeys.js";

export const BADGE_RULES_VERSION = 1;
export const BADGE_RULES = Object.freeze({
  "long-arc": { title: "Long Arc", minActiveYears: 3, blurb: "Activity in at least 3 different calendar years." },
  "steady-history": { title: "Steady History", minActiveWeeks: 26, blurb: "Activity in at least 26 different weeks." },
  "repository-founder": { title: "Repository Founder", minOriginalRepos: 5, blurb: "At least 5 original (non-fork) repositories you own." },
  "returning-builder": { title: "Returning Builder", minGapDays: 90, minDaysAfter: 10, blurb: "Came back after 90+ quiet days and was active on 10+ days since." },
});
export const BADGE_DISCLAIMER = "These recognise history on GitHub. They say nothing about skill or experience, and the thresholds are provisional.";

const uniq = (xs) => [...new Set(xs)];

/** @returns the full derived picture of a stored history. */
export function deriveHistory(history, { todayKey = history.asOfDateKey } = {}) {
  const keys = activeDayKeys(history);
  const yearsRead = Object.keys(history.years).length;
  const planned = history.plan.years.length;
  const restricted = Object.values(history.years).reduce((a, y) => a + y.restricted, 0);

  const reasons = [];
  if (history.plan.cappedYears > 0) reasons.push("capped");
  if (yearsRead < planned) reasons.push("unread-years");
  if (history.stopReason === "cancelled") reasons.push("cancelled");
  if (history.stopReason === "error" || history.stopReason === "auth") reasons.push("interrupted");
  if (history.repos?.truncated) reasons.push("repos-capped");
  if (restricted > 0) reasons.push("restricted");
  const contributionsComplete = yearsRead === planned && history.plan.cappedYears === 0 && history.status === "complete";
  const coverage = {
    state: yearsRead === 0 ? "none" : contributionsComplete ? "complete" : "partial",
    yearsRead,
    yearsPlanned: planned,
    reasons,
    note: "Private work you can't see with this token appears only as counts (or not at all).",
  };

  const first = keys[0] ?? null;
  const last = keys[keys.length - 1] ?? null;
  const activeYears = uniq(keys.map((k) => Number(k.slice(0, 4))));
  const weeks = new Set(keys.map(isoWeekId));
  const runs = dailyRuns(keys);
  const longestRun = runs.reduce((best, r) => (!best || r.length > best.length ? r : best), null);

  let longestGap = null;
  for (let i = 1; i < keys.length; i++) {
    const quiet = diffDays(keys[i - 1], keys[i]) - 1;
    if (quiet > 0 && (!longestGap || quiet > longestGap.days)) longestGap = { days: quiet, afterKey: keys[i - 1], beforeKey: keys[i], index: i };
  }
  const daysAfterGap = longestGap ? keys.length - longestGap.index : 0;

  const createdKey = history.accountCreatedAt ? history.accountCreatedAt.slice(0, 10) : null;
  const dims = {
    hasActivity: keys.length > 0,
    coverage,
    totals: Object.values(history.years).reduce(
      (a, y) => ({ contributions: a.contributions + y.total, commits: a.commits + y.commits, prs: a.prs + y.prs, reviews: a.reviews + y.reviews, issues: a.issues + y.issues }),
      { contributions: 0, commits: 0, prs: 0, reviews: 0, issues: 0 },
    ),
    // Two separate facts: when the account was made, and when activity was actually seen.
    longevity: {
      accountCreatedKey: createdKey,
      accountAgeDays: createdKey ? Math.max(0, diffDays(createdKey, todayKey)) : null,
      firstActiveKey: first,
      lastActiveKey: last,
      observedSpanDays: first ? diffDays(first, last) + 1 : 0,
    },
    builder: history.repos
      ? { originalRepos: history.repos.total, publicRepos: history.repos.public, privateRepos: history.repos.private, archived: history.repos.archived, createdByYear: history.repos.createdByYear, earliestCreatedKey: history.repos.earliestCreatedAt?.slice(0, 10) ?? null, complete: !history.repos.truncated }
      : null,
    consistency: {
      activeDays: keys.length,
      activeWeeks: weeks.size,
      activeYears,
      longestRun: longestRun ? { length: longestRun.length, startKey: longestRun.startKey, endKey: longestRun.endKey } : null,
      longestGap: longestGap ? { days: longestGap.days, afterKey: longestGap.afterKey, beforeKey: longestGap.beforeKey, activeDaysSince: daysAfterGap } : null,
    },
    // Release counts are shown as counts only: no release has ever been seen on a reachable account,
    // so nothing here is a "verified release" and no release badge exists yet.
    shipping: history.repos ? { reposWithReleases: history.repos.withReleases, releases: history.repos.releases, verified: false } : null,
  };
  dims.badges = deriveBadges(dims, { contributionsComplete });
  return dims;
}

const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** Badges, each with the evidence that earned it. Order is fixed so output is deterministic. */
export function deriveBadges(dims, { contributionsComplete }) {
  const out = [];
  const R = BADGE_RULES;
  const badge = (id, evidence) => out.push({ id, title: R[id].title, blurb: R[id].blurb, evidence, provisional: true, rulesVersion: BADGE_RULES_VERSION });

  const c = dims.consistency;
  if (c.activeYears.length >= R["long-arc"].minActiveYears) {
    badge("long-arc", [`Active in ${c.activeYears.join(", ")}.`, `First active day ${dims.longevity.firstActiveKey}, latest ${dims.longevity.lastActiveKey}.`]);
  }
  if (c.activeWeeks >= R["steady-history"].minActiveWeeks) {
    badge("steady-history", [`${plural(c.activeWeeks, "different week")} with activity.`, `${plural(c.activeDays, "active day")} in total.`]);
  }
  if (dims.builder && dims.builder.originalRepos >= R["repository-founder"].minOriginalRepos) {
    badge("repository-founder", [`${plural(dims.builder.originalRepos, "original repository")} you own${dims.builder.complete ? "" : " (at least; the list was capped)"}.`, `Earliest created ${dims.builder.earliestCreatedKey}.`]);
  }
  const g = c.longestGap;
  // A gap can vanish when older years are read, so this one needs a complete read.
  if (contributionsComplete && g && g.days >= R["returning-builder"].minGapDays && g.activeDaysSince >= R["returning-builder"].minDaysAfter) {
    badge("returning-builder", [`${plural(g.days, "quiet day")} between ${g.afterKey} and ${g.beforeKey}.`, `${plural(g.activeDaysSince, "active day")} since the return.`]);
  }
  return out;
}

const REASON_TEXT = {
  capped: "your account has more years than the 20-year cap",
  "unread-years": null, // filled with counts below
  cancelled: "you cancelled before it finished",
  interrupted: "it was interrupted",
  "repos-capped": "the repository list hit its 500-repository cap",
  restricted: "some of your work is private to GitHub",
};

/** One honest sentence about how complete a baseline is. The view renders it and decides nothing. */
export function describeHistoryCoverage(coverage) {
  if (coverage.state === "none") return "No years have been read yet.";
  if (coverage.state === "complete") return `Read all ${coverage.yearsRead} ${coverage.yearsRead === 1 ? "year" : "years"} of contribution history. ${coverage.note}`;
  const why = coverage.reasons.map((r) => (r === "unread-years" ? `${coverage.yearsRead} of ${coverage.yearsPlanned} years were read` : REASON_TEXT[r])).filter(Boolean);
  return `Partial: ${why.join("; ")}. ${coverage.note}`;
}
