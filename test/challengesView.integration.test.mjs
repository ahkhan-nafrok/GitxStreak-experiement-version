// test/challengesView.integration.test.mjs — the Challenges ("Goals") tab through the REAL
// challengesView.js (strict fake DOM, real stores on fake chrome.storage).
// Clock pinned to Wednesday 2026-07-15 12:00Z. Run with: node test/challengesView.integration.test.mjs
import assert from "node:assert/strict";
import { mock } from "node:test";
import { readFileSync } from "node:fs";
import { setup, settle } from "./helpers/fakeDom.mjs";

if (!globalThis.crypto?.subtle || !globalThis.crypto?.randomUUID) globalThis.crypto = (await import("node:crypto")).webcrypto;

const { initChallengesView } = await import("../challengesView.js");
const { chromeStorageAdapter: adapter } = await import("../lib/storageAdapter.js");
const { saveConnection } = await import("../lib/connection.js");
const { getConnectionId } = await import("../lib/authState.js");
const { createProgressionStore } = await import("../lib/progression/store.js");
const { createChallengeStore, CHALLENGES_KEY } = await import("../lib/progression/challengeStore.js");
const { PULSE_CACHE_KEY, PULSE_CACHE_SCHEMA } = await import("../lib/accountData.js");
const { addDays } = await import("../lib/progression/dateKeys.js");
const { createProjectStore } = await import("../lib/projectStore.js");

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok  - ${name}`); }
  catch (e) { failed++; console.error(`FAIL  - ${name}\n        ${e.stack || e.message}`); }
}
async function waitFor(predicate, what, timeoutMs = 3000) {
  const start = performance.now();
  while (!predicate()) {
    if (performance.now() - start > timeoutMs) throw new Error(`Timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 2));
  }
}
const NOW = Date.parse("2026-07-15T12:00:00Z");
mock.timers.enable({ apis: ["Date"], now: NOW });
const TODAY = "2026-07-15";
const dm = (...offsets) => Object.fromEntries(offsets.map((n) => [addDays(TODAY, n), { count: 2 }]));

async function boot({ connect = true, tracked = true, dayMap = dm(0), withRepo = false, enrichment = false } = {}) {
  await settle(100);
  const w = setup();
  if (connect) await saveConnection(adapter, "ghp_abcdefgh12345678", { scopes: ["read:user"] });
  const cid = await getConnectionId(adapter);
  if (connect) await adapter.set({ [PULSE_CACHE_KEY]: { schemaVersion: PULSE_CACHE_SCHEMA, connectionId: cid, viewerId: "u1", asOfDateKey: TODAY, dayMap, grid: [], lastPushedRepos: [], fetchedAt: new Date(NOW).toISOString() } });
  if (tracked) await createProgressionStore(adapter).sync({ userId: "u1", dayMap: { [addDays(TODAY, -6)]: { count: 1 } }, todayKey: addDays(TODAY, -6), now: new Date(`${addDays(TODAY, -6)}T10:00:00Z`) });
  if (enrichment) await createProgressionStore(adapter).setConfig({ enrichmentEnabled: true }, { todayKey: TODAY });
  if (withRepo) { const ps = createProjectStore(adapter); await ps.create("p1", "Alpha", "me/alpha"); await ps.linkRepoIds([{ id: "p1", repoId: "R_a" }]); }
  initChallengesView(adapter);
  await waitFor(() => !w.el("ch-empty").hidden || !w.el("ch-body").hidden, "first render");
  return w;
}
const click = async (w, id) => { await w.el(id).click(); await settle(30); };

await test("not connected: a plain prompt, no body", async () => {
  const w = await boot({ connect: false });
  assert.match(w.el("ch-empty-text").textContent, /Connect GitHub/);
  assert.equal(w.el("ch-body").hidden, true);
});

await test("progress not tracking yet: explains instead of offering challenges", async () => {
  const w = await boot({ tracked: false });
  assert.match(w.el("ch-empty-text").textContent, /once your progress is being tracked/);
});

await test("nothing running: says it is optional; start buttons carry wording and reward from the engine", async () => {
  const w = await boot();
  assert.equal(w.el("ch-body").hidden, false);
  assert.match(w.el("ch-active-empty").textContent, /optional/);
  assert.equal(w.el("ch-start-a12in20").textContent, "12 active days in 20 days · 25 XP");
  assert.equal(w.el("ch-start-a12in20").disabled, false);
  assert.equal(w.el("ch-a0").hidden, true);
});

await test("project challenges are disabled with the reason until repo-aware XP is on and a project is linked", async () => {
  const off = await boot();
  assert.equal(off.el("ch-start-p3in7").disabled, true);
  assert.match(off.el("ch-start-p3in7").title, /Repo-aware XP/);
  const on = await boot({ withRepo: true, enrichment: true });
  assert.equal(on.el("ch-start-p3in7").disabled, false);
  assert.match(on.el("ch-start-p3in7").textContent, /3 active days on Alpha in 7 days · 15 XP/);
});

await test("starting a challenge shows an active card with its goal, what counts, progress, time left and reward", async () => {
  const w = await boot();
  await click(w, "ch-start-a5in7");
  assert.equal(w.el("ch-a0").hidden, false);
  assert.equal(w.el("ch-a0-title").textContent, "Active days");
  assert.equal(w.el("ch-a0-goal").textContent, "5 active days in 7 days");
  assert.equal(w.el("ch-a0-progress").textContent, "1 of 5", "today's activity counts from the enrollment day");
  assert.equal(w.el("ch-a0-left").textContent, "6 days left");
  assert.equal(w.el("ch-a0-fill").style.width, "20%");
  assert.match(w.el("ch-a0-counts").textContent, /GitHub calendar/);
  assert.equal(w.el("ch-a0-reward").textContent, "10 XP when completed");
  assert.equal(w.el("ch-a0-badge").textContent, "Verified from GitHub");
  assert.equal(w.el("ch-a0-done").hidden, true, "verified challenges cannot be marked by hand");
  assert.equal(w.el("ch-start-a5in7").disabled, true, "same kind is already running");
  assert.equal(w.el("ch-start-a12in20").disabled, true);
});

await test("cancelling is free: the card goes, history says Cancelled, and the same kind waits out the cooldown", async () => {
  const w = await boot();
  await click(w, "ch-start-a5in7");
  await click(w, "ch-a0-cancel");
  assert.equal(w.el("ch-a0").hidden, true);
  assert.match(w.el("ch-history").innerHTML, /Cancelled · 5 active days in 7 days/);
  assert.equal(w.el("ch-start-a5in7").disabled, true);
  assert.match(w.el("ch-start-a5in7").title, /same kind can start again 7 days/);
});

await test("a personal goal: needs a title, shows self-reported with no XP, and Mark done completes it into history", async () => {
  const w = await boot();
  w.el("ch-title").value = "   ";
  await click(w, "ch-start-personal");
  assert.match(w.el("ch-status").textContent, /Write what you want to do first/);
  w.el("ch-title").value = "Ship the settings page";
  w.el("ch-window").value = "s14";
  await click(w, "ch-start-personal");
  assert.equal(w.el("ch-a0-goal").textContent, "Ship the settings page");
  assert.equal(w.el("ch-a0-badge").textContent, "Self-reported");
  assert.equal(w.el("ch-a0-reward").textContent, "No XP (self-reported)");
  assert.equal(w.el("ch-a0-done").hidden, false);
  await click(w, "ch-a0-done");
  assert.equal(w.el("ch-a0").hidden, true);
  assert.match(w.el("ch-history").innerHTML, /Completed · Ship the settings page/);
});

await test("a finished verified challenge is shown as completed with XP 'added at the next refresh' until the worker latches it", async () => {
  const w = await boot({ dayMap: dm(-4, -3, -2, -1, 0) });
  const store = createChallengeStore(adapter);
  // enrolled five days ago (as if the popup was closed since), so the data already justifies a win
  await store.enroll({ userId: "u1", template: "active-days", presetId: "a5in7", todayKey: addDays(TODAY, -4), now: new Date(`${addDays(TODAY, -4)}T09:00:00Z`) });
  await w.el("ch-a0") && (await adapter.set({ [PULSE_CACHE_KEY]: (await adapter.get([PULSE_CACHE_KEY]))[PULSE_CACHE_KEY] })); // repaint
  await waitFor(() => /Completed/.test(w.el("ch-history").innerHTML), "completed in history");
  assert.match(w.el("ch-history").innerHTML, /10 XP, added at the next refresh/);
  assert.equal(w.el("ch-a0").hidden, true);
  assert.equal(w.el("ch-start-a5in7").disabled, true, "a fresh win is inside the cooldown");
});

await test("another account's challenges are not shown", async () => {
  const w = await boot();
  await click(w, "ch-start-a5in7");
  await adapter.set({ [PULSE_CACHE_KEY]: { ...(await adapter.get([PULSE_CACHE_KEY]))[PULSE_CACHE_KEY], viewerId: "u2" } });
  await waitFor(() => !w.el("ch-empty").hidden, "mismatch notice");
  assert.match(w.el("ch-empty-text").textContent, /different GitHub account|another GitHub account/);
});

await test("a corrupt challenge store is shown as unreadable and left untouched", async () => {
  const w = await boot();
  await adapter.set({ [CHALLENGES_KEY]: { schemaVersion: 1, userId: "u1", instances: "garbage" } });
  await waitFor(() => !w.el("ch-empty").hidden, "corrupt notice");
  assert.match(w.el("ch-empty-text").textContent, /couldn't be read/);
  assert.equal((await adapter.get([CHALLENGES_KEY]))[CHALLENGES_KEY].instances, "garbage");
});

await test("popup.html declares every id the view uses, the tab button and panel", async () => {
  const html = readFileSync(new URL("../popup.html", import.meta.url), "utf8");
  const src = readFileSync(new URL("../challengesView.js", import.meta.url), "utf8");
  const ids = new Set([...src.matchAll(/byId\("([^"]+)"\)/g)].map((m) => m[1]));
  for (const m of src.matchAll(/byId\(`([^`$]*)\$\{(\w+)\}([^`]*)`\)/g)) void m;
  for (const n of [0, 1]) for (const s of ["", "-title", "-badge", "-goal", "-fill", "-progress", "-left", "-counts", "-reward", "-done", "-cancel"]) ids.add(`ch-a${n}${s}`);
  for (const s of ["a5in7", "a12in20", "a20in30", "p3in7", "p5in14"]) ids.add(`ch-start-${s}`);
  assert.ok(ids.size >= 30);
  for (const id of ids) assert.ok(html.includes(`id="${id}"`), `missing #${id}`);
  assert.ok(html.includes('data-tab="challenges"') && html.includes('id="tab-challenges"'));
});

console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
