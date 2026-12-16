// lib/enrichRunner.js
// Phase 6: fetch the recent repo×day activity and store it in `gsActivityDetail`.
// The refresh runner calls this ONCE per real refresh, right after the Pulse cache
// was written, so the request budget is: base 1 GraphQL + 1 REST, plus at most ONE
// more GraphQL here (invariant 21: ≤ 3 per refresh). It never runs on its own.
//
// Guarantees (each has a test):
//   - Off by default (D-21): disabled = zero requests, and stored detail is deleted.
//   - Exactly one request when it runs; a bounded single pass, never a loop.
//   - Never throws. Every outcome is a `{status}`; nothing here can change the result
//     of the Pulse refresh that called it, and an auth error is NOT reported as
//     "reconnect" (the base fetch just proved the token works).
//   - A rate limit is returned (with retryAtMs) so the caller can persist the
//     shared back-off; nothing is retried here.
//   - A disconnect/reconnect mid-flight drops the result; nothing of the old
//     account stays on disk.
//   - Private repository names are matched against tracked projects and then
//     discarded; only ids and counts are stored.
import { GitHubRateLimitError } from "./github.js";
import { getConnectionId } from "./authState.js";
import { createProjectStore } from "./projectStore.js";
import { repoKeyOf } from "./github.js";
import { createProgressionStore } from "./progression/store.js";
import { MEMORY_KEY, memoryFor, updateMemory } from "./repoMemory.js";
import { DETAIL_KEY, DETAIL_SCHEMA, ENRICH_QUERY, getEnrichWindow, parseActivityDetail } from "./activityDetail.js";

/**
 * @param {object} deps
 * @param {{get:Function,set:Function}} deps.adapter
 * @param {Function} deps.ghGraphQL
 * @param {()=>Date} [deps.now]
 * @returns {(args:{token:string,connectionId:string,viewerId:string|null}) =>
 *   Promise<{status:"disabled"|"ok"|"no-identity"|"superseded"|"error"}|{status:"rate-limited",retryAtMs:number|null}>}
 */
export function createEnrichRunner({ adapter, ghGraphQL, now = () => new Date() }) {
  const stillConnected = async (connectionId) => (await getConnectionId(adapter)) === connectionId;

  return async function enrich({ token, connectionId, viewerId }) {
    try {
      const config = await createProgressionStore(adapter).getConfig();
      if (!config.enrichmentEnabled) {
        // Switched off: don't keep a stale copy around, and don't spend a request.
        const stored = (await adapter.get([DETAIL_KEY]))[DETAIL_KEY];
        if (stored) await adapter.set({ [DETAIL_KEY]: null });
        // The observation record is only valid while we are actually watching.
        if ((await adapter.get([MEMORY_KEY]))[MEMORY_KEY]) await adapter.set({ [MEMORY_KEY]: null });
        return { status: "disabled" };
      }
      if (!viewerId) return { status: "no-identity" };

      const window = getEnrichWindow(now());
      let data;
      try {
        data = await ghGraphQL(ENRICH_QUERY, { from: window.from, to: window.to }, token);
      } catch (e) {
        if (e instanceof GitHubRateLimitError) return { status: "rate-limited", retryAtMs: e.retryAtMs ?? null };
        throw e;
      }

      if (!(await stillConnected(connectionId))) return { status: "superseded" };
      const parsed = parseActivityDetail(data, window);
      if (!parsed.ok) throw new Error(parsed.reason);
      if (parsed.viewerId && parsed.viewerId !== viewerId) throw new Error("Enrichment answered for a different account.");

      // Match tracked projects to GitHub's stable ids while the names are still in hand.
      const projects = createProjectStore(adapter);
      const byKey = new Map(parsed.linkable.map((l) => [l.key, l.repoId]));
      const links = [];
      for (const p of await projects.list()) {
        const repoId = p.repoId ? null : byKey.get(repoKeyOf(p.repo));
        if (repoId) links.push({ id: p.id, repoId });
      }
      if (links.length) await projects.linkRepoIds(links);

      const detail = {
        schemaVersion: DETAIL_SCHEMA,
        connectionId,
        viewerId,
        asOfDateKey: window.asOfDateKey,
        fetchedAt: now().toISOString(),
        window: { fromKey: window.fromKey, toKey: window.toKey },
        repos: parsed.repos,
        units: parsed.units,
        coverage: parsed.coverage,
      };
      // Observation record for tracked repositories (Phase 8): ids and days only.
      const trackedIds = (await projects.list()).map((p) => p.repoId).filter(Boolean);
      const lastCommitDayByRepo = {};
      for (const u of parsed.units) if (u.c > 0 && (!lastCommitDayByRepo[u.r] || u.d > lastCommitDayByRepo[u.r])) lastCommitDayByRepo[u.r] = u.d;
      const prevMemory = memoryFor((await adapter.get([MEMORY_KEY]))[MEMORY_KEY] || null, viewerId, connectionId);
      const memory = updateMemory(prevMemory, { connectionId, viewerId, window: { fromKey: detail.window.fromKey, toKey: detail.asOfDateKey }, lastCommitDayByRepo, trackedRepoIds: trackedIds, nowIso: detail.fetchedAt });

      await adapter.set({ [DETAIL_KEY]: detail, [MEMORY_KEY]: memory });
      // A disconnect can land between the check above and this write.
      if (!(await stillConnected(connectionId))) {
        await adapter.set({ [DETAIL_KEY]: null, [MEMORY_KEY]: null });
        return { status: "superseded" };
      }
      return { status: "ok", coverage: detail.coverage.state };
    } catch (e) {
      console.warn("GITSTREAK enrichment:", e);
      return { status: "error" };
    }
  };
}
