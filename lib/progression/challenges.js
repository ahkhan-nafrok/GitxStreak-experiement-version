// lib/progression/challenges.js
// The Challenge engine (Plan Phase 9), as pure functions.
//
// A challenge is a voluntary, bounded commitment. Four ideas keep it honest:
//   1. The DEFINITION is frozen at enrollment (invariant 23). Later changes to the
//      template table, rewards or rules never alter a challenge already accepted.
//   2. PROGRESS IS DERIVED from the activity data on or after the enrollment day.
//      Nothing accumulates, so there is nothing to desync and nothing retroactive.
//   3. Terminal outcomes are LATCHED once seen (a small `resolution`), so a win can
//      never disappear because the underlying window rolled out of the data we keep.
//   4. There is no failure state and no penalty. Outcomes are completed, expired or
//      cancelled; none of them removes XP that was already earned.
//
// XP: a verified template pays its reward once, as one ledger entry keyed by the
// instance id (see deriveAwards' `challengeCompletions`). Self-reported goals pay nothing.
import { addDays, diffDays } from "./dateKeys.js";

export const CHALLENGES_VERSION = 1;

export const MAX_ACTIVE = 2;       // at most two running at once, never two of one template
export const COOLDOWN_DAYS = 7;    // after a template's last instance ended (cancel counts)
export const TITLE_MAX = 60;
export const MAX_REWARD = 100;

const d = (o) => Object.freeze(o);

/**
 * template → presets. `windowDays` is inclusive of the enrollment day.
 * Project challenges are capped at 14 days because per-repository activity is only
 * retained for 14 days (gsActivityDetail); a longer window could not be judged fairly.
 */
export const TEMPLATES = d({
  "active-days": d({
    label: "Active days", verified: true, scope: "account",
    presets: d({
      "a5in7": d({ target: 5, windowDays: 7, reward: 10 }),
      "a12in20": d({ target: 12, windowDays: 20, reward: 25 }),
      "a20in30": d({ target: 20, windowDays: 30, reward: 40 }),
    }),
  }),
  "project-days": d({
    label: "Project days", verified: true, scope: "repo", needsRepoData: true,
    presets: d({
      "p3in7": d({ target: 3, windowDays: 7, reward: 15 }),
      "p5in14": d({ target: 5, windowDays: 14, reward: 25 }),
    }),
  }),
  personal: d({
    label: "Personal goal", verified: false, scope: "self",
    presets: d({
      "s7": d({ target: 1, windowDays: 7, reward: 0 }),
      "s14": d({ target: 1, windowDays: 14, reward: 0 }),
      "s30": d({ target: 1, windowDays: 30, reward: 0 }),
    }),
  }),
});

const cleanTitle = (t) => String(t ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, TITLE_MAX);
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

/**
 * Builds the immutable definition, or returns {error}. Rewards, targets and windows are
 * COPIED from the template table here, once; nothing reads the table again afterwards.
 */
export function buildDefinition({ template, presetId, repoId = null, repoLabel = null, title = null }, { todayKey, rulesVersion }) {
  const t = TEMPLATES[template];
  const p = t?.presets[presetId];
  if (!t || !p) return { error: "unknown-template" };
  const def = {
    version: CHALLENGES_VERSION,
    template, presetId,
    verified: t.verified,
    startKey: todayKey,
    windowDays: p.windowDays,
    target: p.target,
    reward: p.reward,
    rulesVersion,
  };
  if (t.scope === "repo") {
    if (typeof repoId !== "string" || !/^[A-Za-z0-9_=+/-]{1,100}$/.test(repoId)) return { error: "needs-repo" };
    def.repoId = repoId;
    def.repoLabel = cleanTitle(repoLabel) || "a tracked project"; // display only; never used for matching
  }
  if (t.scope === "self") {
    def.title = cleanTitle(title);
    if (!def.title) return { error: "needs-title" };
  }
  return { definition: Object.freeze(def) };
}

export const endKeyOf = (def) => addDays(def.startKey, def.windowDays - 1);

/** Why a new enrollment is refused, or null when allowed. `instances` is every instance for this account. */
export function enrollmentProblem(instances, { template, todayKey, enrichmentEnabled, trackedRepoIds = [], repoId = null }) {
  const t = TEMPLATES[template];
  if (!t) return "unknown-template";
  // Callers pass the evaluated `status` and `endedOn` when they have them (so an unlatched win counts as
  // finished); otherwise they are worked out from the resolution and the window alone.
  const statusOf = (i) => i.status ?? (i.resolution ? i.resolution.status : endKeyOf(i.definition) < todayKey ? "expired" : "active");
  const live = instances.filter((i) => statusOf(i) === "active");
  if (live.length >= MAX_ACTIVE) return "too-many-active";
  if (live.some((i) => i.definition.template === template)) return "template-active";
  // Cooldown: measured from the day that instance ended (resolved, cancelled or its window closed).
  for (const i of instances.filter((x) => x.definition.template === template)) {
    const endedOn = i.endedOn ?? (i.resolution ? i.resolution.on : endKeyOf(i.definition));
    if (diffDays(endedOn, todayKey) < COOLDOWN_DAYS) return "cooldown";
  }
  if (t.needsRepoData) {
    if (!enrichmentEnabled) return "needs-repo-activity";
    if (!repoId || !trackedRepoIds.includes(repoId)) return "needs-tracked-repo";
  }
  return null;
}

/**
 * Evaluates one instance against the data.
 * @returns {{status:"active"|"completed"|"expired"|"cancelled", done:number, target:number, startKey, endKey,
 *            daysLeft:number|null, completedOn:string|null, verified:boolean, selfReported:boolean,
 *            latched:boolean, note:string|null}}
 */
export function evaluateChallenge(instance, { dayMap = {}, repoActivity = null, todayKey }) {
  const def = instance.definition;
  const startKey = def.startKey;
  const endKey = endKeyOf(def);
  const base = { target: def.target, startKey, endKey, verified: def.verified, selfReported: !def.verified };
  const r = instance.resolution;
  if (r) {
    return { ...base, status: r.status, done: r.done ?? 0, daysLeft: null, completedOn: r.status === "completed" ? r.on : null, latched: true, note: noteFor(r.status, def, false) };
  }

  let done = 0, completedOn = null, waiting = false;
  if (def.verified) {
    const last = todayKey < endKey ? todayKey : endKey;
    for (let k = startKey; k <= last; k = addDays(k, 1)) {
      if (!(dayMap[k]?.count > 0)) continue;
      if (def.template === "project-days") {
        if (!repoActivity?.days) { waiting = true; break; }
        if (!(repoActivity.days[k] || []).includes(def.repoId)) continue;
      }
      done++;
      if (done === def.target && !completedOn) completedOn = k;
    }
  }
  if (completedOn) return { ...base, status: "completed", done: Math.min(done, def.target), daysLeft: null, completedOn, latched: false, note: null };
  if (todayKey > endKey) return { ...base, status: "expired", done, daysLeft: null, completedOn: null, latched: false, note: noteFor("expired", def, waiting) };
  return { ...base, status: "active", done, daysLeft: Math.max(0, diffDays(todayKey, endKey)), completedOn: null, latched: false, note: waiting ? "Waiting for repository activity to be read." : null };
}

function noteFor(status, def, waiting) {
  if (status === "expired") return waiting || def.template === "project-days" ? "The window closed. Repository activity can only be judged while it is within the last 14 days." : "The window closed.";
  if (status === "cancelled") return "Cancelled. Nothing was lost.";
  return null;
}

const goalText = (template, target, windowDays, repoLabel, title) =>
  template === "active-days" ? `${plural(target, "active day")} in ${plural(windowDays, "day")}`
  : template === "project-days" ? `${plural(target, "active day")} on ${repoLabel} in ${plural(windowDays, "day")}`
  : title;

/** Text for a start button, from the template table (the only place wording and numbers meet). */
export function describePreset(template, presetId, { repoLabel = "a tracked project" } = {}) {
  const p = TEMPLATES[template].presets[presetId];
  const reward = p.reward > 0 ? `${p.reward} XP` : "no XP";
  return template === "personal" ? { goal: `Personal goal, ${plural(p.windowDays, "day")}`, reward, text: `Personal goal, ${plural(p.windowDays, "day")}` }
    : { goal: goalText(template, p.target, p.windowDays, repoLabel), reward, text: `${goalText(template, p.target, p.windowDays, repoLabel)} · ${reward}` };
}

const REFUSALS = {
  "too-many-active": `You already have ${MAX_ACTIVE} running. Finish or cancel one first.`,
  "template-active": "That kind of challenge is already running.",
  cooldown: `Take a short break: the same kind can start again ${COOLDOWN_DAYS} days after the last one ended.`,
  "needs-repo-activity": "Turn on Repo-aware XP (beta) in Settings to use project challenges.",
  "needs-tracked-repo": "Pick one of your tracked projects (it links to GitHub after a refresh).",
  "needs-title": "Write what you want to do first.",
  "account-mismatch": "These challenges belong to another GitHub account.",
  corrupt: "Challenge data couldn't be read, so nothing was changed.",
};
export const describeRefusal = (reason) => REFUSALS[reason] ?? "That challenge can't be started right now.";

/** Plain-language card text, so the view never words or counts anything itself. */
export function describeChallenge(instance, ev) {
  const def = instance.definition;
  const goal = goalText(def.template, def.target, def.windowDays, def.repoLabel, def.title);
  const counts =
    def.template === "personal" ? "Counts when you mark it done. Self-reported, nothing is checked." :
    def.template === "project-days" ? "Counts days with a commit to that project that GitHub also shows on your calendar." :
    "Counts days with any contribution on your GitHub calendar.";
  const reward = def.reward <= 0 ? "No XP (self-reported)"
    : ev.status === "completed" && ev.latched ? `${def.reward} XP earned`
    : ev.status === "completed" ? `${def.reward} XP, added at the next refresh`
    : ev.status === "active" ? `${def.reward} XP when completed`
    : `${def.reward} XP (not earned)`;
  const left = ev.status === "active" ? (ev.daysLeft === 0 ? "Last day" : `${plural(ev.daysLeft, "day")} left`) : null;
  const progress = def.template === "personal" ? null : `${ev.done} of ${ev.target}`;
  return { title: TEMPLATES[def.template].label, goal, counts, reward, left, progress, verifiedLabel: def.verified ? "Verified from GitHub" : "Self-reported", window: `${def.startKey} to ${ev.endKey}`, pct: def.template === "personal" ? (ev.status === "completed" ? 1 : 0) : Math.min(1, ev.done / ev.target) };
}

/**
 * One pass over every instance:
 *  - evaluations (for the view),
 *  - completions (verified, reward > 0, completed) for deriveAwards,
 *  - toLatch (terminal outcomes seen now that are not stored yet).
 */
export function resolveAll(instances, ctx) {
  const evaluations = [], completions = [], toLatch = [];
  for (const instance of instances) {
    const ev = evaluateChallenge(instance, ctx);
    evaluations.push({ id: instance.id, ev });
    const def = instance.definition;
    if (ev.status === "completed" && def.verified && def.reward > 0 && def.reward <= MAX_REWARD) {
      completions.push({ id: instance.id, completedOn: ev.completedOn, reward: def.reward, template: def.template, target: def.target, windowDays: def.windowDays });
    }
    if (!ev.latched && ev.status !== "active") toLatch.push({ id: instance.id, status: ev.status, on: ev.completedOn ?? (ev.status === "expired" ? ev.endKey : ctx.todayKey), done: ev.done });
  }
  return { evaluations, completions, toLatch };
}
