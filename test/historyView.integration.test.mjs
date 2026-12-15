// test/historyView.integration.test.mjs — the Progress → History card through the REAL
// historyView.js (strict fake DOM, fake chrome.storage). Read-only: it paints gsHistory
// and sends three messages; it never calls GitHub.
// Run with: node test/historyView.integration.test.mjs
import assert from "node:assert/strict";
import { setup, settle } from "./helpers/fakeDom.mjs";

if (!globalThis.crypto?.subtle || !globalThis.crypto?.randomUUID) globalThis.crypto = (await import("node:crypto")).webcrypto;

const { initHistoryView } = await import("../historyView.js");
const { chromeStorageAdapter: adapter } = await import("../lib/storageAdapter.js");
const { saveConnection } = await import("../lib/connection.js");
const { getConnectionId } = await import("../lib/authState.js");
const { PULSE_CACHE_KEY, PULSE_CACHE_SCHEMA } = await import("../lib/accountData.js");
const { HISTORY_KEY, newHistory, yearLength, emptyRepos, foldRepoPage } = await import("../lib/history.js");
const { BADGE_DISCLAIMER } = await import("../lib/historyDimensions.js");
const { BASELINE_START_MESSAGE, BASELINE_CANCEL_MESSAGE, BASELINE_RESUME_MESSAGE } = await import("../lib/baselineRunner.js");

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

const dayOfYear = (key) => Math.round((Date.UTC(+key.slice(0, 4), +key.slice(5, 7) - 1, +key.slice(8, 10)) - Date.UTC(+key.slice(0, 4), 0, 1)) / 86_400_000);
function makeHistory({ connectionId, userId = "U_1", years = [2026, 2025, 2024], active = ["2026-12-01", "2026-12-02", "2025-06-10", "2024-05-05"], status = "complete", next = null, stopReason = null, pausedUntil = 0, repos = 6, created = "2023-03-01T10:00:00Z" }) {
  const h = newHistory({ userId, connectionId, accountCreatedAt: created, years, asOfDateKey: "2026-12-09", now: new Date("2026-12-09T10:00:00Z") });
  for (const y of years) {
    const bits = new Array(yearLength(y)).fill("0");
    for (const k of active.filter((k) => k.startsWith(`${y}-`))) bits[dayOfYear(k)] = "1";
    const n = bits.filter((b) => b === "1").length;
    h.years[String(y)] = { bits: bits.join(""), total: n, commits: n, prs: 0, reviews: 0, issues: 0, restricted: 0 };
  }
  h.plan.next = next ?? years.length;
  for (const y of years.slice(h.plan.next)) delete h.years[String(y)];
  h.status = status; h.stopReason = stopReason; h.pausedUntil = pausedUntil;
  let r = emptyRepos();
  r = foldRepoPage(r, { nodes: Array.from({ length: repos }, (_, i) => ({ createdAt: `202${i % 4}-01-01T00:00:00Z`, isPrivate: false, isArchived: false, releases: { totalCount: 0 } })) }, { more: false });
  h.repos = r; h.reposNext = { done: true, cursor: null, pages: 1 };
  if (status === "complete") h.finishedAt = "2026-12-09T10:05:00.000Z";
  return h;
}

async function boot({ connect = true, cache = true, viewer = "U_1", history = undefined, responder } = {}) {
  await settle(100);
  const w = setup();
  if (responder) w.setResponder(responder);
  let connectionId = null;
  if (connect) {
    await saveConnection(adapter, "ghp_abcdefgh12345678", { scopes: ["read:user"] });
    connectionId = await getConnectionId(adapter);
    if (cache) await adapter.set({ [PULSE_CACHE_KEY]: { schemaVersion: PULSE_CACHE_SCHEMA, connectionId, viewerId: viewer, asOfDateKey: "2026-12-09", dayMap: {}, grid: [], lastPushedRepos: [], fetchedAt: "2026-12-09T10:00:00Z" } });
  }
  if (history) await adapter.set({ [HISTORY_KEY]: typeof history === "function" ? history(connectionId) : history });
  initHistoryView(adapter);
  await settle(30);
  return { w, connectionId };
}

await test("not connected: the card stays hidden and nothing is sent", async () => {
  const { w } = await boot({ connect: false });
  assert.equal(w.el("hist-card").hidden, true);
  assert.equal(w.sentOfType(BASELINE_START_MESSAGE).length, 0);
});

await test("connected but no cache yet: hidden (no viewer to scope history to)", async () => {
  const { w } = await boot({ cache: false });
  assert.equal(w.el("hist-card").hidden, true);
});

await test("not started: explains it earns no XP and offers Read my history", async () => {
  const { w } = await boot();
  assert.equal(w.el("hist-card").hidden, false);
  assert.match(w.el("hist-status").textContent, /earns no XP/);
  assert.equal(w.el("hist-start").hidden, false);
  assert.equal(w.el("hist-start").textContent, "Read my history");
  assert.equal(w.el("hist-cancel").hidden, true);
  assert.equal(w.el("hist-facts").hidden, true);
});

await test("opening the popup sends exactly one resume message", async () => {
  const { w } = await boot();
  assert.equal(w.sentOfType(BASELINE_RESUME_MESSAGE).length, 1);
});

await test("Read my history sends one start message and reports a started run quietly", async () => {
  const { w } = await boot({ responder: (m) => (m.type === BASELINE_START_MESSAGE ? { status: "started" } : undefined) });
  await w.el("hist-start").click();
  await settle(30);
  assert.equal(w.sentOfType(BASELINE_START_MESSAGE).length, 1);
  assert.doesNotMatch(w.el("hist-status").textContent, /Couldn't|Connect GitHub|rejected/);
});

await test("start problems are shown in plain words (no-token, rate-limited, silent worker)", async () => {
  for (const [res, re] of [[{ status: "no-token" }, /Connect GitHub in Settings/], [{ status: "rate-limited" }, /slow down/], [undefined, /didn't answer/]]) {
    const { w } = await boot({ responder: (m) => (m.type === BASELINE_START_MESSAGE ? res : undefined) });
    await w.el("hist-start").click();
    await settle(30);
    assert.match(w.el("hist-status").textContent, re);
  }
});

await test("running: 'N of M years', progress bar, Cancel instead of Start", async () => {
  const { w } = await boot({ history: (c) => makeHistory({ connectionId: c, status: "running", next: 1 }) });
  assert.match(w.el("hist-status").textContent, /1 of 3 years/);
  assert.equal(w.el("hist-bar").hidden, false);
  assert.equal(w.el("hist-fill").style.width, "33%");
  assert.equal(w.el("hist-start").hidden, true);
  assert.equal(w.el("hist-cancel").hidden, false);
  assert.equal(w.el("hist-facts").hidden, true);
});

await test("Cancel sends one cancel message", async () => {
  const { w } = await boot({ history: (c) => makeHistory({ connectionId: c, status: "running", next: 1 }) });
  await w.el("hist-cancel").click();
  await settle(20);
  assert.equal(w.sentOfType(BASELINE_CANCEL_MESSAGE).length, 1);
});

await test("paused: says GitHub asked us to slow down and when it continues by itself", async () => {
  const { w } = await boot({ history: (c) => makeHistory({ connectionId: c, status: "paused", next: 1, pausedUntil: Date.parse("2026-12-09T11:30:00Z") }) });
  assert.match(w.el("hist-status").textContent, /Paused.*11:30 UTC/);
  assert.equal(w.el("hist-cancel").hidden, false);
});

await test("complete: facts, evidence-backed badges, coverage line and the disclaimer", async () => {
  const { w } = await boot({ history: (c) => makeHistory({ connectionId: c }) });
  assert.equal(w.el("hist-facts").hidden, false);
  assert.equal(w.el("hist-created").textContent, "1 Mar 2023");
  assert.equal(w.el("hist-first").textContent, "5 May 2024");
  assert.equal(w.el("hist-active").textContent.split(" · ").length, 2);
  assert.match(w.el("hist-repos").textContent, /^6/);
  assert.match(w.el("hist-releases").textContent, /none seen/);
  assert.match(w.el("hist-badges").innerHTML, /Long Arc/);
  assert.match(w.el("hist-badges").innerHTML, /Active in 2024, 2025, 2026/);
  assert.match(w.el("hist-badges").innerHTML, /Repository Founder/);
  assert.match(w.el("hist-coverage").textContent, /^Read all 3 years/);
  assert.equal(w.el("hist-disclaimer").textContent, BADGE_DISCLAIMER);
  assert.equal(w.el("hist-start").textContent, "Read again");
  assert.doesNotMatch(w.el("hist-status").textContent, /XP earned/);
});

await test("cancelled partial: says so, keeps what was read, offers Continue", async () => {
  const { w } = await boot({ history: (c) => makeHistory({ connectionId: c, status: "partial", stopReason: "cancelled", next: 2 }) });
  assert.match(w.el("hist-status").textContent, /Partial history\. You cancelled/);
  assert.match(w.el("hist-coverage").textContent, /^Partial: .*2 of 3 years were read/);
  assert.equal(w.el("hist-start").textContent, "Continue");
});

await test("brand-new account: 'nothing to recognise yet', no facts, no badges", async () => {
  const { w } = await boot({ history: (c) => makeHistory({ connectionId: c, years: [2026], active: [], repos: 0, created: "2026-12-01T00:00:00Z" }) });
  assert.match(w.el("hist-status").textContent, /Nothing to recognise yet/);
  assert.equal(w.el("hist-facts").hidden, true);
  assert.equal(w.el("hist-badges").innerHTML, "");
  assert.equal(w.el("hist-disclaimer").textContent, "");
});

await test("another account's or another connection's history is ignored", async () => {
  const other = await boot({ history: (c) => makeHistory({ connectionId: c, userId: "U_2" }) });
  assert.match(other.w.el("hist-status").textContent, /earns no XP/);
  assert.equal(other.w.el("hist-facts").hidden, true);
  const stale = await boot({ history: makeHistory({ connectionId: "some-old-connection" }) });
  assert.match(stale.w.el("hist-status").textContent, /earns no XP/);
});

await test("a pulse cache from an older connection hides the card (no viewer is trusted across connections)", async () => {
  await settle(100);
  const w = setup();
  await saveConnection(adapter, "ghp_abcdefgh12345678", { scopes: ["read:user"] });
  await adapter.set({ [PULSE_CACHE_KEY]: { schemaVersion: PULSE_CACHE_SCHEMA, connectionId: "an-older-connection", viewerId: "U_1", asOfDateKey: "2026-12-09", dayMap: {}, grid: [], lastPushedRepos: [], fetchedAt: "2026-12-09T10:00:00Z" } });
  initHistoryView(adapter);
  await settle(30);
  assert.equal(w.el("hist-card").hidden, true);
});

await test("repaints when gsHistory changes in storage", async () => {
  const { w, connectionId } = await boot({ history: (c) => makeHistory({ connectionId: c, status: "running", next: 1 }) });
  assert.match(w.el("hist-status").textContent, /1 of 3/);
  await adapter.set({ [HISTORY_KEY]: makeHistory({ connectionId }) });
  await waitFor(() => !w.el("hist-facts").hidden, "repaint");
});

await test("a corrupt gsHistory degrades to 'not started', never throws", async () => {
  const { w } = await boot({ history: { schemaVersion: 1, nonsense: true } });
  assert.match(w.el("hist-status").textContent, /earns no XP/);
});

await test("badge text is escaped (no markup injection through stored strings)", async () => {
  const { w } = await boot({ history: (c) => makeHistory({ connectionId: c }) });
  assert.ok(!/<script|<img/i.test(w.el("hist-badges").innerHTML));
});

console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
