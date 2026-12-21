// test/progression.trackedUpdate.test.mjs — the Phase 6 `tracked-update` rule (D-20/D-21):
// pure deriveAwards behaviour, then the real sync path (projects + stored detail → ledger).
// Run with: node test/progression.trackedUpdate.test.mjs
import assert from "node:assert/strict";
import { makeAdapter } from "./helpers/memoryAdapter.mjs";
import { deriveAwards, explainAward, RULES, RULES_VERSION } from "../lib/progression/xp.js";
import { addDays } from "../lib/progression/dateKeys.js";
import { createProgressionStore, PROGRESSION_KEY } from "../lib/progression/store.js";
import { syncProgressionFromPulse } from "../lib/progression/sync.js";
import { createProjectStore } from "../lib/projectStore.js";
import { DETAIL_KEY, DETAIL_SCHEMA } from "../lib/activityDetail.js";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok  - ${name}`); }
  catch (e) { failed++; console.error(`FAIL  - ${name}\n        ${e.stack || e.message}`); }
}

const D0 = "2026-03-02"; // a Monday
const day = (n) => addDays(D0, n);
const map = (...ns) => Object.fromEntries(ns.map((n) => [day(n), { count: 2 }]));
const ON = { weeklyTarget: 3, targetHistory: [], dailyEnabled: false, dailyEnabledSinceKey: null, enrichmentEnabled: true, enrichmentEnabledSinceKey: null };
const base = (over = {}) => ({ dayMap: map(0, 1, 2), todayKey: day(2), trackingStartKey: D0, config: ON, trackedRepoCount: 1, preclaimed: ["first-tracked-repo"], ...over });
const tracked = (over = {}) => [{ repoId: "R_a", sinceKey: null, ...over }];
const activity = (days) => ({ days });
const keysOf = (awards) => awards.filter((a) => a.ruleId === "tracked-update").map((a) => a.key);

await test("rule shape: +5, building, introduced in v3 (RULES_VERSION has moved on since)", () => {
  assert.deepEqual([RULES["tracked-update"].amount, RULES["tracked-update"].category, RULES["tracked-update"].since], [5, "building", 3]);
  assert.ok(RULES_VERSION >= 3);
});

await test("a commit to a tracked repo on an active day pays once for that day", () => {
  const a = deriveAwards(base({ repoActivity: activity({ [day(1)]: ["R_a"] }), trackedRepos: tracked() }));
  assert.deepEqual(keysOf(a), [`tracked-update:${day(1)}`]);
  const e = a.find((x) => x.ruleId === "tracked-update");
  assert.deepEqual([e.amount, e.occurredOn, e.detail], [5, day(1), {}]);
  assert.match(explainAward(e), /Committed to a repository you track on 2026-03-03/);
});

await test("CAP: ten tracked repos on one day still pay exactly once", () => {
  const ids = Array.from({ length: 10 }, (_, i) => `R_${i}`);
  const a = deriveAwards(base({ repoActivity: activity({ [day(1)]: ids }), trackedRepos: ids.map((repoId) => ({ repoId, sinceKey: null })) }));
  assert.equal(keysOf(a).length, 1);
});

await test("a repo you do not track pays nothing", () => {
  assert.deepEqual(keysOf(deriveAwards(base({ repoActivity: activity({ [day(1)]: ["R_other"] }), trackedRepos: tracked() }))), []);
});

await test("OFF means off: no flag, no activity, no tracked repos — nothing pays", () => {
  const act = activity({ [day(1)]: ["R_a"] });
  assert.deepEqual(keysOf(deriveAwards(base({ config: { ...ON, enrichmentEnabled: false }, repoActivity: act, trackedRepos: tracked() }))), []);
  assert.deepEqual(keysOf(deriveAwards(base({ repoActivity: null, trackedRepos: tracked() }))), []);
  assert.deepEqual(keysOf(deriveAwards(base({ repoActivity: act, trackedRepos: [] }))), []);
});

await test("NO RETROACTIVE XP: days before the switch-on day, rule adoption, tracking start or the repo's add day never pay", () => {
  const act = activity({ [day(0)]: ["R_a"], [day(1)]: ["R_a"], [day(2)]: ["R_a"] });
  const run = (over, repo = tracked()) => keysOf(deriveAwards(base({ repoActivity: act, trackedRepos: repo, ...over })));
  assert.deepEqual(run({}), [day(0), day(1), day(2)].map((d) => `tracked-update:${d}`));
  assert.deepEqual(run({ config: { ...ON, enrichmentEnabledSinceKey: day(1) } }), [`tracked-update:${day(1)}`, `tracked-update:${day(2)}`]);
  assert.deepEqual(run({ ruleStart: { "tracked-update": day(2) } }), [`tracked-update:${day(2)}`]);
  assert.deepEqual(run({ trackingStartKey: day(2) }), [`tracked-update:${day(2)}`]);
  assert.deepEqual(run({}, tracked({ sinceKey: day(2) })), [`tracked-update:${day(2)}`], "repo added on day 2");
});

await test("the calendar must agree: a repo day that GitHub's calendar calls inactive pays nothing", () => {
  const a = deriveAwards(base({ dayMap: { [day(0)]: { count: 2 }, [day(1)]: { count: 0 } }, repoActivity: activity({ [day(1)]: ["R_a"] }), trackedRepos: tracked() }));
  assert.deepEqual(keysOf(a), []);
});

await test("future days and days after today never pay", () => {
  assert.deepEqual(keysOf(deriveAwards(base({ dayMap: map(0, 1, 2, 3), repoActivity: activity({ [day(3)]: ["R_a"] }), trackedRepos: tracked() }))), []);
});

await test("DETERMINISM: day-by-day replay produces the same keys as one shot", () => {
  const act = activity({ [day(0)]: ["R_a"], [day(2)]: ["R_a"], [day(4)]: ["R_a"] });
  const dm = map(0, 2, 4);
  const once = keysOf(deriveAwards(base({ dayMap: dm, todayKey: day(4), repoActivity: act, trackedRepos: tracked() })));
  const replay = new Set();
  for (let i = 0; i <= 4; i++) for (const k of keysOf(deriveAwards(base({ dayMap: dm, todayKey: day(i), repoActivity: act, trackedRepos: tracked() })))) replay.add(k);
  assert.deepEqual([...replay].sort(), once.sort());
});

// ---- through the real sync path ----
const CONN = "conn-1";
const detail = (days, over = {}) => ({
  schemaVersion: DETAIL_SCHEMA, connectionId: CONN, viewerId: "U_1", asOfDateKey: day(2), fetchedAt: `${day(2)}T10:00:00.000Z`,
  window: { fromKey: day(-11), toKey: day(3) }, repos: {}, coverage: { state: "verified", listedCommits: 0, totalCommits: 0, restricted: 0, reasons: [] },
  units: Object.entries(days).flatMap(([d, ids]) => ids.map((r) => ({ d, r, c: 1, p: 0, v: 0, i: 0 }))), ...over,
});
const pulse = (over = {}) => ({ connectionId: CONN, viewerId: "U_1", asOfDateKey: day(2), dayMap: map(0, 1, 2), ...over });
async function world({ enabled = true, linked = true, addedAt = null } = {}) {
  const a = makeAdapter();
  const ps = createProjectStore(a);
  await ps.create("p1", "P1", "me/a");
  if (linked) await ps.linkRepoIds([{ id: "p1", repoId: "R_a" }]);
  // create() stamps the real clock; pin it so only the condition under test can block a payout.
  if (addedAt === null) delete a._store.projects.p1.addedAt; // legacy project
  else a._store.projects.p1.addedAt = addedAt;
  const store = createProgressionStore(a);
  await store.setConfig({ enrichmentEnabled: enabled }, { todayKey: D0 });
  // an existing state created before the rule, so ruleStart doesn't hide the test days
  a._store[PROGRESSION_KEY] = { schemaVersion: 1, rulesVersion: 3, userId: "U_1", trackingStartKey: D0, createdAt: "x", preclaimed: ["first-tracked-repo"], ledger: [], highWater: { weekly: {}, daily: 0 } };
  return { a, store, set: (d) => { a._store[DETAIL_KEY] = d; } };
}
const trackedKeys = async (store) => (await store.getState()).ledger.filter((e) => e.ruleId === "tracked-update").map((e) => e.key);

await test("sync: stored detail + a linked tracked repo → the ledger gets the award, once, however often it syncs", async () => {
  const w = await world({ addedAt: `${D0}T01:00:00.000Z` });
  w.set(detail({ [day(1)]: ["R_a"] }));
  await syncProgressionFromPulse(w.a, pulse());
  await syncProgressionFromPulse(w.a, pulse());
  assert.deepEqual(await trackedKeys(w.store), [`tracked-update:${day(1)}`]);
});

await test("sync: flag off, detail from another connection, another account, a corrupt detail, or an unlinked repo all pay nothing", async () => {
  const cases = [
    [{ enabled: false }, detail({ [day(1)]: ["R_a"] })],
    [{}, detail({ [day(1)]: ["R_a"] }, { connectionId: "other" })],
    [{}, detail({ [day(1)]: ["R_a"] }, { viewerId: "U_2" })],
    [{}, detail({ [day(1)]: ["R_a"] }, { units: "garbage" })],
    [{ linked: false }, detail({ [day(1)]: ["R_a"] })],
  ];
  for (const [opts, d] of cases) {
    const w = await world(opts);
    w.set(d);
    const r = await syncProgressionFromPulse(w.a, pulse());
    assert.equal(r.status, "ok");
    assert.deepEqual(await trackedKeys(w.store), [], JSON.stringify(opts));
  }
});

await test("sync: a repo added today earns nothing for earlier days", async () => {
  const w = await world({ addedAt: `${day(2)}T09:00:00.000Z` });
  w.set(detail({ [day(0)]: ["R_a"], [day(1)]: ["R_a"], [day(2)]: ["R_a"] }));
  await syncProgressionFromPulse(w.a, pulse());
  assert.deepEqual(await trackedKeys(w.store), [`tracked-update:${day(2)}`]);
});

await test("sync: an old project with no addedAt (legacy) is limited only by the other start days", async () => {
  const w = await world({});
  w.set(detail({ [day(1)]: ["R_a"] }));
  await syncProgressionFromPulse(w.a, pulse());
  assert.deepEqual(await trackedKeys(w.store), [`tracked-update:${day(1)}`]);
});

console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
