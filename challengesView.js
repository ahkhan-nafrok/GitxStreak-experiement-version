// challengesView.js
// The Challenges ("Goals") tab. It paints what lib/progression/challenges.js derives and sends the
// user's choices (start, cancel, mark done) to challengeStore. It never counts days, judges
// completion or pays XP: the worker's sync does that (invariant 20), and nothing here calls GitHub.
//
// Failure-isolated like the other views: if anything throws, the tab shows a plain line.
import { chromeStorageAdapter } from "./lib/storageAdapter.js";
import { createProgressionStore, PROGRESSION_KEY } from "./lib/progression/store.js";
import { CHALLENGES_KEY, createChallengeStore } from "./lib/progression/challengeStore.js";
import { MAX_ACTIVE, describeChallenge, describePreset, describeRefusal, enrollmentProblem } from "./lib/progression/challenges.js";
import { createProjectStore } from "./lib/projectStore.js";
import { DETAIL_KEY, detailFor, repoActivityOf } from "./lib/activityDetail.js";
import { PULSE_CACHE_KEY, cacheBelongsTo } from "./lib/accountData.js";
import { getConnectionId } from "./lib/authState.js";
import { getToken } from "./lib/tokenVault.js";

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const shortDate = (k) => `${Number(k.slice(8, 10))} ${MONTHS[Number(k.slice(5, 7)) - 1]}`;
const OUTCOME = { completed: "Completed", expired: "Window closed", cancelled: "Cancelled" };

const PRESET_BUTTONS = [
  ["a5in7", "active-days", "a5in7"], ["a12in20", "active-days", "a12in20"], ["a20in30", "active-days", "a20in30"],
  ["p3in7", "project-days", "p3in7"], ["p5in14", "project-days", "p5in14"],
];

export function initChallengesView(adapter = chromeStorageAdapter) {
  const byId = (id) => document.getElementById(id);
  const empty = byId("ch-empty");
  const emptyText = byId("ch-empty-text");
  const body = byId("ch-body");
  const activeEmpty = byId("ch-active-empty");
  const status = byId("ch-status");
  const history = byId("ch-history");
  const repoSel = byId("ch-repo");
  const titleIn = byId("ch-title");
  const windowSel = byId("ch-window");
  const slots = [0, 1].map((n) => {
    const g = (s) => byId(`ch-a${n}${s}`);
    return { card: g(""), title: g("-title"), badge: g("-badge"), goal: g("-goal"), fill: g("-fill"), progress: g("-progress"), left: g("-left"), counts: g("-counts"), reward: g("-reward"), done: g("-done"), cancel: g("-cancel") };
  });
  const store = createChallengeStore(adapter);

  let seq = 0;
  let ctx = null;      // what the last render saw: { userId, todayKey, trackedLinked, enrichmentEnabled, resolved, slotIds }
  let message = "";

  async function context() {
    const [connectionId, token] = await Promise.all([getConnectionId(adapter), getToken(adapter)]);
    const got = await adapter.get([PULSE_CACHE_KEY, DETAIL_KEY]);
    const cache = token && cacheBelongsTo(got[PULSE_CACHE_KEY] || null, connectionId) ? got[PULSE_CACHE_KEY] : null;
    if (!cache?.viewerId) return { cache: null };
    const snap = await createProgressionStore(adapter).snapshot({ dayMap: cache.dayMap, todayKey: cache.asOfDateKey, recent: 0, userId: cache.viewerId });
    const detail = snap.config.enrichmentEnabled ? detailFor(got[DETAIL_KEY] || null, connectionId) : null;
    const projects = await createProjectStore(adapter).list();
    return { cache, snap, repoActivity: detail && detail.viewerId === cache.viewerId ? repoActivityOf(detail) : null, projects };
  }

  function showEmpty(text) { body.hidden = true; empty.hidden = false; emptyText.textContent = text; }

  function paintSlot(slot, entry) {
    if (!entry) { slot.card.hidden = true; return; }
    const { instance, ev } = entry;
    const t = describeChallenge(instance, ev);
    slot.card.hidden = false;
    slot.title.textContent = t.title;
    slot.badge.textContent = t.verifiedLabel;
    slot.goal.textContent = t.goal;
    slot.fill.style.width = `${Math.round(t.pct * 100)}%`;
    slot.progress.textContent = t.progress ?? "";
    slot.left.textContent = t.left ?? "";
    slot.counts.textContent = ev.note ? `${t.counts} ${ev.note}` : t.counts;
    slot.reward.textContent = t.reward;
    slot.done.hidden = instance.definition.verified; // only self-reported goals are marked by hand
    slot.cancel.hidden = false;
  }

  function paintStarts(snap, instances, resolved, projects) {
    const trackedLinked = projects.filter((p) => p.repoId);
    repoSel.innerHTML = trackedLinked.map((p) => `<option value="${escapeHtml(p.repoId)}">${escapeHtml(p.name || p.repo || p.id)}</option>`).join("");
    const annotated = instances.map((i) => {
      const r = resolved.get(i.id);
      return r ? { ...i, status: r.status, endedOn: r.completedOn ?? (r.status === "expired" ? r.endKey : i.resolution?.on) } : i;
    });
    const common = { todayKey: ctx.todayKey, enrichmentEnabled: !!snap.config.enrichmentEnabled, trackedRepoIds: trackedLinked.map((p) => p.repoId) };
    const chosen = () => trackedLinked.find((p) => p.repoId === repoSel.value) ?? trackedLinked[0] ?? null;
    const label = () => chosen()?.name || "a tracked project";
    for (const [idSuffix, template, preset] of PRESET_BUTTONS) {
      const btn = byId(`ch-start-${idSuffix}`);
      btn.textContent = describePreset(template, preset, { repoLabel: template === "project-days" ? label() : undefined }).text;
      const why = enrollmentProblem(annotated, { ...common, template, repoId: template === "project-days" ? chosen()?.repoId ?? null : null });
      btn.disabled = !!why;
      btn.title = why ? describeRefusal(why) : "";
    }
    const pWhy = enrollmentProblem(annotated, { ...common, template: "personal" });
    byId("ch-start-personal").disabled = !!pWhy;
    byId("ch-start-personal").title = pWhy ? describeRefusal(pWhy) : "";
  }

  async function render() {
    const mine = ++seq;
    try {
      const c = await context();
      if (mine !== seq) return;
      if (!c.cache) return showEmpty("Connect GitHub to set challenges.");
      if (c.snap.accountMismatch) return showEmpty("Your saved progress belongs to a different GitHub account.");
      if (!c.snap.initialized) return showEmpty("Challenges start once your progress is being tracked. Open Pulse after the first refresh.");
      const ev = await store.evaluate({ userId: c.cache.viewerId, dayMap: c.cache.dayMap, repoActivity: c.repoActivity, todayKey: c.cache.asOfDateKey });
      if (mine !== seq) return;
      if (ev.mismatch) return showEmpty("These challenges belong to another GitHub account.");
      if (ev.corrupt) return showEmpty("Challenge data couldn't be read, so nothing is shown or changed.");
      empty.hidden = true; body.hidden = false;

      const byInstance = new Map(ev.instances.map((i) => [i.id, i]));
      const resolved = new Map(ev.evaluations.map((e) => [e.id, e.ev]));
      ctx = { userId: c.cache.viewerId, todayKey: c.cache.asOfDateKey, slotIds: [], resolved, snap: c.snap, projects: c.projects, instances: ev.instances };
      const active = ev.evaluations.filter((e) => e.ev.status === "active").map((e) => ({ instance: byInstance.get(e.id), ev: e.ev, id: e.id }));
      ctx.slotIds = active.map((a) => a.id);
      activeEmpty.textContent = active.length ? "" : "Nothing running. Start one below, or none at all: it is optional.";
      slots.forEach((slot, n) => paintSlot(slot, active[n] ?? null));
      if (active.length > MAX_ACTIVE) status.textContent = "";

      paintStarts(c.snap, ev.instances, resolved, c.projects);
      const finished = ev.evaluations.filter((e) => e.ev.status !== "active").sort((a, b) => (b.ev.completedOn || b.ev.endKey) < (a.ev.completedOn || a.ev.endKey) ? -1 : 1).slice(0, 8);
      history.innerHTML = finished.length
        ? finished.map((e) => { const inst = byInstance.get(e.id); const t = describeChallenge(inst, e.ev); const xp = e.ev.status === "completed" && inst.definition.reward > 0 ? ` · ${t.reward}` : ""; return `<li><span>${escapeHtml(OUTCOME[e.ev.status])} · ${escapeHtml(t.goal)}${escapeHtml(xp)}</span><span>${escapeHtml(shortDate(e.ev.completedOn || e.ev.endKey))}</span></li>`; }).join("")
        : "";
      status.textContent = message;
    } catch (e) {
      console.warn("GITSTREAK challenges view:", e);
      if (mine === seq) showEmpty("Challenges are unavailable right now. Your progress is untouched.");
    }
  }

  async function enroll(spec) {
    if (!ctx) return;
    message = "";
    const r = await store.enroll({ userId: ctx.userId, todayKey: ctx.todayKey, enrichmentEnabled: !!ctx.snap.config.enrichmentEnabled, trackedRepoIds: ctx.projects.filter((p) => p.repoId).map((p) => p.repoId), resolved: ctx.resolved, ...spec });
    if (r.status !== "enrolled") message = describeRefusal(r.reason);
    await render();
  }

  for (const [idSuffix, template, preset] of PRESET_BUTTONS) {
    byId(`ch-start-${idSuffix}`).addEventListener("click", () => {
      const linked = ctx?.projects.filter((x) => x.repoId) ?? [];
      const p = linked.find((x) => x.repoId === repoSel.value) ?? linked[0];
      return enroll({ template, presetId: preset, repoId: template === "project-days" ? p?.repoId ?? null : null, repoLabel: p?.name || p?.repo || null });
    });
  }
  byId("ch-start-personal").addEventListener("click", () => enroll({ template: "personal", presetId: windowSel.value || "s7", title: titleIn.value }).then(() => { if (!message) titleIn.value = ""; }));
  repoSel.addEventListener("change", render);
  slots.forEach((slot, n) => {
    slot.cancel.addEventListener("click", async () => { const id = ctx?.slotIds[n]; if (id) { await store.cancel({ userId: ctx.userId, id, todayKey: ctx.todayKey }); await render(); } });
    slot.done.addEventListener("click", async () => { const id = ctx?.slotIds[n]; if (id) { await store.markDone({ userId: ctx.userId, id, todayKey: ctx.todayKey }); await render(); } });
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area && area !== "local") return;
    if (changes[CHALLENGES_KEY] || changes[PULSE_CACHE_KEY] || changes[PROGRESSION_KEY] || changes[DETAIL_KEY] || changes.projects) render();
  });
  for (const evt of ["gitstreak:token-saved", "gitstreak:disconnected", "gitstreak:auth-changed"]) window.addEventListener(evt, render);
  render();
  return { render };
}
