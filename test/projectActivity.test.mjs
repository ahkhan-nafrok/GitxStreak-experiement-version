// test/projectActivity.test.mjs — lib/progression/projectActivity.js and the large-history budget.
// Run with: node test/projectActivity.test.mjs
import assert from "node:assert/strict";
import { projectActivity } from "../lib/progression/projectActivity.js";
import { progressMetrics } from "../lib/progression/metrics.js";
import { deriveHistory } from "../lib/historyDimensions.js";
import { newHistory, yearLength } from "../lib/history.js";
import { updateMemory } from "../lib/repoMemory.js";
import { addDays } from "../lib/progression/dateKeys.js";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok  - ${name}`); }
  catch (e) { failed++; console.error(`FAIL  - ${name}\n        ${e.stack || e.message}`); }
}
const TODAY = "2026-12-16";
const detailOf = (units) => ({ window: { fromKey: "2026-12-03", toKey: "2026-12-17" }, units, repos: {}, coverage: { state: "verified" } });
const P = (id, repoId, extra = {}) => ({ id, name: id, repo: `me/${id}`, repoId, ...extra });
const mem = (last) => updateMemory(null, { connectionId: "c", viewerId: "u", window: { fromKey: "2026-12-03", toKey: TODAY }, lastCommitDayByRepo: last, trackedRepoIds: Object.keys(last).length ? Object.keys(last) : ["R_a1"], nowIso: "x" });
const run = (over) => projectActivity({ projects: [P("alpha", "R_a1")], detail: detailOf([]), memory: null, enabled: true, todayKey: TODAY, ...over });

await test("states without data are explicit, with no rows and no zeros", () => {
  assert.equal(run({ projects: [] }).state, "no-projects");
  assert.equal(run({ enabled: false }).state, "off");
  assert.equal(run({ detail: null }).state, "waiting");
  for (const s of ["no-projects", "off", "waiting"]) {
    const v = run(s === "no-projects" ? { projects: [] } : s === "off" ? { enabled: false } : { detail: null });
    assert.deepEqual([v.rows, v.mostActive], [[], null]);
  }
});

await test("most active = most commits GitHub attributed to you in the window; ties by active days, then name", () => {
  const units = [
    { d: "2026-12-10", r: "R_b2", c: 3 }, { d: "2026-12-11", r: "R_b2", c: 3 },
    { d: "2026-12-10", r: "R_a1", c: 6 },
    { d: "2026-12-12", r: "R_c3", c: 6 }, { d: "2026-12-13", r: "R_c3", c: 0 },
  ];
  const v = run({ projects: [P("alpha", "R_a1"), P("beta", "R_b2"), P("gamma", "R_c3")], detail: detailOf(units) });
  assert.deepEqual(v.rows.map((r) => r.label), ["beta", "alpha", "gamma"], "6 commits over 2 days beats 6 commits over 1 day; alpha before gamma by name");
  assert.deepEqual(v.mostActive, { id: "beta", label: "beta", commits: 6, activeDays: 2 });
});

await test("commits outrank active days: 10 commits on one day beats 3 commits on three days", () => {
  const units = [{ d: "2026-12-10", r: "R_a1", c: 10 }, { d: "2026-12-10", r: "R_b2", c: 1 }, { d: "2026-12-11", r: "R_b2", c: 1 }, { d: "2026-12-12", r: "R_b2", c: 1 }];
  assert.equal(run({ projects: [P("alpha", "R_a1"), P("beta", "R_b2")], detail: detailOf(units) }).mostActive.id, "alpha");
});

await test("stars, size and recency of the project are never inputs", () => {
  const units = [{ d: "2026-12-10", r: "R_a1", c: 1 }, { d: "2026-12-10", r: "R_b2", c: 2 }];
  const projects = [P("alpha", "R_a1", { repoMeta: { stars: 9999 }, pinned: true }), P("beta", "R_b2", { repoMeta: { stars: 0 } })];
  assert.equal(run({ projects, detail: detailOf(units) }).mostActive.id, "beta");
});

await test("no activity at all: no 'most active' repo, and the wording names the observed window", () => {
  const v = run({ detail: detailOf([]) });
  assert.equal(v.mostActive, null);
  assert.equal(v.windowDays, 14);
  assert.match(v.rows[0].note, /no commits observed in the last 14 days/);
});

await test("quiet notes use only observed days and never judge the project", () => {
  const since = run({ memory: mem({ R_a1: "2026-12-04" }) }).rows[0].note;
  assert.equal(since, "12 days since the last commit we saw");
  const none = run({ memory: mem({}) }).rows[0].note;
  assert.equal(none, "none seen in 14 observed days");
  for (const t of [since, none, run({}).rows[0].note, run({ projects: [P("x", null)] }).rows[0].note]) assert.doesNotMatch(t, /dead|abandon|inactive|stale/i);
});

await test("a tracked project not yet matched to a GitHub id is said to be unmatched, not shown as zero activity", () => {
  const v = run({ projects: [P("alpha", null)] });
  assert.equal(v.rows[0].linked, false);
  assert.match(v.rows[0].note, /Not matched to GitHub yet/);
  assert.equal(v.mostActive, null);
});

await test("rows are capped with an honest count of the rest", () => {
  const projects = Array.from({ length: 10 }, (_, i) => P(`p${i}`, `R_id${i}x`));
  const v = run({ projects, detail: detailOf([{ d: "2026-12-10", r: "R_id3x", c: 1 }]) });
  assert.deepEqual([v.rows.length, v.hiddenRows, v.rows[0].label], [6, 4, "p3"]);
});

await test("deterministic: same input, identical output", () => {
  const input = { projects: [P("a", "R_a1"), P("b", "R_b2")], detail: detailOf([{ d: "2026-12-10", r: "R_b2", c: 2 }, { d: "2026-12-10", r: "R_a1", c: 2 }]), memory: null, enabled: true, todayKey: TODAY };
  assert.deepEqual(projectActivity(input), projectActivity(structuredClone(input)));
});

// ---- large synthetic history: the plan's responsiveness exit criterion ----
const timeIt = (fn, runs = 5) => { const t = []; for (let i = 0; i < runs; i++) { const s = performance.now(); fn(); t.push(performance.now() - s); } return Math.min(...t); };

await test("BUDGET: the project view for 200 tracked repos and 500 units stays well under 25 ms", () => {
  const projects = Array.from({ length: 200 }, (_, i) => P(`p${i}`, `R_id${i}x`));
  const units = Array.from({ length: 500 }, (_, i) => ({ d: addDays("2026-12-03", i % 14), r: `R_id${i % 200}x`, c: 1 + (i % 4) }));
  const detail = detailOf(units);
  const ms = timeIt(() => projectActivity({ projects, detail, memory: null, enabled: true, todayKey: TODAY }));
  assert.ok(ms < 25, `took ${ms.toFixed(2)} ms`);
});

await test("BUDGET: Progress metrics for 15 years of daily activity stay under 50 ms", () => {
  const dayMap = {};
  for (let i = 0; i < 5500; i++) dayMap[addDays(TODAY, -i)] = { count: i % 3 };
  const config = { weeklyTarget: 3, targetHistory: [], dailyEnabled: true, dailyEnabledSinceKey: null };
  const ms = timeIt(() => progressMetrics(dayMap, { todayKey: TODAY, config }));
  assert.ok(ms < 50, `took ${ms.toFixed(2)} ms`);
});

await test("BUDGET: deriving history facts and badges for a 19-year baseline stays under 50 ms", () => {
  const years = Array.from({ length: 19 }, (_, i) => 2026 - i);
  const h = newHistory({ userId: "U", connectionId: "c", accountCreatedAt: "2008-02-01T00:00:00Z", years, asOfDateKey: TODAY, now: new Date("2026-12-16T00:00:00Z") });
  for (const y of years) h.years[String(y)] = { bits: Array.from({ length: yearLength(y) }, (_, i) => (i % 3 === 0 ? "1" : "0")).join(""), total: 1, commits: 1, prs: 0, reviews: 0, issues: 0, restricted: 0 };
  h.plan.next = years.length; h.status = "complete";
  const ms = timeIt(() => deriveHistory(h, { todayKey: TODAY }));
  assert.ok(ms < 50, `took ${ms.toFixed(2)} ms`);
});

console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
