#!/usr/bin/env node
// scripts/spike-phase6.mjs — Building Plan, Phase 6, Step 0: the API spike.
//
// WHAT IT IS: a one-off, READ-ONLY probe you run on your machine with a real GitHub token.
// It answers the seven [to verify] questions in Plan §7 Phase 6 so that nothing is built on a
// belief. It is NOT part of the extension: scripts/ is never shipped, and it shares no code
// with it (so it cannot weaken any extension invariant).
//
// WHAT IT SENDS: GETs and read-only GraphQL queries to https://api.github.com — nothing else,
// never a mutation, never a write, about 20 requests (hard cap 40, see --max-requests).
// WHAT IT PRINTS: counts, shapes, costs and verdicts as JSON on stdout. It never prints the
// token, your login, your user id, repository names/ids or commit hashes: every such value is
// replaced by "<redacted>" or a label (repo1, repo2) before anything is printed.
//
// RUN (PowerShell):   $env:GITHUB_TOKEN = "<token>"; node scripts/spike-phase6.mjs
// RUN (bash/zsh):     GITHUB_TOKEN=<token> node scripts/spike-phase6.mjs
// OPTIONS:            --repo owner/name   include this repo in the day-bucket test (repeatable)
//                     --days N            window for the event probes (default 30, max 90)
//                     --max-requests N    safety cap (default 40)
// The token is read from the environment only (never from an argument, which shells keep in
// history). A classic token with just `read:user` is the representative case: that is the
// default tier every GITSTREAK user has. Run it a second time with `repo` to see the difference.
import { pathToFileURL } from "node:url";

export const PROBE_VERSION = 1;
const API = "https://api.github.com";
const DAY = 86_400_000;
const RATE = "rateLimit { cost limit remaining nodeCount resetAt }";

// ---------------------------------------------------------------- small pure helpers
const iso = (ms) => new Date(ms).toISOString();
const dateOf = (ts) => new Date(ts).toISOString().slice(0, 10); // the UTC day of an instant
const localDateOf = (ts) => String(ts).slice(0, 10); // a GitTimestamp keeps its own offset: its own date
const timeOfDayUtc = (ts) => `${new Date(ts).toISOString().slice(11, 19)}Z`;
const bump = (map, key, n = 1) => map.set(key, (map.get(key) ?? 0) + n);
const msg = (e) => String(e?.message ?? e).slice(0, 200);
const gqlError = (r) => (r.errors?.[0]?.message ? String(r.errors[0].message).slice(0, 200) : r.status >= 400 ? `HTTP ${r.status}` : null);
const costOf = (r) => (r.rate ? { cost: r.rate.cost, nodeCount: r.rate.nodeCount, remaining: r.rate.remaining } : null);
const shapeOf = (ts) => String(ts).replace(/\d/g, "d");
async function safe(fn) {
  try {
    return await fn();
  } catch (e) {
    return { ok: false, error: msg(e) };
  }
}

// ---------------------------------------------------------------- the only network code
function createClient({ token, fetchImpl, maxRequests }) {
  let sent = 0;
  const base = { Authorization: `Bearer ${token}`, "User-Agent": "gitstreak-phase6-spike", Accept: "application/vnd.github+json" };
  async function send(url, init) {
    if (sent >= maxRequests) throw new Error(`request budget (${maxRequests}) exhausted`);
    sent++;
    const res = await fetchImpl(url, { ...init, redirect: "error", signal: AbortSignal.timeout(25_000), headers: { ...base, ...init.headers } });
    let body = null;
    try {
      body = await res.json();
    } catch {
      /* not JSON */
    }
    return { status: res.status, headers: res.headers, body };
  }
  return {
    get sent() {
      return sent;
    },
    rest: (path) => send(`${API}${path}`, { method: "GET", headers: {} }),
    async graphql(query, variables = {}) {
      const r = await send(`${API}/graphql`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query, variables }) });
      return { ...r, data: r.body?.data ?? null, errors: r.body?.errors ?? null, rate: r.body?.data?.rateLimit ?? null };
    },
  };
}

// ---------------------------------------------------------------- the day-bucket comparison (pure)
/** Compares what GitHub reports per day (`gqlDays`) with three ways of bucketing the same commits. */
export function compareBuckets(gqlDays, commits, fromDay) {
  const H = { utcAuthored: new Map(), authorLocal: new Map(), utcCommitted: new Map() };
  let discriminatingCommits = 0;
  for (const c of commits) {
    if (!c.authoredDate || !c.committedDate) continue;
    const utc = dateOf(c.authoredDate);
    const local = localDateOf(c.authoredDate);
    bump(H.utcAuthored, utc);
    bump(H.authorLocal, local);
    bump(H.utcCommitted, dateOf(c.committedDate));
    if (utc !== local) discriminatingCommits++;
  }
  const days = new Set([...gqlDays.keys(), ...H.utcAuthored.keys(), ...H.authorLocal.keys(), ...H.utcCommitted.keys()].filter((d) => d > fromDay));
  const discriminating = [...days].filter((d) => (H.utcAuthored.get(d) ?? 0) !== (H.authorLocal.get(d) ?? 0));
  const score = (map) => ({
    daysCompared: days.size,
    daysMatching: [...days].filter((d) => (map.get(d) ?? 0) === (gqlDays.get(d) ?? 0)).length,
    matchOnDiscriminatingDays: discriminating.filter((d) => (map.get(d) ?? 0) === (gqlDays.get(d) ?? 0)).length,
  });
  return { discriminatingCommits, discriminatingDays: discriminating.length, utcAuthored: score(H.utcAuthored), authorLocal: score(H.authorLocal), utcCommitted: score(H.utcCommitted) };
}

export function bucketVerdict(perRepo) {
  const disc = perRepo.reduce((n, r) => n + (r.compare?.discriminatingDays ?? 0), 0); // one such commit touches TWO days
  const commits = perRepo.reduce((n, r) => n + (r.compare?.discriminatingCommits ?? 0), 0);
  if (!perRepo.length) return "INCONCLUSIVE — no repository with counted commits in the window could be compared.";
  if (disc === 0) {
    return "INCONCLUSIVE — no commit in the window lands on a different day under UTC and under its own author offset. Make one (see the run notes: a commit authored between 00:00 and 05:30 IST, or a back-dated scratch commit) and run again.";
  }
  const sum = (key) => perRepo.reduce((n, r) => n + (r.compare?.[key]?.matchOnDiscriminatingDays ?? 0), 0);
  const utc = sum("utcAuthored"), local = sum("authorLocal");
  const evidence = `${commits} commit(s) fall on a different day under the two rules`;
  if (utc === disc && local < disc) return `UTC — GitHub files a commit under the UTC day of its author timestamp (${evidence}; a UTC profile timezone would look identical).`;
  if (local === disc && utc < disc) return `AUTHOR-LOCAL — GitHub files a commit under the day of its own author offset (${evidence}).`;
  return `MIXED/NEITHER — on the discriminating days utc matched ${utc}/${disc}, author-local ${local}/${disc} (${evidence}). Send the whole report; do not decide D-08 from this.`;
}

// ---------------------------------------------------------------- the probe
export async function runSpike({ token, fetchImpl = fetch, repos = [], days = 30, maxRequests = 40, now = new Date() }) {
  const nowMs = now.getTime();
  const fromMs = nowMs - days * DAY;
  const fromDay = dateOf(fromMs);
  const c = createClient({ token, fetchImpl, maxRequests });
  const secrets = new Set([token]);
  const labels = new Map(); // repo id/name -> "repoN"
  const label = (key) => (labels.has(key) ? labels.get(key) : (labels.set(key, `repo${labels.size + 1}`), labels.get(key)));
  const report = { probeVersion: PROBE_VERSION, windowDays: days, answers: {}, details: {} };
  const q = (sel) => `query($from: DateTime!, $to: DateTime!) { ${RATE} viewer { contributionsCollection(from: $from, to: $to) { ${sel} } } }`;
  const vars = { from: iso(fromMs), to: iso(nowMs) };

  const rl0 = await safe(async () => (await c.rest("/rate_limit")).body?.resources ?? null);

  // ---- identity, token tier ----
  const who = await safe(async () => {
    const g = await c.graphql(`query { viewer { id login createdAt } ${RATE} }`);
    const v = g.data?.viewer;
    if (!v) throw new Error(gqlError(g) ?? "no viewer in the answer");
    secrets.add(v.id);
    secrets.add(v.login);
    const u = await c.rest("/user");
    const raw = u.headers.get("x-oauth-scopes");
    const scopes = raw === null ? null : raw.split(",").map((s) => s.trim()).filter(Boolean);
    return { ok: true, viewer: v, scopes, cost: costOf(g) };
  });
  if (!who.ok) {
    report.fatal = `could not identify the token's user: ${who.error}`;
    return redact(report, secrets, c);
  }
  const { viewer } = who;
  report.token = {
    scopes: who.scopes ?? "not exposed (fine-grained token)",
    tier: who.scopes === null ? "unknown" : who.scopes.includes("repo") ? "private (repo)" : "public (no repo scope)",
    accountAgeYears: Math.round(((nowMs - Date.parse(viewer.createdAt)) / DAY / 365.25) * 10) / 10,
  };

  // ---- Q1: the longest contributionsCollection range ----
  const ranges = [];
  for (const span of [365, 366, 400]) {
    ranges.push(
      await safe(async () => {
        const r = await c.graphql(`query($from: DateTime!, $to: DateTime!) { ${RATE} viewer { contributionsCollection(from: $from, to: $to) { totalCommitContributions } } }`, { from: iso(nowMs - span * DAY), to: iso(nowMs) });
        const error = gqlError(r);
        return { spanDays: span, ok: !error, error, cost: costOf(r) };
      }),
    );
  }
  const years = await safe(async () => {
    const r = await c.graphql(`query { ${RATE} viewer { contributionsCollection { contributionYears } } }`);
    const ys = r.data?.viewer?.contributionsCollection?.contributionYears;
    if (!Array.isArray(ys)) throw new Error(gqlError(r) ?? "no contributionYears");
    return { ok: true, count: ys.length, first: Math.min(...ys), last: Math.max(...ys), cost: costOf(r) };
  });
  report.answers.q1_maxRange = {
    largestOkSpanDays: Math.max(0, ...ranges.filter((r) => r.ok).map((r) => r.spanDays)),
    firstFailure: ranges.find((r) => !r.ok) ?? null,
    contributionYears: years,
    note: "Phase 7 needs one request per contribution year to read the whole history.",
  };
  report.details.rangeProbes = ranges;

  // ---- Q2: event families, their fields and cost ----
  const families = {
    commits: q(`totalCommitContributions restrictedContributionsCount hasAnyRestrictedContributions commitContributionsByRepository(maxRepositories: 100) { repository { nameWithOwner id isPrivate isFork } contributions(first: 100) { totalCount nodes { commitCount occurredAt isRestricted } } }`),
    pullRequests: q(`totalPullRequestContributions pullRequestContributions(first: 100) { totalCount nodes { occurredAt pullRequest { merged repository { id isPrivate isFork } } } }`),
    reviews: q(`totalPullRequestReviewContributions pullRequestReviewContributions(first: 100) { totalCount nodes { occurredAt pullRequest { repository { id isPrivate } } } }`),
    issues: q(`totalIssueContributions issueContributions(first: 100) { totalCount nodes { occurredAt issue { repository { id isPrivate } } } }`),
    repositories: q(`totalRepositoryContributions repositoryContributions(first: 100) { totalCount nodes { occurredAt repository { id isFork isPrivate } } }`),
    calendar: q(`contributionCalendar { totalContributions weeks { contributionDays { date contributionCount } } }`),
  };
  const raw = {};
  const familyReport = {};
  for (const [name, query] of Object.entries(families)) {
    familyReport[name] = await safe(async () => {
      const r = await c.graphql(query, vars);
      const col = r.data?.viewer?.contributionsCollection;
      if (!col) throw new Error(gqlError(r) ?? "no contributionsCollection");
      raw[name] = col;
      return { ok: true, cost: costOf(r) };
    });
  }

  // normalise every event we got into { kind, ts, repoId, count }
  const events = [];
  const repoIds = new Set();
  const shapes = {};
  const note = (kind, nodes, repoOf) => {
    for (const n of nodes ?? []) {
      const repoId = repoOf(n);
      if (repoId) repoIds.add(repoId);
      events.push({ kind, ts: n.occurredAt, repoId, count: n.commitCount ?? 1 });
    }
  };
  const perRepoCommits = [];
  for (const entry of raw.commits?.commitContributionsByRepository ?? []) {
    secrets.add(entry.repository.nameWithOwner);
    secrets.add(entry.repository.id);
    const nodes = entry.contributions?.nodes ?? [];
    perRepoCommits.push({ repo: entry.repository, total: nodes.reduce((s, n) => s + (n.commitCount ?? 0), 0), nodes, truncated: (entry.contributions?.totalCount ?? 0) > nodes.length });
    note("commit", nodes, () => entry.repository.id);
  }
  note("pullRequest", raw.pullRequests?.pullRequestContributions?.nodes, (n) => n.pullRequest?.repository?.id);
  note("review", raw.reviews?.pullRequestReviewContributions?.nodes, (n) => n.pullRequest?.repository?.id);
  note("issue", raw.issues?.issueContributions?.nodes, (n) => n.issue?.repository?.id);
  note("repository", raw.repositories?.repositoryContributions?.nodes, (n) => n.repository?.id);
  for (const id of repoIds) secrets.add(id);
  for (const kind of ["commit", "pullRequest", "review", "issue", "repository"]) {
    const times = [...new Set(events.filter((e) => e.kind === kind).map((e) => timeOfDayUtc(e.ts)))];
    shapes[kind] = { events: events.filter((e) => e.kind === kind).length, distinctTimesOfDayUtc: times.length, samples: times.slice(0, 3), occurredAtShape: events.find((e) => e.kind === kind) ? shapeOf(events.find((e) => e.kind === kind).ts) : null };
  }
  const truncated = {
    commitsByRepoMaxed: (raw.commits?.commitContributionsByRepository?.length ?? 0) >= 100,
    anyRepoNodesTruncated: perRepoCommits.some((r) => r.truncated),
    pullRequests: (raw.pullRequests?.pullRequestContributions?.totalCount ?? 0) > (raw.pullRequests?.pullRequestContributions?.nodes?.length ?? 0),
    reviews: (raw.reviews?.pullRequestReviewContributions?.totalCount ?? 0) > (raw.reviews?.pullRequestReviewContributions?.nodes?.length ?? 0),
    issues: (raw.issues?.issueContributions?.totalCount ?? 0) > (raw.issues?.issueContributions?.nodes?.length ?? 0),
  };
  report.answers.q2_fields = { families: familyReport, totals: { commits: raw.commits?.totalCommitContributions ?? null, pullRequests: raw.pullRequests?.totalPullRequestContributions ?? null, reviews: raw.reviews?.totalPullRequestReviewContributions ?? null, issues: raw.issues?.totalIssueContributions ?? null, repositories: raw.repositories?.totalRepositoryContributions ?? null }, distinctRepositories: repoIds.size, truncated };

  // ---- Q3: is "commits per repository per day" available? ----
  const multiNodeSameDay = perRepoCommits.some((r) => {
    const seen = new Set();
    return r.nodes.some((n) => (seen.has(dateOf(n.occurredAt)) ? true : (seen.add(dateOf(n.occurredAt)), false)));
  });
  report.answers.q3_repoPerDay = {
    available: Boolean(familyReport.commits?.ok) && perRepoCommits.length > 0,
    reposWithCommits: perRepoCommits.length,
    maxNodesInOneRepo: Math.max(0, ...perRepoCommits.map((r) => r.nodes.length)),
    aRepoHasTwoNodesOnOneUtcDay: multiNodeSameDay,
    note: "false means one node per repo per day: the repo×day unit the Plan proposes exists as-is.",
  };

  // ---- calendar vs events (also feeds D-08) ----
  const calendarDays = new Map();
  for (const w of raw.calendar?.contributionCalendar?.weeks ?? []) for (const d of w.contributionDays ?? []) calendarDays.set(d.date, d.contributionCount);
  const eventDays = new Map();
  for (const e of events) bump(eventDays, dateOf(e.ts), e.count);
  const compared = [...calendarDays.keys()].filter((d) => d > fromDay);
  const activeCal = compared.filter((d) => calendarDays.get(d) > 0);
  const near = events
    .filter((e) => e.kind !== "commit")
    .map((e) => ({ e, day: dateOf(e.ts), t: timeOfDayUtc(e.ts) }))
    .filter(({ day, t }) => day > fromDay && (t >= "18:00:00Z" || t < "06:00:00Z") && (calendarDays.get(day) ?? 0) === 0)
    .slice(0, 5)
    .map(({ day, t }) => ({ daysAgo: Math.round((Date.parse(`${dateOf(nowMs)}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / DAY), timeOfDayUtc: t, calendarOwnUtcDay: calendarDays.get(day) ?? 0, calendarNextDay: calendarDays.get(dateOf(Date.parse(`${day}T00:00:00Z`) + DAY)) ?? null, calendarPrevDay: calendarDays.get(dateOf(Date.parse(`${day}T00:00:00Z`) - DAY)) ?? null }));
  report.answers.calendarVsEvents = {
    calendarAvailable: Boolean(familyReport.calendar?.ok),
    comparedDays: compared.length,
    calendarActiveDays: activeCal.length,
    activeDaysExplainedByEvents: activeCal.filter((d) => (eventDays.get(d) ?? 0) > 0).length,
    daysWithExactCountMatch: compared.filter((d) => (calendarDays.get(d) ?? 0) === (eventDays.get(d) ?? 0)).length,
    eventDaysThatAreInactiveOnTheCalendar: [...eventDays.keys()].filter((d) => d > fromDay && (calendarDays.get(d) ?? 0) === 0).length,
    nonCommitEventsNearUtcMidnightOnAnInactiveCalendarDay: near,
    note: "Differences are expected for restricted (private) contributions; a pattern of near-midnight misses points at a non-UTC bucket.",
  };
  report.details.eventShapes = shapes;

  // ---- Q5/Q7 part 1: owned repositories, releases, visibility ----
  report.answers.q6_releases = await safe(async () => {
    const r = await c.graphql(`query { ${RATE} viewer {
      owned: repositories(ownerAffiliations: OWNER, first: 1) { totalCount }
      ownedPublic: repositories(ownerAffiliations: OWNER, privacy: PUBLIC, first: 1) { totalCount }
      ownedPrivate: repositories(ownerAffiliations: OWNER, privacy: PRIVATE, first: 1) { totalCount }
      originals: repositories(ownerAffiliations: OWNER, isFork: false, first: 100, orderBy: { field: PUSHED_AT, direction: DESC }) {
        totalCount pageInfo { hasNextPage } nodes { isPrivate isArchived releases(first: 1) { totalCount } } } } }`);
    const v = r.data?.viewer;
    if (!v) throw new Error(gqlError(r) ?? "no viewer");
    const nodes = v.originals.nodes ?? [];
    return {
      ok: true,
      cost: costOf(r),
      ownedRepos: v.owned.totalCount,
      ownedPublic: v.ownedPublic.totalCount,
      ownedPrivateVisibleToThisToken: v.ownedPrivate.totalCount,
      nonForkReturned: nodes.length,
      nonForkTotal: v.originals.totalCount,
      moreThanOnePage: Boolean(v.originals.pageInfo?.hasNextPage),
      reposWithAtLeastOneRelease: nodes.filter((n) => n.releases?.totalCount > 0).length,
      releasesInReturnedRepos: nodes.reduce((s, n) => s + (n.releases?.totalCount ?? 0), 0),
      archivedInReturned: nodes.filter((n) => n.isArchived).length,
      note: "releases(first:1){totalCount} costs nothing extra per repo beyond node count; 100 repos per page.",
    };
  });
  const privateRest = await safe(async () => {
    const r = await c.rest("/user/repos?visibility=private&per_page=1");
    return { ok: r.status === 200, status: r.status, privateReposVisible: Array.isArray(r.body) ? r.body.length > 0 : null };
  });

  // ---- Q4 and Q7: the day bucket (D-08) and author-filtered commits ----
  const wanted = repos.map((r) => r.toLowerCase());
  const candidates = [
    ...wanted.map((w) => perRepoCommits.find((r) => r.repo.nameWithOwner.toLowerCase() === w) ?? { missing: w }),
    ...perRepoCommits.filter((r) => !r.repo.isFork && !wanted.includes(r.repo.nameWithOwner.toLowerCase())).sort((a, b) => b.total - a.total),
  ].slice(0, 3);
  const bucket = [];
  const author = [];
  for (const cand of candidates) {
    if (cand.missing) {
      secrets.add(cand.missing);
      bucket.push({ repo: label(cand.missing), notInContributions: true, hint: "GitHub did not count any commit in this repo in the window: non-default branch, fork, an unlinked email, or it has not appeared yet (can take minutes)." });
      continue;
    }
    const full = cand.repo.nameWithOwner;
    const [owner, name] = full.split("/");
    const tag = label(cand.repo.id);
    const gqlDays = new Map();
    for (const n of cand.nodes) bump(gqlDays, dateOf(n.occurredAt), n.commitCount ?? 0);
    const hist = await safe(async () => {
      const r = await c.graphql(`query($owner: String!, $name: String!, $since: GitTimestamp!, $author: ID!) { ${RATE} repository(owner: $owner, name: $name) { defaultBranchRef { target { ... on Commit { history(first: 100, since: $since, author: { id: $author }) { totalCount pageInfo { hasNextPage } nodes { authoredDate committedDate } } } } } } }`, { owner, name, since: iso(fromMs), author: viewer.id });
      const h = r.data?.repository?.defaultBranchRef?.target?.history;
      if (!h) throw new Error(gqlError(r) ?? "no history on the default branch");
      return { ok: true, h, cost: costOf(r) };
    });
    if (!hist.ok) {
      bucket.push({ repo: tag, ok: false, error: hist.error });
      continue;
    }
    bucket.push({
      repo: tag,
      ok: true,
      private: cand.repo.isPrivate,
      commitsInHistory: hist.h.totalCount,
      historyTruncated: Boolean(hist.h.pageInfo?.hasNextPage),
      gqlDaysWithCommits: gqlDays.size,
      compare: compareBuckets(gqlDays, hist.h.nodes ?? [], fromDay),
      cost: hist.cost,
    });
    const rest = await safe(async () => {
      const r = await c.rest(`/repos/${owner}/${name}/commits?author=${encodeURIComponent(viewer.login)}&since=${encodeURIComponent(iso(fromMs))}&per_page=100`);
      if (r.status !== 200 || !Array.isArray(r.body)) throw new Error(`HTTP ${r.status}`);
      const first = r.body[0]?.commit?.author?.date;
      return { ok: true, restCommits: r.body.length, graphQlCommits: hist.h.totalCount, equal: r.body.length === hist.h.totalCount, nextPageExists: /rel="next"/.test(r.headers.get("link") ?? ""), restDateShape: first ? shapeOf(first) : null, restKeepsAuthorOffset: first ? !/Z$/.test(first) : null, requests: 1 };
    });
    author.push({ repo: tag, ...rest });
  }
  report.answers.q4_dayBucket = { verdict: bucketVerdict(bucket), perRepo: bucket, how: "Per-repo, per-day counts GitHub reports are compared with the same commits bucketed three ways (UTC of the author time, the author's own offset, UTC of the commit time). Only days where the first two differ can decide." };
  report.answers.q7_authorFilter = { perRepo: author, note: "equal:true on every repo means ?author=<login> is an accurate per-user filter at one request per repo." };

  // ---- Q5 cost totals and Q6 visibility ----
  const rl1 = await safe(async () => (await c.rest("/rate_limit")).body?.resources ?? null);
  const costs = [...ranges.map((r) => r.cost), years.cost, ...Object.values(familyReport).map((f) => f.cost), report.answers.q6_releases.cost, ...bucket.map((b) => b.cost)].filter(Boolean);
  report.answers.q5_cost = {
    maxQueryCost: Math.max(0, ...costs.map((x) => x.cost ?? 0)),
    maxNodeCount: Math.max(0, ...costs.map((x) => x.nodeCount ?? 0)),
    requestsSent: c.sent,
    graphqlPointsUsedByThisRun: rl0?.graphql && rl1?.graphql ? rl1.graphql.used - rl0.graphql.used : null,
    graphqlRemaining: rl1?.graphql?.remaining ?? null,
    note: "Each GraphQL query reports its own cost; the delta line comes from /rate_limit and can lag by one request.",
  };
  report.answers.q7_visibility = {
    tokenTier: report.token.tier,
    commitContributionsTotal: raw.commits?.totalCommitContributions ?? null,
    commitContributionsListedByRepo: perRepoCommits.reduce((s, r) => s + r.total, 0),
    restrictedContributionsCount: raw.commits?.restrictedContributionsCount ?? null,
    hasAnyRestrictedContributions: raw.commits?.hasAnyRestrictedContributions ?? null,
    reposInContributions: { public: perRepoCommits.filter((r) => !r.repo.isPrivate).length, private: perRepoCommits.filter((r) => r.repo.isPrivate).length, forks: perRepoCommits.filter((r) => r.repo.isFork).length },
    privateReposListable: privateRest,
    note: "A gap between total and listed commits, or restricted > 0, is activity the extension can count but never attribute to a repo.",
  };
  report.requestsSent = c.sent;
  return redact(report, secrets, c);
}

/** Last line of defence: nothing sensitive leaves this function, whatever the probes put in. */
export function redact(report, secrets, client) {
  let text = JSON.stringify(report, null, 2);
  for (const s of [...secrets].filter((x) => typeof x === "string" && x.length >= 3).sort((a, b) => b.length - a.length)) text = text.split(s).join("<redacted>");
  text = text.replace(/gh[pousr]_[A-Za-z0-9]{20,}/g, "<redacted>").replace(/github_pat_[A-Za-z0-9_]{20,}/g, "<redacted>");
  const out = JSON.parse(text);
  if (client) out.requestsSent = client.sent;
  return out;
}

// ---------------------------------------------------------------- command line
function parseArgs(argv) {
  const opts = { repos: [], days: 30, maxRequests: 40 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--repo") opts.repos.push(String(argv[++i] ?? ""));
    else if (a === "--days") opts.days = Math.min(90, Math.max(7, Number(argv[++i]) || 30));
    else if (a === "--max-requests") opts.maxRequests = Math.min(100, Math.max(5, Number(argv[++i]) || 40));
    else if (a === "--help" || a === "-h") opts.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  for (const r of opts.repos) if (!/^[\w.-]+\/[\w.-]+$/.test(r)) throw new Error(`--repo wants owner/name, got "${r}"`);
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
      console.error("Usage: GITHUB_TOKEN=<token> node scripts/spike-phase6.mjs [--repo owner/name]... [--days N] [--max-requests N]");
      process.exit(0);
    }
    const token = (process.env.GITHUB_TOKEN ?? "").trim();
    if (!token) {
      console.error("Set GITHUB_TOKEN first (PowerShell: $env:GITHUB_TOKEN = \"<token>\"). The token is never printed.");
      process.exit(2);
    }
    console.error(`Probing api.github.com read-only (cap ${opts.maxRequests} requests, window ${opts.days} days)...`);
    const report = await runSpike({ token, ...opts });
    console.log(JSON.stringify(report, null, 2));
    console.error(`Done: ${report.requestsSent} requests. Paste everything printed above (it is redacted).`);
  } catch (e) {
    console.error(`spike failed: ${msg(e)}`);
    process.exit(1);
  }
}
