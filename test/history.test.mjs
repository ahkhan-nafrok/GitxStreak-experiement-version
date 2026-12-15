// test/history.test.mjs — lib/history.js (pure): queries, parsing, repo aggregate, validation.
// Run with: node test/history.test.mjs
import assert from "node:assert/strict";
import {
  HISTORY_SCHEMA, IDENTITY_QUERY, MAX_REPO_PAGES, MAX_REQUESTS, MAX_YEARS, REPOS_QUERY, YEAR_QUERY, activeDayKeys, activeKeysOfYear,
  emptyRepos, foldRepoPage, historyFor, isFinished, newHistory, parseIdentity, parseYear, validateHistory, yearLength, yearRange,
} from "../lib/history.js";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok  - ${name}`); }
  catch (e) { failed++; console.error(`FAIL  - ${name}\n        ${e.stack || e.message}`); }
}
const TODAY = "2026-12-09";
const cal = (days) => ({ viewer: { id: "U_1", contributionsCollection: { totalCommitContributions: 3, totalPullRequestContributions: 1, totalPullRequestReviewContributions: 0, totalIssueContributions: 0, restrictedContributionsCount: 0, contributionCalendar: { weeks: [{ contributionDays: days.map(([date, contributionCount]) => ({ date, contributionCount })) }] } } } });

await test("PRIVACY BY CONSTRUCTION: no query asks for a repository name or url; all are read-only", () => {
  for (const q of [IDENTITY_QUERY, YEAR_QUERY, REPOS_QUERY]) {
    assert.ok(!/\bname\b|nameWithOwner|\burl\b|mutation/i.test(q), q.slice(0, 40));
  }
  assert.ok(REPOS_QUERY.includes("isFork: false") && REPOS_QUERY.includes("ownerAffiliations: OWNER"));
});

await test("declared budget: identity + MAX_YEARS years + MAX_REPO_PAGES pages", () => {
  assert.equal(MAX_REQUESTS, 1 + MAX_YEARS + MAX_REPO_PAGES);
  assert.ok(MAX_REQUESTS <= 26);
});

await test("yearRange: a past year is Jan 1 to Jan 1 (≤ 366 days, which GitHub accepts); the current year stops at tomorrow", () => {
  assert.deepEqual(yearRange(2024, TODAY), { from: "2024-01-01T00:00:00.000Z", to: "2025-01-01T00:00:00.000Z" });
  assert.deepEqual(yearRange(2026, TODAY), { from: "2026-01-01T00:00:00.000Z", to: "2026-12-10T00:00:00.000Z" });
  assert.deepEqual(yearRange(2026, "2026-12-31"), { from: "2026-01-01T00:00:00.000Z", to: "2027-01-01T00:00:00.000Z" }, "never past the year's end");
  for (const y of [2023, 2024]) { const r = yearRange(y, TODAY); assert.ok((Date.parse(r.to) - Date.parse(r.from)) / 86_400_000 <= 366); }
});

await test("parseIdentity: newest first, deduped, bounded to GitHub's lifetime; junk refused", () => {
  const ok = parseIdentity({ viewer: { id: "U_1", createdAt: "2023-03-01T10:00:00Z", contributionsCollection: { contributionYears: [2023, 2026, 2025, 2026, 1999, 2031, "2024", 2024] } } }, { todayKey: TODAY });
  assert.deepEqual([ok.ok, ok.userId, ok.createdAt, ok.years], [true, "U_1", "2023-03-01T10:00:00Z", [2026, 2025, 2024, 2023]]);
  assert.equal(parseIdentity({ viewer: { id: "U_1", createdAt: "garbage", contributionsCollection: { contributionYears: [2026] } } }, { todayKey: TODAY }).createdAt, null);
  for (const bad of [null, {}, { viewer: {} }, { viewer: { id: "U", contributionsCollection: {} } }]) assert.equal(parseIdentity(bad, { todayKey: TODAY }).ok, false);
});

await test("parseYear: one bit per day, totals kept, days from neighbouring years ignored", () => {
  const r = parseYear(cal([["2025-12-31", 4], ["2026-01-01", 2], ["2026-01-03", 5], ["2026-12-09", 1], ["2027-01-01", 9]]), 2026);
  assert.equal(r.ok, true);
  assert.equal(r.record.bits.length, 365);
  assert.deepEqual(activeKeysOfYear(2026, r.record.bits), ["2026-01-01", "2026-01-03", "2026-12-09"]);
  assert.equal(r.record.total, 8, "neighbouring-year days are not counted");
  assert.deepEqual([r.record.commits, r.record.prs], [3, 1]);
});

await test("leap years get 366 bits and Feb 29 lands correctly", () => {
  assert.equal(yearLength(2024), 366); assert.equal(yearLength(2100), 365); assert.equal(yearLength(2000), 366);
  const r = parseYear(cal([["2024-02-29", 1], ["2024-12-31", 1]]), 2024);
  assert.deepEqual(activeKeysOfYear(2024, r.record.bits), ["2024-02-29", "2024-12-31"]);
});

await test("parseYear refuses an empty or missing calendar instead of calling it 'no activity'", () => {
  for (const bad of [null, {}, { viewer: { contributionsCollection: {} } }, cal([])]) assert.equal(parseYear(bad, 2026).ok, false);
});

await test("repos: counts only, forks skipped even if sent, private/archived/year/release counts, earliest date", () => {
  let a = foldRepoPage(emptyRepos(), { nodes: [
    { createdAt: "2021-05-01T00:00:00Z", isPrivate: false, isArchived: false, releases: { totalCount: 0 } },
    { createdAt: "2019-02-01T00:00:00Z", isPrivate: true, isArchived: true, releases: { totalCount: 3 } },
    { createdAt: "2021-09-01T00:00:00Z", isFork: true },
    null, { createdAt: "bad" },
  ] }, { more: false });
  assert.deepEqual([a.total, a.public, a.private, a.archived, a.withReleases, a.releases, a.earliestCreatedAt, a.pages, a.truncated], [2, 1, 1, 1, 1, 3, "2019-02-01T00:00:00Z", 1, false]);
  assert.deepEqual(a.createdByYear, { 2021: 1, 2019: 1 });
  a = foldRepoPage(a, { nodes: [{ createdAt: "2022-01-01T00:00:00Z" }] }, { more: true });
  assert.deepEqual([a.total, a.pages, a.truncated], [3, 2, true]);
  assert.ok(!JSON.stringify(a).match(/name|url/i));
});

const base = () => newHistory({ userId: "U_1", connectionId: "c1", accountCreatedAt: "2023-03-01T10:00:00Z", years: [2026, 2025], asOfDateKey: TODAY, now: new Date("2026-12-09T10:00:00Z") });

await test("newHistory is valid, running, and caps the plan at MAX_YEARS (remembering how many were cut)", () => {
  assert.equal(validateHistory(base()), null);
  const h = newHistory({ userId: "U", accountCreatedAt: null, years: Array.from({ length: 25 }, (_, i) => 2026 - i), asOfDateKey: TODAY, now: new Date() });
  assert.deepEqual([h.plan.years.length, h.plan.cappedYears, h.status], [MAX_YEARS, 5, "running"]);
});

await test("validateHistory accepts a real shape and rejects damage", () => {
  const h = base();
  h.years["2025"] = { bits: "0".repeat(365), total: 0, commits: 0, prs: 0, reviews: 0, issues: 0, restricted: 0 };
  assert.equal(validateHistory(h), null);
  const bad = [
    null, [], { ...h, schemaVersion: 9 }, { ...h, userId: "" }, { ...h, status: "weird" }, { ...h, stopReason: "boom" }, { ...h, asOfDateKey: "x" },
    { ...h, requests: -1 }, { ...h, pausedUntil: "soon" }, { ...h, connectionId: 5 }, { ...h, plan: { years: [2026], next: 5 } }, { ...h, plan: { years: Array(MAX_YEARS + 1).fill(2020), next: 0 } }, { ...h, years: null },
    { ...h, years: { "2025": { ...h.years["2025"], bits: "0".repeat(10) } } }, { ...h, years: { "2025": { ...h.years["2025"], bits: "2".repeat(365) } } },
    { ...h, years: { "2025": { ...h.years["2025"], total: -1 } } }, { ...h, years: { abc: h.years["2025"] } }, { ...h, repos: { total: -1, createdByYear: {} } }, { ...h, reposNext: null },
  ];
  for (const b of bad) assert.equal(typeof validateHistory(b), "string", JSON.stringify(b)?.slice(0, 50));
});

await test("historyFor never returns another account's history or a damaged one", () => {
  const h = base();
  assert.equal(historyFor(h, "U_1", "c1"), h);
  assert.equal(historyFor(h, "U_2", "c1"), null, "another account");
  assert.equal(historyFor(h, "U_1", "c2"), null, "written under an older login");
  assert.equal(historyFor(h, null, "c1"), null);
  assert.equal(historyFor(h, "U_1", null), null);
  assert.equal(historyFor({ ...h, years: "x" }, "U_1", "c1"), null);
  assert.equal(historyFor(null, "U_1", "c1"), null);
});

await test("activeDayKeys spans years in order; isFinished needs every year AND the repo list", () => {
  const h = base();
  h.years["2026"] = { bits: "1" + "0".repeat(364), total: 1, commits: 1, prs: 0, reviews: 0, issues: 0, restricted: 0 };
  h.years["2025"] = { bits: "0".repeat(364) + "1", total: 1, commits: 1, prs: 0, reviews: 0, issues: 0, restricted: 0 };
  assert.deepEqual(activeDayKeys(h), ["2025-12-31", "2026-01-01"]);
  assert.equal(isFinished(h), false);
  h.plan.next = 2;
  assert.equal(isFinished(h), false, "years done but repos not");
  h.reposNext.done = true;
  assert.equal(isFinished(h), true);
  assert.equal(HISTORY_SCHEMA, 1);
});

console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
