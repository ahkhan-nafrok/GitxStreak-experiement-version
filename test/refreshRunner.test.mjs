// test/refreshRunner.test.mjs — lib/refreshRunner.js with every side effect faked
// (storage, token, GitHub, clock). Run with: node test/refreshRunner.test.mjs
import assert from "node:assert/strict";
import { makeAdapter } from "./helpers/memoryAdapter.mjs";
import { GitHubAuthError, GitHubRateLimitError } from "../lib/github.js";
import { NetworkError } from "../lib/net.js";
import { PULSE_CACHE_KEY, PULSE_CACHE_SCHEMA, cacheBelongsTo } from "../lib/accountData.js";
import { createProgressionStore, PROGRESSION_KEY } from "../lib/progression/store.js";
import { syncProgressionFromPulse } from "../lib/progression/sync.js";
import {
  createRefreshRunner, createRefreshMessageHandler, armRefreshAlarm, isPulseCacheFresh,
  REFRESH_STATE_KEY, REFRESH_ALARM, REFRESH_PERIOD_MINUTES, REFRESH_MESSAGE, SYNC_PROGRESSION_MESSAGE, TTL_MS,
} from "../lib/refreshRunner.js";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok  - ${name}`); }
  catch (e) { failed++; console.error(`FAIL  - ${name}\n        ${e.stack || e.message}`); }
}
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

const T0 = Date.parse("2026-07-15T10:00:00Z"); // a Wednesday, UTC
const MIN = 60_000;

function calendar(todayKey = "2026-07-15", count = 3, viewerId = "U_1") {
  return { viewer: { id: viewerId, contributionsCollection: { contributionCalendar: { weeks: [{ contributionDays: [{ date: todayKey, contributionCount: count }] }] } } } };
}
const REPOS = [{ fullName: "me/a", isPrivate: false, pushedAt: "2026-07-15T09:00:00Z", htmlUrl: "https://github.com/me/a" }];

/** A runner over a fresh store with scriptable GitHub. `world.ms` is the clock. */
function world({ token = "tok", connectionId = "conn-1", graphql, pushed, sync, adapter } = {}) {
  const w = { ms: T0, calls: { graphql: 0, pushed: 0, sync: 0 }, adapter: adapter || makeAdapter() };
  if (connectionId) w.adapter._store.ghConnectionId = connectionId;
  w.runner = createRefreshRunner({
    adapter: w.adapter,
    getToken: async () => token,
    ghGraphQL: async (...a) => { w.calls.graphql++; return graphql ? graphql(w.calls.graphql, ...a) : calendar(); },
    getRecentlyPushedRepos: async (...a) => { w.calls.pushed++; return pushed ? pushed(w.calls.pushed, ...a) : REPOS; },
    syncProgression: async (ad, cache) => { w.calls.sync++; return sync ? sync(ad, cache) : { status: "ok" }; },
    now: () => new Date(w.ms),
  });
  w.cache = () => w.adapter._store[PULSE_CACHE_KEY];
  w.state = () => w.adapter._store[REFRESH_STATE_KEY];
  return w;
}
const seed = (w, over = {}) => { w.adapter._store[PULSE_CACHE_KEY] = { schemaVersion: PULSE_CACHE_SCHEMA, connectionId: "conn-1", viewerId: "U_1", asOfDateKey: "2026-07-15", dayMap: { "2026-07-15": { count: 1 } }, grid: [], lastPushedRepos: REPOS, fetchedAt: new Date(w.ms).toISOString(), ...over }; };

await test("happy path: fetches once, stamps and writes the cache, pays progression, clears the auth flag", async () => {
  const w = world();
  w.adapter._store.ghTokenAuthFailed = true;
  const r = await w.runner.run({ reason: "manual" });
  assert.equal(r.status, "ok");
  assert.equal(r.progression, "ok");
  const c = w.cache();
  assert.equal(c.schemaVersion, PULSE_CACHE_SCHEMA);
  assert.equal(c.connectionId, "conn-1");
  assert.equal(c.viewerId, "U_1");
  assert.equal(c.asOfDateKey, "2026-07-15");
  assert.equal(c.dayMap["2026-07-15"].count, 3);
  assert.deepEqual(c.lastPushedRepos, REPOS);
  assert.equal(c.fetchedAt, new Date(T0).toISOString());
  assert.equal(w.adapter._store.ghTokenAuthFailed, false);
  assert.equal(w.state().lastSuccessAt, c.fetchedAt);
  assert.deepEqual(w.calls, { graphql: 1, pushed: 1, sync: 1 });
});

await test("API BUDGET (invariant 21): a refresh is exactly one GraphQL + one REST request", async () => {
  const w = world();
  await w.runner.run({ reason: "manual" });
  assert.equal(w.calls.graphql + w.calls.pushed, 2);
});

await test("no token: nothing is fetched or written", async () => {
  const w = world({ token: null });
  assert.equal((await w.runner.run({ reason: "manual" })).status, "no-token");
  assert.deepEqual(w.calls, { graphql: 0, pushed: 0, sync: 0 });
  assert.equal(w.cache(), undefined);
});

await test("a missing connection id is minted, like the popup used to", async () => {
  const w = world({ connectionId: null });
  assert.equal((await w.runner.run({ reason: "manual" })).status, "ok");
  assert.ok(w.adapter._store.ghConnectionId);
  assert.equal(w.cache().connectionId, w.adapter._store.ghConnectionId);
});

await test("TTL: a fresh cache is not refetched by popup-open; it is once older than 15 minutes", async () => {
  const w = world(); seed(w);
  assert.equal((await w.runner.run({ reason: "popup-open" })).status, "fresh");
  assert.equal(w.calls.graphql, 0);
  w.ms += TTL_MS["popup-open"] + 1;
  assert.equal((await w.runner.run({ reason: "popup-open" })).status, "ok");
  assert.equal(w.calls.graphql, 1);
});

await test("TTL: the alarm is more patient than the popup (90 min), and a manual run always goes", async () => {
  const w = world(); seed(w);
  w.ms += 60 * MIN;
  assert.equal((await w.runner.run({ reason: "alarm" })).status, "fresh");
  assert.equal((await w.runner.run({ reason: "manual" })).status, "ok");
  w.ms += 91 * MIN;
  assert.equal((await w.runner.run({ reason: "alarm" })).status, "ok");
});

await test("a UTC day rollover makes even a minutes-old cache stale", async () => {
  const w = world(); w.ms = Date.parse("2026-07-15T23:58:00Z"); seed(w);
  w.ms = Date.parse("2026-07-16T00:02:00Z");
  assert.equal((await w.runner.run({ reason: "popup-open" })).status, "ok");
  assert.equal(w.cache().asOfDateKey, "2026-07-16");
});

await test("a legacy cache without lastPushedRepos, or from another connection, is refetched", async () => {
  const w = world(); seed(w, { lastPushedRepos: undefined });
  assert.equal((await w.runner.run({ reason: "popup-open" })).status, "ok");
  const v = world(); seed(v, { connectionId: "someone-else" });
  assert.equal((await v.runner.run({ reason: "popup-open" })).status, "ok");
  assert.equal(v.cache().connectionId, "conn-1");
});

await test("isPulseCacheFresh / cacheBelongsTo: a cache from a NEWER build is ignored, a legacy one (no version) is read", () => {
  const base = { connectionId: "c", asOfDateKey: "2026-07-15", lastPushedRepos: [], fetchedAt: new Date(T0).toISOString() };
  assert.equal(cacheBelongsTo({ ...base, schemaVersion: PULSE_CACHE_SCHEMA + 1 }, "c"), false);
  assert.equal(cacheBelongsTo({ ...base }, "c"), true);
  assert.equal(isPulseCacheFresh({ ...base }, new Date(T0 + MIN)), true);
  assert.equal(isPulseCacheFresh({ ...base, fetchedAt: "garbage" }, new Date(T0)), false);
  assert.equal(isPulseCacheFresh({ ...base, fetchedAt: new Date(T0 + 3_600_000).toISOString() }, new Date(T0)), false, "a clock that went backwards doesn't pin a cache as fresh");
});

await test("401: flags the token, keeps the cache; background runs then skip it; a manual run still tries", async () => {
  const w = world({ graphql: () => { throw new GitHubAuthError("bad"); } }); seed(w, { fetchedAt: new Date(T0 - 5 * 3600_000).toISOString() });
  const before = structuredClone(w.cache());
  assert.equal((await w.runner.run({ reason: "alarm" })).status, "auth-failed");
  assert.equal(w.adapter._store.ghTokenAuthFailed, true);
  assert.deepEqual(w.cache(), before);
  const again = await w.runner.run({ reason: "alarm" });
  assert.deepEqual([again.status, again.skipped, w.calls.graphql], ["auth-failed", true, 1]);
  await w.runner.run({ reason: "manual" });
  assert.equal(w.calls.graphql, 2);
});

await test("network error: reported, cache kept, token NOT flagged, nothing paid", async () => {
  const w = world({ graphql: () => { throw new NetworkError("Network error: offline"); } }); seed(w, { fetchedAt: new Date(T0 - 5 * 3600_000).toISOString() });
  const before = structuredClone(w.cache());
  const r = await w.runner.run({ reason: "manual" });
  assert.deepEqual([r.status, r.message], ["error", "Network error: offline"]);
  assert.deepEqual(w.cache(), before);
  assert.ok(!w.adapter._store.ghTokenAuthFailed);
  assert.equal(w.calls.sync, 0);
  assert.equal(w.state().lastError.kind, "error");
});

await test("RATE LIMIT: backs off until the reset GitHub named — even a manual click sends nothing — then resumes", async () => {
  const resetAt = T0 + 20 * MIN;
  const w = world({ graphql: (n) => { if (n === 1) throw new GitHubRateLimitError("slow down", { status: 403, retryAtMs: resetAt }); return calendar(); } });
  const r = await w.runner.run({ reason: "manual" });
  assert.deepEqual([r.status, r.until], ["rate-limited", resetAt]);
  w.ms += 10 * MIN;
  const blocked = await w.runner.run({ reason: "manual" });
  assert.deepEqual([blocked.status, blocked.until, w.calls.graphql, w.calls.pushed], ["rate-limited", resetAt, 1, 1 /* the first run's REST call */]);
  w.ms = resetAt + 1;
  assert.equal((await w.runner.run({ reason: "manual" })).status, "ok");
  assert.equal(w.state().backoffUntil, 0);
});

await test("RATE LIMIT: the wait is clamped to [1 min, 1 h]; unknown means 15 min", async () => {
  const cases = [[T0 - 5 * MIN, T0 + MIN], [T0 + 24 * 60 * MIN, T0 + 60 * MIN], [null, T0 + 15 * MIN]];
  for (const [retryAtMs, expected] of cases) {
    const w = world({ graphql: () => { throw new GitHubRateLimitError("x", { retryAtMs }); } });
    assert.equal((await w.runner.run({ reason: "manual" })).until, expected);
  }
});

await test("RATE LIMIT: a limit recorded for an old connection doesn't block a new one", async () => {
  const w = world({ graphql: (n) => { if (n === 1) throw new GitHubRateLimitError("x", { retryAtMs: T0 + 30 * MIN }); return calendar(); } });
  await w.runner.run({ reason: "manual" });
  w.adapter._store.ghConnectionId = "conn-2";
  assert.equal((await w.runner.run({ reason: "manual" })).status, "ok");
});

await test("RATE LIMIT on the REST call only: the calendar is still saved, the old pushed list is kept, and the backoff is recorded", async () => {
  const w = world({ pushed: () => { throw new GitHubRateLimitError("x", { retryAtMs: T0 + 30 * MIN }); } });
  seed(w, { fetchedAt: new Date(T0 - 5 * 3600_000).toISOString(), lastPushedRepos: [{ fullName: "me/old" }] });
  assert.equal((await w.runner.run({ reason: "manual" })).status, "ok");
  assert.deepEqual(w.cache().lastPushedRepos, [{ fullName: "me/old" }]);
  assert.equal(w.state().backoffUntil, T0 + 30 * MIN);
});

await test("a failing REST call alone keeps the previous 'Last Pushed' list", async () => {
  const w = world({ pushed: () => { throw new NetworkError("flaky"); } });
  seed(w, { fetchedAt: new Date(T0 - 5 * 3600_000).toISOString(), lastPushedRepos: [{ fullName: "me/old" }] });
  assert.equal((await w.runner.run({ reason: "manual" })).status, "ok");
  assert.deepEqual(w.cache().lastPushedRepos, [{ fullName: "me/old" }]);
});

await test("SINGLE FLIGHT: simultaneous triggers share one run — one pair of requests, one result", async () => {
  const gate = deferred();
  const w = world({ graphql: async () => { await gate.promise; return calendar(); } });
  const runs = [w.runner.run({ reason: "alarm", force: true }), w.runner.run({ reason: "manual" }), w.runner.run({ reason: "popup-open" })];
  assert.equal(w.runner.isRunning(), true);
  gate.resolve();
  const results = await Promise.all(runs);
  assert.deepEqual(results.map((r) => r.status), ["ok", "ok", "ok"]);
  assert.equal(results[0], results[1]);
  assert.deepEqual([w.calls.graphql, w.calls.pushed, w.calls.sync], [1, 1, 1]);
  assert.equal(w.runner.isRunning(), false);
  await w.runner.run({ reason: "manual" });
  assert.equal(w.calls.graphql, 2, "a later trigger starts a new run");
});

await test("a FORCED request is never answered by a non-forced run that skipped the network", async () => {
  // A startup/alarm run that found a fresh cache answers "fresh" without a request.
  // A manual Update or a brand-new connection that joined it would get that skip
  // instead of the refresh it asked for.
  const gate = deferred();
  const w = world({ token: null });
  let tokenReads = 0;
  const runner = createRefreshRunner({
    adapter: w.adapter,
    getToken: async () => { const n = ++tokenReads; await gate.promise; return n === 1 ? null : "tok"; }, // the first read predates the connection
    ghGraphQL: async () => { w.calls.graphql++; return calendar(); },
    getRecentlyPushedRepos: async () => { w.calls.pushed++; return REPOS; },
    syncProgression: async () => ({ status: "ok" }),
    now: () => new Date(w.ms),
  });
  const background = runner.run({ reason: "startup" }); // started before the user connected: will say "no-token"
  const connected = runner.run({ reason: "connected" }); // the device flow just saved a token
  gate.resolve();
  assert.equal((await background).status, "no-token");
  const r = await connected;
  assert.equal(r.status, "ok", "the connect-time refresh really ran");
  assert.deepEqual([w.calls.graphql, w.calls.pushed], [1, 1], "exactly one pair of requests");
  assert.equal(runner.isRunning(), false);
});

await test("a forced joiner of a run that DID fetch just shares its result (still one pair of requests)", async () => {
  const gate = deferred();
  const w = world({ graphql: async () => { await gate.promise; return calendar(); } });
  const first = w.runner.run({ reason: "popup-open", force: false });
  const second = w.runner.run({ reason: "manual" });
  gate.resolve();
  assert.deepEqual([(await first).status, (await second).status], ["ok", "ok"]);
  assert.deepEqual([w.calls.graphql, w.calls.pushed], [1, 1]);
});

await test("a response with no calendar at all never replaces a good cache (and pays nothing)", async () => {
  // GitHub always lists every day, zeros included, so an empty map means a malformed answer.
  const w = world({ graphql: (n) => (n === 1 ? calendar() : { viewer: { id: "U_1" } }) });
  assert.equal((await w.runner.run({ reason: "manual" })).status, "ok");
  const good = JSON.stringify(w.cache());
  w.ms += 5 * MIN;
  const r = await w.runner.run({ reason: "manual" });
  assert.equal(r.status, "error");
  assert.equal(JSON.stringify(w.cache()), good, "the good cache is untouched");
  assert.equal(w.calls.sync, 1, "no progression run for the bad response");
  assert.equal(w.state().lastError.kind, "error");
});

await test("a run that fails does not wedge the runner", async () => {
  const w = world({ graphql: (n) => { if (n === 1) throw new Error("boom"); return calendar(); } });
  assert.equal((await w.runner.run({ reason: "manual" })).status, "error");
  assert.equal((await w.runner.run({ reason: "manual" })).status, "ok");
});

await test("RACE: disconnect while in flight → result dropped, nothing of the old account lands on disk", async () => {
  const gate = deferred();
  const w = world({ graphql: async () => { await gate.promise; return calendar(); } });
  const writes = [];
  const realSet = w.adapter.set;
  w.adapter.set = async (o) => { if (PULSE_CACHE_KEY in o) writes.push(o[PULSE_CACHE_KEY]); return realSet(o); };
  const p = w.runner.run({ reason: "manual" });
  await new Promise((r) => setTimeout(r, 5));
  delete w.adapter._store.ghConnectionId;
  gate.resolve();
  assert.equal((await p).status, "superseded");
  assert.ok(!w.cache());
  assert.deepEqual(writes, [], "the old account's data must never even be written");
  assert.equal(w.calls.sync, 0);
});

await test("RACE: disconnect between the check and the write → the written cache is removed again", async () => {
  const w = world();
  const realSet = w.adapter.set;
  w.adapter.set = async (o) => { await realSet(o); if (PULSE_CACHE_KEY in o && o[PULSE_CACHE_KEY]) delete w.adapter._store.ghConnectionId; };
  assert.equal((await w.runner.run({ reason: "manual" })).status, "superseded");
  assert.equal(w.cache(), null);
  assert.equal(w.calls.sync, 0);
});

await test("RACE: a late 401 from the OLD token never flags the NEW connection", async () => {
  const gate = deferred();
  const w = world({ graphql: async () => { await gate.promise; throw new GitHubAuthError("old token"); } });
  const p = w.runner.run({ reason: "manual" });
  await new Promise((r) => setTimeout(r, 5));
  w.adapter._store.ghConnectionId = "conn-2";
  gate.resolve();
  assert.equal((await p).status, "superseded");
  assert.ok(!w.adapter._store.ghTokenAuthFailed);
});

await test("INVARIANT 19: progression failing (or throwing) never changes the refresh result or the cache", async () => {
  const warn = console.warn; let warned = 0; console.warn = () => { warned++; };
  try {
    const w = world({ sync: () => { throw new Error("quota"); } });
    const r = await w.runner.run({ reason: "manual" });
    assert.deepEqual([r.status, r.progression], ["ok", "failed"]);
    assert.equal(w.cache().viewerId, "U_1");
    assert.equal(warned, 1);
  } finally { console.warn = warn; }
});

await test("progression runs AFTER the cache is on disk", async () => {
  let cacheWhenSynced;
  const w = world({ sync: (ad) => { cacheWhenSynced = ad._store[PULSE_CACHE_KEY]; return { status: "ok" }; } });
  await w.runner.run({ reason: "manual" });
  assert.ok(cacheWhenSynced?.fetchedAt);
});

await test("the runner never rejects, even if storage itself throws", async () => {
  const w = world();
  w.adapter.get = async () => { throw new Error("storage gone"); };
  const err = console.error; console.error = () => {};
  try {
    const r = await w.runner.run({ reason: "manual" });
    assert.equal(r.status, "error");
  } finally { console.error = err; }
});

await test("syncProgression(): pays from the cache with no network; says so when there is no cache", async () => {
  const w = world();
  assert.equal((await w.runner.syncProgression()).status, "no-cache");
  seed(w);
  assert.deepEqual(await w.runner.syncProgression(), { status: "ok", progression: "ok" });
  assert.deepEqual([w.calls.graphql, w.calls.pushed, w.calls.sync], [0, 0, 1]);
  w.adapter._store.ghConnectionId = "conn-2";
  assert.equal((await w.runner.syncProgression()).status, "no-cache", "another connection's cache is never used");
});

await test("message handler routes refresh (manual flag), sync, and ignores everything else", async () => {
  const w = world();
  const handle = createRefreshMessageHandler(w.runner);
  assert.equal(handle({ type: "gitstreak:cancel-device-flow" }), null);
  assert.equal(handle(undefined), null);
  assert.equal((await handle({ type: REFRESH_MESSAGE, manual: true })).status, "ok");
  assert.equal((await handle({ type: REFRESH_MESSAGE })).status, "fresh", "without manual it honours the TTL");
  assert.equal((await handle({ type: SYNC_PROGRESSION_MESSAGE })).progression, "ok");
});

await test("armRefreshAlarm: creates once, is idempotent, and repairs a changed period", async () => {
  const created = []; let existing;
  const alarms = { get: async () => existing, create: async (name, info) => { created.push([name, info]); existing = { name, periodInMinutes: info.periodInMinutes }; } };
  assert.equal(await armRefreshAlarm(alarms), true);
  assert.equal(await armRefreshAlarm(alarms), false);
  assert.deepEqual(created, [[REFRESH_ALARM, { delayInMinutes: 15, periodInMinutes: REFRESH_PERIOD_MINUTES }]]);
  existing = { name: REFRESH_ALARM, periodInMinutes: 5 };
  assert.equal(await armRefreshAlarm(alarms), true);
  assert.equal(created.length, 2);
});

await test("CROSS-PROCESS: two runners (worker + a second context) refreshing at once, with real progression, converge on one ledger with no duplicates", async () => {
  const shared = { ghConnectionId: "conn-1" };
  const mk = () => createRefreshRunner({
    adapter: makeAdapter({ jitterMs: 3, shared }),
    getToken: async () => "t",
    ghGraphQL: async () => calendar(),
    getRecentlyPushedRepos: async () => REPOS,
    syncProgression: (ad, c) => syncProgressionFromPulse(ad, c, { now: new Date(T0) }),
    now: () => new Date(T0),
  });
  const rs = await Promise.all([mk().run({ reason: "alarm", force: true }), mk().run({ reason: "manual" })]);
  assert.deepEqual(rs.map((r) => r.status), ["ok", "ok"]);
  const keys = shared[PROGRESSION_KEY].ledger.map((e) => e.key);
  assert.equal(new Set(keys).size, keys.length, `duplicate awards: ${keys}`);
  assert.ok(keys.includes("active-day:2026-07-15") || keys.includes("first-active-day"), keys.join());
  const again = await createProgressionStore(makeAdapter({ shared })).sync({ userId: "U_1", dayMap: { "2026-07-15": { count: 3 } }, todayKey: "2026-07-15" });
  assert.equal(again.newAwards.length, 0, "a later sync finds nothing new to pay");
});

console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
