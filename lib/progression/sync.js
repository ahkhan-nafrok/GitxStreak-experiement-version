// lib/progression/sync.js
// The one call the rest of the app makes into the progression system: "here is
// a freshly fetched Pulse cache — pay out whatever it justifies". It adds no
// network traffic of its own; it reads what Pulse (and, when switched on, the
// enrichment step) already fetched.

import { createProjectStore } from "../projectStore.js";
import { createProgressionStore } from "./store.js";
import { createChallengeStore } from "./challengeStore.js";
import { DETAIL_KEY, detailFor, repoActivityOf } from "../activityDetail.js";

const dayOf = (iso) => (typeof iso === "string" && /^\d{4}-\d{2}-\d{2}T/.test(iso) ? iso.slice(0, 10) : null);

export async function syncProgressionFromPulse(adapter, cache, { now = new Date() } = {}) {
  if (!cache || !cache.viewerId || !cache.dayMap || !cache.asOfDateKey) return { status: "no-identity" };
  const projects = await createProjectStore(adapter).list();
  const store = createProgressionStore(adapter);

  // Repo-aware activity only matters (and is only read) while the user has it switched on.
  let repoActivity = null;
  let trackedRepos = [];
  if ((await store.getConfig()).enrichmentEnabled) {
    const stored = (await adapter.get([DETAIL_KEY]))[DETAIL_KEY];
    const detail = detailFor(stored, cache.connectionId);
    if (detail && detail.viewerId === cache.viewerId) {
      repoActivity = repoActivityOf(detail);
      trackedRepos = projects.filter((p) => p.repoId).map((p) => ({ repoId: p.repoId, sinceKey: dayOf(p.addedAt) }));
    }
  }

  // Challenges (Phase 9): progress is derived here from the same data; wins are paid through the
  // ledger (one idempotent entry per instance) and terminal outcomes are latched afterwards.
  const challenges = createChallengeStore(adapter);
  let resolved = { completions: [], toLatch: [] };
  try {
    resolved = await challenges.evaluate({ userId: cache.viewerId, dayMap: cache.dayMap, repoActivity, todayKey: cache.asOfDateKey });
  } catch (e) {
    console.warn("GITSTREAK challenges (evaluate):", e); // challenges must never break XP
  }

  const result = await store.sync({
    userId: cache.viewerId,
    dayMap: cache.dayMap,
    todayKey: cache.asOfDateKey, // the UTC day the data was fetched for — the same "today" Pulse uses
    trackedRepoCount: projects.length,
    repoActivity,
    trackedRepos,
    challengeCompletions: resolved.completions,
    now,
  });
  if (resolved.toLatch.length) {
    try {
      await challenges.latch({ userId: cache.viewerId, toLatch: resolved.toLatch });
    } catch (e) {
      console.warn("GITSTREAK challenges (latch):", e); // latching is repeatable; the reward key is idempotent
    }
  }
  return result;
}
