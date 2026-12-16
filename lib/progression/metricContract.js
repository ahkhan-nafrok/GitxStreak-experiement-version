// lib/progression/metricContract.js
// The metric quality contract (design §7.4). Every number the Progress tab shows is
// registered here with a plain-language definition, its date range, its source, its
// numerator/denominator when it is a rate, how complete it can be, and a calculation
// version. The view renders the "About these numbers" list from THIS table, and a
// contract test fails when a metric is shown without an entry (or registered with a
// missing field), so a number can never ship unexplained.
//
// Pure data and checks. No metric is computed here.

export const CALC_VERSION = 1;

const KINDS = ["count", "rate", "state"];
const COMPLETENESS = ["exact", "partial-flagged"];

const m = (id, label, kind, def) => Object.freeze({ id, label, kind, calcVersion: CALC_VERSION, ...def });

export const METRICS = Object.freeze({
  "level-xp": m("level-xp", "Level and XP", "count", {
    definition: "XP is the sum of ledger entries earned by showing up. A level is a GITSTREAK milestone, not a skill rating.",
    range: "Since you started tracking",
    source: "Local XP ledger (never changed by history)",
    completeness: "exact",
  }),
  "week-progress": m("week-progress", "This week", "count", {
    definition: "Days with at least one GitHub contribution this ISO week (Monday to Sunday, UTC), against your weekly goal.",
    range: "The current ISO week, UTC days",
    source: "Your GitHub contribution calendar",
    completeness: "exact",
  }),
  "weekly-streak": m("weekly-streak", "Weekly streak", "count", {
    definition: "Consecutive ISO weeks in which you met the weekly goal in force that week. A trailing + means the count may be longer than the data we hold.",
    range: "All tracked weeks",
    source: "Your GitHub contribution calendar",
    completeness: "partial-flagged",
  }),
  "daily-streak": m("daily-streak", "Daily streak", "count", {
    definition: "Consecutive UTC days with at least one contribution. Shown only if you turned it on.",
    range: "Since the daily streak was switched on, UTC days",
    source: "Your GitHub contribution calendar",
    completeness: "partial-flagged",
  }),
  "goal-rate": m("goal-rate", "Goal met, last 12 weeks", "rate", {
    definition: "Complete weeks in which you met the goal in force that week, out of complete weeks we have data for. The current week and weeks before your data starts are excluded.",
    range: "Last 12 ISO weeks, complete weeks only",
    source: "Your GitHub contribution calendar",
    numerator: "Complete weeks where the goal was met",
    denominator: "Complete weeks with data",
    completeness: "partial-flagged",
  }),
  "activity-windows": m("activity-windows", "Activity windows", "count", {
    definition: "Contributions and active days as GitHub counts them on your profile, with a trend against the period just before. Marked partial when our data starts inside the window.",
    range: "Last 7, 30, 90 and 365 UTC days",
    source: "Your GitHub contribution calendar",
    completeness: "partial-flagged",
  }),
  "weekly-series": m("weekly-series", "Active days per week", "count", {
    definition: "Active days in each of the last 12 ISO weeks. Lighter bars are partial weeks.",
    range: "Last 12 ISO weeks",
    source: "Your GitHub contribution calendar",
    completeness: "partial-flagged",
  }),
  "repo-commits": m("repo-commits", "Commits per tracked project", "count", {
    definition: "Commits GitHub attributes to you in a repository you track, as seen by repo-aware activity. It is what we observed, not a measure of effort or quality.",
    range: "The last 14 UTC days",
    source: "GitHub repository activity (Repo-aware XP must be on)",
    completeness: "partial-flagged",
  }),
  "repo-quiet": m("repo-quiet", "Quiet days", "state", {
    definition: "Days since we last saw you commit to a tracked repository. It counts only days we were watching, so it reports what was seen and makes no judgement about the project.",
    range: "From when we began observing that repository",
    source: "Observation record kept on this device",
    completeness: "partial-flagged",
  }),
  "history-facts": m("history-facts", "History", "state", {
    definition: "Facts read once from your whole GitHub history: dates, active days and weeks, original repository count. Badges recognise history on GitHub, not skill or experience.",
    range: "Your whole account, or the years that were read",
    source: "One-time history read (no XP)",
    completeness: "partial-flagged",
  }),
});

/** Returns null when `metric` honours the contract, otherwise the first problem found. */
export function validateMetric(metric) {
  if (!metric || typeof metric !== "object") return "not an object";
  for (const f of ["id", "label", "definition", "range", "source"]) {
    if (typeof metric[f] !== "string" || metric[f].trim() === "") return `missing ${f}`;
  }
  if (!KINDS.includes(metric.kind)) return "kind must be count, rate or state";
  if (!COMPLETENESS.includes(metric.completeness)) return "completeness must be exact or partial-flagged";
  if (!Number.isInteger(metric.calcVersion) || metric.calcVersion < 1) return "missing calcVersion";
  if (metric.kind === "rate") {
    for (const f of ["numerator", "denominator"]) {
      if (typeof metric[f] !== "string" || metric[f].trim() === "") return `a rate needs ${f}`;
    }
  }
  return null;
}

/** Ordered list for rendering. Order is the table order. */
export const metricList = () => Object.values(METRICS);
