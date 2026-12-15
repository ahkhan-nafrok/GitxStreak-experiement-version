// test/baselineRunner.test.mjs — lib/baselineRunner.js state machine. Storage, GitHub, clock and sleep are all fake.
// Run with: node test/baselineRunner.test.mjs
import assert from "node:assert/strict";
import { makeAdapter } from "./helpers/memoryAdapter.mjs";
import { GitHubAuthError, GitHubRateLimitError } from "../lib/github.js";
import { createBaselineMessageHandler, createBaselineRunner, BASELINE_CANCEL_MESSAGE, BASELINE_RESUME_MESSAGE, BASELINE_START_MESSAGE, PACE_MS, PAUSE_MAX_MS, PAUSE_MIN_MS } from "../lib/baselineRunner.js";
import { HISTORY_KEY, IDENTITY_QUERY, MAX_REPO_PAGES, MAX_REQUESTS, MAX_YEARS, REPOS_QUERY, YEAR_QUERY, activeDayKeys, validateHistory } from "../lib/history.js";
import { clearAccountData } from "../lib/accountData.js";
import { createProgressionStore, PROGRESSION_KEY } from "../lib/progression/store.js";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok  - ${name}`); }
  catch (e) { failed++; console.error(`FAIL  - ${name}\n        ${e.stack || e.message}`); }
}

const T0 = Date.parse("2026-12-09T10:00:00Z");
const calendarFor = (year, active) => ({
  viewer: { id: "U_1", contributionsCollection: { totalCommitContributions: active.length, totalPullRequestContributions: 0, totalPullRequestReviewContributions: 0, totalIssueContributions: 0, restrictedContributionsCount: 0,
    contributionCalendar: { weeks: [{ contributionDays: [[`${year}-01-01`, 0], ...active.map((d) => [d, 3])].map(([date, contributionCount]) => ({ date, contributionCount })) }] } } },
});

/** A scriptable GitHub that answers the three baseline queries and records what was asked. */
async function world({ startMs = T0, years = [2026, 2025, 2024, 2023], repoPages = [[{ createdAt: "2021-01-01T00:00:00Z", isPrivate: false, isArchived: false, releases: { totalCount: 0 } }]], hook = null, userId = "U_1", token = "tok" } = {}) {
  const adapter = makeAdapter();
  adapter._store.ghConnectionId = "conn-1";
  const w = { adapter, ms: startMs, calls: [], sleeps: [], years, repoPages };
  w.ghGraphQL = async (query, vars) => {
    const kind = query === IDENTITY_QUERY ? "identity" : query === YEAR_QUERY ? "year" : query === REPOS_QUERY ? "repos" : "other";
    w.calls.push({ kind, vars });
    if (hook) { const r = await hook(kind, vars, w); if (r !== undefined) return r; }
    if (kind === "identity") return { viewer: { id: userId, createdAt: "2023-03-01T10:00:00Z", contributionsCollection: { contributionYears: w.years } } };
    if (kind === "year") { const y = Number(vars.from.slice(0, 4)); return calendarFor(y, [`${y}-03-01`, `${y}-03-02`]); }
    const i = w.calls.filter((c) => c.kind === "repos").length - 1;
    const nodes = w.repoPages[i] ?? [];
    return { viewer: { repositories: { pageInfo: { hasNextPage: i < w.repoPages.length - 1, endCursor: `cur${i}` }, nodes } } };
  };
  w.sleep = async (ms) => { w.sleeps.push(ms); w.ms += ms; };
  w.runner = createBaselineRunner({ adapter, getToken: async (a) => { if (!a) throw new TypeError("adapter required"); return token; }, ghGraphQL: w.ghGraphQL, now: () => new Date(w.ms), sleep: w.sleep });
  w.stored = () => adapter._store[HISTORY_KEY];
  w.count = (k) => w.calls.filter((c) => c.kind === k).length;
  return w;
}
const runAll = async (w) => { const r = await w.runner.start(); await w.runner.idle(); return r; };

await test("HAPPY PATH: identity + one request per year + repo pages; stored result is valid, complete and newest-year-first", async () => {
  const w = await world();
  const r = await runAll(w);
  assert.deepEqual(r, { status: "started", resumed: false });
  assert.deepEqual([w.count("identity"), w.count("year"), w.count("repos")], [1, 4, 1]);
  assert.deepEqual(w.calls.filter((c) => c.kind === "year").map((c) => Number(c.vars.from.slice(0, 4))), [2026, 2025, 2024, 2023]);
  const h = w.stored();
  assert.equal(validateHistory(h), null);
  assert.deepEqual([h.status, h.stopReason, h.userId, h.connectionId, h.requests, h.repos.total, h.plan.next], ["complete", null, "U_1", "conn-1", 6, 1, 4]);
  assert.equal(activeDayKeys(h).length, 8);
  assert.ok(h.finishedAt);
});

await test("PACING: a delay between consecutive requests, never before the first, and never faster than PACE_MS", async () => {
  const w = await world();
  await runAll(w);
  assert.equal(w.sleeps.length, w.count("year") + w.count("repos") - 1, "between the data requests (the identity request is not paced)");
  assert.ok(w.sleeps.every((ms) => ms === PACE_MS));
});

await test("BUDGET: an account with 28 years and 7 repo pages never exceeds MAX_REQUESTS; the result says it was capped", async () => {
  const NOW = Date.parse("2035-06-01T00:00:00Z"); // far enough ahead that GitHub could list 28 years
  const w = await world({ startMs: NOW, years: Array.from({ length: 28 }, (_, i) => 2035 - i), repoPages: Array.from({ length: 7 }, () => [{ createdAt: "2020-01-01T00:00:00Z" }]) });
  await runAll(w);
  assert.equal(w.calls.length, MAX_REQUESTS);
  assert.deepEqual([w.count("identity"), w.count("year"), w.count("repos")], [1, MAX_YEARS, MAX_REPO_PAGES]);
  const h = w.stored();
  assert.deepEqual([h.status, h.stopReason, h.plan.cappedYears, h.repos.truncated, h.requests], ["partial", "cap", 8, true, MAX_REQUESTS]);
});

await test("BRAND-NEW ACCOUNT: still a valid, complete baseline with almost nothing in it", async () => {
  const w = await world({ years: [2026], repoPages: [[]] });
  await runAll(w);
  const h = w.stored();
  assert.deepEqual([h.status, h.repos.total, Object.keys(h.years)], ["complete", 0, ["2026"]]);
});

await test("RESUME AFTER WORKER KILL: a new runner continues at the cursor; finished years are not fetched again", async () => {
  // The first worker "dies" mid-request: its promise never settles and nothing after it runs.
  const w = await world({ hook: (kind, vars) => (kind === "year" && vars.from.startsWith("2024") ? new Promise(() => {}) : undefined) });
  await w.runner.start();
  for (let i = 0; i < 50 && w.count("year") < 3; i++) await new Promise((r) => setTimeout(r, 2));
  const afterKill = structuredClone(w.stored());
  assert.deepEqual([afterKill.status, afterKill.plan.next, Object.keys(afterKill.years).sort()], ["running", 2, ["2025", "2026"]]);

  // A fresh worker (new runner, same storage) picks up where it stopped.
  const calls = [];
  const fresh = createBaselineRunner({
    adapter: w.adapter, getToken: async (a) => { if (!a) throw new TypeError("adapter required"); return "tok"; }, now: () => new Date(w.ms), sleep: w.sleep,
    ghGraphQL: async (q, v) => { calls.push(q === YEAR_QUERY ? `y${v.from.slice(0, 4)}` : q === REPOS_QUERY ? "repos" : "identity"); return world_answer(q, v); },
  });
  function world_answer(q, v) {
    if (q === YEAR_QUERY) { const y = Number(v.from.slice(0, 4)); return calendarFor(y, [`${y}-03-01`]); }
    return { viewer: { repositories: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } };
  }
  assert.equal((await fresh.resume()).status, "resumed");
  await fresh.idle();
  assert.deepEqual(calls, ["y2024", "y2023", "repos"], "only the unread years, then the repo list");
  assert.deepEqual([w.stored().status, Object.keys(w.stored().years).sort()], ["complete", ["2023", "2024", "2025", "2026"]]);
  assert.ok(w.stored().requests <= MAX_REQUESTS);
});

await test("ATTEMPT CAP: a resumed run with one attempt left makes exactly one request, then stops as capped (retries cannot run forever)", async () => {
  const w = await world();
  const { newHistory } = await import("../lib/history.js");
  const h = newHistory({ userId: "U_1", connectionId: "conn-1", accountCreatedAt: "2023-03-01T10:00:00Z", years: [2026, 2025, 2024], asOfDateKey: "2026-12-09", now: new Date(T0) });
  h.status = "running"; h.requests = MAX_REQUESTS - 1;
  w.adapter._store[HISTORY_KEY] = h;
  await w.runner.resume();
  await w.runner.idle();
  assert.equal(w.calls.length, 1);
  assert.deepEqual([w.stored().status, w.stored().stopReason, w.stored().requests], ["partial", "cap", MAX_REQUESTS]);
});

await test("resume() does nothing when there is nothing unfinished, and never starts a new baseline", async () => {
  const w = await world();
  assert.deepEqual(await w.runner.resume(), { status: "nothing" });
  assert.equal(w.calls.length, 0);
  await runAll(w);
  const calls = w.calls.length;
  assert.deepEqual(await w.runner.resume(), { status: "nothing" });
  assert.equal(w.calls.length, calls);
});

await test("CANCEL mid-run: stops after the current request, keeps what was read as PARTIAL (cancelled)", async () => {
  let w;
  w = await world({ hook: async (kind, vars) => { if (kind === "year" && vars.from.startsWith("2025")) await w.runner.cancel(); } });
  await runAll(w);
  const h = w.stored();
  assert.deepEqual([h.status, h.stopReason], ["partial", "cancelled"]);
  assert.ok(Object.keys(h.years).length >= 1 && Object.keys(h.years).length < 4, "some years kept, not all");
  assert.equal(w.count("repos"), 0, "no more requests after cancelling");
});

await test("CANCEL with no worker running (interrupted run): finalised directly as partial/cancelled; with nothing to cancel it says so", async () => {
  const w = await world();
  assert.deepEqual(await w.runner.cancel(), { status: "nothing" });
  await runAll(w);
  w.adapter._store[HISTORY_KEY] = { ...w.stored(), status: "running", stopReason: null, finishedAt: null, plan: { ...w.stored().plan, next: 2 } };
  assert.deepEqual(await w.runner.cancel(), { status: "cancelled" });
  assert.deepEqual([w.stored().status, w.stored().stopReason], ["partial", "cancelled"]);
});

await test("RATE LIMIT: pauses with a clamped time and sends nothing more; resume is held until then, then continues without refetching", async () => {
  let limited = true;
  const w = await world({ hook: async (kind, vars) => { if (kind === "year" && vars.from.startsWith("2024") && limited) throw new GitHubRateLimitError("slow", { retryAtMs: T0 + 10 * 60_000 }); } });
  await runAll(w);
  let h = w.stored();
  assert.deepEqual([h.status, h.plan.next], ["paused", 2]);
  assert.equal(h.pausedUntil, T0 + 10 * 60_000, "until the time GitHub named");
  const calls = w.calls.length;
  assert.deepEqual([(await w.runner.resume()).status, w.calls.length], ["paused", calls], "held: nothing is sent");
  limited = false;
  w.ms = h.pausedUntil + 1;
  assert.equal((await w.runner.resume()).status, "resumed");
  await w.runner.idle();
  assert.equal(w.stored().status, "complete");
  assert.equal(w.calls.filter((c) => c.kind === "year" && c.vars.from.startsWith("2025")).length, 1, "2025 was not fetched again");
});

await test("rate-limit pause is clamped to between 1 minute and 1 hour, with a default when GitHub names no time", async () => {
  for (const [retryAtMs, expected] of [[T0 + 5_000, PAUSE_MIN_MS], [T0 + 5 * 3_600_000, PAUSE_MAX_MS], [null, 15 * 60_000]]) {
    const w = await world({ hook: async (kind) => { if (kind === "year") throw new GitHubRateLimitError("slow", { retryAtMs }); } });
    await runAll(w);
    assert.equal(w.stored().pausedUntil - w.ms, expected, String(retryAtMs));
  }
});

await test("SINGLE FLIGHT: a second start while one is running joins it; two runs never overlap", async () => {
  let release; const gate = new Promise((r) => (release = r));
  const w = await world({ hook: async (kind) => { if (kind === "year") await gate; } });
  const a = await w.runner.start();
  const b = await w.runner.start();
  assert.deepEqual([a.status, b.status], ["started", "already-running"]);
  assert.equal(w.runner.isRunning(), true);
  release(); await w.runner.idle();
  assert.equal(w.count("identity"), 1);
  assert.equal(w.count("year"), 4);
});

await test("AUTH ERROR stops with a labelled partial and does NOT flag the token (the refresh path owns that)", async () => {
  const w = await world({ hook: async (kind) => { if (kind === "year") throw new GitHubAuthError("nope"); } });
  await runAll(w);
  assert.deepEqual([w.stored().status, w.stored().stopReason], ["partial", "auth"]);
  assert.notEqual(w.adapter._store.ghTokenAuthFailed, true);
  const bad = await world({ hook: async (kind) => { if (kind === "identity") throw new GitHubAuthError("nope"); } });
  assert.deepEqual(await bad.runner.start(), { status: "auth-failed" });
  assert.equal(bad.stored(), undefined);
});

await test("ERRORS: a malformed year, a network failure and an empty calendar end as labelled partials that keep earlier years", async () => {
  for (const hook of [
    async (kind, vars) => { if (kind === "year" && vars.from.startsWith("2024")) return { viewer: null }; },
    async (kind, vars) => { if (kind === "year" && vars.from.startsWith("2024")) throw new Error("socket hang up"); },
    async (kind, vars) => { if (kind === "year" && vars.from.startsWith("2024")) return calendarFor(2024, []).viewer.contributionsCollection.contributionCalendar.weeks[0].contributionDays.length ? { viewer: { id: "U_1", contributionsCollection: { contributionCalendar: { weeks: [] } } } } : undefined; },
  ]) {
    const w = await world({ hook });
    await runAll(w);
    const h = w.stored();
    assert.deepEqual([h.status, h.stopReason, Object.keys(h.years).sort()], ["partial", "error", ["2025", "2026"]]);
  }
});

await test("CONTINUE: starting again on an unfinished partial continues at the cursor (no refetch); on a finished one it re-reads fresh", async () => {
  let fail = true;
  const w = await world({ hook: async (kind, vars) => { if (kind === "year" && vars.from.startsWith("2024") && fail) throw new Error("blip"); } });
  await runAll(w);
  assert.equal(w.stored().status, "partial");
  fail = false;
  const r = await runAll(w);
  assert.deepEqual([r.status, r.resumed], ["started", true]);
  assert.equal(w.stored().status, "complete");
  assert.equal(w.calls.filter((c) => c.kind === "year" && c.vars.from.startsWith("2026")).length, 1, "2026 was read only once in total");
  const before = w.calls.length;
  const again = await runAll(w);
  assert.equal(again.resumed, false);
  assert.ok(w.calls.length - before >= 6, "a finished baseline is re-read from scratch");
});

await test("ACCOUNT SWITCH: a baseline for user B replaces A's and never mixes with it", async () => {
  const w = await world();
  await runAll(w);
  assert.equal(w.stored().userId, "U_1");
  const b = createBaselineRunner({
    adapter: w.adapter, getToken: async (a) => { if (!a) throw new TypeError("adapter required"); return "tok"; }, now: () => new Date(w.ms), sleep: w.sleep,
    ghGraphQL: async (q, v) => { const r = await w.ghGraphQL(q, v); if (q === IDENTITY_QUERY) return { viewer: { ...r.viewer, id: "U_2", contributionsCollection: { contributionYears: [2026] } } }; if (q === YEAR_QUERY) return { viewer: { ...r.viewer, id: "U_2" } }; return r; },
  });
  await b.start(); await b.idle();
  const h = w.stored();
  assert.deepEqual([h.userId, Object.keys(h.years)], ["U_2", ["2026"]]);
});

await test("a year answered for a DIFFERENT account stops the run instead of mixing accounts in", async () => {
  const w = await world({ hook: async (kind, vars) => { if (kind === "year" && vars.from.startsWith("2025")) return { ...calendarFor(2025, ["2025-03-01"]), viewer: { ...calendarFor(2025, ["2025-03-01"]).viewer, id: "U_other" } }; } });
  await runAll(w);
  assert.deepEqual([w.stored().stopReason, Object.keys(w.stored().years)], ["error", ["2026"]]);
});

await test("history from an older login (different connection id) is ignored and replaced, not continued", async () => {
  const w = await world();
  await runAll(w);
  w.adapter._store[HISTORY_KEY] = { ...w.stored(), status: "running", stopReason: null, connectionId: "old-login", plan: { ...w.stored().plan, next: 1 } };
  assert.deepEqual(await w.runner.resume(), { status: "nothing" });
  const r = await runAll(w);
  assert.equal(r.resumed, false);
  assert.equal(w.stored().connectionId, "conn-1");
});

await test("DISCONNECT mid-run: nothing more is written; clearing account data removes the baseline", async () => {
  let w;
  w = await world({ hook: async (kind, vars) => { if (kind === "year" && vars.from.startsWith("2025")) w.adapter._store.ghConnectionId = "conn-2"; } });
  await runAll(w);
  const h = w.stored();
  assert.ok(!h || Object.keys(h.years).length <= 1, "the old account's later years never land");
  const done = await world();
  await runAll(done);
  assert.ok(done.stored());
  await clearAccountData(done.adapter);
  assert.equal(done.stored(), null);
});

await test("no token, no connection: nothing is sent", async () => {
  const w = await world({ token: null });
  assert.deepEqual(await w.runner.start(), { status: "no-token" });
  assert.equal(w.calls.length, 0);
});

await test("a rate limit on the very first (identity) request is reported, not stored", async () => {
  const w = await world({ hook: async (kind) => { if (kind === "identity") throw new GitHubRateLimitError("slow", { retryAtMs: T0 + 1000 }); } });
  assert.deepEqual(await w.runner.start(), { status: "rate-limited", until: T0 + 1000 });
  assert.equal(w.stored(), undefined);
});

await test("NEVER XP: a full baseline over a rich history leaves the progression ledger byte-identical", async () => {
  const w = await world();
  const store = createProgressionStore(w.adapter);
  await store.sync({ userId: "U_1", dayMap: { "2026-12-08": { count: 2 } }, todayKey: "2026-12-08", trackedRepoCount: 0, now: new Date("2026-12-08T10:00:00Z") });
  const before = JSON.stringify(w.adapter._store[PROGRESSION_KEY]);
  const writes = [];
  const origSet = w.adapter.set.bind(w.adapter);
  w.adapter.set = async (obj) => { writes.push(...Object.keys(obj)); return origSet(obj); };
  await runAll(w);
  assert.equal(JSON.stringify(w.adapter._store[PROGRESSION_KEY]), before);
  assert.deepEqual([...new Set(writes)], [HISTORY_KEY], "the baseline writes exactly one storage key");
});

await test("PRIVACY: no repository name is ever requested or stored, even if GitHub sent one", async () => {
  const w = await world({ repoPages: [[{ createdAt: "2021-01-01T00:00:00Z", isPrivate: true, name: "secret-thing", nameWithOwner: "me/secret-thing", url: "https://github.com/me/secret-thing" }]] });
  await runAll(w);
  assert.ok(!JSON.stringify(w.stored()).toLowerCase().includes("secret"));
  assert.equal(w.stored().repos.private, 1);
});

await test("the message handler maps start / cancel / resume and ignores everything else", async () => {
  const calls = [];
  const h = createBaselineMessageHandler({ start: async () => (calls.push("start"), 1), cancel: async () => (calls.push("cancel"), 2), resume: async () => (calls.push("resume"), 3) });
  await h({ type: BASELINE_START_MESSAGE }); await h({ type: BASELINE_CANCEL_MESSAGE }); await h({ type: BASELINE_RESUME_MESSAGE });
  assert.deepEqual(calls, ["start", "cancel", "resume"]);
  for (const m of [null, {}, { type: "gitstreak:refresh" }]) assert.equal(h(m), null);
});

console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
