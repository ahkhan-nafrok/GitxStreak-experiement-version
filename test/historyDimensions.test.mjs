// test/historyDimensions.test.mjs — lib/historyDimensions.js: facts and badges from a stored baseline.
// Run with: node test/historyDimensions.test.mjs
import assert from "node:assert/strict";
import { BADGE_DISCLAIMER, BADGE_RULES, BADGE_RULES_VERSION, deriveHistory, describeHistoryCoverage } from "../lib/historyDimensions.js";
import { emptyRepos, foldRepoPage, newHistory, validateHistory, yearLength } from "../lib/history.js";
import { addDays } from "../lib/progression/dateKeys.js";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok  - ${name}`); }
  catch (e) { failed++; console.error(`FAIL  - ${name}\n        ${e.stack || e.message}`); }
}
const TODAY = "2026-12-09";

/** Builds a valid stored history from a list of active day keys. */
function build({ active = [], created = "2023-03-01T10:00:00Z", years = null, status = "complete", repos = [], reposTruncated = false, stopReason = null, restricted = 0 } = {}) {
  const ys = years ?? [...new Set(active.map((k) => Number(k.slice(0, 4))))].sort((a, b) => b - a);
  const planYears = ys.length ? ys : [2026];
  const h = newHistory({ userId: "U_1", connectionId: "c1", accountCreatedAt: created, years: planYears, asOfDateKey: TODAY, now: new Date("2026-12-09T10:00:00Z") });
  for (const y of planYears) {
    const bits = new Array(yearLength(y)).fill("0");
    for (const k of active.filter((k) => k.startsWith(`${y}-`))) bits[Math.round((Date.UTC(...k.split("-").map((n, i) => (i === 1 ? n - 1 : +n))) - Date.UTC(y, 0, 1)) / 86_400_000)] = "1";
    const n = bits.filter((b) => b === "1").length;
    h.years[String(y)] = { bits: bits.join(""), total: n * 2, commits: n, prs: 0, reviews: 0, issues: 0, restricted: y === planYears[0] ? restricted : 0 };
  }
  h.plan.next = planYears.length;
  h.status = status;
  h.stopReason = stopReason;
  h.repos = repos === null ? null : (() => { let a = emptyRepos(); a = foldRepoPage(a, { nodes: repos }, { more: reposTruncated }); return a; })();
  h.reposNext = { done: repos !== null, cursor: null, pages: 1 };
  assert.equal(validateHistory(h), null);
  return h;
}
const run = (n, from) => Array.from({ length: n }, (_, i) => addDays(from, i));
const repo = (createdAt) => ({ createdAt, isPrivate: false, isArchived: false, releases: { totalCount: 0 } });
const ids = (d) => d.badges.map((b) => b.id);

await test("BRAND-NEW ACCOUNT: an honest 'nothing to recognise yet', no badges, no invented numbers", () => {
  const d = deriveHistory(build({ active: [], created: "2026-12-01T00:00:00Z", repos: [] }), { todayKey: TODAY });
  assert.equal(d.hasActivity, false);
  assert.deepEqual([d.consistency.activeDays, d.consistency.longestRun, d.consistency.longestGap, d.longevity.firstActiveKey, d.longevity.observedSpanDays, d.badges.length], [0, null, null, null, 0, 0]);
  assert.equal(d.longevity.accountAgeDays, 8);
});

await test("ACCOUNT AGE ≠ ACTIVE HISTORY: an 8-year-old account with one recent week gets no Long Arc, and the two facts stay separate", () => {
  const d = deriveHistory(build({ created: "2018-01-01T00:00:00Z", active: run(5, "2026-12-01") }), { todayKey: TODAY });
  assert.ok(d.longevity.accountAgeDays > 2900);
  assert.equal(d.longevity.observedSpanDays, 5);
  assert.ok(!ids(d).includes("long-arc"));
  assert.ok(!("experience" in d.longevity) && !("score" in d.longevity));
});

await test("OLD ACCOUNT, LITTLE VISIBLE ACTIVITY: facts are true and small, nothing is inflated", () => {
  const d = deriveHistory(build({ created: "2015-06-01T00:00:00Z", active: ["2016-02-01", "2026-12-08"] }), { todayKey: TODAY });
  assert.deepEqual([d.consistency.activeDays, d.consistency.activeWeeks, d.consistency.activeYears], [2, 2, [2016, 2026]]);
  assert.deepEqual(ids(d), [], "two years is below Long Arc; nothing else is met");
});

await test("Long Arc: 3+ calendar years, with the years and first/last day as evidence", () => {
  const d = deriveHistory(build({ active: ["2023-05-01", "2024-05-01", "2026-05-01"] }), { todayKey: TODAY });
  const b = d.badges.find((x) => x.id === "long-arc");
  assert.deepEqual(b.evidence, ["Active in 2023, 2024, 2026.", "First active day 2023-05-01, latest 2026-05-01."]);
  assert.equal(b.provisional, true);
  assert.equal(b.rulesVersion, BADGE_RULES_VERSION);
});

await test("Steady History: distinct ISO weeks, not days (a week of daily activity is ONE week)", () => {
  const sevenInOneWeek = deriveHistory(build({ active: run(7, "2026-11-23") }), { todayKey: TODAY });
  assert.equal(sevenInOneWeek.consistency.activeWeeks, 1);
  const weekly = Array.from({ length: BADGE_RULES["steady-history"].minActiveWeeks }, (_, i) => addDays("2026-01-05", i * 7));
  assert.ok(ids(deriveHistory(build({ active: weekly }), { todayKey: TODAY })).includes("steady-history"));
  assert.ok(!ids(deriveHistory(build({ active: weekly.slice(0, 25) }), { todayKey: TODAY })).includes("steady-history"), "one week short");
});

await test("Repository Founder: counts original repos only, says so when the list was capped, never counts forks", () => {
  const five = Array.from({ length: 5 }, (_, i) => repo(`202${i}-01-01T00:00:00Z`));
  const d = deriveHistory(build({ active: ["2026-12-01"], repos: [...five, { createdAt: "2020-01-01T00:00:00Z", isFork: true }, { createdAt: "2020-01-01T00:00:00Z", isFork: true }] }), { todayKey: TODAY });
  assert.equal(d.builder.originalRepos, 5);
  assert.equal(d.badges.find((b) => b.id === "repository-founder").evidence[1], "Earliest created 2020-01-01.");
  assert.ok(!ids(deriveHistory(build({ active: ["2026-12-01"], repos: five.slice(0, 4) }), { todayKey: TODAY })).includes("repository-founder"));
  const capped = deriveHistory(build({ active: ["2026-12-01"], repos: five, reposTruncated: true }), { todayKey: TODAY });
  assert.match(capped.badges.find((b) => b.id === "repository-founder").evidence[0], /at least; the list was capped/);
  assert.equal(deriveHistory(build({ active: ["2026-12-01"], repos: null }), { todayKey: TODAY }).builder, null);
});

await test("Returning Builder: needs a 90+ day quiet gap AND 10+ active days since; evidence names the gap", () => {
  const after = run(10, "2026-06-01");
  const d = deriveHistory(build({ active: ["2025-12-01", ...after] }), { todayKey: TODAY });
  const b = d.badges.find((x) => x.id === "returning-builder");
  assert.match(b.evidence[0], /^181 quiet days between 2025-12-01 and 2026-06-01\.$/);
  assert.match(b.evidence[1], /^10 active days since the return\.$/);
  assert.ok(!ids(deriveHistory(build({ active: ["2025-12-01", ...after.slice(0, 9)] }), { todayKey: TODAY })).includes("returning-builder"), "9 days since is not enough");
  assert.ok(!ids(deriveHistory(build({ active: ["2026-04-01", ...after] }), { todayKey: TODAY })).includes("returning-builder"), "a 60-day gap is not a return");
});

await test("PARTIAL COVERAGE: a badge that older data could remove (Returning Builder) is withheld; ones it can only strengthen still show", () => {
  const active = ["2025-12-01", ...run(10, "2026-06-01"), "2024-01-01", "2023-01-01"];
  const full = deriveHistory(build({ active, status: "complete" }), { todayKey: TODAY });
  const partial = deriveHistory(build({ active, status: "partial", stopReason: "cancelled" }), { todayKey: TODAY });
  assert.ok(ids(full).includes("returning-builder"));
  assert.ok(!ids(partial).includes("returning-builder"));
  assert.ok(ids(partial).includes("long-arc"), "more history can only add years");
  assert.equal(partial.coverage.state, "partial");
  assert.ok(partial.coverage.reasons.includes("cancelled"));
});

await test("coverage states: none / partial (unread years, capped plan, restricted, repo cap, interruption) / complete", () => {
  const cov = (over) => deriveHistory(build({ active: ["2026-12-01"], ...over }), { todayKey: TODAY }).coverage;
  assert.equal(cov({}).state, "complete");
  assert.deepEqual(cov({}).reasons, []);
  const unread = build({ active: ["2026-12-01"], years: [2026, 2025], status: "running" });
  delete unread.years["2025"]; unread.plan.next = 1;
  assert.deepEqual([deriveHistory(unread).coverage.state, deriveHistory(unread).coverage.reasons], ["partial", ["unread-years"]]);
  assert.ok(cov({ restricted: 4 }).reasons.includes("restricted"));
  assert.ok(cov({ reposTruncated: true, repos: [repo("2020-01-01T00:00:00Z")] }).reasons.includes("repos-capped"));
  assert.ok(cov({ status: "partial", stopReason: "error" }).reasons.includes("interrupted"));
  const capped = build({ active: ["2026-12-01"] }); capped.plan.cappedYears = 3;
  assert.deepEqual([deriveHistory(capped).coverage.state, deriveHistory(capped).coverage.reasons], ["partial", ["capped"]]);
  const none = build({ active: [] }); delete none.years["2026"]; none.plan.next = 0; none.status = "running";
  assert.equal(deriveHistory(none).coverage.state, "none");
});

await test("longest run and longest quiet gap are the real ones, across a year boundary", () => {
  const d = deriveHistory(build({ active: [...run(4, "2025-12-29"), "2026-03-01", ...run(2, "2026-03-10")] }), { todayKey: TODAY });
  assert.deepEqual(d.consistency.longestRun, { length: 4, startKey: "2025-12-29", endKey: "2026-01-01" });
  assert.deepEqual(d.consistency.longestGap, { days: 58, afterKey: "2026-01-01", beforeKey: "2026-03-01", activeDaysSince: 3 });
});

await test("shipping shows release COUNTS only and is never marked verified (no release has been observed on a reachable account)", () => {
  const d = deriveHistory(build({ active: ["2026-12-01"], repos: [{ ...repo("2020-01-01T00:00:00Z"), releases: { totalCount: 2 } }] }), { todayKey: TODAY });
  assert.deepEqual(d.shipping, { reposWithReleases: 1, releases: 2, verified: false });
  assert.ok(!ids(d).some((i) => /release/.test(i)), "no release badge exists");
});

await test("DETERMINISM + WORDING: same input, same output; every badge has evidence and none claims skill", () => {
  const h = build({ active: ["2023-05-01", "2024-05-01", "2026-05-01", ...run(10, "2026-08-01")], repos: Array.from({ length: 6 }, () => repo("2021-01-01T00:00:00Z")) });
  const a = deriveHistory(h, { todayKey: TODAY });
  assert.deepEqual(a, deriveHistory(structuredClone(h), { todayKey: TODAY }));
  assert.ok(a.badges.length >= 2);
  for (const b of a.badges) {
    assert.ok(b.evidence.length >= 1 && b.evidence.every((e) => typeof e === "string" && e.length > 0));
    assert.ok(!/expert|senior|skill|master|experienced|veteran/i.test(`${b.title} ${b.blurb} ${b.evidence.join(" ")}`), b.id);
  }
  assert.match(BADGE_DISCLAIMER, /say nothing about skill or experience/);
  assert.match(BADGE_DISCLAIMER, /provisional/);
});

await test("describeHistoryCoverage: one honest sentence per state, naming every reason", () => {
  const cov = (over) => deriveHistory(build({ active: ["2026-12-01"], ...over }), { todayKey: TODAY }).coverage;
  assert.match(describeHistoryCoverage(cov({})), /^Read all 1 year of contribution history\. Private work/);
  const partial = cov({ status: "partial", stopReason: "cancelled", restricted: 2, reposTruncated: true, repos: [repo("2020-01-01T00:00:00Z")] });
  const text = describeHistoryCoverage(partial);
  assert.match(text, /^Partial: .*you cancelled.*500-repository cap.*private to GitHub/);
  const unread = build({ active: ["2026-12-01"], years: [2026, 2025], status: "running" }); delete unread.years["2025"]; unread.plan.next = 1;
  assert.match(describeHistoryCoverage(deriveHistory(unread).coverage), /1 of 2 years were read/);
  assert.match(describeHistoryCoverage({ state: "none" }), /No years have been read yet/);
});

console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
