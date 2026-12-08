// test/spike.phase6.test.mjs — the Phase 6 Step 0 probe (scripts/spike-phase6.mjs) against a MOCKED
// GitHub. The probe will run once on a real token on the owner's machine; this proves, before it does,
// that its logic reaches the right verdict in both possible worlds, that it is read-only, that it
// stays inside its request budget, and that nothing sensitive can reach the printed report.
// Run with: node test/spike.phase6.test.mjs
import assert from "node:assert/strict";
import { runSpike, compareBuckets, bucketVerdict } from "../scripts/spike-phase6.mjs";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok  - ${name}`); }
  catch (e) { failed++; console.error(`FAIL  - ${name}\n        ${e.stack || e.message}`); }
}

const TOKEN = "ghp_TESTTOKEN1234567890abcdefghijklmnop";
const VIEWER = { id: "U_kgDOabc123", login: "octo-user", createdAt: "2016-03-01T00:00:00Z" };
const REPOS = {
  R_1: { id: "R_1", nameWithOwner: "octo-user/secret-project", isPrivate: true, isFork: false },
  R_2: { id: "R_2", nameWithOwner: "octo-user/other", isPrivate: false, isFork: false },
};
const NOW = new Date("2026-12-09T00:00:00Z");
const utcDay = (ts) => new Date(ts).toISOString().slice(0, 10);
const COMMITS_NEAR_MIDNIGHT = [
  { repo: "R_1", authoredDate: "2026-12-08T01:00:00+05:30" }, // = 2026-12-07 19:30 UTC: the discriminating one
  { repo: "R_1", authoredDate: "2026-12-05T14:00:00+05:30" }, // same day either way
  { repo: "R_2", authoredDate: "2026-12-03T09:30:00+05:30" },
];
const COMMITS_DAYTIME = [
  { repo: "R_1", authoredDate: "2026-12-05T12:00:00+00:00" },
  { repo: "R_2", authoredDate: "2026-12-03T12:00:00+00:00" },
];

/** A small fake of exactly the GitHub surface the probe touches. `bucket` is what GitHub "really" does. */
function fakeGitHub({ bucket = "utc", commits = COMMITS_NEAR_MIDNIGHT, failFamily = null, unauthorized = false, leakyError = false } = {}) {
  const requests = [];
  let graphqlCalls = 0;
  const dayOf = (c) => (bucket === "utc" ? utcDay(c.authoredDate) : c.authoredDate.slice(0, 10));
  const perRepoDays = (repoId) => {
    const m = new Map();
    for (const c of commits.filter((x) => x.repo === repoId)) m.set(dayOf(c), (m.get(dayOf(c)) ?? 0) + 1);
    return m;
  };
  const history = (repoId) => commits.filter((c) => c.repo === repoId).map((c) => ({ authoredDate: c.authoredDate, committedDate: new Date(c.authoredDate).toISOString().replace(".000", "") }));
  const rate = { cost: 1, limit: 5000, remaining: 4990, nodeCount: 12, resetAt: "2026-12-09T01:00:00Z" };
  const json = (body, { status = 200, headers = {} } = {}) => ({ status, headers: new Headers(headers), json: async () => body });

  async function fetchImpl(url, init = {}) {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body) : null;
    requests.push({ url: String(url), method, body, auth: init.headers?.Authorization, redirect: init.redirect });
    const u = new URL(url);
    if (u.pathname === "/graphql") {
      graphqlCalls++;
      if (unauthorized) return json({ message: "Bad credentials" }, { status: 401 });
      const q = body.query;
      const v = body.variables ?? {};
      const data = (d) => json({ data: { rateLimit: rate, ...d } });
      const err = (m) => json({ data: null, errors: [{ message: m }] });
      if (q.includes("viewer { id login createdAt }")) return data({ viewer: VIEWER });
      if (q.includes("contributionYears")) return data({ viewer: { contributionsCollection: { contributionYears: [2026, 2025, 2022, 2020] } } });
      if (q.includes("history(")) {
        const repo = Object.values(REPOS).find((r) => r.nameWithOwner === `${v.owner}/${v.name}`);
        if (leakyError) return err(`Could not resolve to a Repository with the name '${v.owner}/${v.name}'.`);
        if (!repo) return err("not found");
        const nodes = history(repo.id);
        return data({ repository: { defaultBranchRef: { target: { history: { totalCount: nodes.length, pageInfo: { hasNextPage: false }, nodes } } } } });
      }
      if (q.includes("owned: repositories")) {
        return data({ viewer: { owned: { totalCount: 7 }, ownedPublic: { totalCount: 5 }, ownedPrivate: { totalCount: 2 }, originals: { totalCount: 6, pageInfo: { hasNextPage: false }, nodes: [{ isPrivate: false, isArchived: false, releases: { totalCount: 3 } }, { isPrivate: true, isArchived: true, releases: { totalCount: 0 } }] } } });
      }
      const family = (name, col) => (failFamily === name ? err("Field is not accessible") : data({ viewer: { contributionsCollection: col } }));
      if (q.includes("commitContributionsByRepository")) {
        return family("commits", {
          totalCommitContributions: commits.length, restrictedContributionsCount: 0, hasAnyRestrictedContributions: false,
          commitContributionsByRepository: Object.values(REPOS).map((r) => ({
            repository: r,
            contributions: { totalCount: perRepoDays(r.id).size, nodes: [...perRepoDays(r.id)].map(([d, n]) => ({ commitCount: n, occurredAt: `${d}T00:00:00Z`, isRestricted: false })) },
          })).filter((e) => e.contributions.nodes.length),
        });
      }
      if (q.includes("pullRequestReviewContributions")) return family("reviews", { totalPullRequestReviewContributions: 0, pullRequestReviewContributions: { totalCount: 0, nodes: [] } });
      if (q.includes("pullRequestContributions")) return family("pullRequests", { totalPullRequestContributions: 0, pullRequestContributions: { totalCount: 0, nodes: [] } });
      if (q.includes("issueContributions")) return family("issues", { totalIssueContributions: 0, issueContributions: { totalCount: 0, nodes: [] } });
      if (q.includes("repositoryContributions")) return family("repositories", { totalRepositoryContributions: 0, repositoryContributions: { totalCount: 0, nodes: [] } });
      if (q.includes("contributionCalendar")) {
        const per = new Map();
        for (const c of commits) per.set(dayOf(c), (per.get(dayOf(c)) ?? 0) + 1);
        const days = [];
        for (let t = Date.parse("2026-11-01T00:00:00Z"); t <= NOW.getTime(); t += 86_400_000) days.push({ date: utcDay(t), contributionCount: per.get(utcDay(t)) ?? 0 });
        return family("calendar", { contributionCalendar: { totalContributions: commits.length, weeks: [{ contributionDays: days }] } });
      }
      // the range probe: GitHub refuses more than one year
      const span = (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000;
      if (span > 365.5) return err("The total time spanned by 'from' and 'to' must not exceed 1 year");
      return data({ viewer: { contributionsCollection: { totalCommitContributions: 1 } } });
    }
    if (u.pathname === "/rate_limit") return json({ resources: { graphql: { limit: 5000, used: graphqlCalls, remaining: 5000 - graphqlCalls }, core: { limit: 5000, used: 0, remaining: 5000 } } });
    if (u.pathname === "/user") return json({ login: VIEWER.login }, { headers: { "x-oauth-scopes": "read:user" } });
    if (u.pathname === "/user/repos") return json([]);
    const m = u.pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/commits$/);
    if (m) {
      const repo = Object.values(REPOS).find((r) => r.nameWithOwner === `${m[1]}/${m[2]}`);
      return json(history(repo.id).map((c) => ({ commit: { author: { date: new Date(c.authoredDate).toISOString().replace(".000", "") } } })));
    }
    return json({ message: "Not Found" }, { status: 404 });
  }
  return { fetchImpl, requests };
}
const run = (opts = {}, probe = {}) => {
  const gh = fakeGitHub(opts);
  return runSpike({ token: TOKEN, fetchImpl: gh.fetchImpl, now: NOW, ...probe }).then((report) => ({ report, gh }));
};

await test("UTC world: the verdict says UTC, and only the UTC bucketing matches the discriminating day", async () => {
  const { report } = await run({ bucket: "utc" });
  const v = report.answers.q4_dayBucket;
  assert.match(v.verdict, /^UTC — /);
  const r1 = v.perRepo.find((r) => r.repo === "repo1");
  assert.equal(r1.compare.discriminatingCommits, 1);
  assert.equal(r1.compare.discriminatingDays, 2, "one commit near midnight touches two calendar days");
  assert.equal(r1.compare.utcAuthored.matchOnDiscriminatingDays, 2);
  assert.equal(r1.compare.authorLocal.matchOnDiscriminatingDays, 0);
  assert.match(v.verdict, /1 commit\(s\) fall on a different day/);
});

await test("author-local world: the verdict flips", async () => {
  const { report } = await run({ bucket: "local" });
  assert.match(report.answers.q4_dayBucket.verdict, /^AUTHOR-LOCAL — /);
});

await test("no commit that differs between the two buckets: INCONCLUSIVE, and it says what to do", async () => {
  const { report } = await run({ bucket: "utc", commits: COMMITS_DAYTIME });
  assert.match(report.answers.q4_dayBucket.verdict, /^INCONCLUSIVE/);
  assert.match(report.answers.q4_dayBucket.verdict, /back-dated|05:30/);
});

await test("the other answers are filled in: range, per-repo-per-day, releases, visibility, author filter, cost", async () => {
  const { report, gh } = await run();
  const a = report.answers;
  assert.equal(a.q1_maxRange.largestOkSpanDays, 365);
  assert.equal(a.q1_maxRange.firstFailure.spanDays, 366);
  assert.match(a.q1_maxRange.firstFailure.error, /1 year/);
  assert.deepEqual([a.q1_maxRange.contributionYears.count, a.q1_maxRange.contributionYears.first], [4, 2020]);
  assert.equal(a.q3_repoPerDay.available, true);
  assert.equal(a.q3_repoPerDay.aRepoHasTwoNodesOnOneUtcDay, false);
  assert.deepEqual([a.q6_releases.ownedRepos, a.q6_releases.reposWithAtLeastOneRelease, a.q6_releases.releasesInReturnedRepos], [7, 1, 3]);
  assert.equal(a.q7_visibility.tokenTier, "public (no repo scope)");
  assert.equal(a.q7_visibility.privateReposListable.privateReposVisible, false);
  assert.equal(a.q7_visibility.commitContributionsTotal, a.q7_visibility.commitContributionsListedByRepo);
  assert.ok(a.q7_authorFilter.perRepo.every((r) => r.equal === true && r.restKeepsAuthorOffset === false));
  assert.equal(a.q5_cost.requestsSent, report.requestsSent);
  assert.equal(a.q5_cost.graphqlPointsUsedByThisRun, gh.requests.filter((r) => r.method === "POST").length, "the rate-limit delta equals the GraphQL calls actually sent");
  assert.equal(a.calendarVsEvents.activeDaysExplainedByEvents, a.calendarVsEvents.calendarActiveDays);
});

await test("NOTHING sensitive reaches the report: token, login, user id, repo names and ids are all gone", async () => {
  const { report } = await run({}, { repos: ["octo-user/ghost-scratch"] });
  const text = JSON.stringify(report);
  for (const secret of [TOKEN, "octo-user", "secret-project", "ghost-scratch", "R_1", "R_2", VIEWER.id, "gh" + "p_"]) assert.ok(!text.includes(secret), `leaked: ${secret}`);
  assert.ok(text.includes("repo1"), "repositories are labelled instead");
});

await test("an API error message that quotes a repository name is redacted too", async () => {
  const { report } = await run({ leakyError: true });
  const text = JSON.stringify(report);
  assert.ok(!text.includes("secret-project") && !text.includes("octo-user"));
  assert.ok(/redacted/.test(text), "the message survived, with the name removed");
});

await test("READ-ONLY and GitHub-only: GET/POST to api.github.com, POST only to /graphql, never a mutation", async () => {
  const { gh } = await run();
  assert.ok(gh.requests.length > 10);
  for (const r of gh.requests) {
    assert.ok(r.url.startsWith("https://api.github.com/"), r.url);
    assert.ok(r.method === "GET" || (r.method === "POST" && r.url === "https://api.github.com/graphql"), `${r.method} ${r.url}`);
    assert.ok(!/\bmutation\b/i.test(r.body?.query ?? ""), "no mutation");
    assert.equal(r.auth, `Bearer ${TOKEN}`);
    assert.equal(r.redirect, "error", "a redirect would carry the token to another host: refused");
  }
});

await test("the request budget is a hard cap, and a tiny cap degrades into a report rather than a crash", async () => {
  const normal = await run();
  assert.ok(normal.report.requestsSent <= 25, `about 20 requests, got ${normal.report.requestsSent}`);
  const capped = await run({}, { maxRequests: 5 });
  assert.ok(capped.gh.requests.length <= 5);
  assert.equal(capped.report.requestsSent, capped.gh.requests.length);
  assert.ok(capped.report.answers || capped.report.fatal, "still a structured report");
});

await test("one query family failing is recorded as such; the rest of the probe carries on", async () => {
  const { report } = await run({ failFamily: "pullRequests" });
  const f = report.answers.q2_fields.families;
  assert.equal(f.pullRequests.ok, false);
  assert.match(f.pullRequests.error, /not accessible/);
  assert.equal(f.commits.ok, true);
  assert.match(report.answers.q4_dayBucket.verdict, /^UTC — /);
});

await test("a token that GitHub refuses ends the run cleanly with a fatal note and no leak", async () => {
  const { report } = await run({ unauthorized: true });
  assert.match(report.fatal, /could not identify/);
  assert.ok(!JSON.stringify(report).includes(TOKEN));
});

await test("a repo given with --repo that GitHub did not count is reported as such (and not by name)", async () => {
  const { report } = await run({}, { repos: ["octo-user/ghost-scratch"] });
  const miss = report.answers.q4_dayBucket.perRepo.find((r) => r.notInContributions);
  assert.ok(miss && /^repo\d+$/.test(miss.repo));
});

await test("compareBuckets: finds the discriminating day and scores each hypothesis", () => {
  const commits = [{ authoredDate: "2026-12-08T01:00:00+05:30", committedDate: "2026-12-07T19:30:00Z" }];
  const asUtc = compareBuckets(new Map([["2026-12-07", 1]]), commits, "2026-11-01");
  assert.deepEqual([asUtc.discriminatingCommits, asUtc.discriminatingDays], [1, 2]);
  assert.deepEqual([asUtc.utcAuthored.daysMatching, asUtc.authorLocal.daysMatching], [2, 0]);
  const asLocal = compareBuckets(new Map([["2026-12-08", 1]]), commits, "2026-11-01");
  assert.equal(asLocal.authorLocal.matchOnDiscriminatingDays, 2, "both discriminating days agree with the author-local bucketing");
  assert.equal(asLocal.utcAuthored.matchOnDiscriminatingDays, 0);
  assert.match(bucketVerdict([{ compare: asLocal }]), /^AUTHOR-LOCAL/);
  assert.match(bucketVerdict([{ compare: { discriminatingDays: 2, utcAuthored: { matchOnDiscriminatingDays: 1 }, authorLocal: { matchOnDiscriminatingDays: 1 } } }]), /^MIXED/);
  assert.match(bucketVerdict([]), /^INCONCLUSIVE/);
});

console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
