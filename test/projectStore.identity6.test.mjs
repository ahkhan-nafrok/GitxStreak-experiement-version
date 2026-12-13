// test/projectStore.identity6.test.mjs — Phase 6 repo identity: addedAt, repoId, linkRepoIds.
// Run with: node test/projectStore.identity6.test.mjs
import assert from "node:assert/strict";
import { makeAdapter } from "./helpers/memoryAdapter.mjs";
import { createProjectStore } from "../lib/projectStore.js";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok  - ${name}`); }
  catch (e) { failed++; console.error(`FAIL  - ${name}\n        ${e.stack || e.message}`); }
}

await test("a new project records when it was added and has no repo id yet", async () => {
  const s = createProjectStore(makeAdapter());
  const before = Date.now();
  const p = await s.create("a", "A", "me/a");
  assert.equal(p.repoId, null);
  assert.ok(Date.parse(p.addedAt) >= before - 1000 && Date.parse(p.addedAt) <= Date.now() + 1000);
});

await test("a project saved before Phase 6 loads with addedAt and repoId as null", async () => {
  const a = makeAdapter();
  a._store.projects = { old: { name: "Old", repo: "me/old", lastCheckedAt: null, commitHistory: [], pinned: false, repoMeta: null } };
  const [p] = await createProjectStore(a).list();
  assert.deepEqual([p.addedAt, p.repoId], [null, null]);
});

await test("junk addedAt / repoId in storage reads as absent", async () => {
  const a = makeAdapter();
  a._store.projects = { x: { name: "X", repo: "me/x", addedAt: "not a date", repoId: 42 } };
  const [p] = await createProjectStore(a).list();
  assert.deepEqual([p.addedAt, p.repoId], [null, null]);
});

await test("linkRepoIds links once, is idempotent, ignores unknown projects and bad ids, never overwrites", async () => {
  const a = makeAdapter();
  const s = createProjectStore(a);
  await s.create("a", "A", "me/a");
  await s.create("b", "B", "me/b");
  assert.equal(await s.linkRepoIds([{ id: "a", repoId: "R_1" }, { id: "ghost", repoId: "R_9" }, { id: "b", repoId: "bad id" }, { id: "b", repoId: 7 }]), 1);
  assert.equal((await s.get("a")).repoId, "R_1");
  assert.equal((await s.get("b")).repoId, null);
  assert.equal(await s.linkRepoIds([{ id: "a", repoId: "R_1" }]), 0, "idempotent");
  assert.equal(await s.linkRepoIds([{ id: "a", repoId: "R_2" }]), 0, "an id is never replaced by a different one");
  assert.equal((await s.get("a")).repoId, "R_1");
  assert.equal(await s.linkRepoIds(null), 0);
});

await test("linking preserves every other field and survives concurrent store use", async () => {
  const a = makeAdapter({ jitterMs: 3 });
  const s = createProjectStore(a);
  await s.create("a", "A", "me/a");
  await Promise.all([s.setPinned("a", true), s.linkRepoIds([{ id: "a", repoId: "R_1" }]), s.addCommitHistoryEntry("a", { sha: "abc", commitDate: "2026-12-01T00:00:00Z" })]);
  const p = await s.get("a");
  assert.deepEqual([p.pinned, p.repoId, p.commitHistory.length], [true, "R_1", 1]);
});

console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
