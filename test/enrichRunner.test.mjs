// test/enrichRunner.test.mjs — lib/enrichRunner.js and its place in the refresh runner.
// Every side effect is faked (storage, GitHub, clock). Run with: node test/enrichRunner.test.mjs
import assert from "node:assert/strict";
import { makeAdapter } from "./helpers/memoryAdapter.mjs";
import { GitHubAuthError, GitHubRateLimitError } from "../lib/github.js";
import { createEnrichRunner } from "../lib/enrichRunner.js";
import { createRefreshRunner, REFRESH_STATE_KEY } from "../lib/refreshRunner.js";
import { MEMORY_KEY, validateMemory } from "../lib/repoMemory.js";
import { DETAIL_KEY, ENRICH_QUERY, validateDetail } from "../lib/activityDetail.js";
import { PULSE_CACHE_KEY } from "../lib/accountData.js";
import { clearAccountData } from "../lib/accountData.js";
import { createProgressionStore, PROGRESSION_KEY } from "../lib/progression/store.js";
import { createProjectStore } from "../lib/projectStore.js";
import { syncProgressionFromPulse } from "../lib/progression/sync.js";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok  - ${name}`); }
  catch (e) { failed++; console.error(`FAIL  - ${name}\n        ${e.stack || e.message}`); }
}

const T0 = Date.parse("2026-07-15T10:00:00Z");
const TODAY = "2026-07-15";
const repo = (id, name, over = {}) => ({ id, nameWithOwner: name, isPrivate: false, isFork: false, ...over });
const enrichAnswer = (over = {}) => ({
  viewer: { id: "U_1", contributionsCollection: {
    totalCommitContributions: 2, restrictedContributionsCount: 0,
    commitContributionsByRepository: [{ repository: repo("R_a", "Me/Alpha"), contributions: { totalCount: 1, nodes: [{ commitCount: 2, occurredAt: `${TODAY}T08:00:00Z` }] } }],
    pullRequestContributions: { totalCount: 0, nodes: [] }, pullRequestReviewContributions: { totalCount: 0, nodes: [] }, issueContributions: { totalCount: 0, nodes: [] },
    ...over } },
});
const calendar = () => ({ viewer: { id: "U_1", contributionsCollection: { contributionCalendar: { weeks: [{ contributionDays: [{ date: TODAY, contributionCount: 2 }] }] } } } });

/** A full refresh runner with the real enrich runner behind it and scriptable GitHub. */
async function world({ enabled = true, enrichGraphql, token = "tok", track = ["me/alpha"] } = {}) {
  const adapter = makeAdapter();
  adapter._store.ghConnectionId = "conn-1";
  const w = { adapter, ms: T0, gql: { base: 0, enrich: 0 }, pushed: 0 };
  const ps = createProjectStore(adapter);
  for (const [i, r] of track.entries()) await ps.create(`p${i}`, r, r);
  await createProgressionStore(adapter).setConfig({ enrichmentEnabled: enabled }, { todayKey: "2026-07-01" });
  const ghGraphQL = async (query, vars) => {
    if (query === ENRICH_QUERY) { w.gql.enrich++; w.lastVars = vars; return enrichGraphql ? enrichGraphql(w.gql.enrich) : enrichAnswer(); }
    w.gql.base++;
    return calendar();
  };
  w.enrich = createEnrichRunner({ adapter, ghGraphQL, now: () => new Date(w.ms) });
  w.runner = createRefreshRunner({
    adapter, getToken: async () => token, ghGraphQL,
    getRecentlyPushedRepos: async () => { w.pushed++; return []; },
    syncProgression: syncProgressionFromPulse, enrich: w.enrich, now: () => new Date(w.ms),
  });
  w.detail = () => adapter._store[DETAIL_KEY];
  return w;
}

await test("BUDGET: a real refresh with repo activity ON sends exactly 2 GraphQL + 1 REST (3 requests)", async () => {
  const w = await world();
  const r = await w.runner.run({ reason: "manual" });
  assert.deepEqual([r.status, r.enrichment], ["ok", "ok"]);
  assert.deepEqual([w.gql.base, w.gql.enrich, w.pushed], [1, 1, 1]);
  assert.deepEqual([w.lastVars.from, w.lastVars.to], ["2026-07-02T00:00:00.000Z", "2026-07-16T00:00:00.000Z"]);
});

await test("BUDGET: OFF = exactly the old 2 requests, no enrichment field of cost, and nothing stored", async () => {
  const w = await world({ enabled: false });
  const r = await w.runner.run({ reason: "manual" });
  assert.deepEqual([r.status, r.enrichment], ["ok", "disabled"]);
  assert.deepEqual([w.gql.base, w.gql.enrich, w.pushed], [1, 0, 1]);
  assert.equal(w.detail(), undefined);
});

await test("BUDGET: a fresh cache, a missing token and a rate-limit hold send nothing, enrichment included", async () => {
  const w = await world();
  await w.runner.run({ reason: "manual" });
  const before = { ...w.gql, pushed: w.pushed };
  assert.equal((await w.runner.run({ reason: "popup-open" })).status, "fresh");
  assert.deepEqual({ ...w.gql, pushed: w.pushed }, before);
  const none = await world({ token: null });
  assert.equal((await none.runner.run({ reason: "manual" })).status, "no-token");
  assert.deepEqual([none.gql.base, none.gql.enrich], [0, 0]);
});

await test("the stored detail is valid, carries the connection and account, and links the tracked repo to its id", async () => {
  const w = await world();
  await w.runner.run({ reason: "manual" });
  const d = w.detail();
  assert.equal(validateDetail(d), null);
  assert.deepEqual([d.connectionId, d.viewerId, d.asOfDateKey], ["conn-1", "U_1", TODAY]);
  assert.deepEqual(d.units, [{ d: TODAY, r: "R_a", c: 2, p: 0, v: 0, i: 0 }]);
  assert.equal((await createProjectStore(w.adapter).get("p0")).repoId, "R_a", "matched case-insensitively");
});

await test("PRIVACY: a tracked PRIVATE repo is linked by name, but its name never reaches gsActivityDetail", async () => {
  const w = await world({
    track: ["me/secret-thing"],
    enrichGraphql: () => enrichAnswer({ commitContributionsByRepository: [{ repository: repo("R_p", "me/secret-thing", { isPrivate: true }), contributions: { totalCount: 1, nodes: [{ commitCount: 1, occurredAt: `${TODAY}T08:00:00Z` }] } }] }),
  });
  await w.runner.run({ reason: "manual" });
  assert.equal((await createProjectStore(w.adapter).get("p0")).repoId, "R_p");
  assert.ok(!JSON.stringify(w.detail()).toLowerCase().includes("secret"));
});

await test("ISOLATION: a failing, malformed or auth-rejected enrichment never changes the refresh result or the Pulse cache", async () => {
  for (const enrichGraphql of [
    () => { throw new Error("boom"); },
    () => ({ viewer: null }),
    () => { throw new GitHubAuthError("nope"); },
    () => enrichAnswer({ commitContributionsByRepository: "x" }), // tolerated: parses as no commits
  ]) {
    const w = await world({ enrichGraphql });
    const r = await w.runner.run({ reason: "manual" });
    assert.equal(r.status, "ok");
    assert.ok(w.adapter._store[PULSE_CACHE_KEY].dayMap[TODAY]);
    assert.notEqual(w.adapter._store.ghTokenAuthFailed, true, "an enrichment 401 must not flag the token");
  }
  const w = await world({ enrichGraphql: () => { throw new Error("boom"); } });
  assert.equal((await w.runner.run({ reason: "manual" })).enrichment, "error");
  assert.equal(w.adapter._store[REFRESH_STATE_KEY].enrichment, "error");
});

await test("ISOLATION: even an enrich step that THROWS (a bug) cannot fail the refresh", async () => {
  const w = await world();
  const runner = createRefreshRunner({
    adapter: w.adapter, getToken: async () => "tok", ghGraphQL: async () => calendar(), getRecentlyPushedRepos: async () => [],
    syncProgression: syncProgressionFromPulse, enrich: async () => { throw new Error("bug in enrich"); }, now: () => new Date(w.ms),
  });
  const r = await runner.run({ reason: "manual" });
  assert.deepEqual([r.status, r.enrichment, r.progression], ["ok", "error", "ok"]);
});

await test("a failed attempt keeps the previous good detail instead of erasing it", async () => {
  const w = await world({ enrichGraphql: (n) => { if (n === 2) throw new Error("flaky"); return enrichAnswer(); } });
  await w.runner.run({ reason: "manual" });
  const good = w.detail();
  await w.runner.run({ reason: "manual" });
  assert.deepEqual(w.detail(), good);
});

await test("RATE LIMIT: enrichment's limit is persisted as the shared back-off; nothing is retried, and the next run is held", async () => {
  const resetAt = T0 + 10 * 60_000;
  const w = await world({ enrichGraphql: () => { throw new GitHubRateLimitError("slow down", { retryAtMs: resetAt }); } });
  const r = await w.runner.run({ reason: "manual" });
  assert.deepEqual([r.status, r.enrichment, w.gql.enrich], ["ok", "rate-limited", 1]);
  assert.equal(w.adapter._store[REFRESH_STATE_KEY].backoffUntil, resetAt);
  const held = await w.runner.run({ reason: "manual" });
  assert.deepEqual([held.status, held.until, w.gql.enrich, w.gql.base], ["rate-limited", resetAt, 1, 1]);
});

await test("SWITCHING OFF deletes the stored detail and spends nothing", async () => {
  const w = await world();
  await w.runner.run({ reason: "manual" });
  assert.ok(w.detail());
  await createProgressionStore(w.adapter).setConfig({ enrichmentEnabled: false }, { todayKey: TODAY });
  const calls = w.gql.enrich;
  await w.runner.run({ reason: "manual" });
  assert.deepEqual([w.detail(), w.gql.enrich], [null, calls]);
});

await test("DISCONNECT mid-flight: nothing of the old account is written; wiping account data removes the detail", async () => {
  const w = await world();
  let release;
  const gate = new Promise((r) => (release = r));
  const direct = createEnrichRunner({ adapter: w.adapter, ghGraphQL: async () => { await gate; return enrichAnswer(); }, now: () => new Date(w.ms) });
  const pending = direct({ token: "tok", connectionId: "conn-1", viewerId: "U_1" });
  w.adapter._store.ghConnectionId = "conn-2"; // reconnected as someone else
  release();
  assert.equal((await pending).status, "superseded");
  assert.equal(w.detail(), undefined);

  await w.runner.run({ reason: "manual" });
  assert.ok(w.detail());
  await clearAccountData(w.adapter);
  assert.equal(w.detail(), null);
});

await test("an answer for a different account is rejected, not stored", async () => {
  const w = await world({ enrichGraphql: () => ({ ...enrichAnswer(), viewer: { ...enrichAnswer().viewer, id: "U_other" } }) });
  const r = await w.runner.run({ reason: "manual" });
  assert.equal(r.enrichment, "error");
  assert.equal(w.detail(), undefined);
});

await test("END TO END: enrichment on → the same refresh pays the tracked-update XP, exactly once", async () => {
  const w = await world();
  // an XP history that started before today, so today is eligible
  await createProgressionStore(w.adapter).sync({ userId: "U_1", dayMap: { "2026-07-14": { count: 1 } }, todayKey: "2026-07-14", trackedRepoCount: 1 });
  await createProgressionStore(w.adapter).setConfig({ enrichmentEnabled: true }, { todayKey: "2026-07-14" });
  const st = w.adapter._store[PROGRESSION_KEY]; st.ruleStart = { "tracked-update": "2026-07-14" }; w.adapter._store[PROGRESSION_KEY] = st;
  const p = w.adapter._store.projects; p.p0.addedAt = "2026-07-14T01:00:00.000Z"; w.adapter._store.projects = p;
  await w.runner.run({ reason: "manual" });
  await w.runner.run({ reason: "manual" });
  const keys = (await createProgressionStore(w.adapter).getState()).ledger.map((e) => e.key);
  assert.equal(keys.filter((k) => k === `tracked-update:${TODAY}`).length, 1);
});

await test("OBSERVATION RECORD: tracked repos get an id-and-dates record; a second run in the same window keeps it continuous; no name is stored", async () => {
  const w = await world();
  await w.runner.run({ reason: "manual" });
  w.adapter._store[REFRESH_STATE_KEY] = undefined; delete w.adapter._store[PULSE_CACHE_KEY];
  w.ms += 3 * 3_600_000;
  await w.runner.run({ reason: "manual" });
  const m = w.adapter._store[MEMORY_KEY];
  assert.equal(validateMemory(m), null);
  assert.deepEqual(Object.keys(m.records), ["R_a"]);
  assert.deepEqual(m.records.R_a, { observedFromKey: "2026-07-02", observedThroughKey: "2026-07-15", lastActiveKey: "2026-07-15" });
  assert.ok(!JSON.stringify(m).toLowerCase().includes("alpha"), "no repository name in the record");
});

await test("OBSERVATION RECORD: untracked repos seen in the activity are never recorded", async () => {
  const w = await world({ track: [] });
  await w.runner.run({ reason: "manual" });
  assert.deepEqual(w.adapter._store[MEMORY_KEY].records, {});
});

await test("OBSERVATION RECORD: switching repo activity off deletes it; disconnect wipes it", async () => {
  const w = await world();
  await w.runner.run({ reason: "manual" });
  assert.ok(w.adapter._store[MEMORY_KEY]);
  await createProgressionStore(w.adapter).setConfig({ enrichmentEnabled: false }, { todayKey: TODAY });
  delete w.adapter._store[PULSE_CACHE_KEY]; w.ms += 3 * 3_600_000;
  await w.runner.run({ reason: "manual" });
  assert.equal(w.adapter._store[MEMORY_KEY], null);
  w.adapter._store[MEMORY_KEY] = { x: 1 };
  await clearAccountData(w.adapter);
  assert.equal(w.adapter._store[MEMORY_KEY], null);
});

console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
