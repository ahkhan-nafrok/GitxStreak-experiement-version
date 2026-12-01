// test/pulseView.progress.test.mjs — the progression row on Pulse, driven through the
// REAL pulseView.js (strict fake DOM/chrome, real vault, mocked GitHub).
// The row only renders progression.snapshot(); these tests pin what it shows, that an
// award is announced once, and that nothing about it can affect what Pulse itself shows.
//
// Run with: node test/pulseView.progress.test.mjs
import assert from "node:assert/strict";
import { setup, waitFor, settle, jsonResponse } from "./helpers/fakeDom.mjs";

if (!globalThis.crypto?.subtle || !globalThis.crypto?.randomUUID) globalThis.crypto = (await import("node:crypto")).webcrypto;

const { initPulseView } = await import("../pulseView.js");
const { initToast } = await import("../toast.js");
const { chromeStorageAdapter: adapter } = await import("../lib/storageAdapter.js");
const { saveConnection, disconnect } = await import("../lib/connection.js");
const { PULSE_CACHE_KEY } = await import("../lib/accountData.js");
const { toDateKeyUTC } = await import("../lib/pulse.js");
const { addDays, weekdayIndex } = await import("../lib/progression/dateKeys.js");
const { createProgressionStore, PROGRESSION_KEY, SEEN_KEY } = await import("../lib/progression/store.js");

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok  - ${name}`); }
  catch (e) { failed++; console.error(`FAIL  - ${name}\n        ${e.stack || e.message}`); }
}

const originalFetch = globalThis.fetch;
const TODAY = toDateKeyUTC(new Date());
const YESTERDAY = addDays(TODAY, -1);
const GRAPHQL = "https://api.github.com/graphql";

function body({ viewerId = "u1", todayCount = 3, omitViewerId = false } = {}) {
  const day = (date, contributionCount) => ({ date, contributionCount });
  const viewer = { contributionsCollection: { contributionCalendar: { weeks: [{ contributionDays: [day(TODAY, todayCount)] }] } } };
  if (!omitViewerId) viewer.id = viewerId;
  return { data: { viewer } };
}
function mock(graphqlBody) {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u === GRAPHQL) return jsonResponse(graphqlBody);
    if (u.includes("/user/repos")) return jsonResponse([]);
    throw new Error(`Unhandled mock URL: ${u}`);
  };
}
/** Boots the view; `seed(w)` runs after connecting but before the view starts. */
async function boot(seed) {
  const w = setup();
  initToast();
  await saveConnection(adapter, "ghp_abcdefgh12345678", { scopes: ["read:user"] });
  if (seed) await seed(w);
  initPulseView();
  return w;
}
const shown = (w) => !w.el("pulse-progress").hidden;
const toastMsg = (w) => w.el("app-toast-msg").textContent;
const pulseRendered = (w) => !w.el("pulse-calendar-wrap").hidden && w.el("pulse-streak").textContent !== "—";

await test("a fresh install shows this week's progress, the level line, and announces the first XP once", async () => {
  mock(body());
  const w = await boot();
  await waitFor(() => shown(w) && toastMsg(w), "progress row and toast");
  assert.equal(w.el("pulse-week-count").textContent, "1 / 3 active days this week");
  assert.equal(w.el("pulse-level-label").textContent, "Level 1");
  assert.equal(w.el("pulse-xp-text").textContent, "7 / 50 XP"); // first active day 5 + active day 2
  assert.equal(w.el("pulse-xp-fill").style.width, "14%");
  assert.equal(toastMsg(w), "+7 XP — 2 new awards");
});

await test("the seven day pips mirror the engine's week: one lit, today marked, later days dimmed", async () => {
  mock(body());
  const w = await boot();
  await waitFor(() => shown(w), "progress row");
  const html = w.el("pulse-week-pips").innerHTML;
  assert.equal((html.match(/class="wk-pip/g) || []).length, 7);
  assert.equal((html.match(/is-on/g) || []).length, 1);
  assert.equal((html.match(/is-today/g) || []).length, 1);
  assert.equal((html.match(/is-future/g) || []).length, 6 - weekdayIndex(TODAY));
});

await test("clicking Update again re-renders but does NOT announce the same award twice", async () => {
  mock(body());
  const w = await boot();
  await waitFor(() => toastMsg(w), "first toast");
  w.el("app-toast-msg").textContent = ""; // clear the evidence
  for (let i = 0; i < 2; i++) { await w.el("pulse-refresh-btn").dispatch("click"); await settle(60); }
  assert.equal(toastMsg(w), "", "no second announcement");
  assert.ok(shown(w));
});

await test("an install that predates the toast shows its XP but announces nothing old", async () => {
  mock(body({ todayCount: 0 }));
  const w = await boot(async (world) => {
    const s = createProgressionStore(adapter);
    await s.sync({ userId: "u1", todayKey: YESTERDAY, dayMap: { [YESTERDAY]: { count: 2 } }, now: new Date(`${YESTERDAY}T12:00:00Z`) });
    delete world.store[SEEN_KEY]; // what an install from before the toast existed looks like
  });
  await waitFor(() => shown(w) && w.store[SEEN_KEY] !== undefined, "row and seeded marker");
  assert.equal(w.el("pulse-xp-text").textContent, "7 / 50 XP");
  await settle(60);
  assert.equal(toastMsg(w), "", "nothing already earned is announced as new");
});

await test("another account's progression is never shown as this account's", async () => {
  mock(body({ viewerId: "u1" }));
  const w = await boot(async () => {
    await createProgressionStore(adapter).sync({ userId: "someone-else", todayKey: YESTERDAY, dayMap: { [YESTERDAY]: { count: 2 } } });
  });
  await waitFor(() => pulseRendered(w), "Pulse renders");
  await settle(80);
  assert.equal(shown(w), false);
  assert.equal(toastMsg(w), "");
  assert.equal(w.store[PROGRESSION_KEY].userId, "someone-else", "and it was left untouched");
});

await test("no viewer id: Pulse renders, the progression row stays hidden", async () => {
  mock(body({ omitViewerId: true }));
  const w = await boot();
  await waitFor(() => pulseRendered(w), "Pulse renders");
  await settle(60);
  assert.equal(shown(w), false);
});

await test("if progression storage fails, Pulse still renders and the failure is only logged", async () => {
  mock(body());
  const warn = console.warn; let warned = 0; console.warn = () => { warned++; };
  try {
    const w = setup();
    initToast();
    await saveConnection(adapter, "ghp_abcdefgh12345678", { scopes: ["read:user"] });
    const get = globalThis.chrome.storage.local.get;
    globalThis.chrome.storage.local.get = (keys, cb) => {
      if (Array.isArray(keys) && keys.includes(PROGRESSION_KEY)) { globalThis.chrome.runtime.lastError = { message: "storage unavailable" }; cb({}); globalThis.chrome.runtime.lastError = null; return; }
      get(keys, cb);
    };
    initPulseView();
    await waitFor(() => pulseRendered(w) && warned > 0, "Pulse renders and the failure is logged");
    assert.equal(shown(w), false);
    assert.equal(w.el("pulse-update-btn-label").textContent !== "Updating...", true);
  } finally { console.warn = warn; }
});

await test("Disconnect hides the progression row along with the rest of the account's data", async () => {
  mock(body());
  const w = await boot();
  await waitFor(() => shown(w), "progress row");
  await disconnect(adapter);
  w.emit("gitstreak:disconnected");
  await waitFor(() => !shown(w), "row hidden after disconnect");
  assert.ok(w.store[PROGRESSION_KEY], "the XP itself is kept (decision D-02)");
});

await test("colour discipline: the progression CSS uses design tokens only — no ember, no raw colours (invariants 13/25)", async () => {
  const { readFileSync } = await import("node:fs");
  const css = readFileSync(new URL("../popup.css", import.meta.url), "utf8");
  const start = css.indexOf("/* ---- Progression row (Pulse).");
  const end = css.indexOf(".pulse-last-pushed {", start);
  assert.ok(start > -1 && end > start, "progression CSS block found");
  const block = css.slice(start, end);
  assert.ok(!/--ember/.test(block), "ember is reserved for the flame, the streak number and today's ring");
  assert.ok(!/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i.test(block.replace(/\/\*[\s\S]*?\*\//g, "")), "no literal colours");
});

globalThis.fetch = originalFetch;
console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
