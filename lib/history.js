// lib/history.js
// Phase 7: what the developer has ALREADY done on GitHub. PURE (no network, no
// storage): builds the three read-only queries, turns GitHub's answers into a
// compact stored shape, and validates what is read back. `baselineRunner.js`
// does the fetching; `historyDimensions.js` turns the stored shape into facts
// and badges. Nothing in this file or its callers can create XP (decision D-06).
//
// Storage choice (D-25): one "0"/"1" character per day of each year, plus totals.
// All facts are derived from that at read time, so there are no aggregates to go
// stale and every fact can point at real dates as evidence. Repositories are kept
// as counts only; the repository query never asks for a NAME, so none can be stored.
import { addDays, isValidDateKey } from "./progression/dateKeys.js";
import { parseContributionCalendar } from "./pulse.js";

export const HISTORY_KEY = "gsHistory";
export const HISTORY_SCHEMA = 1;
export const HISTORY_VERSION = 1; // bump when the stored meaning changes
export const MAX_YEARS = 20; // hard cap on years read per baseline (GitHub is from 2008)
export const MAX_REPO_PAGES = 5; // 500 original repositories
export const REPO_PAGE_SIZE = 100;
export const MAX_REQUESTS = 1 + MAX_YEARS + MAX_REPO_PAGES; // the declared budget, asserted in tests
export const FIRST_GITHUB_YEAR = 2008;

export const IDENTITY_QUERY = `
  query { viewer { id createdAt contributionsCollection { contributionYears } } }
`;

export const YEAR_QUERY = `
  query($from: DateTime!, $to: DateTime!) {
    viewer {
      id
      contributionsCollection(from: $from, to: $to) {
        totalCommitContributions
        totalPullRequestContributions
        totalPullRequestReviewContributions
        totalIssueContributions
        restrictedContributionsCount
        contributionCalendar { weeks { contributionDays { date contributionCount } } }
      }
    }
  }
`;

// No `name`, `nameWithOwner` or `url` on purpose: privacy by construction.
export const REPOS_QUERY = `
  query($cursor: String) {
    viewer {
      repositories(first: ${REPO_PAGE_SIZE}, after: $cursor, ownerAffiliations: OWNER, isFork: false, orderBy: { field: CREATED_AT, direction: ASC }) {
        pageInfo { hasNextPage endCursor }
        nodes { createdAt isPrivate isArchived releases(first: 1) { totalCount } }
      }
    }
  }
`;

const nonNeg = (v) => (Number.isInteger(v) && v > 0 ? v : 0);
const isoOk = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v) && Number.isFinite(Date.parse(v));

export const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
export const yearLength = (y) => (isLeap(y) ? 366 : 365);

/** The UTC range to ask for one calendar year. The current year ends at the start of tomorrow. */
export function yearRange(year, todayKey) {
  const tomorrow = addDays(todayKey, 1);
  const end = `${year + 1}-01-01`;
  const toKey = tomorrow < end ? tomorrow : end;
  return { from: `${year}-01-01T00:00:00.000Z`, to: `${toKey}T00:00:00.000Z` };
}

/** @returns {{ok:false,reason:string}|{ok:true,userId:string,createdAt:string|null,years:number[]}} newest year first */
export function parseIdentity(data, { todayKey }) {
  const v = data?.viewer;
  if (!v || typeof v.id !== "string" || !v.id) return { ok: false, reason: "GitHub sent back no account details." };
  const thisYear = Number(todayKey.slice(0, 4));
  const raw = Array.isArray(v.contributionsCollection?.contributionYears) ? v.contributionsCollection.contributionYears : null;
  if (!raw) return { ok: false, reason: "GitHub sent back no contribution years." };
  const years = [...new Set(raw.filter((y) => Number.isInteger(y) && y >= FIRST_GITHUB_YEAR && y <= thisYear))].sort((a, b) => b - a);
  return { ok: true, userId: v.id, createdAt: isoOk(v.createdAt) ? v.createdAt : null, years };
}

/** One year's answer → { bits, total, commits, prs, reviews, issues, restricted }. Days outside `year` are ignored. */
export function parseYear(data, year) {
  const col = data?.viewer?.contributionsCollection;
  if (!col) return { ok: false, reason: `GitHub sent back no data for ${year}.` };
  const dayMap = parseContributionCalendar(data);
  if (!dayMap || Object.keys(dayMap).length === 0) return { ok: false, reason: `GitHub sent back an empty calendar for ${year}.` };
  const len = yearLength(year);
  const bits = new Array(len).fill("0");
  let total = 0;
  const jan1 = `${year}-01-01`;
  for (const [key, cell] of Object.entries(dayMap)) {
    if (!key.startsWith(`${year}-`)) continue;
    const idx = dayIndex(jan1, key);
    if (idx < 0 || idx >= len) continue;
    const n = nonNeg(cell?.count);
    total += n;
    if (n > 0) bits[idx] = "1";
  }
  return {
    ok: true,
    record: {
      bits: bits.join(""),
      total,
      commits: nonNeg(col.totalCommitContributions),
      prs: nonNeg(col.totalPullRequestContributions),
      reviews: nonNeg(col.totalPullRequestReviewContributions),
      issues: nonNeg(col.totalIssueContributions),
      restricted: nonNeg(col.restrictedContributionsCount),
    },
  };
}

function dayIndex(jan1, key) {
  if (!isValidDateKey(key)) return -1;
  const [y, m, d] = key.split("-").map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.parse(`${jan1}T00:00:00Z`)) / 86_400_000);
}

/** The active date keys ("YYYY-MM-DD") of one stored year. */
export function activeKeysOfYear(year, bits) {
  const out = [];
  const base = Date.UTC(year, 0, 1);
  for (let i = 0; i < bits.length; i++) {
    if (bits[i] === "1") out.push(new Date(base + i * 86_400_000).toISOString().slice(0, 10));
  }
  return out;
}

/** Every active day across the stored years, sorted ascending. */
export function activeDayKeys(history) {
  const out = [];
  for (const y of Object.keys(history?.years ?? {}).sort()) out.push(...activeKeysOfYear(Number(y), history.years[y].bits));
  return out;
}

export const emptyRepos = () => ({ total: 0, public: 0, private: 0, archived: 0, createdByYear: {}, earliestCreatedAt: null, withReleases: 0, releases: 0, pages: 0, truncated: false });

/** Folds one page of repositories into the running aggregate (counts only; forks are skipped even if sent). */
export function foldRepoPage(agg, page, { more }) {
  const next = { ...agg, createdByYear: { ...agg.createdByYear }, pages: agg.pages + 1 };
  for (const n of Array.isArray(page?.nodes) ? page.nodes : []) {
    if (!n || n.isFork === true || !isoOk(n.createdAt)) continue;
    next.total++;
    if (n.isPrivate === true) next.private++; else next.public++;
    if (n.isArchived === true) next.archived++;
    const y = n.createdAt.slice(0, 4);
    next.createdByYear[y] = (next.createdByYear[y] || 0) + 1;
    if (!next.earliestCreatedAt || n.createdAt < next.earliestCreatedAt) next.earliestCreatedAt = n.createdAt;
    const r = nonNeg(n.releases?.totalCount);
    if (r > 0) { next.withReleases++; next.releases += r; }
  }
  next.truncated = more === true; // set only when the page cap stops us with more still to read
  return next;
}

export function newHistory({ userId, connectionId = null, accountCreatedAt, years, asOfDateKey, now }) {
  const stamp = now.toISOString();
  return {
    schemaVersion: HISTORY_SCHEMA,
    historyVersion: HISTORY_VERSION,
    userId,
    connectionId, // history is trusted only under the connection that wrote it (a re-login mints a new id)
    status: "running",
    stopReason: null,
    startedAt: stamp,
    updatedAt: stamp,
    finishedAt: null,
    asOfDateKey,
    accountCreatedAt,
    requests: 0, // total requests spent on this baseline across runs (the cap survives a worker kill)
    pausedUntil: 0,
    plan: { years: years.slice(0, MAX_YEARS), next: 0, cappedYears: Math.max(0, years.length - MAX_YEARS) },
    years: {},
    repos: null,
    reposNext: { done: false, cursor: null, pages: 0 },
  };
}

const STATUSES = new Set(["running", "paused", "complete", "partial"]);
const REASONS = new Set([null, "cancelled", "error", "auth", "cap"]);

/** Returns an error string, or null when `h` is a structurally valid stored history. */
export function validateHistory(h) {
  if (!h || typeof h !== "object" || Array.isArray(h)) return "not an object";
  if (h.schemaVersion !== HISTORY_SCHEMA) return `unsupported schemaVersion ${h.schemaVersion}`;
  if (typeof h.userId !== "string" || !h.userId) return "missing userId";
  if (h.connectionId !== null && h.connectionId !== undefined && (typeof h.connectionId !== "string" || !h.connectionId)) return "invalid connectionId";
  if (!Number.isInteger(h.requests) || h.requests < 0) return "invalid requests";
  if (!Number.isFinite(h.pausedUntil) || h.pausedUntil < 0) return "invalid pausedUntil";
  if (!STATUSES.has(h.status) || !REASONS.has(h.stopReason ?? null)) return "invalid status";
  if (!isValidDateKey(h.asOfDateKey)) return "invalid asOfDateKey";
  if (!h.plan || !Array.isArray(h.plan.years) || h.plan.years.length > MAX_YEARS || !Number.isInteger(h.plan.next) || h.plan.next < 0 || h.plan.next > h.plan.years.length) return "invalid plan";
  if (!h.years || typeof h.years !== "object" || Array.isArray(h.years)) return "invalid years";
  for (const [y, r] of Object.entries(h.years)) {
    if (!/^\d{4}$/.test(y) || !r || typeof r.bits !== "string" || r.bits.length !== yearLength(Number(y)) || /[^01]/.test(r.bits)) return `invalid year ${y}`;
    if (![r.total, r.commits, r.prs, r.reviews, r.issues, r.restricted].every((n) => Number.isInteger(n) && n >= 0)) return `invalid counts ${y}`;
  }
  if (h.repos !== null && (typeof h.repos !== "object" || !Number.isInteger(h.repos.total) || h.repos.total < 0 || typeof h.repos.createdByYear !== "object")) return "invalid repos";
  if (!h.reposNext || typeof h.reposNext.done !== "boolean") return "invalid reposNext";
  return null;
}

/**
 * The stored history if it is valid, for this account AND written under this connection; otherwise null.
 * Another account's history, or one left by an older login, is never shown.
 */
export function historyFor(stored, userId, connectionId) {
  return stored && userId && connectionId && stored.userId === userId && stored.connectionId === connectionId && validateHistory(stored) === null ? stored : null;
}

/** True when every year the plan asked for is stored and the repository list was read to its end. */
export const isFinished = (h) => h.plan.next >= h.plan.years.length && h.reposNext.done;
