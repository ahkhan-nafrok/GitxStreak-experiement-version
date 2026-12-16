// lib/accountData.js
// Everything cached on disk that derives from the connected GitHub account
// (as opposed to the token itself, which tokenVault.js owns).

import { CONNECTION_ID_KEY, GRANTED_SCOPES_KEY } from "./authState.js";
import { DETAIL_KEY } from "./activityDetail.js"; // the Phase 6 repo×day cache is account data too
import { HISTORY_KEY } from "./history.js"; // so is the Phase 7 baseline (decision D-24)
import { MEMORY_KEY } from "./repoMemory.js"; // and the Phase 8 per-repo observation record

export const PULSE_CACHE_KEY = "ghContributionCache";

/** Stamped on every Pulse cache write. A cache with NO version is a legacy
 * (v1) one and is still read; one written by a NEWER build is ignored rather
 * than misread after a downgrade. */
export const PULSE_CACHE_SCHEMA = 2;

/** A cache is only trusted if it was written under the CURRENT connection.
 * Anything else (other account, written before a disconnect, written before
 * this check existed) is treated as absent. */
export function cacheBelongsTo(cache, connectionId) {
  return !!cache && !!connectionId && cache.connectionId === connectionId && !(cache.schemaVersion > PULSE_CACHE_SCHEMA);
}

/** Wipes the Pulse cache, the repo-activity cache, the history baseline, the repo observation record, the connection id and the recorded scopes. Called on disconnect. */
export async function clearAccountData(adapter) {
  await adapter.set({ [PULSE_CACHE_KEY]: null, [DETAIL_KEY]: null, [HISTORY_KEY]: null, [MEMORY_KEY]: null, [CONNECTION_ID_KEY]: null, [GRANTED_SCOPES_KEY]: null });
}
