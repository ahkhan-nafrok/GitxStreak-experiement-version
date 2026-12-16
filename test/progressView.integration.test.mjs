// test/progressView.integration.test.mjs — the Progress tab through the REAL
// progressView.js (strict fake DOM, real progression store on fake chrome.storage).
// Clock pinned to Wednesday 2026-07-15 12:00Z.
// Run with: node test/progressView.integration.test.mjs
import assert from "node:assert/strict";
import { mock } from "node:test";
import { readFileSync } from "node:fs";
import { setup, settle } from "./helpers/fakeDom.mjs";

if (!globalThis.crypto?.subtle || !globalThis.crypto?.randomUUID) globalThis.crypto = (await import("node:crypto")).webcrypto;

const { initProgressView } = await import("../progressView.js");
const { chromeStorageAdapter: adapter } = await import("../lib/storageAdapter.js");
const { saveConnection } = await import("../lib/connection.js");
const { getConnectionId } = await import("../lib/authState.js");
const { createProgressionStore, CONFIG_KEY } = await import("../lib/progression/store.js");
const { PULSE_CACHE_KEY, PULSE_CACHE_SCHEMA } = await import("../lib/accountData.js");
const { addDays } = await import("../lib/progression/dateKeys.js");
const { createProjectStore } = await import("../lib/projectStore.js");
const { DETAIL_KEY, DETAIL_SCHEMA } = await import("../lib/activityDetail.js");
const { MEMORY_KEY, MEMORY_SCHEMA } = await import("../lib/repoMemory.js");
const { METRICS } = await import("../lib/progression/metricContract.js");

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
const T0 = "2026-07-09";
// Active every other day for a year, so every window has data and a baseline.
const yearMap = () => {
  const m = {};
  for (let i = 0; i < 400; i++) m[addDays(TODAY, -i)] = { count: i % 2 === 0 ? 3 : 0 };
  return m;
};
async function boot({ connect = true, cache = true, tracked = true, viewer = "u1", owner = "u1", dayMap = yearMap() } = {}) {
  await settle(100);
  const w = setup();
  if (connect) await saveConnection(adapter, "ghp_abcdefgh12345678", { scopes: ["read:user"] });
  if (connect && cache) await adapter.set({ [PULSE_CACHE_KEY]: { schemaVersion: PULSE_CACHE_SCHEMA, connectionId: await getConnectionId(adapter), viewerId: viewer, asOfDateKey: TODAY, dayMap, grid: [], lastPushedRepos: [], fetchedAt: new Date(NOW).toISOString() } });
  if (tracked) await createProgressionStore(adapter).sync({ userId: owner, dayMap: { [T0]: { count: 1 } }, todayKey: T0, now: new Date(`${T0}T10:00:00Z`) });
  initProgressView(adapter);
  await waitFor(() => !w.el("pg-empty").hidden || !w.el("pg-body").hidden, "first render");
  return w;
}

await test("not connected: a plain prompt, no body", async () => {
  const w = await boot({ connect: false });
  assert.equal(w.el("pg-body").hidden, true);
  assert.match(w.el("pg-empty-text").textContent, /Connect GitHub in Settings/);
});

await test("connected but no cache yet: asks the user to open Pulse", async () => {
  const w = await boot({ cache: false });
  assert.match(w.el("pg-empty-text").textContent, /Open Pulse once/);
  assert.equal(w.el("pg-body").hidden, true);
});

await test("cache but progression not started: says it starts with the first refresh", async () => {
  const w = await boot({ tracked: false });
  assert.match(w.el("pg-empty-text").textContent, /starts with your first refresh/);
});

await test("another account's XP is never shown; the message points at Settings", async () => {
  const w = await boot({ viewer: "u2", owner: "u1" });
  assert.equal(w.el("pg-body").hidden, true);
  assert.match(w.el("pg-empty-text").textContent, /another GitHub account/);
  assert.ok(!/Level/.test(w.el("pg-level").textContent));
});

await test("a tracked account renders level, week, streaks, completion, four windows and the footer", async () => {
  const w = await boot();
  assert.equal(w.el("pg-body").hidden, false);
  assert.equal(w.el("pg-empty").hidden, true);
  assert.match(w.el("pg-level").textContent, /^Level \d+$/);
  assert.match(w.el("pg-xp-text").textContent, /^\d+ \/ \d+ XP$/);
  assert.match(w.el("pg-week").textContent, /^\d+ \/ 3 active days/);
  assert.match(w.el("pg-completion").textContent, /^\d+ of \d+ weeks$/);
  const rows = [...w.el("pg-windows").innerHTML.matchAll(/pg-win-label">([^<]+)</g)].map((m) => m[1]);
  assert.deepEqual(rows, ["7 days", "30 days", "90 days", "1 year"]);
  assert.match(w.el("pg-about").textContent, /^Tracking since 9 Jul 2026/);
  assert.equal(w.el("pg-daily-row").hidden, true); // daily streak is opt-in
  const bars = w.el("pg-series").innerHTML.match(/<i /g) || [];
  assert.equal(bars.length, 12);
});

await test("trend text: a year of data compares 7/30/90 days but never fakes a 1-year comparison", async () => {
  const w = await boot();
  const trends = [...w.el("pg-windows").innerHTML.matchAll(/pg-win-trend">([^<]+)</g)].map((m) => m[1]);
  assert.equal(trends.length, 4);
  // 400 days of data: 365*2 is not covered, so the year says so instead of inventing a number.
  assert.equal(trends[3], "not enough history yet");
  for (const t of trends.slice(0, 3)) assert.ok(!/NaN|Infinity|undefined/.test(t), t);
});

await test("short history: every window is honest (no NaN/Infinity, 'partial' flagged)", async () => {
  const w = await boot({ dayMap: { [TODAY]: { count: 2 }, [addDays(TODAY, -1)]: { count: 1 } } });
  const html = w.el("pg-windows").innerHTML;
  assert.ok(!/NaN|Infinity|undefined|null/.test(html), html);
  assert.ok(html.includes("partial"));
  assert.equal(w.el("pg-completion").textContent, "–");
});

await test("daily streak row appears only when the user enabled it", async () => {
  const w = await boot();
  const store = createProgressionStore(adapter);
  await store.setConfig({ dailyEnabled: true }, { todayKey: TODAY });
  await waitFor(() => !w.el("pg-daily-row").hidden, "daily row shown");
  assert.match(w.el("pg-daily-streak").textContent, /^\d+\+? \(best \d+\+?\)$/);
});

await test("repaints when the cache changes (a worker refresh) without any message from the popup", async () => {
  const w = await boot();
  const before = w.el("pg-windows").innerHTML;
  const cur = (await adapter.get([PULSE_CACHE_KEY]))[PULSE_CACHE_KEY];
  const dm = { ...cur.dayMap };
  for (let i = 0; i < 7; i++) dm[addDays(TODAY, -i)] = { count: 50 };
  await adapter.set({ [PULSE_CACHE_KEY]: { ...cur, dayMap: dm } });
  await waitFor(() => w.el("pg-windows").innerHTML !== before, "repaint");
  assert.match(w.el("pg-windows").innerHTML, /350 contributions/);
});

await test("a goal change repaints the target (config key triggers render)", async () => {
  const w = await boot();
  await createProgressionStore(adapter).setConfig({ weeklyTarget: 5 }, { todayKey: TODAY });
  await waitFor(() => /\/ 5 active days/.test(w.el("pg-week").textContent) || /\/ 3 active days/.test(w.el("pg-week").textContent), "week text");
  // A target change starts next Monday (D-18): this week keeps 3, and the stored goal is 5.
  assert.match(w.el("pg-week").textContent, /\/ 3 active days/);
  assert.equal(w.store[CONFIG_KEY].weeklyTarget, 5);
});

await test("the view never talks to GitHub or the worker (read-only, no messages)", async () => {
  const w = await boot();
  await settle(60);
  assert.ok(Array.isArray(w.sent), "fake world exposes sent messages");
  assert.equal(w.sent.length, 0);
});

await test("dynamic text is escaped: a hostile ledger reason cannot inject markup", async () => {
  const w = await boot();
  const store = createProgressionStore(adapter);
  const st = await store.getState();
  st.ledger.push({ key: "x", ruleId: "<img src=x onerror=alert(1)>", ruleVersion: 2, amount: 5, occurredOn: T0, awardedAt: new Date(NOW).toISOString() });
  await adapter.set({ gsProgression: st });
  await waitFor(() => /&lt;img/.test(w.el("pg-recent").innerHTML), "hostile entry rendered, escaped");
  assert.ok(!/<img/.test(w.el("pg-recent").innerHTML));
});


async function withProjects({ enabled, detail = true, memory = false, link = true } = {}) {
  const w = await boot();
  const cid = await getConnectionId(adapter);
  const ps = createProjectStore(adapter);
  await ps.create("alpha", "alpha", "me/alpha");
  await ps.create("beta", "beta", "me/beta");
  if (link) await ps.linkRepoIds([{ id: "alpha", repoId: "R_alpha1" }, { id: "beta", repoId: "R_beta22" }]);
  await createProgressionStore(adapter).setConfig({ enrichmentEnabled: enabled }, { todayKey: TODAY });
  if (detail) await adapter.set({ [DETAIL_KEY]: { schemaVersion: DETAIL_SCHEMA, connectionId: cid, viewerId: "u1", asOfDateKey: TODAY, fetchedAt: new Date(NOW).toISOString(), window: { fromKey: addDays(TODAY, -13), toKey: addDays(TODAY, 1) }, repos: { R_alpha1: { name: "me/alpha", priv: false, fork: false }, R_beta22: { name: null, priv: true, fork: false } }, units: [{ d: addDays(TODAY, -1), r: "R_alpha1", c: 2, p: 0, v: 0, i: 0 }, { d: TODAY, r: "R_alpha1", c: 1, p: 0, v: 0, i: 0 }, { d: addDays(TODAY, -2), r: "R_beta22", c: 1, p: 0, v: 0, i: 0 }], coverage: { state: "verified", listedCommits: 4, totalCommits: 4, restricted: 0, reasons: [] } } });
  if (memory) await adapter.set({ [MEMORY_KEY]: { schemaVersion: MEMORY_SCHEMA, connectionId: cid, viewerId: "u1", updatedAt: "x", records: { R_alpha1: { observedFromKey: addDays(TODAY, -13), observedThroughKey: TODAY, lastActiveKey: TODAY }, R_beta22: { observedFromKey: addDays(TODAY, -13), observedThroughKey: TODAY, lastActiveKey: addDays(TODAY, -2) } } } });
  await settle(40);
  w.world = w;
  return w;
}

await test("Projects card, repo activity OFF: explains how to turn it on, no rows, no zeros", async () => {
  const w = await withProjects({ enabled: false, detail: false });
  assert.match(w.el("pg-proj-status").textContent, /Turn on Repo-aware XP/);
  assert.equal(w.el("pg-proj-list").innerHTML, "");
});

await test("Projects card, ON but nothing read yet: says it is waiting for the next refresh", async () => {
  const w = await withProjects({ enabled: true, detail: false });
  assert.match(w.el("pg-proj-status").textContent, /Waiting for the next refresh/);
});

await test("Projects card, ON with data: names the most active tracked repo by observed commits and lists each project", async () => {
  const w = await withProjects({ enabled: true, memory: true });
  assert.equal(w.el("pg-proj-status").textContent, "Most active: alpha, 3 commits on 2 days in the last 14 days.");
  const rows = w.el("pg-proj-list").innerHTML;
  assert.match(rows, /alpha[\s\S]*3 commits/);
  assert.match(rows, /beta[\s\S]*1 commit</);
  assert.match(w.el("pg-proj-foot").textContent, /not a measure of effort or quality/);
});

await test("Projects card, unmatched project: says it is not matched yet instead of showing zero activity", async () => {
  const w = await withProjects({ enabled: true, link: false });
  assert.match(w.el("pg-proj-list").innerHTML, /Not matched to GitHub yet/);
  assert.match(w.el("pg-proj-status").textContent, /No observed activity in the last 14 days/);
});

await test("Projects card repaints when repo activity arrives in storage (no popup reopen)", async () => {
  const w = await withProjects({ enabled: true, detail: false });
  assert.match(w.el("pg-proj-status").textContent, /Waiting/);
  const cid = await getConnectionId(adapter);
  await adapter.set({ [DETAIL_KEY]: { schemaVersion: DETAIL_SCHEMA, connectionId: cid, viewerId: "u1", asOfDateKey: TODAY, fetchedAt: new Date(NOW).toISOString(), window: { fromKey: addDays(TODAY, -13), toKey: addDays(TODAY, 1) }, repos: { R_alpha1: { name: "me/alpha", priv: false, fork: false } }, units: [{ d: TODAY, r: "R_alpha1", c: 1, p: 0, v: 0, i: 0 }], coverage: { state: "verified", listedCommits: 1, totalCommits: 1, restricted: 0, reasons: [] } } });
  await waitFor(() => /Most active: alpha/.test(w.el("pg-proj-status").textContent), "repaint");
});

await test("About these numbers: one definition per registered metric, rendered from the contract", async () => {
  const w = await boot();
  const html = w.el("pg-defs-list").innerHTML;
  for (const m of Object.values(METRICS)) assert.ok(html.includes(m.label.replace(/&/g, "&amp;")), m.id);
  assert.match(html, /Counted as/, "rates show numerator and denominator");
});

await test("popup.html declares every id the view uses and the new tab button", async () => {
  const html = readFileSync(new URL("../popup.html", import.meta.url), "utf8");
  const ids = [...readFileSync(new URL("../progressView.js", import.meta.url), "utf8").matchAll(/byId\("([^"]+)"\)/g)].map((m) => m[1]);
  assert.ok(ids.length >= 15);
  for (const id of ids) assert.ok(html.includes(`id="${id}"`), `missing #${id}`);
  assert.ok(html.includes('data-tab="progress"') && html.includes('id="tab-progress"'));
});

console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
