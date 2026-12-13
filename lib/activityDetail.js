// lib/activityDetail.js
// Phase 6: the per-repository, per-day view of the user's recent activity.
// PURE: no network, no storage. `enrichRunner.js` fetches and stores; this file
// builds the query, turns GitHub's answer into compact "repo×day" units, says
// how complete that answer is, and validates what is read back from disk.
//
// Facts it is built on (recorded in GITSTREAK-PHASE6-PLAN.md §1, from the real spike):
//   * contributionsCollection gives ONE node per repository per day.
//   * A commit node's `occurredAt` is a day anchor (always the same time of day),
//     not a commit time. So a unit's day is the DATE PART of GitHub's own value,
//     the same key GitHub's calendar uses. We never re-bucket days (decision D-08).
//   * Counts can be incomplete (restricted/private work, per-repo node caps, and an
//     unexplained gap between the total and the per-repo list), so every result
//     carries a coverage verdict instead of pretending to be complete.
//
// Privacy: a private repository's name is never kept. Public names are kept only
// to show something readable; matching tracked repos happens before storage.

import { addDays, isValidDateKey } from "./progression/dateKeys.js";

export const DETAIL_KEY = "gsActivityDetail";
export const DETAIL_SCHEMA = 1;
export const ENRICH_WINDOW_DAYS = 14;
export const MAX_REPOS = 25; // commitContributionsByRepository(maxRepositories)
export const NODES_PER_REPO = 20; // 14 days can never need more than 14
export const FAMILY_NODES = 50; // PRs / reviews / issues in the window
export const MAX_UNITS = 500; // hard ceiling on what is stored: 25 repos × 14 days = 350, plus slack

const REPO_ID = /^[A-Za-z0-9_=+/-]{1,100}$/;
const isRepoId = (v) => typeof v === "string" && REPO_ID.test(v);
const count = (v) => (Number.isInteger(v) && v > 0 ? v : 0);

/** The UTC window to ask for: the last ENRICH_WINDOW_DAYS days including today. */
export function getEnrichWindow(now = new Date()) {
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const asOfDateKey = today.toISOString().slice(0, 10);
  const fromKey = addDays(asOfDateKey, -(ENRICH_WINDOW_DAYS - 1));
  const toKey = addDays(asOfDateKey, 1); // exclusive upper bound = start of tomorrow
  return { fromKey, toKey, from: `${fromKey}T00:00:00.000Z`, to: `${toKey}T00:00:00.000Z`, asOfDateKey };
}

const REPO_FIELDS = "id nameWithOwner isPrivate isFork";

/** One request, cost ~1. Every field here was accepted by real GitHub in the Phase 6 spike. */
export const ENRICH_QUERY = `
  query($from: DateTime!, $to: DateTime!) {
    viewer {
      id
      contributionsCollection(from: $from, to: $to) {
        totalCommitContributions
        restrictedContributionsCount
        commitContributionsByRepository(maxRepositories: ${MAX_REPOS}) {
          repository { ${REPO_FIELDS} }
          contributions(first: ${NODES_PER_REPO}) { pageInfo { hasNextPage } nodes { commitCount occurredAt } }
        }
        totalPullRequestContributions
        pullRequestContributions(first: ${FAMILY_NODES}) { pageInfo { hasNextPage } nodes { occurredAt pullRequest { repository { ${REPO_FIELDS} } } } }
        totalPullRequestReviewContributions
        pullRequestReviewContributions(first: ${FAMILY_NODES}) { pageInfo { hasNextPage } nodes { occurredAt pullRequest { repository { ${REPO_FIELDS} } } } }
        totalIssueContributions
        issueContributions(first: ${FAMILY_NODES}) { pageInfo { hasNextPage } nodes { occurredAt issue { repository { ${REPO_FIELDS} } } } }
      }
    }
  }
`;

/** "2026-12-09T08:00:00Z" → "2026-12-09"; anything else → null. GitHub's own date, never re-bucketed. */
export function dayKeyOf(occurredAt) {
  if (typeof occurredAt !== "string") return null;
  const m = /^(\d{4}-\d{2}-\d{2})T/.exec(occurredAt);
  return m && isValidDateKey(m[1]) ? m[1] : null;
}

/**
 * @param {object} data   the `data` of the GraphQL response
 * @param {{asOfDateKey:string}} window  from getEnrichWindow()
 * @returns {{ok:false,reason:string}|{ok:true,viewerId:string|null,repos:object,units:Array,linkable:Array<{repoId:string,key:string}>,coverage:object}}
 *   `linkable` is transient (it carries the lowercase "owner/repo" of EVERY repo, private included)
 *   so tracked projects can be matched to ids; the caller must not persist it.
 */
export function parseActivityDetail(data, { fromKey, toKey } = {}) {
  const col = data?.viewer?.contributionsCollection;
  if (!col || typeof col !== "object") return { ok: false, reason: "GitHub sent back no contribution data." };

  const repos = {};
  const linkable = new Map();
  const cells = new Map(); // "day|repoId" → unit
  let truncated = false;
  let listedCommits = 0;

  const inWindow = (day) => day && (!fromKey || day >= fromKey) && (!toKey || day < toKey);
  const noteRepo = (repo) => {
    if (!repo || !isRepoId(repo.id)) return null;
    if (!repos[repo.id]) {
      const name = typeof repo.nameWithOwner === "string" ? repo.nameWithOwner : null;
      const priv = repo.isPrivate === true;
      repos[repo.id] = { name: priv ? null : name, priv, fork: repo.isFork === true };
      if (name) linkable.set(repo.id, name.toLowerCase());
    }
    return repo.id;
  };
  const cell = (day, repoId) => {
    const k = `${day}|${repoId}`;
    let u = cells.get(k);
    if (!u) cells.set(k, (u = { d: day, r: repoId, c: 0, p: 0, v: 0, i: 0 }));
    return u;
  };
  const arr = (v) => (Array.isArray(v) ? v : []);

  for (const entry of arr(col.commitContributionsByRepository)) {
    const id = noteRepo(entry?.repository);
    if (!id) continue;
    const nodes = arr(entry.contributions?.nodes);
    // `totalCount` is NOT a node count (it counts commits), so it can't tell us about truncation; pageInfo can.
    if (entry.contributions?.pageInfo?.hasNextPage === true) truncated = true;
    for (const n of nodes) {
      const day = dayKeyOf(n?.occurredAt);
      const c = count(n?.commitCount);
      if (!inWindow(day) || c === 0) continue;
      cell(day, id).c += c; // duplicates for one repo/day are summed, never dropped
      listedCommits += c;
    }
  }
  const family = (conn, field, key, repoOf) => {
    const nodes = arr(conn?.nodes);
    if (conn?.pageInfo?.hasNextPage === true) truncated = true;
    for (const n of nodes) {
      const id = noteRepo(repoOf(n));
      const day = dayKeyOf(n?.occurredAt);
      if (id && inWindow(day)) cell(day, id)[key] += 1;
    }
    return field;
  };
  family(col.pullRequestContributions, "pullRequests", "p", (n) => n?.pullRequest?.repository);
  family(col.pullRequestReviewContributions, "reviews", "v", (n) => n?.pullRequest?.repository);
  family(col.issueContributions, "issues", "i", (n) => n?.issue?.repository);

  // Newest first, then cap. A cap that bites is reported as partial coverage.
  let units = [...cells.values()].sort((a, b) => (a.d === b.d ? (a.r < b.r ? -1 : 1) : a.d < b.d ? 1 : -1));
  if (units.length > MAX_UNITS) {
    units = units.slice(0, MAX_UNITS);
    truncated = true;
  }
  const keep = new Set(units.map((u) => u.r));
  for (const id of Object.keys(repos)) if (!keep.has(id)) delete repos[id];

  const listedRepos = arr(col.commitContributionsByRepository).length;
  const coverage = describeAnswer({
    totalCommits: Number.isInteger(col.totalCommitContributions) ? col.totalCommitContributions : null,
    listedCommits,
    restricted: Number.isInteger(col.restrictedContributionsCount) ? col.restrictedContributionsCount : 0,
    truncated: truncated || listedRepos >= MAX_REPOS,
  });

  const viewerId = typeof data.viewer.id === "string" && data.viewer.id ? data.viewer.id : null;
  return { ok: true, viewerId, repos, units, linkable: [...linkable].map(([repoId, key]) => ({ repoId, key })), coverage };
}

/** The honest verdict on how much of the user's activity is attributed to a repo. */
export function describeAnswer({ totalCommits, listedCommits, restricted, truncated }) {
  const reasons = [];
  if (restricted > 0) reasons.push("restricted");
  if (totalCommits !== null && totalCommits > listedCommits) reasons.push("unattributed");
  if (truncated) reasons.push("capped");
  return { state: reasons.length ? "partial" : "verified", listedCommits, totalCommits, restricted, reasons };
}

/** Returns an error string, or null if `d` is a structurally valid stored detail. */
export function validateDetail(d) {
  if (!d || typeof d !== "object" || Array.isArray(d)) return "not an object";
  if (d.schemaVersion !== DETAIL_SCHEMA) return `unsupported schemaVersion ${d.schemaVersion}`;
  if (typeof d.connectionId !== "string" || !d.connectionId) return "missing connectionId";
  if (!isValidDateKey(d.asOfDateKey)) return "invalid asOfDateKey";
  if (!Number.isFinite(Date.parse(d.fetchedAt))) return "invalid fetchedAt";
  if (!d.repos || typeof d.repos !== "object" || Array.isArray(d.repos)) return "invalid repos";
  if (!Array.isArray(d.units) || d.units.length > MAX_UNITS) return "invalid units";
  for (const u of d.units) {
    if (!u || !isValidDateKey(u.d) || !isRepoId(u.r)) return "invalid unit";
    if (![u.c, u.p, u.v, u.i].every((n) => Number.isInteger(n) && n >= 0)) return "invalid unit counts";
  }
  if (!d.coverage || (d.coverage.state !== "verified" && d.coverage.state !== "partial")) return "invalid coverage";
  return null;
}

/** The stored detail if it is valid AND was written under this connection; otherwise null. */
export function detailFor(stored, connectionId) {
  return stored && connectionId && stored.connectionId === connectionId && validateDetail(stored) === null ? stored : null;
}

/** What the rules read: { days: { "YYYY-MM-DD": [repoId, ...] } } — days with at least one commit. */
export function repoActivityOf(detail) {
  const days = {};
  for (const u of detail?.units ?? []) {
    if (u.c > 0) (days[u.d] ||= []).push(u.r);
  }
  return { days, coverage: detail?.coverage ?? null };
}

/** One line of text for Settings. The view renders it; it decides nothing. */
export function describeCoverage(detail, { enabled, lastError = false } = {}) {
  if (!enabled) return { state: "off", text: "Repo-aware XP is off." };
  if (!detail) {
    return lastError
      ? { state: "unavailable", text: "Repo activity couldn't be loaded on the last refresh. It will retry." }
      : { state: "pending", text: "Waiting for the next refresh to load repo activity." };
  }
  const c = detail.coverage;
  if (c.state === "verified") return { state: "verified", text: `Repo activity is complete for the last ${ENRICH_WINDOW_DAYS} days.` };
  const why = [];
  if (c.reasons.includes("restricted")) why.push("some work is private to GitHub");
  if (c.reasons.includes("unattributed")) why.push("some commits can't be matched to a repository");
  if (c.reasons.includes("capped")) why.push("GitHub's list was cut off");
  return { state: "partial", text: `Repo activity is partial: ${why.join("; ")}.` };
}
