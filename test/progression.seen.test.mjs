// test/progression.seen.test.mjs — the "already announced" marker (gsProgressionSeen)
// and the award summary the toast renders. The property that matters: every award is
// announced exactly once, and nothing already earned is announced as if it were new.
import assert from "node:assert/strict";
import { createProgressionStore, PROGRESSION_KEY, SEEN_KEY } from "../lib/progression/store.js";
import { summarizeAwards } from "../lib/progression/xp.js";
import { makeAdapter } from "./helpers/memoryAdapter.mjs";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok  - ${name}`); }
  catch (e) { failed++; console.error(`FAIL  - ${name}\n        ${e.stack || e.message}`); }
}

const D0 = "2026-01-05"; // a Monday
const D1 = "2026-01-06";
const days = (...keys) => Object.fromEntries(keys.map((k) => [k, { count: 2 }]));
const at = (key, h = 12) => new Date(`${key}T${String(h).padStart(2, "0")}:00:00Z`);
const sync = (s, over) => s.sync({ userId: 42, dayMap: {}, todayKey: D0, trackedRepoCount: 0, now: at(D0), ...over });
const NONE = { amount: 0, count: 0, label: "" };

await test("a brand-new state's first awards are announced once, as one total", async () => {
  const s = createProgressionStore(makeAdapter());
  await sync(s, { dayMap: days(D0) });
  assert.deepEqual(await s.takeUnseen(), { amount: 7, count: 2, label: "2 new awards" });
  assert.deepEqual(await s.takeUnseen(), NONE, "second call announces nothing");
});

await test("a later sync's award is announced once, with its own label", async () => {
  const s = createProgressionStore(makeAdapter());
  await sync(s, { dayMap: days(D0) });
  await s.takeUnseen();
  await sync(s, { dayMap: days(D0, D1), todayKey: D1, now: at(D1) });
  assert.deepEqual(await s.takeUnseen(), { amount: 2, count: 1, label: "Active day" });
  assert.deepEqual(await s.takeUnseen(), NONE);
});

await test("awards paid while nobody was looking (e.g. a background refresh) are announced on the next look", async () => {
  const s = createProgressionStore(makeAdapter());
  await sync(s, { dayMap: days(D0) });
  await s.takeUnseen();
  await sync(s, { dayMap: days(D0, D1), todayKey: D1, now: at(D1) });
  await sync(s, { dayMap: days(D0, D1, "2026-01-07"), todayKey: "2026-01-07", now: at("2026-01-07") });
  const r = await s.takeUnseen();
  // Jan 6 + Jan 7 active days (2 + 2) and the weekly target reached on Jan 7 (20).
  assert.deepEqual(r, { amount: 24, count: 3, label: "3 new awards" });
});

await test("an existing state with no marker (it predates the toast) is seeded silently, never announced", async () => {
  const a = makeAdapter(); const s = createProgressionStore(a);
  await sync(s, { dayMap: days(D0) });
  delete a._store[SEEN_KEY];
  assert.deepEqual(await s.takeUnseen(), NONE);
  assert.equal(typeof a._store[SEEN_KEY], "string", "marker is now seeded");
  assert.deepEqual(await s.takeUnseen(), NONE);
  await sync(s, { dayMap: days(D0, D1), todayKey: D1, now: at(D1) });
  assert.equal((await s.takeUnseen()).count, 1, "but new awards after seeding are announced");
});

await test("no state, or a damaged one, announces nothing and writes nothing", async () => {
  const a = makeAdapter(); const s = createProgressionStore(a);
  assert.deepEqual(await s.takeUnseen(), NONE);
  a._store[PROGRESSION_KEY] = { schemaVersion: 99 };
  assert.deepEqual(await s.takeUnseen(), NONE);
  assert.equal(SEEN_KEY in a._store, false);
});

await test("reset clears the marker, so the next fresh start announces its first awards", async () => {
  const a = makeAdapter(); const s = createProgressionStore(a);
  await sync(s, { dayMap: days(D0) });
  await s.takeUnseen();
  await s.reset();
  assert.equal(a._store[SEEN_KEY], null);
  await sync(s, { dayMap: days(D0) });
  assert.equal((await s.takeUnseen()).count, 2);
});

await test("importing a backup does not announce the restored awards", async () => {
  const a = makeAdapter(); const s = createProgressionStore(a);
  await sync(s, { dayMap: days(D0) });
  const backup = await s.exportData(at(D0));
  const b = makeAdapter(); const t = createProgressionStore(b);
  await t.importData(backup);
  assert.deepEqual(await t.takeUnseen(), NONE);
});

await test("concurrent takeUnseen calls announce each award exactly once between them", async () => {
  const s = createProgressionStore(makeAdapter({ jitterMs: 4 }));
  await sync(s, { dayMap: days(D0) });
  const results = await Promise.all([s.takeUnseen(), s.takeUnseen(), s.takeUnseen(), s.takeUnseen()]);
  assert.equal(results.reduce((n, r) => n + r.count, 0), 2);
  assert.equal(results.reduce((n, r) => n + r.amount, 0), 7);
});

await test("snapshot names the account that owns the state (so a view can refuse another account's XP)", async () => {
  const s = createProgressionStore(makeAdapter());
  assert.equal((await s.snapshot({ dayMap: {}, todayKey: D0 })).ownerId, null);
  await sync(s, { dayMap: days(D0) });
  assert.equal((await s.snapshot({ dayMap: days(D0), todayKey: D0 })).ownerId, "42");
});

await test("summarizeAwards: a single award uses its short label, several are counted, junk is ignored", () => {
  assert.deepEqual(summarizeAwards([{ ruleId: "weekly-target", amount: 20 }]), { amount: 20, count: 1, label: "Weekly target met" });
  assert.deepEqual(summarizeAwards([{ ruleId: "active-day", amount: 2 }, { ruleId: "active-day", amount: 2 }]), { amount: 4, count: 2, label: "2 new awards" });
  assert.deepEqual(summarizeAwards([{ ruleId: "mystery", amount: 3 }]).label, "New award");
  assert.deepEqual(summarizeAwards(null), { amount: 0, count: 0, label: "" });
  assert.deepEqual(summarizeAwards([{ ruleId: "active-day", amount: NaN }, null]), { amount: 0, count: 0, label: "" });
});

console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
