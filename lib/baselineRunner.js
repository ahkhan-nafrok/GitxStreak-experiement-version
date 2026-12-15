// lib/baselineRunner.js
// Phase 7: the one-time, user-started, resumable read of the developer's whole
// GitHub history. Runs in the service worker. Every side effect is injected so it
// runs in Node.
//
// Guarantees (each has a test):
//   - NEVER pays XP: this file imports no progression code, and a test proves the
//     ledger is byte-identical after a full run (decision D-06).
//   - Bounded: at most MAX_REQUESTS (1 identity + ≤ 20 years + ≤ 5 repo pages) across
//     ALL runs of one baseline (the count is stored), paced between requests.
//   - Resumable: state is written after EVERY step; a killed worker, a closed browser
//     or a rate-limit pause continues at the saved cursor and never refetches a year.
//   - One at a time: concurrent starts share the running one.
//   - Cancel leaves an honestly labelled PARTIAL result, never an empty one.
//   - Never throws. A disconnect / reconnect mid-run stops writing; nothing of the
//     old account is kept (and Disconnect wipes gsHistory).
//   - A rate limit pauses (with a time) instead of failing; an auth error stops without
//     touching the token flag (the refresh path owns that).
import { GitHubAuthError, GitHubRateLimitError } from "./github.js";
import { getConnectionId } from "./authState.js";
import { toDateKeyUTC } from "./pulse.js";
import {
  HISTORY_KEY, IDENTITY_QUERY, MAX_REPO_PAGES, MAX_REQUESTS, REPOS_QUERY, YEAR_QUERY,
  emptyRepos, foldRepoPage, historyFor, isFinished, newHistory, parseIdentity, parseYear, yearRange,
} from "./history.js";

export const BASELINE_START_MESSAGE = "gitstreak:baseline-start";
export const BASELINE_CANCEL_MESSAGE = "gitstreak:baseline-cancel";
export const BASELINE_RESUME_MESSAGE = "gitstreak:baseline-resume";
export const PACE_MS = 1200;
export const PAUSE_MIN_MS = 60_000;
export const PAUSE_MAX_MS = 60 * 60_000;
export const PAUSE_DEFAULT_MS = 15 * 60_000;

const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * @param {object} deps
 * @param {{get:Function,set:Function}} deps.adapter
 * @param {()=>Promise<string|null>} deps.getToken
 * @param {Function} deps.ghGraphQL  (query, variables, token) → data
 * @param {()=>Date} [deps.now]
 * @param {(ms:number)=>Promise<void>} [deps.sleep]
 * @param {number} [deps.paceMs]
 */
export function createBaselineRunner({ adapter, getToken, ghGraphQL, now = () => new Date(), sleep = realSleep, paceMs = PACE_MS }) {
  let inFlight = null;
  let cancelRequested = false;

  const readStored = async () => (await adapter.get([HISTORY_KEY]))[HISTORY_KEY] || null;
  const save = (h) => adapter.set({ [HISTORY_KEY]: h });
  const stamp = (h) => ({ ...h, updatedAt: now().toISOString() });

  /** Ends the run with a result the user can read; `reason` says why it stopped early. */
  async function finish(h, status, stopReason = null) {
    const done = stamp({ ...h, status, stopReason, pausedUntil: 0, finishedAt: now().toISOString() });
    await save(done);
    return done;
  }

  async function drive(h, { token, connectionId }) {
    const same = async () => (await getConnectionId(adapter)) === connectionId;
    let spentThisRun = 0;
    try {
      for (;;) {
        if (cancelRequested) return { status: "partial", stopReason: "cancelled", history: await finish(h, "partial", "cancelled") };
        const hasYear = h.plan.next < h.plan.years.length;
        if (!hasYear && h.reposNext.done) {
          const status = h.plan.cappedYears > 0 || h.repos?.truncated ? "partial" : "complete";
          const capped = h.plan.cappedYears > 0 || h.repos?.truncated === true;
          return { status, history: await finish(h, status, capped ? "cap" : null) };
        }
        if (h.requests >= MAX_REQUESTS) return { status: "partial", stopReason: "cap", history: await finish(h, "partial", "cap") };

        if (spentThisRun > 0) await sleep(paceMs);
        if (cancelRequested) continue; // re-check after the pause
        if (!(await same())) return { status: "superseded" };

        let data;
        const year = hasYear ? h.plan.years[h.plan.next] : null;
        h = { ...h, requests: h.requests + 1 }; // an attempt counts, so rate-limited retries can't exceed the cap
        spentThisRun++;
        try {
          data = hasYear
            ? await ghGraphQL(YEAR_QUERY, yearRange(year, h.asOfDateKey), token)
            : await ghGraphQL(REPOS_QUERY, { cursor: h.reposNext.cursor }, token);
        } catch (e) {
          if (!(await same())) return { status: "superseded" };
          if (e instanceof GitHubRateLimitError) {
            const until = now().getTime() + clamp(e.retryAtMs ? e.retryAtMs - now().getTime() : PAUSE_DEFAULT_MS, PAUSE_MIN_MS, PAUSE_MAX_MS);
            h = stamp({ ...h, status: "paused", pausedUntil: until });
            await save(h);
            return { status: "paused", until };
          }
          if (e instanceof GitHubAuthError) return { status: "partial", stopReason: "auth", history: await finish(h, "partial", "auth") };
          console.warn("GITSTREAK baseline:", e);
          return { status: "partial", stopReason: "error", history: await finish(h, "partial", "error") };
        }
        if (!(await same())) return { status: "superseded" };

        if (hasYear) {
          if (data?.viewer?.id && data.viewer.id !== h.userId) return { status: "partial", stopReason: "error", history: await finish(h, "partial", "error") };
          const parsed = parseYear(data, year);
          if (!parsed.ok) {
            console.warn("GITSTREAK baseline:", parsed.reason);
            return { status: "partial", stopReason: "error", history: await finish(h, "partial", "error") };
          }
          h = stamp({ ...h, status: "running", pausedUntil: 0, years: { ...h.years, [String(year)]: parsed.record }, plan: { ...h.plan, next: h.plan.next + 1 } });
        } else {
          const page = data?.viewer?.repositories;
          if (!page || !Array.isArray(page.nodes)) {
            console.warn("GITSTREAK baseline: repository page missing");
            return { status: "partial", stopReason: "error", history: await finish(h, "partial", "error") };
          }
          const more = page.pageInfo?.hasNextPage === true && typeof page.pageInfo.endCursor === "string";
          const pages = h.reposNext.pages + 1;
          const capped = more && pages >= MAX_REPO_PAGES;
          h = stamp({
            ...h, status: "running", pausedUntil: 0,
            repos: foldRepoPage(h.repos ?? emptyRepos(), page, { more: capped }),
            reposNext: { done: !more || capped, cursor: more && !capped ? page.pageInfo.endCursor : null, pages },
          });
        }
        await save(h);
      }
    } catch (e) {
      console.warn("GITSTREAK baseline:", e);
      return { status: "partial", stopReason: "error" };
    }
  }

  /** Runs `h` to its end in the background and resolves with the final outcome. */
  function launch(h, ctx) {
    cancelRequested = false;
    inFlight = drive(h, ctx).finally(() => { inFlight = null; cancelRequested = false; });
    return inFlight;
  }

  async function context() {
    const token = await getToken(adapter);
    const connectionId = await getConnectionId(adapter);
    return token && connectionId ? { token, connectionId } : null;
  }

  /**
   * User pressed "Read my history" / "Continue" / "Read again". Continues an unfinished baseline for this
   * account and connection; otherwise starts a fresh one (replacing a finished, foreign or damaged one).
   */
  async function start() {
    if (inFlight) return { status: "already-running" };
    try {
      const ctx = await context();
      if (!ctx) return { status: "no-token" };
      const todayKey = toDateKeyUTC(now());
      let data;
      try {
        data = await ghGraphQL(IDENTITY_QUERY, {}, ctx.token);
      } catch (e) {
        if (e instanceof GitHubRateLimitError) return { status: "rate-limited", until: e.retryAtMs ?? null };
        if (e instanceof GitHubAuthError) return { status: "auth-failed" };
        throw e;
      }
      if ((await getConnectionId(adapter)) !== ctx.connectionId) return { status: "superseded" };
      const id = parseIdentity(data, { todayKey });
      if (!id.ok) return { status: "error", message: id.reason };

      const existing = historyFor(await readStored(), id.userId, ctx.connectionId);
      let h;
      const continuing = !!existing && !isFinished(existing) && existing.requests < MAX_REQUESTS;
      if (continuing) {
        h = stamp({ ...existing, requests: existing.requests + 1, status: "running", stopReason: null, finishedAt: null, pausedUntil: 0 });
      } else {
        h = newHistory({ userId: id.userId, connectionId: ctx.connectionId, accountCreatedAt: id.createdAt, years: id.years, asOfDateKey: todayKey, now: now() });
        h.requests = 1; // the identity request
      }
      await save(h);
      launch(h, ctx);
      return { status: "started", resumed: continuing };
    } catch (e) {
      console.warn("GITSTREAK baseline:", e);
      return { status: "error", message: "Couldn't start reading your history — try again." };
    }
  }

  /** After a worker kill, a browser restart, a rate-limit pause or on popup open. Never starts a new baseline. */
  async function resume() {
    if (inFlight) return { status: "already-running" };
    try {
      const ctx = await context();
      if (!ctx) return { status: "nothing" };
      const stored = await readStored();
      const userId = stored?.userId;
      const h = historyFor(stored, userId, ctx.connectionId);
      if (!h || (h.status !== "running" && h.status !== "paused")) return { status: "nothing" };
      if (h.status === "paused" && now().getTime() < h.pausedUntil) return { status: "paused", until: h.pausedUntil };
      launch(stamp({ ...h, status: "running", pausedUntil: 0 }), ctx);
      return { status: "resumed" };
    } catch (e) {
      console.warn("GITSTREAK baseline:", e);
      return { status: "error" };
    }
  }

  /** Stops after the current request and keeps what was read as a partial result. */
  async function cancel() {
    if (inFlight) { cancelRequested = true; return { status: "cancelling" }; }
    try {
      const ctx = await context();
      const stored = await readStored();
      const h = ctx && stored ? historyFor(stored, stored.userId, ctx.connectionId) : null;
      if (h && (h.status === "running" || h.status === "paused")) { await finish(h, "partial", "cancelled"); return { status: "cancelled" }; }
      return { status: "nothing" };
    } catch (e) {
      console.warn("GITSTREAK baseline:", e);
      return { status: "error" };
    }
  }

  return { start, resume, cancel, idle: () => inFlight ?? Promise.resolve(null), isRunning: () => inFlight !== null };
}

/** Maps the popup's messages onto the runner; returns null for anything else (same shape as the refresh handler). */
export function createBaselineMessageHandler(runner) {
  return (msg) => {
    if (msg?.type === BASELINE_START_MESSAGE) return runner.start();
    if (msg?.type === BASELINE_CANCEL_MESSAGE) return runner.cancel();
    if (msg?.type === BASELINE_RESUME_MESSAGE) return runner.resume();
    return null;
  };
}
