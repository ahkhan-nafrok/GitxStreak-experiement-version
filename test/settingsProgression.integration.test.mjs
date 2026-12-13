// test/settingsProgression.integration.test.mjs — Settings -> Progression through
// the REAL settingsProgressionView.js (strict fake DOM, real progression store on
// fake chrome.storage). Clock pinned to Wednesday 2026-07-15 12:00Z.
// Run with: node test/settingsProgression.integration.test.mjs
import assert from "node:assert/strict";
import { mock } from "node:test";
import { setup, settle } from "./helpers/fakeDom.mjs";

if (!globalThis.crypto?.subtle || !globalThis.crypto?.randomUUID) globalThis.crypto = (await import("node:crypto")).webcrypto;

const { initSettingsProgression } = await import("../settingsProgressionView.js");
const { chromeStorageAdapter: adapter } = await import("../lib/storageAdapter.js");
const { saveConnection } = await import("../lib/connection.js");
const { getConnectionId } = await import("../lib/authState.js");
const { createProgressionStore, PROGRESSION_KEY, CONFIG_KEY } = await import("../lib/progression/store.js");
const { PULSE_CACHE_KEY, PULSE_CACHE_SCHEMA } = await import("../lib/accountData.js");
const { SYNC_PROGRESSION_MESSAGE, REFRESH_MESSAGE, REFRESH_STATE_KEY } = await import("../lib/refreshRunner.js");
const { DETAIL_KEY, DETAIL_SCHEMA } = await import("../lib/activityDetail.js");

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

// Downloads and dialogs are the only browser features this view needs beyond the DOM.
const downloads = [];
URL.createObjectURL = (blob) => { downloads.push(blob); return `blob:test/${downloads.length}`; };
URL.revokeObjectURL = () => {};

const T0 = "2026-07-09"; // the tracker started here (a Thursday), so "today" is a later day
async function boot({ tracked = true, owner = "u1", viewer = "u1", connect = true, cache = true } = {}) {
  await settle(100);
  const w = setup();
  downloads.length = 0;
  if (connect) await saveConnection(adapter, "ghp_abcdefgh12345678", { scopes: ["read:user"] });
  if (connect && cache) await adapter.set({ [PULSE_CACHE_KEY]: { schemaVersion: PULSE_CACHE_SCHEMA, connectionId: await getConnectionId(adapter), viewerId: viewer, asOfDateKey: "2026-07-15", dayMap: { "2026-07-15": { count: 2 } }, grid: [], lastPushedRepos: [], fetchedAt: new Date(NOW).toISOString() } });
  if (tracked) await createProgressionStore(adapter).sync({ userId: owner, dayMap: { [T0]: { count: 1 } }, todayKey: T0, now: new Date(`${T0}T10:00:00Z`) });
  initSettingsProgression();
  await waitFor(() => w.el("sp-summary").textContent !== "", "first render");
  return w;
}
const answer = (w, yes) => { w.dialogs.confirmAnswer = yes; };
const cfg = (w) => w.store[CONFIG_KEY];
const upload = (w, text, size) => { w.el("sp-import-input").files = [{ size: size ?? text.length, text: async () => text }]; return w.el("sp-import-input").dispatch("change"); };

await test("nothing tracked yet: says tracking starts with Pulse, goal shows the default 3", async () => {
  const w = await boot({ tracked: false, connect: false });
  assert.match(w.el("sp-summary").textContent, /^Tracking starts the first time Pulse loads/);
  assert.equal(w.el("sp-goal-value").textContent, "3");
  assert.equal(w.el("sp-mismatch").hidden, true);
  assert.match(w.el("sp-about").textContent, /Days follow GitHub \(UTC\)/);
});

await test("a tracked account shows level, XP, start date, rules version and that XP stays after disconnect", async () => {
  const w = await boot();
  assert.match(w.el("sp-summary").textContent, /^Level 1 · \d+ XP$/);
  assert.equal(w.el("sp-about").textContent, "Tracking since 9 Jul 2026 · scoring rules v3 · days follow GitHub (UTC). Your XP stays on this device if you disconnect.");
});

await test("goal stepper: saves each change, clamps at 1 and 7, and explains that it starts next Monday", async () => {
  const w = await boot();
  await w.el("sp-goal-inc").dispatch("click");
  await waitFor(() => w.el("sp-goal-value").textContent === "4" && !w.el("sp-goal-note").hidden, "4 + note");
  assert.equal(cfg(w).weeklyTarget, 4);
  assert.equal(w.el("sp-goal-note").textContent, "This week stays at 3 active days; 4 starts 20 Jul 2026.");
  for (let i = 0; i < 5; i++) { await w.el("sp-goal-inc").dispatch("click"); }
  await waitFor(() => w.el("sp-goal-value").textContent === "7" && w.el("sp-goal-inc").disabled, "7, inc disabled");
  assert.equal(cfg(w).weeklyTarget, 7);
  for (let i = 0; i < 8; i++) { await w.el("sp-goal-dec").dispatch("click"); }
  await waitFor(() => w.el("sp-goal-value").textContent === "1" && w.el("sp-goal-dec").disabled, "1, dec disabled");
  assert.equal(cfg(w).weeklyTarget, 1);
});

await test("daily streak toggle: on records today as its start (and says so), off turns it off", async () => {
  const w = await boot();
  w.el("sp-daily").checked = true;
  await w.el("sp-daily").dispatch("change");
  await waitFor(() => /^On since 15 Jul 2026/.test(w.el("sp-daily-help").textContent), "on");
  assert.deepEqual([cfg(w).dailyEnabled, cfg(w).dailyEnabledSinceKey], [true, "2026-07-15"]);
  w.el("sp-daily").checked = false;
  await w.el("sp-daily").dispatch("change");
  await waitFor(() => /^Pays XP for every 7-day run/.test(w.el("sp-daily-help").textContent), "off");
  assert.equal(cfg(w).dailyEnabled, false);
});

await test("repo-aware XP: off by default with an 'off' line; on records today, asks the worker for ONE manual refresh, and says it is waiting", async () => {
  const w = await boot();
  assert.deepEqual([w.el("sp-enrich").checked, w.el("sp-coverage").textContent], [false, "Repo-aware XP is off."]);
  assert.equal(w.sentOfType(REFRESH_MESSAGE).length, 0);
  w.el("sp-enrich").checked = true;
  await w.el("sp-enrich").dispatch("change");
  await waitFor(() => /^Waiting for the next refresh/.test(w.el("sp-coverage").textContent), "pending line");
  assert.deepEqual([cfg(w).enrichmentEnabled, cfg(w).enrichmentEnabledSinceKey], [true, "2026-07-15"]);
  const sent = w.sentOfType(REFRESH_MESSAGE);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].manual, true);
  w.el("sp-enrich").checked = false;
  await w.el("sp-enrich").dispatch("change");
  await waitFor(() => w.el("sp-coverage").textContent === "Repo-aware XP is off.", "off line");
  assert.deepEqual([cfg(w).enrichmentEnabled, cfg(w).enrichmentEnabledSinceKey], [false, null]);
  assert.equal(w.sentOfType(REFRESH_MESSAGE).length, 1, "turning it off asks for nothing");
});

await test("repo-aware XP: the coverage line shows verified, partial, and unavailable from what is on disk", async () => {
  const w = await boot();
  const connectionId = await getConnectionId(adapter);
  w.el("sp-enrich").checked = true;
  await w.el("sp-enrich").dispatch("change");
  await waitFor(() => /^Waiting/.test(w.el("sp-coverage").textContent), "pending");
  const detail = (coverage) => ({ schemaVersion: DETAIL_SCHEMA, connectionId, viewerId: "u1", asOfDateKey: "2026-07-15", fetchedAt: new Date(NOW).toISOString(), window: { fromKey: "2026-07-02", toKey: "2026-07-16" }, repos: {}, units: [], coverage });
  await adapter.set({ [DETAIL_KEY]: detail({ state: "verified", reasons: [] }) });
  await w.el("sp-enrich").dispatch("change"); // any re-render
  await waitFor(() => /^Repo activity is complete/.test(w.el("sp-coverage").textContent), "verified");
  await adapter.set({ [DETAIL_KEY]: detail({ state: "partial", reasons: ["unattributed"] }) });
  await w.el("sp-enrich").dispatch("change");
  await waitFor(() => /partial: some commits can't be matched/.test(w.el("sp-coverage").textContent), "partial");
  await adapter.set({ [DETAIL_KEY]: null, [REFRESH_STATE_KEY]: { connectionId, backoffUntil: 0, lastSuccessAt: null, lastError: null, enrichment: "error" } });
  await w.el("sp-enrich").dispatch("change");
  await waitFor(() => /couldn't be loaded/.test(w.el("sp-coverage").textContent), "unavailable");
});

await test("export: downloads a valid backup named for today, and tells the user to keep it private", async () => {
  const w = await boot();
  await w.el("sp-export-btn").dispatch("click");
  await waitFor(() => !w.el("sp-message").hidden, "message");
  assert.equal(downloads.length, 1);
  const data = JSON.parse(await downloads[0].text());
  assert.equal(data.format, "gitstreak-progression");
  assert.equal(data.state.userId, "u1");
  assert.equal(w.el("sp-export-link").download, "gitstreak-progression-2026-07-15.json");
  assert.equal(w.el("sp-export-link").href, "blob:test/1");
  assert.match(w.el("sp-message").textContent, /keep it private/);
});

await test("export with nothing tracked says there is no XP to back up (settings only)", async () => {
  const w = await boot({ tracked: false });
  await w.el("sp-export-btn").dispatch("click");
  await waitFor(() => !w.el("sp-message").hidden, "message");
  assert.match(w.el("sp-message").textContent, /no XP to back up/);
});

await test("ROUND TRIP: export, reset, import → identical state and settings", async () => {
  const w = await boot();
  await createProgressionStore(adapter).setConfig({ weeklyTarget: 5, dailyEnabled: true }, { todayKey: "2026-07-15" });
  const before = { state: structuredClone(w.store[PROGRESSION_KEY]), config: structuredClone(cfg(w)) };
  await w.el("sp-export-btn").dispatch("click");
  await waitFor(() => downloads.length === 1, "download");
  const text = await downloads[0].text();
  w.el("sp-reset-input").value = "RESET";
  await w.el("sp-reset-input").dispatch("input");
  await w.el("sp-reset-btn").dispatch("click");
  await waitFor(() => w.store[PROGRESSION_KEY] === null, "reset");
  await upload(w, text);
  await waitFor(() => w.store[PROGRESSION_KEY] !== null && /restored/.test(w.el("sp-message").textContent), "restored");
  assert.deepEqual(w.store[PROGRESSION_KEY], before.state);
  assert.deepEqual(cfg(w), before.config);
});

await test("import rejects non-JSON, the wrong kind of file, a damaged ledger and an oversized file — and changes nothing", async () => {
  const w = await boot();
  const before = structuredClone({ s: w.store[PROGRESSION_KEY], c: cfg(w) });
  const good = JSON.stringify(await createProgressionStore(adapter).exportData());
  const damaged = JSON.parse(good); damaged.state.ledger = "nope";
  const bad = [
    ["{not json", /isn't valid JSON/],
    [JSON.stringify({ hello: "world" }), /Not a GITSTREAK progression backup/],
    [JSON.stringify({ ...JSON.parse(good), schemaVersion: 99 }), /Unsupported backup version/],
    [JSON.stringify(damaged), /damaged/],
    [good, /too large/, 9 * 1024 * 1024],
  ];
  const warn = console.warn; console.warn = () => {};
  try {
    for (const [text, re, size] of bad) {
      await upload(w, text, size);
      await waitFor(() => re.test(w.el("sp-message").textContent) && w.el("sp-message").classList.contains("error"), `error ${re}`);
      assert.deepEqual({ s: w.store[PROGRESSION_KEY], c: cfg(w) }, before);
    }
  } finally { console.warn = warn; }
});

await test("import asks first, and declining changes nothing", async () => {
  const w = await boot();
  const good = JSON.stringify(await createProgressionStore(adapter).exportData());
  await createProgressionStore(adapter).setConfig({ weeklyTarget: 6 }, { todayKey: "2026-07-15" });
  const before = structuredClone(cfg(w));
  answer(w, false);
  await upload(w, good);
  await settle(60);
  assert.equal(w.el("sp-message").textContent, "", w.el("sp-message").textContent);
  assert.equal(w.dialogs.confirms.length, 1);
  assert.deepEqual(cfg(w), before);
});

await test("reset needs the exact word, keeps the goal, deletes XP, and closes the box", async () => {
  const w = await boot();
  await createProgressionStore(adapter).setConfig({ weeklyTarget: 5 }, { todayKey: "2026-07-15" });
  assert.equal(w.el("sp-reset-btn").disabled, true);
  w.el("sp-reset-input").value = "reset";
  await w.el("sp-reset-input").dispatch("input");
  assert.equal(w.el("sp-reset-btn").disabled, true, "case matters");
  w.el("sp-reset-input").value = " RESET ";
  await w.el("sp-reset-input").dispatch("input");
  assert.equal(w.el("sp-reset-btn").disabled, false);
  w.el("sp-reset-box").open = true;
  await w.el("sp-reset-btn").dispatch("click");
  await waitFor(() => w.store[PROGRESSION_KEY] === null, "deleted");
  assert.equal(cfg(w).weeklyTarget, 5);
  assert.equal(w.el("sp-reset-box").open, false);
  assert.equal(w.el("sp-reset-input").value, "");
  assert.equal(w.el("sp-reset-btn").disabled, true);
  await waitFor(() => /^Tracking starts/.test(w.el("sp-summary").textContent), "summary");
});

await test("ANOTHER ACCOUNT: the callout shows, their XP does not, and the guard word isn't needed to recover", async () => {
  const w = await boot({ owner: "someone-else", viewer: "u1" });
  await waitFor(() => !w.el("sp-mismatch").hidden, "callout");
  assert.ok(!/Level/.test(w.el("sp-summary").textContent), "the other account's level is not shown");
  answer(w, false);
  await w.el("sp-fresh-btn").dispatch("click");
  await settle(40);
  assert.notEqual(w.store[PROGRESSION_KEY], null, "declined: nothing deleted");
  answer(w, true);
  await w.el("sp-fresh-btn").dispatch("click");
  await waitFor(() => w.store[PROGRESSION_KEY] === null, "deleted");
  assert.equal(w.sentOfType(SYNC_PROGRESSION_MESSAGE).length, 1, "asks the worker to start tracking this account now");
  await waitFor(() => w.el("sp-mismatch").hidden, "callout gone");
  assert.match(w.el("sp-message").textContent, /Started fresh/);
});

await test("a change made elsewhere (Pulse's Edit goal, another window) repaints this section", async () => {
  const w = await boot();
  await createProgressionStore(adapter).setConfig({ weeklyTarget: 6 }, { todayKey: "2026-07-15" });
  await waitFor(() => w.el("sp-goal-value").textContent === "6", "repaint");
});

await test("a damaged progression state can still be reset from here", async () => {
  const w = await boot({ tracked: false });
  await adapter.set({ [PROGRESSION_KEY]: { schemaVersion: 99 } });
  w.el("sp-reset-input").value = "RESET";
  await w.el("sp-reset-input").dispatch("input");
  await w.el("sp-reset-btn").dispatch("click");
  await waitFor(() => w.store[PROGRESSION_KEY] === null, "reset a damaged state");
});

await test("if storage itself fails the section says so instead of throwing", async () => {
  const w = await boot();
  const warn = console.warn; console.warn = () => {};
  try {
    w.chrome.storage.local.get = () => { throw new Error("storage gone"); };
    await w.el("sp-goal-inc").dispatch("click");
    await waitFor(() => /couldn't be read/.test(w.el("sp-summary").textContent), "message");
  } finally { console.warn = warn; }
});

console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
