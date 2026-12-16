// test/repoMemory.test.mjs — lib/repoMemory.js: the per-repo observation record.
// Run with: node test/repoMemory.test.mjs
import assert from "node:assert/strict";
import { MAX_RECORDS, MEMORY_SCHEMA, memoryFor, quietInfo, updateMemory, validateMemory } from "../lib/repoMemory.js";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok  - ${name}`); }
  catch (e) { failed++; console.error(`FAIL  - ${name}\n        ${e.stack || e.message}`); }
}
const R = "R_kgDOVi5AOA";
const base = { connectionId: "c1", viewerId: "U_1", nowIso: "2026-12-16T00:00:00Z" };
const win = (fromKey, toKey) => ({ fromKey, toKey });
const step = (prev, w, last, ids = [R]) => updateMemory(prev, { ...base, window: w, lastCommitDayByRepo: last, trackedRepoIds: ids });

await test("first sight starts a record covering exactly the window", () => {
  const m = step(null, win("2026-12-03", "2026-12-16"), { [R]: "2026-12-10" });
  assert.deepEqual(m.records[R], { observedFromKey: "2026-12-03", observedThroughKey: "2026-12-16", lastActiveKey: "2026-12-10" });
  assert.equal(validateMemory(m), null);
});

await test("overlapping windows extend the same record and never lose the last active day", () => {
  let m = step(null, win("2026-12-03", "2026-12-16"), { [R]: "2026-12-10" });
  m = step(m, win("2026-12-04", "2026-12-17"), {}); // nothing new, window slid by one day
  assert.deepEqual(m.records[R], { observedFromKey: "2026-12-03", observedThroughKey: "2026-12-17", lastActiveKey: "2026-12-10" });
  m = step(m, win("2026-12-05", "2026-12-18"), { [R]: "2026-12-18" });
  assert.equal(m.records[R].lastActiveKey, "2026-12-18");
});

await test("a gap in observation restarts the record: quiet days are never guessed across days we did not see", () => {
  let m = step(null, win("2026-12-03", "2026-12-16"), { [R]: "2026-12-10" });
  m = step(m, win("2027-01-20", "2027-02-02"), {}); // the extension was off for five weeks
  assert.deepEqual(m.records[R], { observedFromKey: "2027-01-20", observedThroughKey: "2027-02-02", lastActiveKey: null });
});

await test("exactly adjacent windows (no day missing) still count as continuous", () => {
  let m = step(null, win("2026-12-03", "2026-12-16"), { [R]: "2026-12-10" });
  m = step(m, win("2026-12-17", "2026-12-30"), {});
  assert.equal(m.records[R].observedFromKey, "2026-12-03");
  assert.equal(m.records[R].lastActiveKey, "2026-12-10");
});

await test("only tracked repositories get a record; untracked ones are dropped; ids are validated and capped", () => {
  const prev = step(null, win("2026-12-03", "2026-12-16"), { [R]: "2026-12-10", OTHER_REPO_1: "2026-12-11" }, [R, "OTHER_REPO_1"]);
  const next = step(prev, win("2026-12-04", "2026-12-17"), {}, [R]);
  assert.deepEqual(Object.keys(next.records), [R]);
  const bad = step(null, win("2026-12-03", "2026-12-16"), {}, ["has space", "x", R]);
  assert.deepEqual(Object.keys(bad.records), [R]);
  const many = step(null, win("2026-12-03", "2026-12-16"), {}, Array.from({ length: MAX_RECORDS + 50 }, (_, i) => `R_id${String(i).padStart(4, "0")}`));
  assert.equal(Object.keys(many.records).length, MAX_RECORDS);
});

await test("no repository name can be stored: the record holds ids and dates only", () => {
  const m = step(null, win("2026-12-03", "2026-12-16"), { [R]: "2026-12-10" });
  assert.deepEqual(Object.keys(m).sort(), ["connectionId", "records", "schemaVersion", "updatedAt", "viewerId"]);
  assert.deepEqual(Object.keys(m.records[R]).sort(), ["lastActiveKey", "observedFromKey", "observedThroughKey"]);
});

await test("validation rejects impossible records (last active outside the observed range, reversed range, bad ids)", () => {
  const ok = step(null, win("2026-12-03", "2026-12-16"), { [R]: "2026-12-10" });
  const mut = (f) => { const c = structuredClone(ok); f(c); return validateMemory(c); };
  assert.notEqual(mut((c) => { c.records[R].lastActiveKey = "2026-12-01"; }), null);
  assert.notEqual(mut((c) => { c.records[R].lastActiveKey = "2026-12-20"; }), null);
  assert.notEqual(mut((c) => { c.records[R].observedFromKey = "2026-12-30"; }), null);
  assert.notEqual(mut((c) => { c.schemaVersion = MEMORY_SCHEMA + 1; }), null);
  assert.notEqual(mut((c) => { c.records["bad id"] = c.records[R]; }), null);
  assert.notEqual(validateMemory(null), null);
});

await test("memoryFor ignores another account's or another connection's record", () => {
  const m = step(null, win("2026-12-03", "2026-12-16"), {});
  assert.equal(memoryFor(m, "U_1", "c1"), m);
  assert.equal(memoryFor(m, "U_2", "c1"), null);
  assert.equal(memoryFor(m, "U_1", "c2"), null);
  assert.equal(memoryFor(null, "U_1", "c1"), null);
});

await test("quietInfo: days since the last commit we saw, or 'none seen in N observed days', never a verdict", () => {
  const m = step(null, win("2026-12-03", "2026-12-16"), { [R]: "2026-12-10" });
  assert.deepEqual(quietInfo(m.records[R], "2026-12-16"), { kind: "since-last-seen", days: 6, lastActiveKey: "2026-12-10" });
  assert.equal(quietInfo(m.records[R], "2026-12-10").days, 0);
  const none = step(null, win("2026-12-03", "2026-12-16"), {});
  assert.deepEqual(quietInfo(none.records[R], "2026-12-16"), { kind: "none-seen", days: 14, lastActiveKey: null });
  assert.equal(quietInfo(null, "2026-12-16"), null);
});

console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
