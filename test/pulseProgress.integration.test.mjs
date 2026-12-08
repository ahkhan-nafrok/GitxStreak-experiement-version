// test/pulseProgress.integration.test.mjs — the weekly-target / XP block through
// the REAL pulseView.js (strict fake DOM, real vault, mocked GitHub), clock
// pinned to Wednesday 2026-07-15.
import assert from "node:assert/strict";
import { mock } from "node:test";
import { setup, settle, jsonResponse } from "./helpers/fakeDom.mjs";
import { attachWorker } from "./helpers/fakeWorker.mjs";

if (!globalThis.crypto?.subtle || !globalThis.crypto?.randomUUID) globalThis.crypto = (await import("node:crypto")).webcrypto;

const { initPulseView } = await import("../pulseView.js");
const { initToast } = await import("../toast.js");
const { chromeStorageAdapter: adapter } = await import("../lib/storageAdapter.js");
const { saveConnection, disconnect } = await import("../lib/connection.js");
const { getConnectionId } = await import("../lib/authState.js");
const { PULSE_CACHE_KEY } = await import("../lib/accountData.js");
const { createProgressionStore, PROGRESSION_KEY, SEEN_KEY, CONFIG_KEY } = await import("../lib/progression/store.js");

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok  - ${name}`); }
  catch (e) { failed++; console.error(`FAIL  - ${name}\n        ${e.stack || e.message}`); }
}
// Own waitFor: the shared one times out by Date.now(), which is frozen here.
async function waitFor(predicate, what, timeoutMs = 3000) {
  const start = performance.now();
  while (!predicate()) {
    if (performance.now() - start > timeoutMs) throw new Error(`Timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 2));
  }
}
mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-07-15T12:00:00Z") });

const DAYS = { "2026-07-12": 5, "2026-07-13": 3, "2026-07-14": 0, "2026-07-15": 2 }; // Sun (last week), Mon, Tue, Wed
function mockGitHub({ id = "u1" } = {}) {
  globalThis.fetch = async (url) => {
    if (String(url).includes("/user/repos")) return jsonResponse([]);
    const contributionDays = Object.entries(DAYS).map(([date, contributionCount]) => ({ date, contributionCount }));
    return jsonResponse({ data: { viewer: { id, contributionsCollection: { contributionCalendar: { weeks: [{ contributionDays }] } } } } });
  };
}
async function boot({ seed, before, fresh = false } = {}) {
  await settle(150); // let the previous test's view finish its async work before the world is replaced
  const w = setup();
  attachWorker(w);
  initToast();
  await saveConnection(adapter, "ghp_abcdefgh12345678", { scopes: ["read:user"] });
  // An established install (onboarding long done) unless a test asks for a genuine first run.
  if (!fresh) await adapter.set({ [CONFIG_KEY]: { onboarded: true } });
  if (seed) await adapter.set({ [PULSE_CACHE_KEY]: { connectionId: await getConnectionId(adapter), ...seed } });
  if (before) await before(w);
  initPulseView();
  return w;
}
const toast = (w) => w.el("app-toast-msg").textContent;
const ready = (w) => waitFor(() => !w.el("pulse-xp").hidden && toast(w), "XP block and toast");

await test("a first fetch shows the week, the XP block and one toast for what was earned", async () => {
  mockGitHub();
  const w = await boot();
  await ready(w);
  assert.equal(w.el("pulse-progress").hidden, false);
  assert.equal(w.el("pulse-week-text").textContent, "2 / 3 active days this week", "Sunday belongs to last week");
  const pips = [...w.el("pulse-week-pips").innerHTML.matchAll(/class="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(pips, ["pp-pip is-active", "pp-pip", "pp-pip is-active is-today", "pp-pip", "pp-pip", "pp-pip", "pp-pip"]);
  assert.equal(w.el("pulse-level").textContent, "Level 1");
  assert.equal(w.el("pulse-xp-text").textContent, "7 / 50 XP", "first active day 5 + today 2");
  assert.equal(w.el("pulse-xp-fill").style.width, "14%");
  assert.match(toast(w), /^\+7 XP — First active day.*\(\+1 more\)$/);
  assert.equal(w.store[SEEN_KEY].count, 2);
});

await test("an award is announced once: reopening the popup shows XP but no toast", async () => {
  mockGitHub();
  const first = await boot();
  await ready(first);
  const kept = structuredClone(first.store);
  const w = setup();
  attachWorker(w);
  initToast();
  Object.assign(w.store, kept);
  await saveConnection(adapter, "ghp_abcdefgh12345678");
  w.store[PULSE_CACHE_KEY] = { ...kept[PULSE_CACHE_KEY], connectionId: await getConnectionId(adapter) };
  initPulseView();
  await waitFor(() => !w.el("pulse-xp").hidden, "XP block from cache");
  await settle();
  assert.equal(toast(w), "");
});

await test("XP paid while the popup was closed is announced from the cache on the next open", async () => {
  mockGitHub();
  const seed = { viewerId: "u1", asOfDateKey: "2026-07-15", dayMap: { "2026-07-15": { count: 1 } }, grid: [], lastPushedRepos: [], fetchedAt: "2026-07-15T08:00:00Z" };
  const w = await boot({ seed, before: () => createProgressionStore(adapter).sync({ userId: "u1", dayMap: seed.dayMap, todayKey: "2026-07-15" }) });
  await ready(w);
  assert.match(toast(w), /^\+7 XP/);
});

await test("an announcing repaint overtaken by a plain one still announces: the request is not lost", async () => {
  // The worker's cache write and the Update reply each repaint Pulse; a plain repaint landing
  // right behind an announcing one used to cancel it, and the toast waited for the next open.
  mockGitHub();
  await settle(150);
  const w = setup();
  initToast();
  await adapter.set({ [CONFIG_KEY]: { onboarded: true } });
  const cache = { viewerId: "u1", asOfDateKey: "2026-07-15", dayMap: { "2026-07-15": { count: 1 } }, grid: [], lastPushedRepos: [], fetchedAt: "2026-07-15T08:00:00Z" };
  await createProgressionStore(adapter).sync({ userId: "u1", dayMap: cache.dayMap, todayKey: "2026-07-15" });
  const { createPulseProgress } = await import("../pulseProgressView.js");
  const view = createPulseProgress(adapter);
  view.render(cache, { announce: true });
  view.render(cache); // no await: it lands while the first is still reading storage
  await waitFor(() => toast(w), "the award toast");
  assert.match(toast(w), /^\+7 XP/);
  assert.equal(w.store[SEEN_KEY].count, 2);
});

await test("another account's XP is never shown or announced; the week still renders", async () => {
  mockGitHub({ id: "someone-else" });
  const w = await boot({ before: () => createProgressionStore(adapter).sync({ userId: "u1", dayMap: { "2026-07-15": { count: 1 } }, todayKey: "2026-07-15" }) });
  await waitFor(() => !w.el("pulse-xp-note").hidden, "mismatch note");
  await settle();
  assert.equal(w.el("pulse-xp").hidden, true);
  assert.equal(toast(w), "");
  assert.match(w.el("pulse-week-text").textContent, /^2 \/ 3/);
});

await test("a cache from an earlier week is not labelled 'this week' when the refresh fails", async () => {
  globalThis.fetch = async () => jsonResponse({}, { status: 500 });
  const seed = { viewerId: "u1", asOfDateKey: "2026-07-03", dayMap: { "2026-07-01": { count: 1 } }, grid: [], lastPushedRepos: [], fetchedAt: "2026-07-03T08:00:00Z" };
  const w = await boot({ seed });
  await waitFor(() => !w.el("pulse-progress").hidden, "panel");
  assert.equal(w.el("pulse-week-text").textContent, "1 / 3 active days in week of 29 Jun");
  assert.ok(!w.el("pulse-week-pips").innerHTML.includes("is-today"));
});

await test("disconnect hides and empties the block", async () => {
  mockGitHub();
  const w = await boot();
  await ready(w);
  await disconnect(adapter);
  w.emit("gitstreak:disconnected");
  await waitFor(() => w.el("pulse-progress").hidden, "hidden");
  assert.equal(w.el("pulse-level").textContent, "");
});

await test("a damaged progression state hides XP and leaves Pulse working", async () => {
  mockGitHub();
  const w = await boot({ before: () => adapter.set({ [PROGRESSION_KEY]: { schemaVersion: 99 } }) });
  await waitFor(() => !w.el("pulse-progress").hidden && w.el("pulse-streak").textContent !== "—", "render");
  await settle();
  assert.equal(w.el("pulse-xp").hidden, true);
});

console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
