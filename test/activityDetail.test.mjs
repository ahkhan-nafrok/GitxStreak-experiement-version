// test/activityDetail.test.mjs — lib/activityDetail.js (pure): window, query, parser, coverage, validation.
// Run with: node test/activityDetail.test.mjs
import assert from "node:assert/strict";
import {
  DETAIL_SCHEMA, ENRICH_QUERY, ENRICH_WINDOW_DAYS, MAX_REPOS, MAX_UNITS, dayKeyOf, describeAnswer, describeCoverage,
  detailFor, getEnrichWindow, parseActivityDetail, repoActivityOf, validateDetail,
} from "../lib/activityDetail.js";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok  - ${name}`); }
  catch (e) { failed++; console.error(`FAIL  - ${name}\n        ${e.stack || e.message}`); }
}

const W = getEnrichWindow(new Date("2026-12-09T10:00:00Z"));
const repo = (id, name, over = {}) => ({ id, nameWithOwner: name, isPrivate: false, isFork: false, ...over });
const node = (day, commitCount) => ({ occurredAt: `${day}T08:00:00Z`, commitCount });
const byRepo = (r, nodes, hasNextPage = false) => ({ repository: r, contributions: { totalCount: nodes.reduce((a, n) => a + (n?.commitCount > 0 ? n.commitCount : 0), 0), pageInfo: { hasNextPage }, nodes } });
const response = (over = {}) => ({
  viewer: { id: "U_1", contributionsCollection: {
    totalCommitContributions: 0, restrictedContributionsCount: 0, commitContributionsByRepository: [],
    pullRequestContributions: { totalCount: 0, nodes: [] }, pullRequestReviewContributions: { totalCount: 0, nodes: [] }, issueContributions: { totalCount: 0, nodes: [] },
    ...over } },
});

await test("window: 14 UTC days ending today, upper bound is the start of tomorrow", () => {
  assert.equal(ENRICH_WINDOW_DAYS, 14);
  assert.deepEqual([W.fromKey, W.toKey, W.asOfDateKey], ["2026-11-26", "2026-12-10", "2026-12-09"]);
  assert.deepEqual([W.from, W.to], ["2026-11-26T00:00:00.000Z", "2026-12-10T00:00:00.000Z"]);
  const edge = getEnrichWindow(new Date("2026-03-01T23:59:59Z")); // month/leap boundary
  assert.deepEqual([edge.fromKey, edge.toKey], ["2026-02-16", "2026-03-02"]);
});

await test("the query asks only for read fields and keeps its caps in the text", () => {
  assert.ok(!/mutation/i.test(ENRICH_QUERY));
  assert.ok(ENRICH_QUERY.includes(`maxRepositories: ${MAX_REPOS}`));
  assert.ok(ENRICH_QUERY.includes("$from: DateTime!") && ENRICH_QUERY.includes("$to: DateTime!"));
});

await test("dayKeyOf takes GitHub's own date and refuses anything else", () => {
  assert.equal(dayKeyOf("2026-12-09T08:00:00Z"), "2026-12-09");
  assert.equal(dayKeyOf("2026-12-09T00:00:00+05:30"), "2026-12-09"); // the date as stated; never re-bucketed
  for (const bad of [null, undefined, 5, "", "2026-12-09", "2026-13-01T00:00:00Z", "2026-02-30T00:00:00Z", {}]) assert.equal(dayKeyOf(bad), null, String(bad));
});

await test("repo×day units: one per repo per day, newest first, counts and window respected", () => {
  const r = parseActivityDetail(response({
    totalCommitContributions: 7,
    commitContributionsByRepository: [
      byRepo(repo("R_a", "me/a"), [node("2026-12-09", 3), node("2026-12-07", 1)]),
      byRepo(repo("R_b", "me/b"), [node("2026-12-09", 2), node("2026-11-01", 9) /* before the window */]),
    ],
  }), W);
  assert.equal(r.ok, true);
  assert.deepEqual(r.units.map((u) => [u.d, u.r, u.c]), [["2026-12-09", "R_a", 3], ["2026-12-09", "R_b", 2], ["2026-12-07", "R_a", 1]]);
  assert.equal(r.viewerId, "U_1");
});

await test("a duplicate node for one repo and day is summed, not dropped or double-listed", () => {
  const r = parseActivityDetail(response({ totalCommitContributions: 5, commitContributionsByRepository: [byRepo(repo("R_a", "me/a"), [node("2026-12-09", 2), node("2026-12-09", 3)])] }), W);
  assert.deepEqual(r.units.map((u) => [u.d, u.c]), [["2026-12-09", 5]]);
});

await test("PRs, reviews and issues land on the same repo×day unit", () => {
  const pr = (day, rp) => ({ occurredAt: `${day}T08:00:00Z`, pullRequest: { repository: rp } });
  const r = parseActivityDetail(response({
    totalCommitContributions: 1,
    commitContributionsByRepository: [byRepo(repo("R_a", "me/a"), [node("2026-12-09", 1)])],
    pullRequestContributions: { totalCount: 2, nodes: [pr("2026-12-09", repo("R_a", "me/a")), pr("2026-12-09", repo("R_a", "me/a"))] },
    pullRequestReviewContributions: { totalCount: 1, nodes: [pr("2026-12-08", repo("R_z", "o/z"))] },
    issueContributions: { totalCount: 1, nodes: [{ occurredAt: "2026-12-09T08:00:00Z", issue: { repository: repo("R_a", "me/a") } }] },
  }), W);
  const a = r.units.find((u) => u.r === "R_a" && u.d === "2026-12-09");
  assert.deepEqual([a.c, a.p, a.v, a.i], [1, 2, 0, 1]);
  assert.deepEqual(r.units.find((u) => u.r === "R_z"), { d: "2026-12-08", r: "R_z", c: 0, p: 0, v: 1, i: 0 });
});

await test("PRIVACY: a private repository's name is never stored; it is still linkable for matching", () => {
  const r = parseActivityDetail(response({ totalCommitContributions: 1, commitContributionsByRepository: [byRepo(repo("R_p", "Me/Secret", { isPrivate: true }), [node("2026-12-09", 1)])] }), W);
  assert.equal(r.repos.R_p.name, null);
  assert.equal(r.repos.R_p.priv, true);
  assert.ok(!JSON.stringify({ repos: r.repos, units: r.units, coverage: r.coverage }).toLowerCase().includes("secret"));
  assert.deepEqual(r.linkable, [{ repoId: "R_p", key: "me/secret" }], "transient, lowercase, for the caller to match and discard");
});

await test("malformed answers: not ok (never throw), and junk entries are skipped", () => {
  for (const bad of [null, undefined, {}, { viewer: null }, { viewer: {} }, { viewer: { contributionsCollection: "x" } }]) {
    const r = parseActivityDetail(bad, W);
    assert.equal(r.ok, false);
    assert.equal(typeof r.reason, "string");
  }
  const messy = parseActivityDetail(response({
    commitContributionsByRepository: [
      null, {}, { repository: { id: "bad id with spaces", nameWithOwner: "x/y" }, contributions: { nodes: [node("2026-12-09", 1)] } },
      byRepo(repo("R_a", "me/a"), [null, { occurredAt: "garbage", commitCount: 4 }, node("2026-12-09", -3), node("2026-12-09", 1.5), node("2026-12-09", 2)]),
    ],
  }), W);
  assert.equal(messy.ok, true);
  assert.deepEqual(messy.units.map((u) => [u.r, u.c]), [["R_a", 2]]);
  assert.deepEqual(Object.keys(messy.repos), ["R_a"]);
});

await test("an empty answer is a valid, verified 'nothing happened'", () => {
  const r = parseActivityDetail(response(), W);
  assert.deepEqual([r.ok, r.units.length, r.coverage.state], [true, 0, "verified"]);
});

await test("coverage: verified only when everything is accounted for", () => {
  const ok = parseActivityDetail(response({ totalCommitContributions: 3, commitContributionsByRepository: [byRepo(repo("R_a", "me/a"), [node("2026-12-09", 3)])] }), W);
  assert.deepEqual([ok.coverage.state, ok.coverage.reasons], ["verified", []]);
});

await test("coverage: the spike's case (total above the listed sum, nothing restricted) is partial/unattributed", () => {
  const r = parseActivityDetail(response({ totalCommitContributions: 376, commitContributionsByRepository: [byRepo(repo("R_a", "me/a"), [node("2026-12-09", 140)])] }), W);
  assert.deepEqual([r.coverage.state, r.coverage.reasons, r.coverage.listedCommits, r.coverage.totalCommits], ["partial", ["unattributed"], 140, 376]);
});

await test("coverage: restricted work, a truncated per-repo list and a maxed repo list each make it partial", () => {
  assert.deepEqual(parseActivityDetail(response({ restrictedContributionsCount: 4 }), W).coverage.reasons, ["restricted"]);
  const cut = parseActivityDetail(response({ totalCommitContributions: 2, commitContributionsByRepository: [byRepo(repo("R_a", "me/a"), [node("2026-12-09", 2)], true)] }), W);
  assert.deepEqual(cut.coverage.reasons, ["capped"]);
  // Real data (owner's browser, 2026-12-11): totalCount counts COMMITS, so 8 commits over 1 day is not truncation.
  const many8 = parseActivityDetail(response({ totalCommitContributions: 8, commitContributionsByRepository: [byRepo(repo("R_a", "me/a"), [node("2026-12-09", 8)])] }), W);
  assert.deepEqual(many8.coverage.reasons, []);
  const many = Array.from({ length: MAX_REPOS }, (_, i) => byRepo(repo(`R_${i}`, `me/r${i}`), [node("2026-12-09", 1)]));
  const maxed = parseActivityDetail(response({ totalCommitContributions: MAX_REPOS, commitContributionsByRepository: many }), W);
  assert.deepEqual(maxed.coverage.reasons, ["capped"]);
});

await test("a full 25-repo × 14-day answer stays within the unit ceiling", () => {
  const many = Array.from({ length: MAX_REPOS }, (_, i) => byRepo(repo(`R_${i}`, `me/r${i}`), Array.from({ length: 14 }, (_, d) => node(`2026-12-${String(9 - (d % 9)).padStart(2, "0")}`, 1))));
  const r = parseActivityDetail(response({ commitContributionsByRepository: many }), W);
  assert.ok(r.units.length <= MAX_UNITS);
});

await test("validateDetail accepts what parse produces and rejects damage", () => {
  const p = parseActivityDetail(response({ totalCommitContributions: 1, commitContributionsByRepository: [byRepo(repo("R_a", "me/a"), [node("2026-12-09", 1)])] }), W);
  const good = { schemaVersion: DETAIL_SCHEMA, connectionId: "c1", viewerId: p.viewerId, asOfDateKey: W.asOfDateKey, fetchedAt: "2026-12-09T10:00:00.000Z", window: { fromKey: W.fromKey, toKey: W.toKey }, repos: p.repos, units: p.units, coverage: p.coverage };
  assert.equal(validateDetail(good), null);
  const damaged = [
    null, [], { ...good, schemaVersion: 99 }, { ...good, connectionId: "" }, { ...good, asOfDateKey: "nope" }, { ...good, fetchedAt: "x" },
    { ...good, repos: null }, { ...good, units: "x" }, { ...good, units: [{ ...good.units[0], d: "bad" }] }, { ...good, units: [{ ...good.units[0], c: -1 }] },
    { ...good, units: [{ ...good.units[0], r: "has space" }] }, { ...good, coverage: { state: "great" } }, { ...good, units: new Array(MAX_UNITS + 1).fill(good.units[0]) },
  ];
  for (const d of damaged) assert.equal(typeof validateDetail(d), "string", JSON.stringify(d)?.slice(0, 60));
  assert.equal(detailFor(good, "c1"), good);
  assert.equal(detailFor(good, "other"), null, "written under another connection");
  assert.equal(detailFor(good, null), null);
  assert.equal(detailFor({ ...good, units: "x" }, "c1"), null);
});

await test("repoActivityOf lists only days with commits (PR-only days don't count)", () => {
  const detail = { units: [{ d: "2026-12-09", r: "A", c: 2, p: 0, v: 0, i: 0 }, { d: "2026-12-09", r: "B", c: 0, p: 3, v: 0, i: 0 }, { d: "2026-12-08", r: "B", c: 1, p: 0, v: 0, i: 0 }], coverage: { state: "verified" } };
  assert.deepEqual(repoActivityOf(detail).days, { "2026-12-09": ["A"], "2026-12-08": ["B"] });
  assert.deepEqual(repoActivityOf(null), { days: {}, coverage: null });
});

await test("describeCoverage: one honest line per state", () => {
  assert.equal(describeCoverage(null, { enabled: false }).state, "off");
  assert.equal(describeCoverage(null, { enabled: true }).state, "pending");
  assert.equal(describeCoverage(null, { enabled: true, lastError: true }).state, "unavailable");
  assert.equal(describeCoverage({ coverage: { state: "verified", reasons: [] } }, { enabled: true }).state, "verified");
  const partial = describeCoverage({ coverage: { state: "partial", reasons: ["restricted", "unattributed", "capped"] } }, { enabled: true });
  assert.equal(partial.state, "partial");
  assert.match(partial.text, /private to GitHub.*can't be matched.*cut off/);
  assert.deepEqual(describeAnswer({ totalCommits: null, listedCommits: 4, restricted: 0, truncated: false }).reasons, [], "an unknown total is not a gap");
});

console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
