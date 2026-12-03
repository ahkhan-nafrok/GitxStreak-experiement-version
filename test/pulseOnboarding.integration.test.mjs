// test/pulseOnboarding.integration.test.mjs — first-run onboarding and "Edit goal"
// through the REAL pulseView.js (strict fake DOM, real vault, real worker runner,
// mocked GitHub). Clock pinned to Wednesday 2026-07-15 12:00Z; the machine's
// timezone is set to India so the UTC-day note has something to say.
// Run with: node test/pulseOnboarding.integration.test.mjs
process.env.TZ = "Asia/Kolkata";
import assert from "node:assert/strict";
import { mock } from "node:test";
import { setup, settle, jsonResponse } from "./helpers/fakeDom.mjs";
import { attachWorker } from "./helpers/fakeWorker.mjs";

if (!globalThis.crypto?.subtle || !globalThis.crypto?.randomUUID) globalThis.crypto = (await import("node:crypto")).webcrypto;

const { initPulseView } = await import("../pulseView.js");
const { initToast } = await import("../toast.js");
const { utcDayNote } = await import("../pulseProgressView.js");
const { chromeStorageAdapter: adapter } = await import("../lib/storageAdapter.js");
const { saveConnection } = await import("../lib/connection.js");
const { createProgressionStore, CONFIG_KEY, PROGRESSION_KEY } = await import("../lib/progression/store.js");
const { PULSE_CACHE_KEY } = await import("../lib/accountData.js");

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

const DAYS = [["2026-07-13", 3], ["2026-07-15", 2]]; // Mon, Wed
function mockGitHub() {
  globalThis.fetch = async (url) => {
    if (String(url).includes("/user/repos")) return jsonResponse([]);
    const contributionDays = DAYS.map(([date, contributionCount]) => ({ date, contributionCount }));
    return jsonResponse({ data: { viewer: { id: "u1", contributionsCollection: { contributionCalendar: { weeks: [{ contributionDays }] } } } } });
  };
}
async function boot({ before } = {}) {
  await settle(150);
  const w = setup();
  attachWorker(w);
  initToast();
  await saveConnection(adapter, "ghp_abcdefgh12345678", { scopes: ["read:user"] });
  if (before) await before(w);
  initPulseView();
  return w;
}
const toast = (w) => w.el("app-toast-msg").textContent;
const cardOpen = (w) => !w.el("pulse-onboarding").hidden;
const progressShown = (w) => !w.el("pulse-progress").hidden;
const click = (w, id) => w.el(id).dispatch("click");
const config = (w) => w.store[CONFIG_KEY];
// A tracker that has been running since last week (an established install).
const established = async () => {
  const s = createProgressionStore(adapter);
  await s.sync({ userId: "u1", dayMap: { "2026-07-08": { count: 1 } }, todayKey: "2026-07-09", now: new Date("2026-07-09T10:00:00Z") });
  await adapter.set({ [CONFIG_KEY]: { onboarded: true } });
};

await test("a first-time user sees the welcome card after the first sync, not the XP block, and no toast yet", async () => {
  mockGitHub();
  const w = await boot();
  await waitFor(() => cardOpen(w), "onboarding card");
  assert.equal(w.el("ob-title").textContent, "You're connected");
  assert.equal(w.el("ob-intro").hidden, false);
  assert.equal(w.el("ob-start").textContent, "Start tracking");
  assert.equal(w.el("ob-cancel").hidden, true);
  assert.equal(w.el("ob-goal-3").classList.contains("is-selected"), true, "defaults to 3");
  assert.equal(w.el("ob-reward").textContent, "Hit it and earn +20 XP every week.");
  assert.equal(progressShown(w), false);
  assert.equal(w.store[PROGRESSION_KEY].firstRun, true, "recorded as waiting for the user's choices");
  assert.ok(!config(w) || config(w).onboarded !== true);
  await settle(80);
  assert.equal(toast(w), "", "awards are not announced before the rules are seen");
});

await test("the reward line follows the goal, straight from the engine; above 3 it says so", async () => {
  mockGitHub();
  const w = await boot();
  await waitFor(() => cardOpen(w), "card");
  await click(w, "ob-goal-1");
  assert.equal(w.el("ob-reward").textContent, "Hit it and earn +7 XP every week.");
  await click(w, "ob-goal-2");
  assert.equal(w.el("ob-reward").textContent, "Hit it and earn +13 XP every week.");
  await click(w, "ob-goal-6");
  assert.match(w.el("ob-reward").textContent, /\+20 XP every week\. Same XP as 3/);
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7].filter((d) => w.el(`ob-goal-${d}`).classList.contains("is-selected")), [6]);
});

await test("Start saves the goal and daily choice, closes the card, shows the block, and only now announces the XP", async () => {
  mockGitHub();
  const w = await boot();
  await waitFor(() => cardOpen(w), "card");
  await click(w, "ob-goal-2");
  w.el("ob-daily").checked = true;
  await click(w, "ob-start");
  await waitFor(() => progressShown(w) && toast(w), "block and toast");
  assert.equal(cardOpen(w), false);
  assert.equal(config(w).weeklyTarget, 2);
  assert.equal(config(w).dailyEnabled, true);
  assert.equal(config(w).onboarded, true);
  assert.match(w.el("pulse-week-text").textContent, /^2 \/ 2 active days this week/);
  assert.match(toast(w), /^\+\d+ XP/);
});

await test("the card never returns once completed, and a closed popup that reopens first-run still shows it", async () => {
  mockGitHub();
  const first = await boot();
  await waitFor(() => cardOpen(first), "card");
  const kept = structuredClone(first.store); // popup closed without choosing
  const again = setup(); attachWorker(again); initToast();
  Object.assign(again.store, kept);
  await saveConnection(adapter, "ghp_abcdefgh12345678");
  again.store[PULSE_CACHE_KEY] = { ...kept[PULSE_CACHE_KEY], connectionId: again.store.ghConnectionId };
  initPulseView();
  await waitFor(() => cardOpen(again), "card again (not chosen yet)");
  await click(again, "ob-start");
  await waitFor(() => progressShown(again), "block");
  const done = structuredClone(again.store);
  const third = setup(); attachWorker(third); initToast();
  Object.assign(third.store, done);
  await saveConnection(adapter, "ghp_abcdefgh12345678");
  third.store[PULSE_CACHE_KEY] = { ...done[PULSE_CACHE_KEY], connectionId: third.store.ghConnectionId };
  initPulseView();
  await waitFor(() => progressShown(third), "block");
  await settle(80);
  assert.equal(cardOpen(third), false);
});

await test("an install that already had progression before onboarding existed never sees the card", async () => {
  mockGitHub();
  const w = await boot({ before: async () => { await established(); await adapter.set({ [CONFIG_KEY]: {} }); const st = await adapter.get([PROGRESSION_KEY]); delete st[PROGRESSION_KEY].firstRun; await adapter.set(st); } }); // as an older build left it
  await waitFor(() => progressShown(w), "block");
  await settle(80);
  assert.equal(cardOpen(w), false);
  assert.equal("firstRun" in w.store[PROGRESSION_KEY], false, "left untouched, not 'migrated'");
});

await test("Reset does not bring the card back for someone who already finished it", async () => {
  mockGitHub();
  const w = await boot({ before: async () => { await established(); await createProgressionStore(adapter).reset(); } });
  await waitFor(() => progressShown(w), "block");
  assert.equal(cardOpen(w), false);
});

await test("Edit goal: opens the same card (no welcome text, Cancel visible), saves for next Monday and says so", async () => {
  mockGitHub();
  const w = await boot({ before: established });
  await waitFor(() => progressShown(w) && !w.el("pulse-goal-edit").hidden, "block with edit link");
  await click(w, "pulse-goal-edit");
  await waitFor(() => cardOpen(w), "edit card");
  assert.equal(cardOpen(w), true);
  assert.equal(progressShown(w), false);
  assert.equal(w.el("ob-title").textContent, "Edit weekly goal");
  assert.equal(w.el("ob-label").textContent, "Active days per week; a change starts next Monday");
  assert.equal(w.el("ob-intro").hidden, true);
  assert.equal(w.el("ob-start").textContent, "Save");
  assert.equal(w.el("ob-cancel").hidden, false);
  await click(w, "ob-goal-5");
  await click(w, "ob-start");
  await waitFor(() => progressShown(w) && /Goal saved/.test(toast(w)), "saved toast");
  assert.equal(toast(w), "Goal saved: 5 active days a week, from 20 Jul");
  assert.match(w.el("pulse-week-text").textContent, /\/ 3 active days/, "this week keeps its goal");
  assert.equal(config(w).weeklyTarget, 5);
});

await test("Cancel changes nothing", async () => {
  mockGitHub();
  const w = await boot({ before: established });
  await waitFor(() => !w.el("pulse-goal-edit").hidden && progressShown(w), "block");
  const before = structuredClone(config(w));
  await click(w, "pulse-goal-edit");
  await waitFor(() => cardOpen(w), "edit card");
  await click(w, "ob-goal-7");
  await click(w, "ob-cancel");
  await waitFor(() => progressShown(w), "block back");
  assert.deepEqual(config(w), before);
  await click(w, "pulse-goal-edit");
  await waitFor(() => cardOpen(w), "edit card");
  assert.equal(w.el("ob-goal-3").classList.contains("is-selected"), true, "a cancelled pick is not remembered");
});

await test("an open card survives a background refresh repainting Pulse", async () => {
  mockGitHub();
  const w = await boot({ before: established });
  await waitFor(() => !w.el("pulse-goal-edit").hidden && progressShown(w), "block");
  await click(w, "pulse-goal-edit");
  await waitFor(() => cardOpen(w), "edit card");
  await click(w, "ob-goal-6");
  const cache = w.store[PULSE_CACHE_KEY];
  await adapter.set({ [PULSE_CACHE_KEY]: { ...cache, fetchedAt: new Date(NOW).toISOString() } }); // the worker wrote new data
  await settle(80);
  assert.equal(cardOpen(w), true);
  assert.equal(w.el("ob-goal-6").classList.contains("is-selected"), true, "the pick is kept");
});

await test("a failed save keeps the card, says so, and lets the user retry", async () => {
  mockGitHub();
  const w = await boot();
  await waitFor(() => cardOpen(w), "card");
  const realSet = w.chrome.storage.local.set;
  w.chrome.storage.local.set = (obj, cb) => {
    if (CONFIG_KEY in obj) { w.chrome.runtime.lastError = { message: "QUOTA_BYTES exceeded" }; cb(); w.chrome.runtime.lastError = null; }
    else realSet(obj, cb);
  };
  const warn = console.warn; console.warn = () => {};
  try { await click(w, "ob-start"); await waitFor(() => !w.el("ob-error").hidden, "error"); } finally { console.warn = warn; }
  assert.equal(cardOpen(w), true);
  assert.match(w.el("ob-error").textContent, /Couldn't save/);
  assert.equal(w.el("ob-start").disabled, false);
  w.chrome.storage.local.set = realSet;
  await click(w, "ob-start");
  await waitFor(() => progressShown(w), "block after retry");
  assert.equal(config(w).onboarded, true);
});

await test("another account's saved XP never opens the card or a goal editor", async () => {
  mockGitHub();
  const w = await boot({ before: async () => { await createProgressionStore(adapter).sync({ userId: "someone-else", dayMap: { "2026-07-15": { count: 1 } }, todayKey: "2026-07-15" }); } });
  await waitFor(() => progressShown(w), "week block");
  assert.equal(cardOpen(w), false);
  assert.equal(w.el("pulse-goal-edit").hidden, true);
});

await test("DAY BOUNDARY (D-08): a non-UTC user is told when the next GitHub day starts, in their own clock", async () => {
  mockGitHub();
  const w = await boot({ before: established });
  await waitFor(() => progressShown(w), "block");
  assert.match(w.el("pulse-day-note").textContent, /^Days follow GitHub \(UTC\) · new day at 5[:.]30/);
  assert.match(utcDayNote(new Date(NOW)), /5[:.]30/);
});

await test("the day-boundary note is empty when the clock already is UTC", () => {
  process.env.TZ = "UTC";
  try { assert.equal(utcDayNote(new Date(NOW)), ""); } finally { process.env.TZ = "Asia/Kolkata"; }
});

await test("a damaged progression state shows neither the card nor an error", async () => {
  mockGitHub();
  const w = await boot({ before: () => adapter.set({ [PROGRESSION_KEY]: { schemaVersion: 99 } }) });
  await waitFor(() => w.el("pulse-streak").textContent !== "—" && progressShown(w), "render");
  assert.equal(cardOpen(w), false);
});

console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
