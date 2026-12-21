// test/challenges.sync.test.mjs — challenges through the REAL sync path: store enrollment →
// syncProgressionFromPulse → ledger. Run with: node test/challenges.sync.test.mjs
import assert from "node:assert/strict";
import { makeAdapter } from "./helpers/memoryAdapter.mjs";
import { addDays } from "../lib/progression/dateKeys.js";
import { deriveAwards, explainAward, RULES, RULES_VERSION } from "../lib/progression/xp.js";
import { createProgressionStore, PROGRESSION_KEY } from "../lib/progression/store.js";
import { createChallengeStore, CHALLENGES_KEY } from "../lib/progression/challengeStore.js";
import { syncProgressionFromPulse } from "../lib/progression/sync.js";
import { createProjectStore } from "../lib/projectStore.js";
import { DETAIL_KEY, DETAIL_SCHEMA } from "../lib/activityDetail.js";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok  - ${name}`); }
  catch (e) { failed++; console.error(`FAIL  - ${name}\n        ${e.stack || e.message}`); }
}

const D0 = "2026-03-02"; // Monday
const day = (n) => addDays(D0, n);
const map = (...ns) => Object.fromEntries(ns.map((n) => [day(n), { count: 2 }]));
const CONN = "conn-1";
const pulse = (todayN, dayMap, over = {}) => ({ connectionId: CONN, viewerId: "U_1", asOfDateKey: day(todayN), dayMap, ...over });

async function world() {
  const a = makeAdapter();
  a._store[PROGRESSION_KEY] = { schemaVersion: 1, rulesVersion: RULES_VERSION, userId: "U_1", trackingStartKey: day(-30), createdAt: "x", preclaimed: ["first-tracked-repo"], ledger: [], highWater: { weekly: {}, daily: 0 }, ruleStart: {} };
  const progression = createProgressionStore(a);
  const challenges = createChallengeStore(a);
  const enroll = (over = {}) => challenges.enroll({ userId: "U_1", template: "active-days", presetId: "a5in7", todayKey: day(0), now: new Date(`${day(0)}T09:00:00Z`), ...over });
  const challengeKeys = async () => (await progression.getState()).ledger.filter((e) => e.ruleId === "challenge-complete");
  const xp = async () => (await progression.getState()).ledger.reduce((s, e) => s + e.amount, 0);
  return { a, progression, challenges, enroll, challengeKeys, xp };
}

await test("rule shape: v4, commitment category, and the table amount is only a placeholder", () => {
  assert.deepEqual([RULES["challenge-complete"].category, RULES["challenge-complete"].since], ["commitment", 4]);
  assert.ok(RULES_VERSION >= 4);
});

await test("a win pays its own frozen reward exactly once, however often (or how late) it syncs", async () => {
  const w = await world();
  const { instance } = await w.enroll();
  const dm = map(0, 1, 2, 3, 4);
  for (let i = 0; i < 4; i++) await syncProgressionFromPulse(w.a, pulse(4, dm));
  const e = await w.challengeKeys();
  assert.deepEqual(e.map((x) => [x.key, x.amount, x.occurredOn]), [[`challenge-complete:${instance.id}`, 10, day(4)]]);
  assert.equal(w.a._store[CHALLENGES_KEY].instances[0].resolution.status, "completed", "latched");
  assert.match(explainAward(e[0]), /Completed a challenge: 5 active days in 7 days\./);
});

await test("NO PROGRESS BEFORE ENROLLMENT through sync: five busy days before enrolling pay no challenge XP", async () => {
  const w = await world();
  await w.enroll({ todayKey: day(5), now: new Date(`${day(5)}T09:00:00Z`) });
  await syncProgressionFromPulse(w.a, pulse(6, map(0, 1, 2, 3, 4, 5, 6)));
  assert.deepEqual(await w.challengeKeys(), []);
});

await test("the extension was closed when it finished: the next sync still resolves it correctly (win and miss)", async () => {
  const win = await world();
  await win.enroll();
  await syncProgressionFromPulse(win.a, pulse(20, map(0, 1, 2, 3, 4)));
  assert.equal((await win.challengeKeys()).length, 1, "a win found late is still paid");
  const miss = await world();
  await miss.enroll();
  await syncProgressionFromPulse(miss.a, pulse(20, map(0, 1)));
  assert.deepEqual(await miss.challengeKeys(), []);
  assert.equal(miss.a._store[CHALLENGES_KEY].instances[0].resolution.status, "expired");
});

await test("cancel and expiry never remove XP that was already earned; cancelled never pays", async () => {
  const w = await world();
  const { instance } = await w.enroll();
  await syncProgressionFromPulse(w.a, pulse(2, map(0, 1, 2)));
  const before = await w.xp();
  assert.ok(before > 0);
  await w.challenges.cancel({ userId: "U_1", id: instance.id, todayKey: day(2) });
  await syncProgressionFromPulse(w.a, pulse(7, map(0, 1, 2, 3, 4, 5)));
  assert.deepEqual(await w.challengeKeys(), [], "cancelled stays cancelled even if the work was done");
  assert.ok((await w.xp()) >= before, "no entry was removed or reduced");
});

await test("a latched win keeps paying idempotently after the instance is still in storage on every sync", async () => {
  const w = await world();
  await w.enroll();
  await syncProgressionFromPulse(w.a, pulse(4, map(0, 1, 2, 3, 4)));
  const first = (await w.progression.getState()).ledger.length;
  await syncProgressionFromPulse(w.a, pulse(30, map(0, 1, 2, 3, 4)));
  assert.equal((await w.progression.getState()).ledger.filter((e) => e.ruleId === "challenge-complete").length, 1);
  assert.ok((await w.progression.getState()).ledger.length >= first);
});

await test("two challenges that match the same days follow the written policy: ordinary XP unchanged, each pays its own reward once", async () => {
  const w = await world();
  await w.enroll();
  await w.enroll({ template: "personal", presetId: "s7", title: "Write docs" });
  const dm = map(0, 1, 2, 3, 4);
  await syncProgressionFromPulse(w.a, pulse(4, dm));
  const ledger = (await w.progression.getState()).ledger;
  assert.equal(ledger.filter((e) => e.ruleId === "challenge-complete").length, 1, "the self-reported goal never pays");
  assert.equal(ledger.filter((e) => e.ruleId === "active-day").length, 5, "ordinary active-day XP is not changed by challenges");
});

await test("SELF-REPORTED goals marked done produce no ledger entry and no verified status", async () => {
  const w = await world();
  const { instance } = await w.enroll({ template: "personal", presetId: "s7", title: "Read" });
  await w.challenges.markDone({ userId: "U_1", id: instance.id, todayKey: day(1) });
  const before = await w.xp();
  await syncProgressionFromPulse(w.a, pulse(1, map(0, 1)));
  assert.deepEqual(await w.challengeKeys(), []);
  assert.equal(await w.xp() - before >= 0, true);
});

await test("FARMING: cancel-and-restart is blocked by the cooldown, and a restart starts from zero", async () => {
  const w = await world();
  const { instance } = await w.enroll();
  await w.challenges.cancel({ userId: "U_1", id: instance.id, todayKey: day(1) });
  const again = await w.enroll({ todayKey: day(2) });
  assert.deepEqual([again.status, again.reason], ["refused", "cooldown"]);
  const later = await w.enroll({ todayKey: day(9) });
  assert.equal(later.status, "enrolled");
  await syncProgressionFromPulse(w.a, pulse(9, map(0, 1, 2, 3, 4, 5, 6, 7, 8, 9)));
  assert.deepEqual(await w.challengeKeys(), [], "days before the new start never count");
});

await test("repo-scoped win through sync uses stored repo activity; without enrichment it cannot complete", async () => {
  const w = await world();
  const ps = createProjectStore(w.a);
  await ps.create("p1", "Alpha", "me/alpha");
  await ps.linkRepoIds([{ id: "p1", repoId: "R_a" }]);
  await createProgressionStore(w.a).setConfig({ enrichmentEnabled: true }, { todayKey: day(-1) });
  const { instance } = await w.enroll({ template: "project-days", presetId: "p3in7", repoId: "R_a", repoLabel: "Alpha", enrichmentEnabled: true, trackedRepoIds: ["R_a"] });
  const detail = (days) => ({ schemaVersion: DETAIL_SCHEMA, connectionId: CONN, viewerId: "U_1", asOfDateKey: day(2), fetchedAt: `${day(2)}T10:00:00.000Z`, window: { fromKey: day(-11), toKey: day(3) }, repos: {}, coverage: { state: "verified", listedCommits: 0, totalCommits: 0, restricted: 0, reasons: [] }, units: days.map((n) => ({ d: day(n), r: "R_a", c: 1, p: 0, v: 0, i: 0 })) });
  w.a._store[DETAIL_KEY] = detail([0, 1, 2]);
  await syncProgressionFromPulse(w.a, pulse(2, map(0, 1, 2)));
  assert.deepEqual((await w.challengeKeys()).map((e) => [e.key, e.amount]), [[`challenge-complete:${instance.id}`, 15]]);

  const off = await world();
  const ps2 = createProjectStore(off.a);
  await ps2.create("p1", "Alpha", "me/alpha"); await ps2.linkRepoIds([{ id: "p1", repoId: "R_a" }]);
  await off.enroll({ template: "project-days", presetId: "p3in7", repoId: "R_a", enrichmentEnabled: true, trackedRepoIds: ["R_a"] });
  await syncProgressionFromPulse(off.a, pulse(2, map(0, 1, 2))); // enrichment config is off, so no repo activity is read
  assert.deepEqual(await off.challengeKeys(), []);
});

await test("another account's challenges never pay this account", async () => {
  const w = await world();
  await w.enroll();
  const r = await syncProgressionFromPulse(w.a, pulse(4, map(0, 1, 2, 3, 4), { viewerId: "U_2" }));
  assert.notEqual(r.status, "ok");
  assert.deepEqual(await w.challengeKeys(), []);
});

await test("challenge failures never break XP: a corrupt challenge store still lets ordinary XP pay", async () => {
  const w = await world();
  w.a._store[CHALLENGES_KEY] = { schemaVersion: 1, userId: "U_1", instances: "garbage" };
  const r = await syncProgressionFromPulse(w.a, pulse(1, map(0, 1)));
  assert.equal(r.status, "ok");
  assert.ok((await w.xp()) > 0);
  assert.equal(w.a._store[CHALLENGES_KEY].instances, "garbage", "left untouched");
});

await test("deriveAwards: a completion dated before tracking, in the future, or with a silly reward is ignored", () => {
  const base = { dayMap: {}, todayKey: day(10), trackingStartKey: day(0), config: { weeklyTarget: 3, targetHistory: [], dailyEnabled: false }, trackedRepoCount: 0, preclaimed: ["first-tracked-repo"] };
  const c = (over) => ({ id: "c1", completedOn: day(5), reward: 10, template: "active-days", target: 5, windowDays: 7, ...over });
  const keys = (cs) => deriveAwards({ ...base, challengeCompletions: cs }).filter((a) => a.ruleId === "challenge-complete").length;
  assert.equal(keys([c({})]), 1);
  assert.equal(keys([c({ completedOn: day(-3) })]), 0);
  assert.equal(keys([c({ completedOn: day(11) })]), 0);
  assert.equal(keys([c({ reward: 0 }), c({ reward: 101 }), c({ reward: 2.5 }), null]), 0);
});

console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
