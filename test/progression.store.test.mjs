// test/progression.store.test.mjs — lib/progression/store.js
// The properties that matter: no retroactive XP, idempotency, determinism
// (day-by-day replay == one-shot), convergence under races, and never
// overwriting data it cannot read.
import assert from "node:assert/strict";
import { createProgressionStore, PROGRESSION_KEY, CONFIG_KEY, MAX_LEDGER, validateState, normalizeConfig } from "../lib/progression/store.js";
import { addDays } from "../lib/progression/dateKeys.js";
import { makeAdapter, mulberry32, randomDayMap } from "./helpers/memoryAdapter.mjs";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok  - ${name}`); }
  catch (e) { failed++; console.error(`FAIL  - ${name}\n        ${e.stack || e.message}`); }
}

const D0 = "2026-01-05"; // a Monday
const days = (...keys) => Object.fromEntries(keys.map((k) => [k, { count: 2 }]));
const strip = (ledger) => ledger.map(({ awardedAt, ...rest }) => rest); // awardedAt is wall-clock
const at = (key) => new Date(`${key}T12:00:00Z`);
const run = (store, over) => store.sync({ userId: 42, dayMap: {}, todayKey: D0, trackedRepoCount: 0, ...over });

await test("first sync creates state with trackingStart = today; a year of past activity earns NOTHING", async () => {
  const a = makeAdapter(); const s = createProgressionStore(a);
  const past = {};
  for (let i = 1; i <= 300; i++) past[addDays(D0, -i)] = { count: 3 };
  const r = await run(s, { dayMap: past });
  assert.equal(r.status, "ok");
  assert.deepEqual(r.newAwards, []);
  const st = await s.getState();
  assert.equal(st.trackingStartKey, D0);
  assert.equal(st.userId, "42");
  assert.deepEqual(st.ledger, []);
});

await test("today's activity on the first sync does count (live tracking starts today)", async () => {
  const s = createProgressionStore(makeAdapter());
  const r = await run(s, { dayMap: days(D0) });
  assert.deepEqual(r.newAwards.map((x) => x.ruleId), ["active-day", "first-active-day"]);
});

await test("syncing the same data again (polling, re-fetch, repeated Update clicks) pays nothing more", async () => {
  const s = createProgressionStore(makeAdapter());
  const map = days(D0, addDays(D0, 1), addDays(D0, 2));
  const t = addDays(D0, 2);
  await run(s, { dayMap: {}, todayKey: D0 });
  const first = await run(s, { dayMap: map, todayKey: t });
  assert.ok(first.newAwards.length >= 2);
  const before = JSON.stringify((await s.getState()).ledger);
  for (let i = 0; i < 25; i++) assert.deepEqual((await run(s, { dayMap: map, todayKey: t })).newAwards, []);
  assert.equal(JSON.stringify((await s.getState()).ledger), before);
});

await test("a no-change sync performs NO write (storage isn't churned on every popup open)", async () => {
  const a = makeAdapter(); let writes = 0; const set = a.set; a.set = async (o) => { writes++; return set(o); };
  const s = createProgressionStore(a);
  await run(s, { dayMap: days(D0) });
  const w = writes;
  await run(s, { dayMap: days(D0) });
  await run(s, { dayMap: days(D0) });
  assert.equal(writes, w);
});

await test("DETERMINISM: syncing every day for 300 days == one sync at the end (same ledger)", async () => {
  const rand = mulberry32(99);
  const END = addDays(D0, 299);
  const full = randomDayMap(rand, END, 300, 0.55, { addDays }); // history incl. D0..END (+ a few days before)
  const trim = (map, today) => Object.fromEntries(Object.entries(map).filter(([k]) => k <= today));

  const dailyStore = createProgressionStore(makeAdapter());
  await dailyStore.setConfig({ dailyEnabled: true }, { todayKey: D0 });
  await dailyStore.sync({ userId: 1, dayMap: trim(full, D0), todayKey: D0, trackedRepoCount: 0, now: at(D0) });
  for (let i = 1; i < 300; i++) {
    const t = addDays(D0, i);
    await dailyStore.sync({ userId: 1, dayMap: trim(full, t), todayKey: t, trackedRepoCount: 0, now: at(t) });
  }

  const oneShot = createProgressionStore(makeAdapter());
  await oneShot.setConfig({ dailyEnabled: true }, { todayKey: D0 });
  await oneShot.sync({ userId: 1, dayMap: trim(full, D0), todayKey: D0, trackedRepoCount: 0, now: at(D0) });
  await oneShot.sync({ userId: 1, dayMap: trim(full, END), todayKey: END, trackedRepoCount: 0, now: at(END) });

  const a = strip((await dailyStore.getState()).ledger);
  const b = strip((await oneShot.getState()).ledger);
  assert.ok(a.length > 30, `expected a substantial ledger, got ${a.length}`);
  assert.deepEqual(b, a);
});

await test("a different account (user id) is refused, and nothing is written", async () => {
  const a = makeAdapter(); const s = createProgressionStore(a);
  await run(s, { dayMap: days(D0) });
  const before = JSON.stringify(a._store[PROGRESSION_KEY]);
  const r = await s.sync({ userId: 999, dayMap: days(D0, addDays(D0, 1), addDays(D0, 2)), todayKey: addDays(D0, 2), trackedRepoCount: 5 });
  assert.equal(r.status, "account-mismatch");
  assert.equal(JSON.stringify(a._store[PROGRESSION_KEY]), before);
});

await test("a missing user id does nothing (no-identity), and creates no state", async () => {
  const a = makeAdapter(); const s = createProgressionStore(a);
  for (const bad of [null, undefined, "", "  ", false, true, 0, -3, NaN, {}, [], 1.5]) {
    const r = await s.sync({ userId: bad, dayMap: days(D0), todayKey: D0 });
    assert.equal(r.status, "no-identity", String(bad));
  }
  assert.equal(a._store[PROGRESSION_KEY], undefined);
});

await test("a corrupted state is NEVER overwritten (it may be recoverable); sync reports it instead", async () => {
  const a = makeAdapter(); const s = createProgressionStore(a);
  const damaged = { schemaVersion: 1, userId: "42", trackingStartKey: "garbage", preclaimed: [], ledger: [], highWater: { weekly: {}, daily: 0 } };
  a._store[PROGRESSION_KEY] = damaged;
  const r = await run(s, { dayMap: days(D0) });
  assert.equal(r.status, "corrupt");
  assert.deepEqual(a._store[PROGRESSION_KEY], damaged);
  a._store[PROGRESSION_KEY] = "not even an object";
  assert.equal((await run(s)).status, "corrupt");
  a._store[PROGRESSION_KEY] = { ...damaged, schemaVersion: 2, trackingStartKey: D0 };
  assert.equal((await run(s)).status, "corrupt", "a state from a NEWER schema must not be clobbered by an older build");
});

await test("config defaults: weekly target 3, daily streak OFF; setConfig clamps and tracks the enable date", async () => {
  const s = createProgressionStore(makeAdapter());
  assert.deepEqual(await s.getConfig(), { weeklyTarget: 3, targetHistory: [], dailyEnabled: false, dailyEnabledSinceKey: null, enrichmentEnabled: false, enrichmentEnabledSinceKey: null });
  assert.equal((await s.setConfig({ weeklyTarget: 99 }, { todayKey: D0 })).weeklyTarget, 7);
  assert.equal((await s.setConfig({ weeklyTarget: 0 }, { todayKey: D0 })).weeklyTarget, 1);
  const on = await s.setConfig({ dailyEnabled: true }, { todayKey: "2026-02-01" });
  assert.deepEqual([on.dailyEnabled, on.dailyEnabledSinceKey], [true, "2026-02-01"]);
  const again = await s.setConfig({ dailyEnabled: true }, { todayKey: "2026-03-01" });
  assert.equal(again.dailyEnabledSinceKey, "2026-02-01", "re-saving 'on' must not move the date");
  const off = await s.setConfig({ dailyEnabled: false }, { todayKey: "2026-03-02" });
  assert.deepEqual([off.dailyEnabled, off.dailyEnabledSinceKey], [false, null]);
  assert.equal((await s.setConfig({ dailyEnabled: "yes" }, { todayKey: D0 })).dailyEnabled, false, "only strict true enables");
});

await test("daily XP only flows while the daily streak is enabled and only for days since enabling", async () => {
  const s = createProgressionStore(makeAdapter());
  await run(s, { dayMap: {}, todayKey: D0 });
  const week = Array.from({ length: 8 }, (_, i) => addDays(D0, i));
  let r = await run(s, { dayMap: days(...week), todayKey: week[7] });
  assert.ok(!r.newAwards.some((x) => x.ruleId === "daily-streak-7"), "off by default");
  await s.setConfig({ dailyEnabled: true }, { todayKey: week[7] });
  r = await run(s, { dayMap: days(...week), todayKey: week[7] });
  assert.ok(!r.newAwards.some((x) => x.ruleId === "daily-streak-7"), "no fabricated continuity for days before enabling");
  const more = Array.from({ length: 7 }, (_, i) => addDays(week[7], 1 + i));
  r = await run(s, { dayMap: days(...week, ...more), todayKey: more[6] });
  assert.equal(r.newAwards.filter((x) => x.ruleId === "daily-streak-7").length, 1);
});

await test("repos already tracked at onboarding don't pay 'first tracked repo'; the first one after does", async () => {
  const s1 = createProgressionStore(makeAdapter());
  await run(s1, { trackedRepoCount: 4 });
  assert.deepEqual((await run(s1, { trackedRepoCount: 5 })).newAwards, []);
  const s2 = createProgressionStore(makeAdapter());
  await run(s2, { trackedRepoCount: 0 });
  const r = await run(s2, { trackedRepoCount: 1 });
  assert.deepEqual(r.newAwards.map((x) => x.ruleId), ["first-tracked-repo"]);
  assert.deepEqual((await run(s2, { trackedRepoCount: 1 })).newAwards, []);
  await run(s2, { trackedRepoCount: 0 }); await run(s2, { trackedRepoCount: 1 });
  assert.equal((await s2.getState()).ledger.filter((e) => e.ruleId === "first-tracked-repo").length, 1, "remove + re-add is not a farm");
});

await test("snapshot: balance, level and streaks come from the ledger/data; works before the first sync", async () => {
  const s = createProgressionStore(makeAdapter());
  const t = addDays(D0, 2);
  const pre = await s.snapshot({ dayMap: days(D0), todayKey: D0 });
  assert.equal(pre.initialized, false);
  assert.equal(pre.xp.balance, 0);
  assert.equal(pre.week.activeDays, 1, "streak display needs no initialisation");
  await run(s, { dayMap: {}, todayKey: D0 });
  await run(s, { dayMap: days(D0, addDays(D0, 1), t), todayKey: t });
  const snap = await s.snapshot({ dayMap: days(D0, addDays(D0, 1), t), todayKey: t });
  assert.equal(snap.xp.balance, 31, "first-active-day 5 + 3 active days x 2 + weekly-target 20");
  assert.equal(snap.xp.level, 1);
  assert.equal(snap.weekly.current, 1);
  assert.equal(snap.daily.enabled, false);
  assert.equal(snap.recent.length, 5);
  assert.ok(snap.recent.every((e) => e.reason.length > 10));
});

await test("personal bests survive: a streak that later leaves the data window or breaks is remembered", async () => {
  const s = createProgressionStore(makeAdapter());
  const wk = (mon) => [mon, addDays(mon, 1), addDays(mon, 2)];
  const map = { [addDays(D0, -7)]: { count: 0 }, ...days(...wk(D0), ...wk(addDays(D0, 7)), ...wk(addDays(D0, 14))) };
  const t = addDays(D0, 16);
  await run(s, { dayMap: {}, todayKey: D0 });
  await run(s, { dayMap: map, todayKey: t });
  assert.equal((await s.snapshot({ dayMap: map, todayKey: t })).weekly.longest, 3);
  // Much later the 3-week run is out of the (empty) window; best is still 3.
  const later = addDays(D0, 400);
  await run(s, { dayMap: { [addDays(later, -3)]: { count: 1 } }, todayKey: later });
  const snap = await s.snapshot({ dayMap: { [addDays(later, -3)]: { count: 1 } }, todayKey: later });
  assert.equal(snap.weekly.longest, 3);
  assert.equal(snap.weekly.current, 0);
});

await test("past weeks keep the target they had: raising it neither breaks nor re-judges an existing streak", async () => {
  const s = createProgressionStore(makeAdapter());
  const mons = [0, 7, 14, 21].map((n) => addDays(D0, n));
  const map = { [addDays(D0, -7)]: { count: 0 }, ...days(...mons) }; // 1 day per week for 4 weeks
  const t = addDays(D0, 24);
  await s.setConfig({ weeklyTarget: 1 }, { todayKey: D0 });
  await run(s, { dayMap: {}, todayKey: D0 });
  await run(s, { dayMap: map, todayKey: t });
  assert.equal((await s.snapshot({ dayMap: map, todayKey: t })).weekly.longest, 4);
  await s.setConfig({ weeklyTarget: 3 }, { todayKey: t });
  const now = await s.snapshot({ dayMap: map, todayKey: t });
  assert.deepEqual([now.week.target, now.weekly.longest], [1, 4], "still target 1 this week");
  assert.deepEqual(now.pendingTarget, { fromKey: addDays(D0, 28), target: 3 });
  const later = await s.snapshot({ dayMap: map, todayKey: addDays(D0, 30) });
  assert.deepEqual([later.week.target, later.weekly.current], [3, 4], "weeks 1-4 are still judged at target 1");
});

await test("export/import round trip restores the exact ledger + config", async () => {
  const a = makeAdapter(); const s = createProgressionStore(a);
  await s.setConfig({ weeklyTarget: 4, dailyEnabled: true }, { todayKey: D0 });
  await run(s, { dayMap: {}, todayKey: D0 });
  await run(s, { dayMap: days(D0, addDays(D0, 1), addDays(D0, 2), addDays(D0, 3)), todayKey: addDays(D0, 3), trackedRepoCount: 0 });
  const backup = JSON.parse(JSON.stringify(await s.exportData()));
  const b = makeAdapter(); const s2 = createProgressionStore(b);
  await s2.importData(backup);
  assert.deepEqual(await s2.getState(), await s.getState());
  assert.deepEqual(await s2.getConfig(), await s.getConfig());
});

await test("a restored backup is NOT announced as new XP: what it holds counts as already seen", async () => {
  // Without this, restoring on a fresh install (or over an older state) would replay the whole
  // ledger as one giant "+N XP" toast, because the announced-marker belongs to the old state.
  const a = makeAdapter(); const s = createProgressionStore(a);
  await run(s, { dayMap: days(D0) });
  await run(s, { dayMap: days(D0, addDays(D0, 1), addDays(D0, 2)), todayKey: addDays(D0, 2) });
  const backup = JSON.parse(JSON.stringify(await s.exportData()));
  const held = backup.state.ledger.length;
  assert.ok(held >= 4, "the backup has several awards");

  const b = makeAdapter(); const s2 = createProgressionStore(b); // another install, nothing announced yet
  await s2.importData(backup);
  assert.deepEqual(await s2.takeUnseenAwards({ userId: 42 }), [], "nothing from the backup is announced");

  // ...but XP earned AFTER the restore still is, once.
  await run(s2, { dayMap: days(D0, addDays(D0, 1), addDays(D0, 2), addDays(D0, 3)), todayKey: addDays(D0, 3) });
  const fresh = await s2.takeUnseenAwards({ userId: 42 });
  assert.ok(fresh.length >= 1 && fresh.length < held, `only the new awards are announced (${fresh.length})`);
  assert.ok(fresh.every((e) => e.occurredOn === addDays(D0, 3)));
  assert.deepEqual(await s2.takeUnseenAwards({ userId: 42 }), [], "and only once");

  // Restoring a LONGER ledger over a shorter one on the same install must not announce the difference either.
  const c = makeAdapter(); const s3 = createProgressionStore(c);
  await run(s3, { dayMap: days(D0) });
  await s3.takeUnseenAwards({ userId: 42 });
  await s3.importData(backup);
  assert.deepEqual(await s3.takeUnseenAwards({ userId: 42 }), []);
});

await test("importing a backup with no XP in it leaves the announced-marker alone", async () => {
  const a = makeAdapter(); const s = createProgressionStore(a);
  await run(s, { dayMap: days(D0) });
  await s.takeUnseenAwards({ userId: 42 });
  const seenBefore = JSON.stringify(a._store.gsProgressionSeen);
  await s.importData({ format: "gitstreak-progression", schemaVersion: 1, exportedAt: "2026-01-06T00:00:00Z", state: null, config: {} });
  assert.equal(await s.getState(), null);
  assert.equal(JSON.stringify(a._store.gsProgressionSeen), seenBefore);
});

await test("import rejects malformed backups and leaves current data untouched", async () => {
  const a = makeAdapter(); const s = createProgressionStore(a);
  await run(s, { dayMap: days(D0) });
  const before = JSON.stringify(a._store);
  const good = await s.exportData();
  const dupe = structuredClone(good); dupe.state.ledger.push({ ...dupe.state.ledger[0] });
  const badAmount = structuredClone(good); badAmount.state.ledger[0].amount = "lots";
  const wrongFormat = { ...structuredClone(good), format: "something-else" };
  const newerSchema = { ...structuredClone(good), schemaVersion: 99 };
  for (const bad of [dupe, badAmount, wrongFormat, newerSchema, null, "x", {}]) await assert.rejects(() => s.importData(bad));
  assert.equal(JSON.stringify(a._store), before);
});

await test("reset clears XP/ledger but keeps the user's preferences; sync can then start fresh", async () => {
  const a = makeAdapter(); const s = createProgressionStore(a);
  await s.setConfig({ weeklyTarget: 5 }, { todayKey: D0 });
  await run(s, { dayMap: days(D0) });
  await s.reset();
  assert.equal(await s.getState(), null);
  assert.equal((await s.getConfig()).weeklyTarget, 5);
  const r = await s.sync({ userId: 7, dayMap: days(D0), todayKey: D0 });
  assert.equal(r.status, "ok");
  assert.equal((await s.getState()).userId, "7");
});

await test("the ledger stores rule ids, amounts and dates only — no repo names, URLs or raw activity", async () => {
  const a = makeAdapter(); const s = createProgressionStore(a);
  await run(s, { dayMap: days(D0), trackedRepoCount: 0 });
  await run(s, { dayMap: days(D0), trackedRepoCount: 2 });
  const stored = JSON.stringify(a._store[PROGRESSION_KEY]);
  assert.ok(!/https?:|github\.com|dayMap/i.test(stored));
  for (const e of a._store[PROGRESSION_KEY].ledger) {
    assert.deepEqual(Object.keys(e).sort(), ["amount", "awardedAt", "category", "detail", "key", "occurredOn", "ruleId", "ruleVersion"]);
  }
  assert.deepEqual(Object.keys(a._store).sort(), [PROGRESSION_KEY].sort());
});

await test("validateState enforces the ledger ceiling", () => {
  const base = { schemaVersion: 1, userId: "1", trackingStartKey: D0, preclaimed: [], highWater: { weekly: {}, daily: 0 } };
  const entry = (i) => ({ key: `k${i}`, ruleId: "r", amount: 1, occurredOn: D0 });
  assert.equal(validateState({ ...base, ledger: Array.from({ length: MAX_LEDGER }, (_, i) => entry(i)) }), null);
  assert.match(validateState({ ...base, ledger: Array.from({ length: MAX_LEDGER + 1 }, (_, i) => entry(i)) }), /too large/);
});

// ---- weekly target changes (decision D-18) ----
const W = (n, offsets) => offsets.map((o) => addDays(D0, n * 7 + o)); // days in week n after D0

await test("lowering the target mid-way pays NOTHING for current or past weeks; it starts next Monday", async () => {
  const s = createProgressionStore(makeAdapter());
  const map = days(...W(0, [0]), ...W(1, [0]), ...W(2, [0]), ...W(3, [0]));
  const t = addDays(D0, 22);
  await run(s, { dayMap: {}, todayKey: D0 });
  await run(s, { dayMap: map, todayKey: t });
  await s.setConfig({ weeklyTarget: 1 }, { todayKey: t });
  assert.deepEqual((await run(s, { dayMap: map, todayKey: t })).newAwards, []);
  const after = await run(s, { dayMap: map, todayKey: addDays(D0, 27) });
  assert.ok(after.newAwards.every((a) => a.ruleId === "active-day"));
  const next = await run(s, { dayMap: { ...map, ...days(...W(4, [0])) }, todayKey: W(4, [0])[0] });
  const weekly = next.newAwards.filter((a) => a.ruleId === "weekly-target");
  assert.deepEqual(weekly.map((a) => [a.amount, a.detail.target]), [[7, 1]]);
  assert.equal((await s.getState()).ledger.filter((e) => e.ruleId === "weekly-target").length, 1);
});

await test("changing back before Monday cancels the pending change", async () => {
  const s = createProgressionStore(makeAdapter());
  await run(s, { dayMap: {}, todayKey: D0 });
  const t = addDays(D0, 9);
  await s.setConfig({ weeklyTarget: 1 }, { todayKey: t });
  const back = await s.setConfig({ weeklyTarget: 3 }, { todayKey: addDays(t, 1) });
  assert.deepEqual([back.weeklyTarget, back.targetHistory], [3, []]);
});

await test("a clock that moved backwards can't leave a later pending change behind", async () => {
  const s = createProgressionStore(makeAdapter());
  await run(s, { dayMap: {}, todayKey: D0 });
  await s.setConfig({ weeklyTarget: 1 }, { todayKey: addDays(D0, 16) }); // pending from week 3
  const c = await s.setConfig({ weeklyTarget: 5 }, { todayKey: addDays(D0, 9) }); // clock now says week 1
  assert.deepEqual(c.targetHistory.map((e) => [e.fromKey, e.target]), [["1970-01-05", 3], [addDays(D0, 14), 5]]);
});

await test("several changes keep every earlier week's target; a second change in a week replaces the pending one", async () => {
  const s = createProgressionStore(makeAdapter());
  await run(s, { dayMap: {}, todayKey: D0 });
  await s.setConfig({ weeklyTarget: 5 }, { todayKey: addDays(D0, 2) });
  await s.setConfig({ weeklyTarget: 2 }, { todayKey: addDays(D0, 3) });
  const c = await s.setConfig({ weeklyTarget: 4 }, { todayKey: addDays(D0, 16) });
  assert.deepEqual(c.targetHistory.map((e) => [e.fromKey, e.target]), [["1970-01-05", 3], [addDays(D0, 7), 2], [addDays(D0, 21), 4]]);
});

await test("before tracking starts, and on its first day, a target change applies at once (onboarding)", async () => {
  const s = createProgressionStore(makeAdapter());
  assert.deepEqual((await s.setConfig({ weeklyTarget: 2 }, { todayKey: D0 })).targetHistory, []);
  await run(s, { dayMap: {}, todayKey: D0 });
  const c = await s.setConfig({ weeklyTarget: 1 }, { todayKey: D0 });
  assert.deepEqual([c.weeklyTarget, c.targetHistory], [1, []]);
});

await test("a damaged state still defers a target change", async () => {
  const a = makeAdapter(); const s = createProgressionStore(a);
  a._store[PROGRESSION_KEY] = { schemaVersion: 1 };
  assert.equal((await s.setConfig({ weeklyTarget: 1 }, { todayKey: D0 })).targetHistory.length, 2);
});

await test("DETERMINISM across target changes: syncing daily == one sync at the end", async () => {
  const full = randomDayMap(mulberry32(7), addDays(D0, 69), 70, 0.5, { addDays });
  const trim = (today) => Object.fromEntries(Object.entries(full).filter(([k]) => k <= today));
  const changes = new Map([[addDays(D0, 10), 1], [addDays(D0, 31), 5], [addDays(D0, 52), 2]]);
  async function play(daily) {
    const s = createProgressionStore(makeAdapter());
    await run(s, { dayMap: trim(D0), todayKey: D0 });
    for (let i = 1; i < 70; i++) {
      const t = addDays(D0, i);
      if (changes.has(t)) await s.setConfig({ weeklyTarget: changes.get(t) }, { todayKey: t });
      if (daily || i === 69) await run(s, { dayMap: trim(t), todayKey: t });
    }
    return strip((await s.getState()).ledger).sort((a, b) => (a.key < b.key ? -1 : 1));
  }
  assert.deepEqual(await play(false), await play(true));
});

await test("normalizeConfig drops junk history entries and keeps weeklyTarget consistent with it", async () => {
  const c = normalizeConfig({ weeklyTarget: 6, targetHistory: [
    { fromKey: addDays(D0, 7), target: 2 }, { fromKey: "1970-01-05", target: 3 },
    { fromKey: addDays(D0, 1), target: 1 }, { fromKey: D0, target: 9 }, null, "x",
  ] });
  assert.equal(c.weeklyTarget, 2);
  assert.deepEqual(c.targetHistory.map((e) => e.target), [3, 2]);
});

// ---- upgrading a state written by rules v1 ----
const v1State = () => ({
  schemaVersion: 1, rulesVersion: 1, userId: "42", trackingStartKey: D0, createdAt: "x", preclaimed: [],
  ledger: [{ key: "first-active-day", ruleId: "first-active-day", ruleVersion: 1, category: "consistency", amount: 5, occurredOn: D0, awardedAt: "x", detail: {} }],
  highWater: { weekly: { 3: 8 }, daily: 18 },
});

await test("v1 -> current: old entries untouched, active-day pays only from the upgrade day, weekly still pays", async () => {
  const a = makeAdapter(); const s = createProgressionStore(a);
  a._store[PROGRESSION_KEY] = v1State();
  const map = days(...W(0, [0, 1, 2]), ...W(1, [0, 1]));
  const upgrade = addDays(D0, 8);
  const r = await run(s, { dayMap: map, todayKey: upgrade });
  assert.equal(r.status, "ok");
  assert.deepEqual(r.newAwards.map((x) => x.key), ["weekly-target:2026-W02", `active-day:${upgrade}`]);
  const st = await s.getState();
  assert.deepEqual(st.ledger[0], v1State().ledger[0]);
  assert.deepEqual([st.rulesVersion, st.ruleStart], [4, { "active-day": upgrade, "tracked-update": upgrade, "challenge-complete": upgrade }]);
  assert.deepEqual(st.highWater, { weekly: { 3: 8 }, daily: 18 });
  assert.deepEqual((await run(s, { dayMap: map, todayKey: addDays(upgrade, 1) })).newAwards, []);
  assert.equal((await s.getState()).ruleStart["active-day"], upgrade, "the start date never moves");
});

await test("v2 -> current: only the new rules get a start day; active-day's earlier start is kept; old entries untouched", async () => {
  const a = makeAdapter(); const s = createProgressionStore(a);
  const v2 = { ...v1State(), rulesVersion: 2, ruleStart: { "active-day": D0 } };
  a._store[PROGRESSION_KEY] = v2;
  const upgrade = addDays(D0, 5);
  await run(s, { dayMap: days(...W(0, [0, 1])), todayKey: upgrade });
  const st = await s.getState();
  assert.deepEqual([st.rulesVersion, st.ruleStart], [4, { "active-day": D0, "tracked-update": upgrade, "challenge-complete": upgrade }]);
  assert.deepEqual(st.ledger[0], v2.ledger[0]);
});

await test("enrichment flag: off by default, only strict true enables, the enable day is kept on re-save and cleared on off", async () => {
  const s = createProgressionStore(makeAdapter());
  const on = await s.setConfig({ enrichmentEnabled: true }, { todayKey: "2026-02-01" });
  assert.deepEqual([on.enrichmentEnabled, on.enrichmentEnabledSinceKey], [true, "2026-02-01"]);
  assert.equal((await s.setConfig({ enrichmentEnabled: true }, { todayKey: "2026-03-01" })).enrichmentEnabledSinceKey, "2026-02-01");
  assert.equal((await s.setConfig({ weeklyTarget: 5 }, { todayKey: "2026-03-01" })).enrichmentEnabledSinceKey, "2026-02-01", "unrelated saves don't touch it");
  const off = await s.setConfig({ enrichmentEnabled: false }, { todayKey: "2026-03-02" });
  assert.deepEqual([off.enrichmentEnabled, off.enrichmentEnabledSinceKey], [false, null]);
  assert.equal((await s.setConfig({ enrichmentEnabled: "yes" }, { todayKey: D0 })).enrichmentEnabled, false);
  assert.deepEqual([normalizeConfig({ enrichmentEnabled: true }).enrichmentEnabledSinceKey, normalizeConfig({ enrichmentEnabled: true, enrichmentEnabledSinceKey: "junk" }).enrichmentEnabledSinceKey, normalizeConfig({ enrichmentEnabledSinceKey: "2026-01-01" }).enrichmentEnabledSinceKey], [null, null, null]);
});

await test("importing a v1 backup can't backfill the new rule; a bad ruleStart is rejected", async () => {
  const s = createProgressionStore(makeAdapter());
  await s.importData({ format: "gitstreak-progression", schemaVersion: 1, state: v1State(), config: {} });
  const today = addDays(D0, 20);
  const r = await run(s, { dayMap: days(...W(0, [1, 3]), today), todayKey: today });
  assert.deepEqual(r.newAwards.map((x) => x.key), [`active-day:${today}`]);
  assert.equal(validateState({ ...v1State(), ruleStart: { "active-day": "soon" } }), "invalid ruleStart");
});

// ---- concurrency ----
await test("20 overlapping syncs through one adapter: no duplicate keys, same result as a single sync", async () => {
  const map = days(D0, addDays(D0, 1), addDays(D0, 2));
  const t = addDays(D0, 2);
  const solo = createProgressionStore(makeAdapter());
  await run(solo, { dayMap: {}, todayKey: D0 }); await run(solo, { dayMap: map, todayKey: t });
  const s = createProgressionStore(makeAdapter({ jitterMs: 4 }));
  await run(s, { dayMap: {}, todayKey: D0 });
  await Promise.all(Array.from({ length: 20 }, () => run(s, { dayMap: map, todayKey: t })));
  const ledger = (await s.getState()).ledger;
  assert.equal(new Set(ledger.map((e) => e.key)).size, ledger.length);
  assert.deepEqual(strip(ledger), strip((await solo.getState()).ledger));
});

await test("CROSS-PROCESS race (two separate queues on the same storage, e.g. popup + worker) converges with no double pay", async () => {
  const shared = {};
  const map = days(D0, addDays(D0, 1), addDays(D0, 2), addDays(D0, 7), addDays(D0, 8), addDays(D0, 9));
  const t = addDays(D0, 9);
  await run(createProgressionStore(makeAdapter({ shared })), { dayMap: {}, todayKey: D0 });
  for (let round = 0; round < 15; round++) {
    const popup = createProgressionStore(makeAdapter({ shared, jitterMs: 6 }));   // different adapter => different queue
    const worker = createProgressionStore(makeAdapter({ shared, jitterMs: 6 }));
    await Promise.all([run(popup, { dayMap: map, todayKey: t }), run(worker, { dayMap: map, todayKey: t }), run(popup, { dayMap: map, todayKey: t })]);
  }
  // One final sync from any process repairs anything a race dropped.
  await run(createProgressionStore(makeAdapter({ shared })), { dayMap: map, todayKey: t });
  const ledger = shared[PROGRESSION_KEY].ledger;
  assert.equal(new Set(ledger.map((e) => e.key)).size, ledger.length, "no duplicate keys");
  const keys = ledger.map((e) => e.key).sort();
  const activeDays = Object.keys(map).map((k) => `active-day:${k}`);
  assert.deepEqual(keys, [...activeDays, "first-active-day", "weekly-target:2026-W02", "weekly-target:2026-W03"].sort());
});

await test("a config change racing a sync can't be lost (separate keys)", async () => {
  const shared = {};
  const a = createProgressionStore(makeAdapter({ shared, jitterMs: 5 }));
  const b = createProgressionStore(makeAdapter({ shared, jitterMs: 5 }));
  await Promise.all([run(a, { dayMap: days(D0) }), b.setConfig({ weeklyTarget: 6 }, { todayKey: D0 }), run(a, { dayMap: days(D0) })]);
  assert.equal(shared[CONFIG_KEY].weeklyTarget, 6);
});

const snapOf = (s, over) => s.snapshot({ dayMap: days(D0), todayKey: D0, userId: 42, ...over });

await test("ONBOARDING: a genuinely new tracker needs onboarding; later syncs don't change that, and sync never writes the config key", async () => {
  const a = makeAdapter(); const s = createProgressionStore(a);
  assert.equal((await snapOf(s)).needsOnboarding, false, "no state yet");
  await run(s, { dayMap: days(D0) });
  assert.equal((await snapOf(s)).needsOnboarding, true);
  await run(s, { dayMap: days(D0, addDays(D0, 1)), todayKey: addDays(D0, 1) });
  assert.equal((await snapOf(s)).needsOnboarding, true);
  assert.equal(a._store[CONFIG_KEY], undefined, "a sync must not touch preferences (lost-update safety)");
});

await test("ONBOARDING: a state written before onboarding existed (no firstRun) never asks", async () => {
  const a = makeAdapter(); const s = createProgressionStore(a);
  await run(s, { dayMap: days(D0) });
  delete a._store[PROGRESSION_KEY].firstRun; // as an older build left it
  assert.equal((await snapOf(s)).needsOnboarding, false);
  assert.equal(validateState(a._store[PROGRESSION_KEY]), null);
});

await test("ONBOARDING: finishing it clears the need, and it survives a Reset (no second welcome)", async () => {
  const a = makeAdapter(); const s = createProgressionStore(a);
  await run(s, { dayMap: days(D0) });
  await s.setConfig({ weeklyTarget: 2, onboarded: true }, { todayKey: D0 });
  assert.equal((await snapOf(s)).needsOnboarding, false);
  await s.reset();
  await run(s, { dayMap: days(D0) });
  assert.equal((await snapOf(s)).needsOnboarding, false);
});

await test("ONBOARDING: another account's state never says it needs onboarding", async () => {
  const a = makeAdapter(); const s = createProgressionStore(a);
  await run(s, { dayMap: days(D0) });
  assert.equal((await snapOf(s, { userId: 999 })).needsOnboarding, false);
});

await test("ONBOARDING (race): picking a goal while another context's FIRST sync runs is never lost", async () => {
  for (let i = 0; i < 25; i++) {
    const shared = {};
    const a = createProgressionStore(makeAdapter({ shared, jitterMs: 4 }));
    const b = createProgressionStore(makeAdapter({ shared, jitterMs: 4 }));
    await Promise.all([run(a, { dayMap: days(D0) }), b.setConfig({ weeklyTarget: 6, onboarded: true }, { todayKey: D0 })]);
    assert.equal(shared[CONFIG_KEY].weeklyTarget, 6);
    assert.equal(shared[CONFIG_KEY].onboarded, true);
  }
});

await test("normalizeConfig: `onboarded` is tri-state; anything that isn't a boolean means 'absent'", () => {
  assert.equal("onboarded" in normalizeConfig({}), false);
  assert.equal(normalizeConfig({ onboarded: false }).onboarded, false);
  assert.equal(normalizeConfig({ onboarded: true }).onboarded, true);
  assert.equal("onboarded" in normalizeConfig({ onboarded: "yes" }), false);
});

await test("the first goal chosen on the first tracking day applies at once; a later change waits for Monday", async () => {
  const a = makeAdapter(); const s = createProgressionStore(a);
  await run(s, { dayMap: days(D0) });
  await s.setConfig({ weeklyTarget: 2, onboarded: true }, { todayKey: D0 });
  const snap = await s.snapshot({ dayMap: days(D0), todayKey: D0, userId: 42 });
  assert.equal(snap.week.target, 2);
  assert.equal(snap.pendingTarget, null);
  await s.setConfig({ weeklyTarget: 5 }, { todayKey: addDays(D0, 2) });
  const later = await s.snapshot({ dayMap: days(D0), todayKey: addDays(D0, 2), userId: 42 });
  assert.equal(later.week.target, 2);
  assert.equal(later.pendingTarget.target, 5);
});

await test("snapshot({recent: 0}) returns no entries (not the whole ledger)", async () => {
  const a = makeAdapter(); const s = createProgressionStore(a);
  await run(s, { dayMap: days(D0) });
  const snap = await s.snapshot({ dayMap: days(D0), todayKey: D0, userId: 42, recent: 0 });
  assert.deepEqual(snap.recent, []);
});

console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
