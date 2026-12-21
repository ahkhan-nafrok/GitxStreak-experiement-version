// lib/progression/challengeStore.js
// Storage for challenge ENROLLMENTS (key `gsChallenges`). Only the user's choices and the
// latched outcomes are stored; progress is always derived (lib/progression/challenges.js).
//
// Like XP, this is a local record of the user's own commitments, so it survives Disconnect
// (D-02) and is bound to the GitHub account (userId): another account never sees or
// changes it. The popup and the service worker both write it, so every read-modify-write
// runs under one cross-context lock (Web Locks, falling back to an in-process queue where
// the API is missing, as in tests).
import { RULES_VERSION } from "./xp.js";
import { MAX_ACTIVE, buildDefinition, endKeyOf, enrollmentProblem, resolveAll, TEMPLATES } from "./challenges.js";

export const CHALLENGES_KEY = "gsChallenges";
export const CHALLENGES_SCHEMA = 1;
export const MAX_INSTANCES = 100;

const queues = new WeakMap();
const KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const STATUSES = ["completed", "expired", "cancelled"];

function withLock(adapter, task) {
  const locks = globalThis.navigator?.locks;
  const tail = queues.get(adapter) || Promise.resolve();
  const run = tail.then(() => (locks?.request ? locks.request("gitstreak-challenges", task) : task()));
  queues.set(adapter, run.catch(() => {}));
  return run;
}

export function validateChallenges(s) {
  if (!s || typeof s !== "object") return "not an object";
  if (s.schemaVersion !== CHALLENGES_SCHEMA) return "schema";
  if (typeof s.userId !== "string" || !s.userId) return "userId";
  if (!Array.isArray(s.instances) || s.instances.length > MAX_INSTANCES + 10) return "instances";
  const seen = new Set();
  for (const i of s.instances) {
    if (!i || typeof i.id !== "string" || seen.has(i.id)) return "instance id";
    seen.add(i.id);
    const def = i.definition;
    const t = TEMPLATES[def?.template];
    if (!t || !t.presets[def.presetId]) return "template";
    if (!KEY_RE.test(def.startKey) || !Number.isInteger(def.windowDays) || !Number.isInteger(def.target) || !Number.isInteger(def.reward) || def.reward < 0) return "definition";
    if (typeof def.verified !== "boolean" || def.verified !== t.verified) return "verified flag";
    if (!def.verified && def.reward !== 0) return "self-reported goals cannot carry a reward";
    if (i.resolution !== null) {
      const r = i.resolution;
      if (!r || !STATUSES.includes(r.status) || !KEY_RE.test(r.on) || !Number.isInteger(r.done)) return "resolution";
      if (r.status === "completed" && def.verified && r.done < def.target) return "completed without enough days";
    }
  }
  return null;
}

const fresh = (userId, nowIso) => ({ schemaVersion: CHALLENGES_SCHEMA, userId, createdAt: nowIso, instances: [] });

export function createChallengeStore(adapter) {
  const mutate = (task) => withLock(adapter, task);

  async function readState() {
    const raw = (await adapter.get([CHALLENGES_KEY]))[CHALLENGES_KEY] ?? null;
    if (raw === null) return { state: null, problem: null };
    const problem = validateChallenges(raw);
    return problem ? { state: null, problem } : { state: raw, problem: null };
  }

  /** Read-only view for sync and the UI. Another account's challenges are never returned. */
  async function read({ userId }) {
    const { state, problem } = await readState();
    if (problem) return { instances: [], mismatch: false, corrupt: true };
    if (state && state.userId !== String(userId)) return { instances: [], mismatch: true, corrupt: false };
    return { instances: state?.instances ?? [], mismatch: false, corrupt: false };
  }

  async function writeChecked(state) {
    const problem = validateChallenges(state);
    if (problem) throw new Error(`challenge state would be invalid: ${problem}`);
    await adapter.set({ [CHALLENGES_KEY]: state });
  }

  function enroll({ userId, template, presetId, repoId = null, repoLabel = null, title = null, todayKey, enrichmentEnabled = false, trackedRepoIds = [], resolved = null, now = new Date() }) {
    return mutate(async () => {
      const { state: existing, problem } = await readState();
      if (problem) return { status: "refused", reason: "corrupt" };
      if (existing && existing.userId !== String(userId)) return { status: "refused", reason: "account-mismatch" };
      const state = existing ? { ...existing, instances: existing.instances.slice() } : fresh(String(userId), now.toISOString());
      // Annotate with evaluated status/endedOn when the caller has them, so an unlatched win counts as finished.
      const annotated = state.instances.map((i) => {
        const r = resolved?.get(i.id);
        return r ? { ...i, status: r.status, endedOn: r.completedOn ?? (r.status === "expired" ? r.endKey : i.resolution?.on) ?? todayKey } : i;
      });
      const why = enrollmentProblem(annotated, { template, todayKey, enrichmentEnabled, trackedRepoIds, repoId });
      if (why) return { status: "refused", reason: why };
      const built = buildDefinition({ template, presetId, repoId, repoLabel, title }, { todayKey, rulesVersion: RULES_VERSION });
      if (built.error) return { status: "refused", reason: built.error };
      let n = 1;
      while (state.instances.some((i) => i.id === `${template}-${todayKey}-${n}`)) n++;
      const instance = { id: `${template}-${todayKey}-${n}`, definition: built.definition, enrolledAt: now.toISOString(), resolution: null };
      state.instances.push(instance);
      // Keep the list bounded by dropping the oldest FINISHED instances (their XP is already in the ledger).
      while (state.instances.length > MAX_INSTANCES) {
        const idx = state.instances.findIndex((i) => i.resolution);
        if (idx < 0) break;
        state.instances.splice(idx, 1);
      }
      await writeChecked(state);
      return { status: "enrolled", instance };
    });
  }

  /** Cancelling is free: it only latches the outcome. XP already earned is never touched. */
  function cancel({ userId, id, todayKey }) {
    return mutate(async () => {
      const { state, problem } = await readState();
      if (problem || !state || state.userId !== String(userId)) return { status: "refused" };
      const i = state.instances.find((x) => x.id === id);
      if (!i) return { status: "refused", reason: "unknown" };
      if (i.resolution) return { status: "already-finished" };
      i.resolution = { status: "cancelled", on: todayKey, done: 0 };
      await writeChecked(state);
      return { status: "cancelled" };
    });
  }

  /** Only self-reported goals can be marked done by hand. Verified ones are never settable. */
  function markDone({ userId, id, todayKey }) {
    return mutate(async () => {
      const { state, problem } = await readState();
      if (problem || !state || state.userId !== String(userId)) return { status: "refused" };
      const i = state.instances.find((x) => x.id === id);
      if (!i) return { status: "refused", reason: "unknown" };
      if (i.definition.verified) return { status: "refused", reason: "verified-challenges-complete-themselves" };
      if (i.resolution) return { status: "already-finished" };
      if (todayKey > endKeyOf(i.definition)) return { status: "refused", reason: "window-closed" };
      i.resolution = { status: "completed", on: todayKey, done: 0, selfReported: true };
      await writeChecked(state);
      return { status: "done" };
    });
  }

  /** Write-once: outcomes already latched are never changed. */
  function latch({ userId, toLatch }) {
    return mutate(async () => {
      if (!toLatch?.length) return { status: "nothing" };
      const { state, problem } = await readState();
      if (problem || !state || state.userId !== String(userId)) return { status: "refused" };
      let changed = 0;
      for (const l of toLatch) {
        const i = state.instances.find((x) => x.id === l.id);
        if (!i || i.resolution) continue;
        i.resolution = { status: l.status, on: l.on, done: l.done };
        changed++;
      }
      if (changed) await writeChecked(state);
      return { status: changed ? "latched" : "nothing", changed };
    });
  }

  /** Evaluate every instance. Used by sync (rewards + latching) and by the view. */
  async function evaluate({ userId, dayMap, repoActivity, todayKey }) {
    const { instances, mismatch, corrupt } = await read({ userId });
    return { ...resolveAll(instances, { dayMap, repoActivity, todayKey }), instances, mismatch, corrupt };
  }

  return { read, enroll, cancel, markDone, latch, evaluate, MAX_ACTIVE };
}
