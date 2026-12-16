// progressView.js
// The Progress tab. Read-only: it paints the progression store's snapshot()
// and the pure numbers from lib/progression/metrics.js, and never calls GitHub
// (the worker's refresh runner is the only thing that does). Streaks, XP and
// levels are not computed here.
//
// Failure-isolated like the other progression views: if anything throws, the
// tab shows a plain message and the rest of the popup is unaffected.
import { chromeStorageAdapter } from "./lib/storageAdapter.js";
import { createProgressionStore, PROGRESSION_KEY, CONFIG_KEY } from "./lib/progression/store.js";
import { progressMetrics } from "./lib/progression/metrics.js";
import { metricList } from "./lib/progression/metricContract.js";
import { projectActivity } from "./lib/progression/projectActivity.js";
import { createProjectStore } from "./lib/projectStore.js";
import { DETAIL_KEY, detailFor } from "./lib/activityDetail.js";
import { MEMORY_KEY, memoryFor } from "./lib/repoMemory.js";
import { PULSE_CACHE_KEY, cacheBelongsTo } from "./lib/accountData.js";
import { getConnectionId } from "./lib/authState.js";
import { getToken } from "./lib/tokenVault.js";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const longDate = (key) => `${Number(key.slice(8, 10))} ${MONTHS[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const WINDOW_LABELS = { 7: "7 days", 30: "30 days", 90: "90 days", 365: "1 year" };

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function trendText(w) {
  if (w.trend) {
    if (w.trend.direction === "flat") return "no change";
    return `${w.trend.direction === "up" ? "↑" : "↓"} ${w.trend.pct}%`;
  }
  return w.trendReason === "no-baseline" ? "no earlier activity to compare" : "not enough history yet";
}

export function initProgressView(adapter = chromeStorageAdapter) {
  const store = createProgressionStore(adapter);
  const byId = (id) => document.getElementById(id);
  const empty = byId("pg-empty");
  const emptyText = byId("pg-empty-text");
  const body = byId("pg-body");
  const level = byId("pg-level");
  const xpText = byId("pg-xp-text");
  const bar = byId("pg-xp-bar");
  const fill = byId("pg-xp-fill");
  const recent = byId("pg-recent");
  const week = byId("pg-week");
  const weeklyStreak = byId("pg-weekly-streak");
  const dailyRow = byId("pg-daily-row");
  const dailyStreak = byId("pg-daily-streak");
  const completion = byId("pg-completion");
  const series = byId("pg-series");
  const seriesNote = byId("pg-series-note");
  const windows = byId("pg-windows");
  const about = byId("pg-about");
  const projStatus = byId("pg-proj-status");
  const projList = byId("pg-proj-list");
  const projFoot = byId("pg-proj-foot");
  const defsList = byId("pg-defs-list");

  let seq = 0; // a newer render() makes an in-flight one drop its result

  function showMessage(text) {
    empty.hidden = false;
    emptyText.textContent = text;
    body.hidden = true;
  }

  async function context() {
    const [connectionId, token] = await Promise.all([getConnectionId(adapter), getToken(adapter)]);
    const stored = (await adapter.get([PULSE_CACHE_KEY]))[PULSE_CACHE_KEY] || null;
    const cache = token && cacheBelongsTo(stored, connectionId) ? stored : null;
    return { token: !!token, cache };
  }

  function paintXp(snap) {
    level.textContent = `Level ${snap.xp.level}`;
    xpText.textContent = `${snap.xp.xpIntoLevel} / ${snap.xp.xpForNext} XP`;
    fill.style.width = `${Math.round(snap.xp.pct * 100)}%`;
    bar.setAttribute("aria-valuemax", String(snap.xp.xpForNext));
    bar.setAttribute("aria-valuenow", String(snap.xp.xpIntoLevel));
    recent.innerHTML = snap.recent.length
      ? snap.recent
          .map((e) => `<li><span title="${escapeHtml(e.reason)}">${escapeHtml(e.reason)}</span><span>+${Number(e.amount) || 0} XP</span></li>`)
          .join("")
      : `<li><span>No XP yet. Your next active day counts.</span><span></span></li>`;
  }

  function paintConsistency(snap, m) {
    const w = snap.week;
    week.textContent = `${w.activeDays} / ${w.target} active days${w.met ? " ✓" : ""}`;
    const sw = snap.weekly;
    weeklyStreak.textContent = sw.current > 0
      ? `${sw.current}${sw.truncated ? "+" : ""} (best ${sw.longest}${sw.truncated ? "+" : ""})`
      : sw.longest > 0 ? `0 (best ${sw.longest})` : "0";
    dailyRow.hidden = !snap.daily.enabled;
    if (snap.daily.enabled) {
      dailyStreak.textContent = `${snap.daily.current}${snap.daily.truncated ? "+" : ""} (best ${snap.daily.longest}${snap.daily.truncated ? "+" : ""})`;
    }
    const c = m.completion;
    completion.textContent = c.total === 0 ? "–" : `${c.met} of ${c.total} weeks`;
    const max = Math.max(7, ...m.series.map((s) => s.activeDays));
    series.innerHTML = m.series
      .map((s) => `<i class="${s.partial ? "is-partial" : ""}" style="height:${Math.max(2, Math.round((s.activeDays / max) * 100))}%"></i>`)
      .join("");
    series.setAttribute("aria-label", `Active days per week, last ${m.series.length} weeks: ${m.series.map((s) => s.activeDays).join(", ")}`);
    seriesNote.textContent = c.total === 0
      ? "Goal rate appears after your first full week of data. Darker bars are complete weeks."
      : "Active days per week. Darker bars are complete weeks.";
  }

  function paintWindows(m) {
    windows.innerHTML = m.windows
      .map((w) => {
        const partial = w.covered ? "" : `<small>partial</small>`;
        return `<div class="pg-win"><span class="pg-win-label">${WINDOW_LABELS[w.days] || `${w.days} days`}</span>` +
          `<span class="pg-win-main">${plural(w.total, "contribution")}${partial}<small>${plural(w.activeDays, "active day")}</small></span>` +
          `<span class="pg-win-trend">${escapeHtml(trendText(w))}</span></div>`;
      })
      .join("");
  }

  const PROJ_STATUS = {
    "no-projects": "Track a project in the Projects tab to see its activity here.",
    off: "Turn on Repo-aware XP (beta) in Settings to see per-project activity.",
    waiting: "Waiting for the next refresh to read repository activity.",
  };

  function paintProjects(view) {
    projList.innerHTML = "";
    projFoot.textContent = "";
    if (view.state !== "ready") {
      projStatus.textContent = PROJ_STATUS[view.state] ?? "";
      return;
    }
    const days = view.windowDays ?? 14;
    projStatus.textContent = view.mostActive
      ? `Most active: ${view.mostActive.label}, ${plural(view.mostActive.commits, "commit")} on ${plural(view.mostActive.activeDays, "day")} in the last ${days} days.`
      : `No observed activity in the last ${days} days.`;
    projList.innerHTML = view.rows
      .map((r) => `<li><span title="${escapeHtml(r.label)}">${escapeHtml(r.label)}</span><span>${r.commits > 0 ? plural(r.commits, "commit") : escapeHtml(r.note)}</span></li>`)
      .join("") + (view.hiddenRows ? `<li><span>+ ${view.hiddenRows} more tracked</span><span></span></li>` : "");
    projFoot.textContent = "Commits GitHub attributes to you. This is what we observed, not a measure of effort or quality.";
  }

  function paintDefinitions() {
    defsList.innerHTML = metricList()
      .map((m) => {
        const rate = m.kind === "rate" ? ` <b>Counted as</b> ${escapeHtml(m.numerator)} out of ${escapeHtml(m.denominator)}.` : "";
        return `<dt>${escapeHtml(m.label)}</dt><dd>${escapeHtml(m.definition)} <b>Range</b> ${escapeHtml(m.range)}. <b>Source</b> ${escapeHtml(m.source)}.${rate}</dd>`;
      })
      .join("");
  }

  function paintAbout(snap) {
    const bits = [];
    if (snap.about?.trackingStartKey) bits.push(`Tracking since ${longDate(snap.about.trackingStartKey)}`);
    if (snap.coverage?.startKey) bits.push(`data from ${longDate(snap.coverage.startKey)}`);
    about.textContent = bits.join(" · ");
  }

  async function render() {
    const mine = ++seq;
    try {
      const { token, cache } = await context();
      if (mine !== seq) return;
      if (!token) return showMessage("Connect GitHub in Settings to see your progress.");
      if (!cache?.dayMap || !cache.asOfDateKey || !cache.viewerId) {
        return showMessage("Open Pulse once to load your activity. Progress builds from there.");
      }
      const snap = await store.snapshot({ dayMap: cache.dayMap, todayKey: cache.asOfDateKey, userId: cache.viewerId, recent: 6 });
      if (mine !== seq) return;
      if (snap.accountMismatch) return showMessage("XP saved on this device belongs to another GitHub account. Reset or restore it in Settings.");
      if (!snap.initialized) return showMessage("Progress starts with your first refresh. Open Pulse and it will begin tracking today.");
      const m = progressMetrics(cache.dayMap, { todayKey: cache.asOfDateKey, config: snap.config });
      paintXp(snap);
      paintConsistency(snap, m);
      paintWindows(m);
      paintAbout(snap);
      paintDefinitions();
      const got = await adapter.get([DETAIL_KEY, MEMORY_KEY]);
      const projects = await createProjectStore(adapter).list();
      if (mine !== seq) return;
      const connectionId = await getConnectionId(adapter);
      paintProjects(projectActivity({
        projects,
        detail: detailFor(got[DETAIL_KEY] || null, connectionId),
        memory: memoryFor(got[MEMORY_KEY] || null, cache.viewerId, connectionId),
        enabled: !!snap.config?.enrichmentEnabled,
        todayKey: cache.asOfDateKey,
      }));
      if (mine !== seq) return;
      empty.hidden = true;
      body.hidden = false;
    } catch (e) {
      console.warn("GITSTREAK progress view:", e);
      if (mine === seq) showMessage("Progress is unavailable right now. Your data is untouched.");
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area && area !== "local") return;
    if (changes[PULSE_CACHE_KEY] || changes[PROGRESSION_KEY] || changes[CONFIG_KEY] || changes[DETAIL_KEY] || changes[MEMORY_KEY] || changes.projects) render();
  });
  for (const evt of ["gitstreak:token-saved", "gitstreak:disconnected", "gitstreak:auth-changed"]) {
    window.addEventListener(evt, render);
  }
  render();
  return { render };
}
