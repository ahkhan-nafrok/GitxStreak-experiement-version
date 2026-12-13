// lib/refreshRunner.js
// The ONE refresh path: fetch the contribution calendar + last-pushed repos →
// write the Pulse cache → pay out progression. The service worker runs it (on
// an alarm, at startup, after connecting, and when the popup asks); the popup
// never fetches on its own. Every side effect is injected so it runs in Node.
//
// Guarantees (each has a test):
//   - Single flight: concurrent triggers share one run, never two requests.
//   - One run = one GraphQL + one REST request (invariant 21), a single
//     bounded async pass — never a loop — so an MV3 worker can't be killed
//     half-way through something long (R-03).
//   - Rate-limit posture: after GitHub says "too many requests" nothing is
//     sent, not even for a manual click, until the time it named.
//   - Never throws. Every outcome is a `{status}` result the caller can show.
//   - Progression can never change the outcome of a refresh (invariant 19):
//     the cache is written first and sync failures are only logged.
//   - A disconnect / reconnect mid-flight drops the result; a 401 for an old
//     token never flags a newer one; nothing of the old account stays on disk.
import { GitHubAuthError, GitHubRateLimitError } from "./github.js";
import { PULSE_CACHE_KEY, PULSE_CACHE_SCHEMA, cacheBelongsTo } from "./accountData.js";
import { ensureConnectionId, getConnectionId, getAuthFailed, setAuthFailed } from "./authState.js";
import {
  getRolling12MonthRange,
  toDateKeyUTC,
  CONTRIBUTION_QUERY,
  parseContributionCalendar,
  parseViewerId,
  buildContributionGrid,
} from "./pulse.js";

export const REFRESH_STATE_KEY = "gsRefreshState";
export const REFRESH_ALARM = "gitstreak-refresh";
export const REFRESH_PERIOD_MINUTES = 180;
export const REFRESH_FIRST_DELAY_MINUTES = 15;
export const REFRESH_MESSAGE = "gitstreak:refresh";
export const SYNC_PROGRESSION_MESSAGE = "gitstreak:sync-progression";
export const LAST_PUSHED_COUNT = 3;

/** How old a cache may be before a non-manual run bothers GitHub. Manual runs always go. */
export const TTL_MS = { "popup-open": 15 * 60_000, alarm: 90 * 60_000 };
const DEFAULT_TTL_MS = TTL_MS.alarm;
const MIN_BACKOFF_MS = 60_000;
const MAX_BACKOFF_MS = 60 * 60_000;
const UNKNOWN_BACKOFF_MS = 15 * 60_000;

/** Outcomes that mean "nothing was requested from GitHub for this trigger". */
const DID_NOT_FETCH = (r) => r.status === "fresh" || r.status === "no-token" || r.status === "superseded" || (r.status === "auth-failed" && r.skipped === true);

const isoOrNull = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);

/**
 * Is this cache current enough to show without asking GitHub again? It must
 * be for TODAY (UTC) — a day rollover always makes it stale — and younger than
 * `ttlMs`. A cache from before `lastPushedRepos` existed is stale too.
 */
export function isPulseCacheFresh(cache, now = new Date(), ttlMs = DEFAULT_TTL_MS) {
  if (!cache || !cache.asOfDateKey || !Array.isArray(cache.lastPushedRepos)) return false;
  if (cache.asOfDateKey !== toDateKeyUTC(now)) return false;
  const fetched = Date.parse(cache.fetchedAt);
  return Number.isFinite(fetched) && now.getTime() - fetched < ttlMs && fetched <= now.getTime() + 60_000;
}

/**
 * @param {object} deps
 * @param {{get:Function,set:Function}} deps.adapter        chrome.storage wrapper
 * @param {(adapter)=>Promise<string|null>} deps.getToken   reads the vault
 * @param {Function} deps.ghGraphQL
 * @param {Function} deps.getRecentlyPushedRepos
 * @param {(adapter, cache)=>Promise<{status:string}>} deps.syncProgression
 * @param {Function} [deps.enrich]  Phase 6 repo-activity step (lib/enrichRunner.js). Runs at most once per REAL
 *   refresh, after the Pulse cache is written; its failure can never change this run's result.
 * @param {()=>Date} [deps.now]
 */
export function createRefreshRunner({ adapter, getToken, ghGraphQL, getRecentlyPushedRepos, syncProgression, enrich = null, now = () => new Date() }) {
  let inFlight = null;
  let inFlightForced = false;

  const stillConnected = async (connectionId) => (await getConnectionId(adapter)) === connectionId;

  async function readState(connectionId) {
    const s = (await adapter.get([REFRESH_STATE_KEY]))[REFRESH_STATE_KEY];
    // Backoff and errors belong to ONE token: a new connection starts clean.
    return s && s.connectionId === connectionId ? s : { connectionId, backoffUntil: 0, lastSuccessAt: null, lastError: null };
  }
  const writeState = (state) => adapter.set({ [REFRESH_STATE_KEY]: state });

  function backoffUntil(error, nowMs) {
    const asked = Number.isFinite(error.retryAtMs) ? error.retryAtMs : nowMs + UNKNOWN_BACKOFF_MS;
    return Math.min(Math.max(asked, nowMs + MIN_BACKOFF_MS), nowMs + MAX_BACKOFF_MS);
  }

  async function execute({ reason, force }) {
    const token = await getToken(adapter);
    if (!token) return { status: "no-token" };

    const connectionId = await ensureConnectionId(adapter);
    const stored = (await adapter.get([PULSE_CACHE_KEY]))[PULSE_CACHE_KEY] || null;
    const cache = cacheBelongsTo(stored, connectionId) ? stored : null;
    const state = await readState(connectionId);
    const nowMs = now().getTime();

    if (state.backoffUntil > nowMs) return { status: "rate-limited", until: state.backoffUntil };
    if (!force) {
      // A token that already failed auth is not retried in the background; the
      // flag clears when the user reconnects (or a manual Update succeeds).
      if (await getAuthFailed(adapter)) return { status: "auth-failed", skipped: true };
      if (isPulseCacheFresh(cache, now(), TTL_MS[reason] ?? DEFAULT_TTL_MS)) return { status: "fresh" };
    }

    try {
      const range = getRolling12MonthRange(now());
      let pushedError = null;
      const [contribData, pushed] = await Promise.all([
        ghGraphQL(CONTRIBUTION_QUERY, { from: range.from, to: range.to }, token),
        // null (not []) on failure, so a flaky second call can't erase a good list.
        getRecentlyPushedRepos(token, LAST_PUSHED_COUNT).catch((e) => {
          pushedError = e;
          return null;
        }),
      ]);

      if (!(await stillConnected(connectionId))) return { status: "superseded" };

      const dayMap = parseContributionCalendar(contribData);
      // GitHub lists every day of the range, zeros included, so an empty map is a
      // malformed answer, not a quiet year. Never let it replace a good cache.
      if (Object.keys(dayMap).length === 0) throw new Error("GitHub sent back no calendar data — try again in a moment.");

      const newCache = {
        schemaVersion: PULSE_CACHE_SCHEMA,
        connectionId,
        viewerId: parseViewerId(contribData),
        asOfDateKey: range.asOfDateKey,
        dayMap,
        grid: buildContributionGrid(contribData),
        lastPushedRepos: pushed ?? cache?.lastPushedRepos ?? [],
        fetchedAt: now().toISOString(),
      };
      await adapter.set({ [PULSE_CACHE_KEY]: newCache });

      // A disconnect can land between the check above and this write. If it
      // did, don't leave the old account's data on disk.
      if (!(await stillConnected(connectionId))) {
        await adapter.set({ [PULSE_CACHE_KEY]: null });
        return { status: "superseded" };
      }

      await setAuthFailed(adapter, false);

      // Phase 6: one extra GraphQL (budget ≤ 3 per refresh), isolated like progression.
      let enrichment = null;
      let enrichLimit = null;
      if (enrich) {
        try {
          const r = await enrich({ token, connectionId, viewerId: newCache.viewerId });
          enrichment = r.status;
          if (r.status === "rate-limited") enrichLimit = { retryAtMs: r.retryAtMs };
        } catch (e) {
          console.warn("GITSTREAK enrichment:", e);
          enrichment = "error";
        }
      }

      const limitedBy = pushedError instanceof GitHubRateLimitError ? pushedError : enrichLimit;
      await writeState({
        connectionId,
        backoffUntil: limitedBy ? backoffUntil(limitedBy, nowMs) : 0,
        lastSuccessAt: newCache.fetchedAt,
        lastError: null,
        ...(enrich ? { enrichment } : {}),
      });

      // Pay out whatever XP this data justifies. It reads only what was just
      // fetched, and nothing it does or fails to do may change the result.
      let progression = "failed";
      try {
        progression = (await syncProgression(adapter, newCache)).status;
      } catch (e) {
        console.warn("GITSTREAK progression:", e);
      }
      return { status: "ok", progression, fetchedAt: newCache.fetchedAt, ...(enrich ? { enrichment } : {}) };
    } catch (e) {
      if (e instanceof GitHubAuthError) {
        // Only blame the CURRENT connection: a 401 for a token that has since
        // been replaced says nothing about the new one.
        if (!(await stillConnected(connectionId))) return { status: "superseded" };
        await setAuthFailed(adapter, true);
        return { status: "auth-failed" };
      }
      if (e instanceof GitHubRateLimitError) {
        const until = backoffUntil(e, nowMs);
        await writeState({ ...state, backoffUntil: until, lastError: { at: isoOrNull(nowMs), kind: "rate-limited" } });
        return { status: "rate-limited", until };
      }
      await writeState({ ...state, lastError: { at: isoOrNull(nowMs), kind: "error" } });
      return { status: "error", message: e?.message || "Couldn't refresh." };
    }
  }

  /**
   * @param {{reason?: "popup-open"|"alarm"|"startup"|"connected"|"manual", force?: boolean}} [opts]
   * `manual` and `connected` always go to GitHub (unless rate-limited).
   * @returns {Promise<{status: "ok"|"fresh"|"no-token"|"auth-failed"|"rate-limited"|"superseded"|"error"}>}
   */
  function run({ reason = "popup-open", force = reason === "manual" || reason === "connected" } = {}) {
    if (inFlight) {
      if (!force || inFlightForced) return inFlight; // single flight: a second trigger shares the first run
      // A forced request (manual Update, a fresh connection) must not be answered by a
      // background run that was allowed to skip the network ("fresh", "no-token", a
      // skipped auth-failed) or whose connection was replaced. When the run it joined
      // did not actually fetch, it gets its own run afterwards: still one at a time.
      return inFlight.then((r) => (DID_NOT_FETCH(r) ? run({ reason, force }) : r));
    }
    inFlightForced = force;
    inFlight = execute({ reason, force })
      .catch((e) => {
        console.error("GITSTREAK refresh:", e);
        return { status: "error", message: "Couldn't refresh — try again." };
      })
      .finally(() => {
        inFlight = null;
        inFlightForced = false;
      });
    return inFlight;
  }

  /** Pays progression from the CURRENT cache, no network (e.g. right after a repo is tracked). */
  async function syncProgressionNow() {
    try {
      const connectionId = await getConnectionId(adapter);
      const stored = (await adapter.get([PULSE_CACHE_KEY]))[PULSE_CACHE_KEY] || null;
      if (!cacheBelongsTo(stored, connectionId)) return { status: "no-cache" };
      return { status: "ok", progression: (await syncProgression(adapter, stored)).status };
    } catch (e) {
      console.warn("GITSTREAK progression:", e);
      return { status: "error", message: "Couldn't update progression." };
    }
  }

  return { run, syncProgression: syncProgressionNow, isRunning: () => inFlight !== null };
}

/** Maps popup→worker messages onto the runner. Returns a promise for ours, null for anything else. */
export function createRefreshMessageHandler(runner) {
  return (msg) => {
    if (msg?.type === REFRESH_MESSAGE) return runner.run({ reason: msg.manual === true ? "manual" : "popup-open" });
    if (msg?.type === SYNC_PROGRESSION_MESSAGE) return runner.syncProgression();
    return null;
  };
}

/** Idempotent: safe to call on every worker start, install and browser startup. */
export async function armRefreshAlarm(alarms) {
  const existing = await alarms.get(REFRESH_ALARM);
  if (existing && existing.periodInMinutes === REFRESH_PERIOD_MINUTES) return false;
  await alarms.create(REFRESH_ALARM, { delayInMinutes: REFRESH_FIRST_DELAY_MINUTES, periodInMinutes: REFRESH_PERIOD_MINUTES });
  return true;
}
