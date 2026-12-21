// test/challenges.test.mjs — lib/progression/challenges.js (pure engine) and challengeStore.js.
// Run with: node test/challenges.test.mjs
import assert from "node:assert/strict";
import { makeAdapter } from "./helpers/memoryAdapter.mjs";
import { addDays } from "../lib/progression/dateKeys.js";
import { COOLDOWN_DAYS, MAX_ACTIVE, TEMPLATES, buildDefinition, describeChallenge, describePreset, describeRefusal, endKeyOf, enrollmentProblem, evaluateChallenge, resolveAll } from "../lib/progression/challenges.js";
import { CHALLENGES_KEY, createChallengeStore, validateChallenges } from "../lib/progression/challengeStore.js";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok  - ${name}`); }
  catch (e) { failed++; console.error(`FAIL  - ${name}\n        ${e.stack || e.message}`); }
}

const D0 = "2026-03-02";
const day = (n) => addDays(D0, n);
const map = (...ns) => Object.fromEntries(ns.map((n) => [day(n), { count: 2 }]));
const def = (over = {}, ctx = {}) => buildDefinition({ template: "active-days", presetId: "a5in7", ...over }, { todayKey: day(0), rulesVersion: 4, ...ctx }).definition;
const inst = (over = {}, defOver = {}) => ({ id: "active-days-x-1", definition: { ...def(), ...defOver }, enrolledAt: "x", resolution: null, ...over });
const ev = (i, dayMap, todayKey, repoActivity = null) => evaluateChallenge(i, { dayMap, todayKey, repoActivity });

await test("buildDefinition copies target, window and reward once and freezes them (invariant 23)", () => {
  const d = def();
  assert.deepEqual([d.target, d.windowDays, d.reward, d.startKey, d.verified], [5, 7, 10, day(0), true]);
  assert.ok(Object.isFrozen(d));
  assert.throws(() => { "use strict"; d.reward = 999; });
  assert.equal(endKeyOf(d), day(6));
});

await test("a definition built from bad input is refused, not guessed", () => {
  const b = (spec) => buildDefinition(spec, { todayKey: day(0), rulesVersion: 4 });
  assert.equal(b({ template: "nope", presetId: "x" }).error, "unknown-template");
  assert.equal(b({ template: "active-days", presetId: "zzz" }).error, "unknown-template");
  assert.equal(b({ template: "project-days", presetId: "p3in7" }).error, "needs-repo");
  assert.equal(b({ template: "project-days", presetId: "p3in7", repoId: "has space" }).error, "needs-repo");
  assert.equal(b({ template: "personal", presetId: "s7", title: "   " }).error, "needs-title");
});

await test("personal goals: verified false, reward 0, title is cleaned and capped", () => {
  const d = buildDefinition({ template: "personal", presetId: "s7", title: `  ship <b>it</b>\n${"x".repeat(100)} ` }, { todayKey: day(0), rulesVersion: 4 }).definition;
  assert.deepEqual([d.verified, d.reward], [false, 0]);
  assert.ok(d.title.length <= 60 && !/[<>\n]/.test(d.title));
});

await test("NO PROGRESS BEFORE ENROLLMENT: days before the start day never count; the start day does", () => {
  const i = inst({}, {});
  const r = ev(i, map(-5, -4, -3, -2, -1, 0, 1), day(1));
  assert.equal(r.done, 2, "only day 0 (the start day) and day 1");
  assert.equal(r.status, "active");
});

await test("completes on the day the target is reached, and stays completed as the data grows", () => {
  const dm = map(0, 1, 2, 3, 4);
  const r = ev(inst(), dm, day(4));
  assert.deepEqual([r.status, r.completedOn, r.done], ["completed", day(4), 5]);
  const later = ev(inst(), { ...dm, ...map(5, 6) }, day(6));
  assert.deepEqual([later.status, later.completedOn], ["completed", day(4)]);
});

await test("a window that closes short is expired, never 'failed', and says nothing was lost", () => {
  const r = ev(inst(), map(0, 1, 2), day(7));
  assert.equal(r.status, "expired");
  assert.equal(r.done, 3);
  assert.ok(!JSON.stringify(r).toLowerCase().includes("fail"));
});

await test("days left: counts down and is 0 on the last day", () => {
  assert.equal(ev(inst(), map(0), day(0)).daysLeft, 6);
  assert.equal(ev(inst(), map(0), day(6)).daysLeft, 0);
});

await test("progress counts days at or after the start only, even if the calendar is rewritten later", () => {
  const r = ev(inst(), { ...map(0, 1, 2, 3), [day(-3)]: { count: 9 } }, day(3));
  assert.equal(r.done, 4);
});

await test("DEFINITION STABLE: evaluation and rewards use the instance's own numbers, whatever the template table says now", () => {
  const i = inst({}, {});
  const edited = { ...i, definition: { ...i.definition, target: 2, reward: 7 } }; // as it was when accepted
  const { completions } = resolveAll([edited], { dayMap: map(0, 1), todayKey: day(1), repoActivity: null });
  assert.deepEqual(completions.map((c) => [c.reward, c.target]), [[7, 2]]);
  assert.equal(TEMPLATES["active-days"].presets.a5in7.reward, 10, "the table itself is untouched");
});

await test("project challenge: counts only days the tracked repo had a commit AND the calendar shows activity", () => {
  const d = buildDefinition({ template: "project-days", presetId: "p3in7", repoId: "R_a", repoLabel: "Alpha" }, { todayKey: day(0), rulesVersion: 4 }).definition;
  const i = { id: "p", definition: d, enrolledAt: "x", resolution: null };
  const act = { days: { [day(0)]: ["R_a"], [day(1)]: ["R_b"], [day(2)]: ["R_a"], [day(3)]: ["R_a"] } };
  const r = ev(i, map(0, 1, 2), day(3), act); // day 3 has repo activity but NO calendar count
  assert.equal(r.done, 2);
  assert.equal(ev(i, map(0, 1, 2, 3), day(3), act).status, "completed");
});

await test("project challenge without repository data waits instead of guessing", () => {
  const d = buildDefinition({ template: "project-days", presetId: "p3in7", repoId: "R_a" }, { todayKey: day(0), rulesVersion: 4 }).definition;
  const r = ev({ id: "p", definition: d, enrolledAt: "x", resolution: null }, map(0, 1, 2), day(2), null);
  assert.deepEqual([r.status, r.done], ["active", 0]);
  assert.match(r.note, /Waiting for repository activity/);
});

await test("a repo that was renamed is still matched (by id); one that vanished simply expires with no penalty", () => {
  const d = buildDefinition({ template: "project-days", presetId: "p3in7", repoId: "R_a", repoLabel: "Old name" }, { todayKey: day(0), rulesVersion: 4 }).definition;
  const i = { id: "p", definition: d, enrolledAt: "x", resolution: null };
  const act = { days: { [day(0)]: ["R_a"], [day(1)]: ["R_a"], [day(2)]: ["R_a"] } };
  assert.equal(ev(i, map(0, 1, 2), day(2), act).status, "completed");
  assert.equal(ev(i, map(0, 1, 2), day(8), { days: {} }).status, "expired");
});

await test("SELF-REPORTED goals never complete from data, are never verified and never carry XP", () => {
  const d = buildDefinition({ template: "personal", presetId: "s7", title: "Read" }, { todayKey: day(0), rulesVersion: 4 }).definition;
  const i = { id: "s", definition: d, enrolledAt: "x", resolution: null };
  const r = ev(i, map(0, 1, 2, 3, 4, 5, 6), day(3));
  assert.deepEqual([r.status, r.verified, r.selfReported], ["active", false, true]);
  const done = { ...i, resolution: { status: "completed", on: day(3), done: 0, selfReported: true } };
  assert.deepEqual(resolveAll([done], { dayMap: {}, todayKey: day(4) }).completions, [], "no completion for the ledger");
  assert.match(describeChallenge(i, r).reward, /No XP/);
  assert.equal(describeChallenge(i, r).verifiedLabel, "Self-reported");
});

await test("a latched outcome is final: later data cannot flip it", () => {
  const expired = inst({ resolution: { status: "expired", on: day(6), done: 3 } });
  assert.equal(ev(expired, map(0, 1, 2, 3, 4, 5, 6), day(10)).status, "expired");
  const cancelled = inst({ resolution: { status: "cancelled", on: day(1), done: 0 } });
  assert.equal(ev(cancelled, map(0, 1, 2, 3, 4), day(4)).status, "cancelled");
});

await test("resolveAll: completions only for verified wins; terminal outcomes seen now are queued to latch once", () => {
  const win = inst({ id: "win" });
  const miss = inst({ id: "miss" }, { startKey: day(-30) });
  const open = inst({ id: "open" }, { startKey: day(2) });
  const r = resolveAll([win, miss, open], { dayMap: map(0, 1, 2, 3, 4), todayKey: day(4), repoActivity: null });
  assert.deepEqual(r.completions.map((c) => c.id), ["win"]);
  assert.deepEqual(r.toLatch.map((l) => [l.id, l.status]).sort(), [["miss", "expired"], ["win", "completed"]]);
  assert.equal(r.evaluations.find((e) => e.id === "open").ev.status, "active");
});

// ---- enrollment policy (D-32/D-33) ----
const finished = (template, endedOn, status = "completed") => ({ definition: { ...def(), template }, resolution: { status, on: endedOn, done: 5 } });
const ctx0 = (over = {}) => ({ template: "active-days", todayKey: day(30), enrichmentEnabled: true, trackedRepoIds: ["R_a"], repoId: "R_a", ...over });

await test("at most two running at once, and never two of one template", () => {
  const a = { definition: def({}, {}), resolution: null };
  const a2 = { ...a, definition: { ...a.definition, startKey: day(30) } };
  assert.equal(enrollmentProblem([a2], ctx0()), "template-active");
  const p = { definition: { ...def(), template: "project-days" }, resolution: null, status: "active" };
  const q = { definition: { ...def(), template: "personal" }, resolution: null, status: "active" };
  assert.equal(enrollmentProblem([p, q], ctx0()), "too-many-active");
  assert.equal(MAX_ACTIVE, 2);
});

await test("COOLDOWN: the same kind cannot restart until 7 days after the last one ended; cancel counts, so cancel-and-restart does not farm", () => {
  for (const status of ["completed", "cancelled", "expired"]) {
    assert.equal(enrollmentProblem([finished("active-days", day(26), status)], ctx0()), "cooldown", status);
    assert.equal(enrollmentProblem([finished("active-days", day(30 - COOLDOWN_DAYS), status)], ctx0()), null, `${status} after the cooldown`);
  }
  assert.equal(enrollmentProblem([finished("active-days", day(29))], ctx0({ template: "personal" })), null, "other kinds are unaffected");
});

await test("an unlatched win counts as finished for the cooldown (annotated by the caller)", () => {
  const open = { definition: def({}, { startKey: day(25) }), resolution: null, status: "completed", endedOn: day(29) };
  assert.equal(enrollmentProblem([open], ctx0()), "cooldown");
});

await test("project challenges need repo-aware activity and a tracked, linked repository", () => {
  assert.equal(enrollmentProblem([], ctx0({ template: "project-days", enrichmentEnabled: false })), "needs-repo-activity");
  assert.equal(enrollmentProblem([], ctx0({ template: "project-days", repoId: "R_zzz" })), "needs-tracked-repo");
  assert.equal(enrollmentProblem([], ctx0({ template: "project-days", repoId: null })), "needs-tracked-repo");
  assert.equal(enrollmentProblem([], ctx0({ template: "project-days" })), null);
});

await test("wording: presets and refusals are plain, never punitive", () => {
  assert.equal(describePreset("active-days", "a12in20").text, "12 active days in 20 days · 25 XP");
  for (const r of ["too-many-active", "template-active", "cooldown", "needs-repo-activity", "needs-tracked-repo", "corrupt"]) assert.doesNotMatch(describeRefusal(r), /fail|lose|penal|punish/i);
  assert.match(describeRefusal("???"), /can't be started right now/);
});

// ---- store ----
const NOW = new Date("2026-03-02T10:00:00Z");
const enrollArgs = (over = {}) => ({ userId: "U_1", template: "active-days", presetId: "a5in7", todayKey: day(0), now: NOW, ...over });

await test("store: enroll writes a valid, frozen-at-creation instance; reading another account returns nothing", async () => {
  const a = makeAdapter(); const s = createChallengeStore(a);
  const r = await s.enroll(enrollArgs());
  assert.equal(r.status, "enrolled");
  assert.equal(r.instance.id, `active-days-${day(0)}-1`);
  assert.equal(validateChallenges(a._store[CHALLENGES_KEY]), null);
  assert.equal((await s.read({ userId: "U_1" })).instances.length, 1);
  const other = await s.read({ userId: "U_2" });
  assert.deepEqual([other.instances.length, other.mismatch], [0, true]);
  assert.deepEqual(await s.enroll(enrollArgs({ userId: "U_2", template: "personal", presetId: "s7", title: "x" })), { status: "refused", reason: "account-mismatch" });
});

await test("store: RACE — two simultaneous enrollments of the same kind create exactly one", async () => {
  const a = makeAdapter(); const s = createChallengeStore(a); const s2 = createChallengeStore(a);
  const [x, y] = await Promise.all([s.enroll(enrollArgs()), s2.enroll(enrollArgs({ presetId: "a12in20" }))]);
  assert.deepEqual([x.status, y.status].sort(), ["enrolled", "refused"]);
  assert.equal(a._store[CHALLENGES_KEY].instances.length, 1);
});

await test("store: cancel is free, latches once, and a finished challenge cannot be cancelled again", async () => {
  const a = makeAdapter(); const s = createChallengeStore(a);
  const { instance } = await s.enroll(enrollArgs());
  assert.equal((await s.cancel({ userId: "U_1", id: instance.id, todayKey: day(2) })).status, "cancelled");
  assert.equal((await s.cancel({ userId: "U_1", id: instance.id, todayKey: day(3) })).status, "already-finished");
  assert.deepEqual(a._store[CHALLENGES_KEY].instances[0].resolution, { status: "cancelled", on: day(2), done: 0 });
  assert.equal((await s.cancel({ userId: "U_2", id: instance.id, todayKey: day(3) })).status, "refused");
});

await test("store: only self-reported goals can be marked done by hand; verified ones refuse", async () => {
  const a = makeAdapter(); const s = createChallengeStore(a);
  const v = (await s.enroll(enrollArgs())).instance;
  assert.deepEqual(await s.markDone({ userId: "U_1", id: v.id, todayKey: day(1) }), { status: "refused", reason: "verified-challenges-complete-themselves" });
  const p = (await s.enroll(enrollArgs({ template: "personal", presetId: "s7", title: "Read a chapter" }))).instance;
  assert.equal((await s.markDone({ userId: "U_1", id: p.id, todayKey: day(1) })).status, "done");
  assert.equal(a._store[CHALLENGES_KEY].instances[1].resolution.selfReported, true);
  const q = (await s.enroll(enrollArgs({ template: "personal", presetId: "s7", title: "Late", todayKey: day(40) }))).instance;
  assert.equal((await s.markDone({ userId: "U_1", id: q.id, todayKey: day(60) })).reason, "window-closed");
});

await test("store: latch is write-once, and an instance cannot be latched into an impossible completion", async () => {
  const a = makeAdapter(); const s = createChallengeStore(a);
  const { instance } = await s.enroll(enrollArgs());
  await s.latch({ userId: "U_1", toLatch: [{ id: instance.id, status: "expired", on: day(6), done: 2 }] });
  await s.latch({ userId: "U_1", toLatch: [{ id: instance.id, status: "completed", on: day(6), done: 5 }] });
  assert.equal(a._store[CHALLENGES_KEY].instances[0].resolution.status, "expired");
  const b = makeAdapter(); const s2 = createChallengeStore(b);
  const j = (await s2.enroll(enrollArgs())).instance;
  await assert.rejects(s2.latch({ userId: "U_1", toLatch: [{ id: j.id, status: "completed", on: day(1), done: 1 }] }), /invalid/);
});

await test("store: corrupt data is never overwritten; reads show nothing and enrolling is refused", async () => {
  const a = makeAdapter(); a._store[CHALLENGES_KEY] = { schemaVersion: 1, userId: "U_1", instances: "garbage" };
  const s = createChallengeStore(a);
  assert.equal((await s.read({ userId: "U_1" })).corrupt, true);
  assert.deepEqual(await s.enroll(enrollArgs()), { status: "refused", reason: "corrupt" });
  assert.equal(a._store[CHALLENGES_KEY].instances, "garbage");
});

await test("validation rejects a self-reported goal that carries a reward, and a 'completed' verified challenge without enough days", async () => {
  const a = makeAdapter(); const s = createChallengeStore(a);
  await s.enroll(enrollArgs({ template: "personal", presetId: "s7", title: "x" }));
  const st = structuredClone(a._store[CHALLENGES_KEY]);
  st.instances[0].definition.reward = 50;
  assert.match(validateChallenges(st), /cannot carry a reward/);
  const b = makeAdapter(); const s2 = createChallengeStore(b);
  await s2.enroll(enrollArgs());
  const st2 = structuredClone(b._store[CHALLENGES_KEY]);
  st2.instances[0].resolution = { status: "completed", on: day(1), done: 1 };
  assert.match(validateChallenges(st2), /completed without enough days/);
});

console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
