// test/background.wiring.test.mjs — the REAL background.js loaded against a fake
// worker `chrome` (storage + alarms + runtime events), real vault, mocked GitHub.
// This was a known gap: nothing exercised the worker's wiring before.
// Run with: node test/background.wiring.test.mjs
import assert from "node:assert/strict";
import { createFakeIndexedDB } from "./helpers/fakeIndexedDB.mjs";
import { jsonResponse } from "./helpers/fakeDom.mjs";

if (!globalThis.crypto?.subtle || !globalThis.crypto?.randomUUID) globalThis.crypto = (await import("node:crypto")).webcrypto;

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok  - ${name}`); }
  catch (e) { failed++; console.error(`FAIL  - ${name}\n        ${e.stack || e.message}`); }
}
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

// ---- a worker-shaped chrome: promise AND callback styles, alarms, runtime events
const store = {};
const alarmsMade = new Map();
const L = { message: [], alarm: [], startup: [], installed: [] };
const sentBroadcasts = [];
const both = (fn) => (...args) => {
  const cb = typeof args[args.length - 1] === "function" ? args.pop() : null;
  const out = fn(...args);
  if (cb) { cb(out); return undefined; }
  return Promise.resolve(out);
};
const pick = (keys) => { const names = keys == null ? Object.keys(store) : Array.isArray(keys) ? keys : typeof keys === "string" ? [keys] : Object.keys(keys); const o = {}; for (const k of names) if (k in store) o[k] = structuredClone(store[k]); return o; };
globalThis.indexedDB = createFakeIndexedDB().indexedDB;
globalThis.chrome = {
  storage: { local: {
    get: both(pick),
    set: both((obj) => { for (const [k, v] of Object.entries(obj)) store[k] = structuredClone(v); }),
    remove: both((keys) => { for (const k of [].concat(keys)) delete store[k]; }),
  } },
  alarms: {
    get: async (n) => alarmsMade.get(n),
    create: async (n, info) => { alarmsMade.set(n, { name: n, ...info }); },
    clear: async (n) => alarmsMade.delete(n),
    onAlarm: { addListener: (fn) => L.alarm.push(fn) },
  },
  runtime: {
    id: "me", lastError: null,
    sendMessage: async (m) => { sentBroadcasts.push(m); },
    onMessage: { addListener: (fn) => L.message.push(fn) },
    onStartup: { addListener: (fn) => L.startup.push(fn) },
    onInstalled: { addListener: (fn) => L.installed.push(fn) },
  },
};

const today = () => new Date().toISOString().slice(0, 10);
const calls = { graphql: 0, repos: 0 };
globalThis.fetch = async (url) => {
  const u = String(url);
  if (u === "https://api.github.com/graphql") {
    calls.graphql++;
    return jsonResponse({ data: { viewer: { id: "U_9", contributionsCollection: { contributionCalendar: { weeks: [{ contributionDays: [{ date: today(), contributionCount: 2 }] }] } } } } });
  }
  if (u.includes("/user/repos")) { calls.repos++; return jsonResponse([]); }
  throw new Error(`Unhandled mock URL: ${u}`);
};

const { chromeStorageAdapter: adapter } = await import("../lib/storageAdapter.js");
const { saveConnection } = await import("../lib/connection.js");
const { REFRESH_ALARM, REFRESH_PERIOD_MINUTES, REFRESH_MESSAGE, SYNC_PROGRESSION_MESSAGE } = await import("../lib/refreshRunner.js");
const { ALARM_NAME: DEVICE_ALARM } = await import("../lib/deviceFlowRunner.js");
const { PULSE_CACHE_KEY } = await import("../lib/accountData.js");
const { PROGRESSION_KEY } = await import("../lib/progression/store.js");

await saveConnection(adapter, "ghp_abcdefgh12345678", { scopes: ["read:user"] });
await import("../background.js"); // registers everything at top level, once per process
await tick();

/** Sends a message the way Chrome does; resolves with what the worker answered. */
function send(msg, sender = { id: "me" }) {
  return new Promise((resolve) => {
    let answered = false;
    const respond = (r) => { answered = true; resolve({ kept: true, response: r }); };
    const results = L.message.map((fn) => fn(msg, sender, respond));
    if (!results.includes(true)) resolve({ kept: false, response: undefined });
    else setTimeout(() => !answered && resolve({ kept: true, response: "NO-RESPONSE" }), 3000);
  });
}
const fire = (name) => Promise.all(L.alarm.map((fn) => fn({ name })));
const forgetCache = () => { delete store[PULSE_CACHE_KEY]; delete store.gsRefreshState; };

await test("every listener is registered synchronously at top level", () => {
  assert.equal(L.message.length, 1);
  assert.equal(L.alarm.length, 1);
  assert.equal(L.startup.length, 1);
  assert.equal(L.installed.length, 1);
});

await test("the refresh alarm is armed on worker start: every 3 h, first after 15 min", () => {
  assert.deepEqual(alarmsMade.get(REFRESH_ALARM), { name: REFRESH_ALARM, delayInMinutes: 15, periodInMinutes: REFRESH_PERIOD_MINUTES });
});

await test("a refresh message gets an async answer, writes the cache and pays XP — with the popup closed (no popup code involved)", async () => {
  const { kept, response } = await send({ type: REFRESH_MESSAGE, manual: true });
  assert.equal(kept, true, "must return true to keep the channel open for the async answer");
  assert.equal(response.status, "ok");
  assert.equal(store[PULSE_CACHE_KEY].viewerId, "U_9");
  assert.ok(store[PROGRESSION_KEY].ledger.length > 0, "XP was paid by the worker");
  assert.deepEqual([calls.graphql, calls.repos], [1, 1]);
});

await test("a non-manual message honours the TTL: no second request while the cache is fresh", async () => {
  const { response } = await send({ type: REFRESH_MESSAGE });
  assert.equal(response.status, "fresh");
  assert.deepEqual([calls.graphql, calls.repos], [1, 1]);
});

await test("messages from another extension or page are ignored", async () => {
  const { kept } = await send({ type: REFRESH_MESSAGE, manual: true }, { id: "someone-else" });
  assert.equal(kept, false);
  assert.equal(calls.graphql, 1);
});

await test("the refresh alarm runs the refresher (with the alarm's TTL); the device-flow alarm does not", async () => {
  forgetCache();
  await fire(DEVICE_ALARM);
  await tick(30);
  assert.equal(calls.graphql, 1, "the device-flow poll alarm must not refresh Pulse");
  await fire(REFRESH_ALARM);
  await tick(30);
  assert.equal(calls.graphql, 2);
  assert.ok(store[PULSE_CACHE_KEY]);
  await fire(REFRESH_ALARM);
  await tick(30);
  assert.equal(calls.graphql, 2, "an alarm firing right after a refresh is a no-op");
});

await test("browser startup re-arms a lost alarm and refreshes only if the data is old", async () => {
  alarmsMade.clear();
  await Promise.all(L.startup.map((fn) => fn()));
  await tick(30);
  assert.ok(alarmsMade.has(REFRESH_ALARM), "alarm re-armed");
  assert.equal(calls.graphql, 2, "fresh cache: startup does not hit GitHub");
  forgetCache();
  await Promise.all(L.startup.map((fn) => fn()));
  await tick(30);
  assert.equal(calls.graphql, 3);
});

await test("install/update re-arms the alarm", async () => {
  alarmsMade.clear();
  await Promise.all(L.installed.map((fn) => fn()));
  await tick(30);
  assert.ok(alarmsMade.has(REFRESH_ALARM));
});

await test("a 401 is answered as auth-failed, flags the token, and the next background refresh stays quiet", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => (String(url).endsWith("/graphql") ? jsonResponse({}, { status: 401, statusText: "Unauthorized" }) : jsonResponse([]));
  const { response } = await send({ type: REFRESH_MESSAGE, manual: true });
  assert.equal(response.status, "auth-failed");
  assert.equal(store.ghTokenAuthFailed, true);
  globalThis.fetch = realFetch;
  const before = calls.graphql;
  forgetCache();
  await fire(REFRESH_ALARM);
  await tick(30);
  assert.equal(calls.graphql, before, "a token already known to be dead is not retried by the alarm");
  await saveConnection(adapter, "ghp_abcdefgh12345678", { scopes: ["read:user"] }); // reconnect clears the flag
});

await test("sync-progression answers without any network request", async () => {
  await send({ type: REFRESH_MESSAGE, manual: true });
  const before = [calls.graphql, calls.repos];
  const { response } = await send({ type: SYNC_PROGRESSION_MESSAGE });
  assert.equal(response.status, "ok");
  assert.deepEqual([calls.graphql, calls.repos], before);
});

await test("baseline messages are routed to the baseline runner and answered asynchronously; a bad identity answer stores nothing", async () => {
  const { BASELINE_START_MESSAGE, BASELINE_CANCEL_MESSAGE, BASELINE_RESUME_MESSAGE } = await import("../lib/baselineRunner.js");
  const started = await send({ type: BASELINE_START_MESSAGE });
  assert.equal(started.kept, true);
  assert.equal(started.response.status, "error", "the mock's identity answer has no account creation date, so the baseline refuses to start");
  assert.equal(store.gsHistory, undefined, "nothing is written for a refused baseline");
  assert.equal((await send({ type: BASELINE_CANCEL_MESSAGE })).kept, true);
  assert.equal((await send({ type: BASELINE_RESUME_MESSAGE })).response.status, "nothing");
  assert.equal((await send({ type: BASELINE_START_MESSAGE }, { id: "someone-else" })).kept, false, "other senders are ignored");
});

await test("the refresh alarm and browser startup both try to resume a baseline (and do nothing when none is unfinished)", async () => {
  const before = calls.graphql;
  await fire(REFRESH_ALARM);
  await Promise.all(L.startup.map((fn) => fn()));
  await tick(30);
  assert.ok(calls.graphql - before <= 2, "only refreshes may use the network; an absent baseline costs nothing");
  assert.equal(store.gsHistory, undefined);
});

await test("the device-flow messages still work (status query answered asynchronously)", async () => {
  const { kept, response } = await send({ type: "gitstreak:query-device-flow-status" });
  assert.equal(kept, true);
  assert.ok(response !== "NO-RESPONSE");
});

console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
