// test/pulseRefresh.integration.test.mjs — Phase 2 from the popup's side: the
// REAL pulseView.js asking a worker (the real refresh runner, test/helpers/
// fakeWorker.mjs) instead of fetching itself. Clock pinned to 2026-07-15 12:00Z.
// Run with: node test/pulseRefresh.integration.test.mjs
import assert from "node:assert/strict";
import { mock } from "node:test";
import { setup, settle, jsonResponse } from "./helpers/fakeDom.mjs";
import { attachWorker } from "./helpers/fakeWorker.mjs";

if (!globalThis.crypto?.subtle || !globalThis.crypto?.randomUUID) globalThis.crypto = (await import("node:crypto")).webcrypto;

const { initPulseView } = await import("../pulseView.js");
const { initToast } = await import("../toast.js");
const { chromeStorageAdapter: adapter } = await import("../lib/storageAdapter.js");
const { saveConnection } = await import("../lib/connection.js");
const { getConnectionId } = await import("../lib/authState.js");
const { PULSE_CACHE_KEY, PULSE_CACHE_SCHEMA } = await import("../lib/accountData.js");
const { REFRESH_MESSAGE } = await import("../lib/refreshRunner.js");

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
const NOW = Date.parse("2026-07-15T12:00:00Z");
mock.timers.enable({ apis: ["Date"], now: NOW });

const DAY = (date, contributionCount) => ({ date, contributionCount });
function mockGitHub({ graphql } = {}) {
  const calls = { graphql: 0, repos: 0 };
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.endsWith("/graphql")) { calls.graphql++; return graphql ? graphql(calls.graphql) : jsonResponse({ data: { viewer: { id: "u1", contributionsCollection: { contributionCalendar: { weeks: [{ contributionDays: [DAY("2026-07-14", 2), DAY("2026-07-15", 1)] }] } } } } }); }
    if (u.includes("/user/repos")) { calls.repos++; return jsonResponse([{ full_name: "me/alpha", private: false, pushed_at: "2026-07-14T10:00:00Z", html_url: "https://github.com/me/alpha" }]); }
    throw new Error(`Unhandled mock URL: ${u}`);
  };
  return calls;
}
async function boot({ seed, init = true, worker = true } = {}) {
  await settle(150); // let the previous test's view finish before the world is replaced
  const w = setup();
  const runner = worker ? attachWorker(w) : null;
  initToast();
  await saveConnection(adapter, "ghp_abcdefgh12345678", { scopes: ["read:user"] });
  if (seed) await adapter.set({ [PULSE_CACHE_KEY]: { schemaVersion: PULSE_CACHE_SCHEMA, connectionId: await getConnectionId(adapter), viewerId: "u1", ...seed } });
  if (init) initPulseView();
  return { w, runner };
}
const rendered = (w) => !w.el("pulse-calendar-wrap").hidden;
const FRESH = { asOfDateKey: "2026-07-15", dayMap: { "2026-07-14": { count: 2 } }, grid: [], lastPushedRepos: [{ fullName: "me/cached-repo", isPrivate: false, pushedAt: "2026-07-01T00:00:00Z" }], fetchedAt: new Date(NOW - 60_000).toISOString() };

await test("opening the popup with fresh data sends no message at all", async () => {
  const calls = mockGitHub();
  const { w } = await boot({ seed: FRESH });
  await waitFor(() => rendered(w), "render");
  await settle(60);
  assert.equal(w.sentOfType(REFRESH_MESSAGE).length, 0);
  assert.equal(calls.graphql, 0);
});

await test("opening with a stale cache asks the worker once (not manual), and the data arrives", async () => {
  mockGitHub();
  const { w } = await boot({ seed: { ...FRESH, fetchedAt: new Date(NOW - 3 * 3600_000).toISOString() } });
  await waitFor(() => w.el("pulse-last-pushed").hidden === false && /alpha/.test(w.el("plp-list").innerHTML), "fresh data rendered");
  const sent = w.sentOfType(REFRESH_MESSAGE);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].manual, false);
});

await test("the Update click asks for a MANUAL refresh", async () => {
  mockGitHub();
  const { w } = await boot({ seed: FRESH });
  await waitFor(() => rendered(w), "render");
  await w.el("pulse-refresh-btn").dispatch("click");
  await waitFor(() => w.sentOfType(REFRESH_MESSAGE).some((m) => m.manual === true), "manual message");
  await waitFor(() => /alpha/.test(w.el("plp-list").innerHTML), "rendered the fetched list");
});

await test("a refresh done by the worker while the popup is OPEN (alarm) repaints it without any request from the popup", async () => {
  mockGitHub();
  const { w, runner } = await boot({ seed: FRESH });
  await waitFor(() => rendered(w), "render");
  assert.match(w.el("plp-list").innerHTML, /cached-repo/);
  const sentBefore = w.sent.length;
  await runner.run({ reason: "alarm", force: true }); // the alarm fires in the worker
  await waitFor(() => /alpha/.test(w.el("plp-list").innerHTML), "repaint from storage.onChanged");
  assert.equal(w.sent.length, sentBefore, "the popup sent nothing");
});

await test("another connection's cache written to storage is not painted", async () => {
  mockGitHub();
  const { w } = await boot({ seed: FRESH });
  await waitFor(() => rendered(w), "render");
  await adapter.set({ [PULSE_CACHE_KEY]: { schemaVersion: PULSE_CACHE_SCHEMA, connectionId: "SOMEONE-ELSE", asOfDateKey: "2026-07-15", dayMap: {}, grid: [], lastPushedRepos: [{ fullName: "other/secret-repo" }], fetchedAt: new Date(NOW).toISOString() } });
  await settle(60);
  assert.ok(!w.el("plp-list").innerHTML.includes("secret-repo"));
});

await test("a token flagged by the worker updates the Settings badge (auth-changed) without the popup fetching", async () => {
  mockGitHub();
  const { w } = await boot({ seed: FRESH });
  w.watch("gitstreak:auth-changed");
  await waitFor(() => rendered(w), "render");
  const before = w.events.length;
  await adapter.set({ ghTokenAuthFailed: true });
  await waitFor(() => w.events.length === before + 1, "auth-changed");
});

await test("RATE LIMIT: Update during a backoff shows when data will refresh, sends no request, keeps the cache on screen", async () => {
  const until = NOW + 30 * 60_000;
  const calls = mockGitHub({ graphql: () => jsonResponse({}, { status: 403, statusText: "Forbidden", headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(until / 1000) } }) });
  const { w } = await boot({ seed: FRESH });
  await waitFor(() => rendered(w), "render");
  await w.el("pulse-refresh-btn").dispatch("click");
  await waitFor(() => /rate-limiting/.test(w.el("pulse-status").textContent), "rate-limit status");
  assert.equal(w.el("pulse-status").classList.contains("error"), true);
  await w.el("pulse-refresh-btn").dispatch("click");
  await settle(60);
  assert.equal(calls.graphql, 1, "the second click is blocked by the stored backoff");
  assert.match(w.el("plp-list").innerHTML, /cached-repo/);
  assert.equal(w.el("pulse-refresh-btn").disabled, false);
});

await test("an unreachable worker: a clear message, the cache stays, the button recovers", async () => {
  mockGitHub();
  const { w } = await boot({ seed: { ...FRESH, fetchedAt: new Date(NOW - 3 * 3600_000).toISOString() }, worker: false });
  w.chrome.runtime.sendMessage = async () => { throw new Error("Could not establish connection."); };
  await waitFor(() => /background refresher/.test(w.el("pulse-status").textContent), "error status");
  assert.match(w.el("plp-list").innerHTML, /cached-repo/);
  assert.equal(w.el("pulse-refresh-btn").disabled, false);
});

await test("a worker that answers nothing is handled like an unreachable one", async () => {
  mockGitHub();
  const { w } = await boot({ seed: { ...FRESH, fetchedAt: new Date(NOW - 3 * 3600_000).toISOString() }, worker: false });
  await waitFor(() => /background refresher/.test(w.el("pulse-status").textContent), "error status"); // responder returns undefined
  assert.equal(w.el("pulse-refresh-btn").disabled, false);
});

await test("a cache stamped by a NEWER build is ignored and replaced (downgrade safety)", async () => {
  mockGitHub();
  const { w } = await boot({ seed: { ...FRESH, schemaVersion: PULSE_CACHE_SCHEMA + 5, lastPushedRepos: [{ fullName: "future/format" }] } });
  await waitFor(() => /alpha/.test(w.el("plp-list").innerHTML), "replaced by a fresh fetch");
  assert.ok(!w.el("plp-list").innerHTML.includes("future/format"));
  assert.equal(w.store[PULSE_CACHE_KEY].schemaVersion, PULSE_CACHE_SCHEMA);
});

console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
