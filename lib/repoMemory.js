// lib/repoMemory.js
// Phase 8: a small per-repository observation record, kept so "how long has this
// project been quiet" can be answered honestly. PURE (the key and the maths); the
// only writer is lib/enrichRunner.js.
//
// A record says: we watched this tracked repository continuously from
// `observedFromKey` to `observedThroughKey`, and the last day a commit was seen in
// that stretch was `lastActiveKey`. If the watcher was off for a while (the next
// window does not touch the previous one) the record restarts: quiet days are never
// guessed across a gap we could not see. Only tracked repositories get a record,
// keyed by GitHub's repository id. No name is stored.
//
// No XP is derived from this in Phase 8. It is evidence for a later Project Comeback
// rule (see GITSTREAK-PHASE8-PLAN.md D-28).
import { addDays, diffDays } from "./progression/dateKeys.js";

export const MEMORY_KEY = "gsRepoMemory";
export const MEMORY_SCHEMA = 1;
export const MAX_RECORDS = 200;
const KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^[A-Za-z0-9_=-]{3,64}$/;

/**
 * @param {object|null} prev            stored memory (already checked with memoryFor) or null
 * @param {object} args
 * @param {string} args.connectionId
 * @param {string} args.viewerId
 * @param {{fromKey:string,toKey:string}} args.window   the days the latest enrichment covered
 * @param {Record<string,string>} args.lastCommitDayByRepo  repoId → newest day with a commit inside the window
 * @param {string[]} args.trackedRepoIds
 */
export function updateMemory(prev, { connectionId, viewerId, window, lastCommitDayByRepo, trackedRepoIds, nowIso }) {
  const records = {};
  for (const id of [...new Set(trackedRepoIds)].filter((x) => ID_RE.test(x)).slice(0, MAX_RECORDS)) {
    const old = prev?.records?.[id] ?? null;
    const seen = lastCommitDayByRepo[id] ?? null;
    const continuous = old && old.observedThroughKey >= addDays(window.fromKey, -1) && old.observedFromKey <= window.toKey;
    if (continuous) {
      const last = [old.lastActiveKey, seen].filter(Boolean).sort().pop() ?? null;
      records[id] = {
        observedFromKey: old.observedFromKey,
        observedThroughKey: old.observedThroughKey > window.toKey ? old.observedThroughKey : window.toKey,
        lastActiveKey: last,
      };
    } else {
      records[id] = { observedFromKey: window.fromKey, observedThroughKey: window.toKey, lastActiveKey: seen };
    }
  }
  return { schemaVersion: MEMORY_SCHEMA, connectionId, viewerId, updatedAt: nowIso, records };
}

export function validateMemory(m) {
  if (!m || typeof m !== "object") return "not an object";
  if (m.schemaVersion !== MEMORY_SCHEMA) return "schema";
  if (typeof m.connectionId !== "string" || typeof m.viewerId !== "string") return "identity";
  if (!m.records || typeof m.records !== "object" || Array.isArray(m.records)) return "records";
  const ids = Object.keys(m.records);
  if (ids.length > MAX_RECORDS) return "too many records";
  for (const id of ids) {
    const r = m.records[id];
    if (!ID_RE.test(id) || !r) return "record id";
    if (!KEY_RE.test(r.observedFromKey) || !KEY_RE.test(r.observedThroughKey) || r.observedFromKey > r.observedThroughKey) return "observed range";
    if (r.lastActiveKey !== null && (!KEY_RE.test(r.lastActiveKey) || r.lastActiveKey < r.observedFromKey || r.lastActiveKey > r.observedThroughKey)) return "last active outside observed range";
  }
  return null;
}

export function memoryFor(stored, viewerId, connectionId) {
  return stored && viewerId && connectionId && stored.viewerId === viewerId && stored.connectionId === connectionId && validateMemory(stored) === null ? stored : null;
}

/**
 * What the record can honestly say today.
 *  - lastActiveKey set        → "quiet N days since we last saw a commit" (N = 0 means today)
 *  - lastActiveKey null       → "none seen in N observed days"
 */
export function quietInfo(record, todayKey) {
  if (!record) return null;
  if (record.lastActiveKey) return { kind: "since-last-seen", days: Math.max(0, diffDays(record.lastActiveKey, todayKey)), lastActiveKey: record.lastActiveKey };
  return { kind: "none-seen", days: Math.max(1, diffDays(record.observedFromKey, todayKey) + 1), lastActiveKey: null };
}
