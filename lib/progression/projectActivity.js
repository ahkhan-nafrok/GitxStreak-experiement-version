// lib/progression/projectActivity.js
// Phase 8: what the Progress tab says about the user's TRACKED repositories.
// Pure. The view paints the result; it never counts, ranks or words anything itself.
//
// Honesty rules (each has a test):
//   - "Most active" is the tracked repo with the most commits GitHub attributed to the
//     user in the observed window. Stars, size and quality are never inputs.
//   - Nothing says "dead" or "abandoned". A quiet repo is "none seen" or "N days since
//     the last commit we saw", and only over days that were actually observed.
//   - Without repo-aware data there is no table at all (an explanation instead), never zeros.
import { quietInfo } from "../repoMemory.js";
import { diffDays } from "./dateKeys.js";

const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const MAX_ROWS = 6;

/**
 * @param {object} input
 * @param {Array<{id:string,name?:string,repo?:string,repoId?:string|null}>} input.projects tracked projects (public shape of projectStore)
 * @param {object|null} input.detail    validated gsActivityDetail for this connection, or null
 * @param {object|null} input.memory    validated gsRepoMemory for this connection, or null
 * @param {boolean} input.enabled       repo-aware activity switched on
 * @param {string} input.todayKey
 */
export function projectActivity({ projects, detail, memory, enabled, todayKey }) {
  const tracked = projects ?? [];
  if (tracked.length === 0) return { state: "no-projects", rows: [], mostActive: null, windowDays: null };
  if (!enabled) return { state: "off", rows: [], mostActive: null, windowDays: null };
  if (!detail) return { state: "waiting", rows: [], mostActive: null, windowDays: null };

  // detail.window.toKey is an EXCLUSIVE bound (start of tomorrow), so the day count is the plain difference.
  const windowDays = detail.window ? diffDays(detail.window.fromKey, detail.window.toKey) : null;
  const commits = new Map();
  const days = new Map();
  for (const u of detail.units) {
    if (!(u.c > 0)) continue;
    commits.set(u.r, (commits.get(u.r) ?? 0) + u.c);
    (days.get(u.r) ?? days.set(u.r, new Set()).get(u.r)).add(u.d);
  }

  const rows = tracked.map((p) => {
    const label = p.name || p.repo || p.id;
    if (!p.repoId) return { id: p.id, label, linked: false, commits: 0, activeDays: 0, quiet: null, note: "Not matched to GitHub yet. It links on the next refresh." };
    const c = commits.get(p.repoId) ?? 0;
    const q = quietInfo(memory?.records?.[p.repoId] ?? null, todayKey);
    return { id: p.id, label, linked: true, commits: c, activeDays: days.get(p.repoId)?.size ?? 0, quiet: q, note: noteFor(c, q, windowDays) };
  });

  rows.sort((a, b) => b.commits - a.commits || b.activeDays - a.activeDays || a.label.localeCompare(b.label));
  const top = rows[0];
  const mostActive = top && top.commits > 0 ? { id: top.id, label: top.label, commits: top.commits, activeDays: top.activeDays } : null;
  return { state: "ready", rows: rows.slice(0, MAX_ROWS), hiddenRows: Math.max(0, rows.length - MAX_ROWS), mostActive, windowDays };
}

function noteFor(commits, quiet, windowDays) {
  if (commits > 0) return "";
  if (quiet?.kind === "since-last-seen") return `${plural(quiet.days, "day")} since the last commit we saw`;
  if (quiet?.kind === "none-seen") return `none seen in ${plural(quiet.days, "observed day")}`;
  return `no commits observed in the last ${windowDays ?? 14} days`;
}
