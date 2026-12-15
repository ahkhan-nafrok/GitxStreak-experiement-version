// historyView.js
// Progress tab → History card (Phase 7). Read-only: it paints the stored baseline
// (gsHistory) through lib/historyDimensions.js and sends three messages to the
// worker (start / cancel / resume). It never calls GitHub, never computes a fact or
// a badge itself, and never touches XP.
//
// Failure-isolated like the other views: if anything throws, the card shows a plain
// line and the rest of the popup is unaffected.
import { chromeStorageAdapter } from "./lib/storageAdapter.js";
import { PULSE_CACHE_KEY, cacheBelongsTo } from "./lib/accountData.js";
import { getConnectionId } from "./lib/authState.js";
import { getToken } from "./lib/tokenVault.js";
import { HISTORY_KEY, historyFor, isFinished } from "./lib/history.js";
import { BADGE_DISCLAIMER, deriveHistory, describeHistoryCoverage } from "./lib/historyDimensions.js";
import { BASELINE_START_MESSAGE, BASELINE_CANCEL_MESSAGE, BASELINE_RESUME_MESSAGE } from "./lib/baselineRunner.js";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const longDate = (key) => (key ? `${Number(key.slice(8, 10))} ${MONTHS[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}` : "–");
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const clock = (ms) => new Date(ms).toISOString().slice(11, 16) + " UTC";
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const STOP_TEXT = {
  cancelled: "You cancelled. What was read is kept.",
  error: "Reading stopped because of an error. What was read is kept.",
  auth: "GitHub rejected the saved token, so reading stopped. What was read is kept.",
  cap: "Reached the safety limit. What was read is kept.",
};
const START_PROBLEMS = {
  "no-token": "Connect GitHub in Settings first.",
  "auth-failed": "GitHub rejected the saved token. Reconnect in Settings.",
  "rate-limited": "GitHub asked us to slow down. Try again in a few minutes.",
  error: "Couldn't start reading your history. Try again.",
  superseded: "Your connection changed while starting. Try again.",
};

export function initHistoryView(adapter = chromeStorageAdapter) {
  const byId = (id) => document.getElementById(id);
  const card = byId("hist-card");
  const status = byId("hist-status");
  const bar = byId("hist-bar");
  const fill = byId("hist-fill");
  const facts = byId("hist-facts");
  const created = byId("hist-created");
  const first = byId("hist-first");
  const active = byId("hist-active");
  const run = byId("hist-run");
  const repos = byId("hist-repos");
  const releases = byId("hist-releases");
  const badges = byId("hist-badges");
  const coverage = byId("hist-coverage");
  const disclaimer = byId("hist-disclaimer");
  const startBtn = byId("hist-start");
  const cancelBtn = byId("hist-cancel");

  let seq = 0;
  let problem = ""; // a one-off message from the last button press

  const send = (message) => {
    try {
      return Promise.resolve(chrome.runtime.sendMessage(message)).catch(() => null);
    } catch {
      return Promise.resolve(null); // worker unavailable: the next wake-up resumes
    }
  };

  async function context() {
    const [connectionId, token] = await Promise.all([getConnectionId(adapter), getToken(adapter)]);
    const got = await adapter.get([PULSE_CACHE_KEY, HISTORY_KEY]);
    const cache = token && cacheBelongsTo(got[PULSE_CACHE_KEY] || null, connectionId) ? got[PULSE_CACHE_KEY] : null;
    return { connectionId, userId: cache?.viewerId ?? null, history: cache?.viewerId ? historyFor(got[HISTORY_KEY] || null, cache.viewerId, connectionId) : null };
  }

  function paintFacts(d) {
    facts.hidden = !d.hasActivity;
    if (!d.hasActivity) return;
    created.textContent = longDate(d.longevity.accountCreatedKey);
    first.textContent = longDate(d.longevity.firstActiveKey);
    active.textContent = `${d.consistency.activeDays} · ${d.consistency.activeWeeks}`;
    const r = d.consistency.longestRun;
    run.textContent = r ? `${plural(r.length, "day")}` : "–";
    repos.textContent = d.builder ? `${d.builder.originalRepos}${d.builder.complete ? "" : "+"}` : "–";
    releases.textContent = d.shipping && d.shipping.releases > 0 ? `${d.shipping.releases} (counts only)` : d.shipping ? "none seen" : "–";
  }

  function paint(h) {
    startBtn.hidden = false;
    cancelBtn.hidden = true;
    bar.hidden = true;
    facts.hidden = true;
    badges.innerHTML = "";
    coverage.textContent = "";
    disclaimer.textContent = "";

    if (!h) {
      status.textContent = problem || "Read your whole GitHub history once, so GITSTREAK can recognise what you have already done. It earns no XP, and it can be cancelled.";
      startBtn.textContent = "Read my history";
      return;
    }
    if (h.status === "running" || h.status === "paused") {
      startBtn.hidden = true;
      cancelBtn.hidden = false;
      const years = h.plan.years.length;
      bar.hidden = false;
      bar.setAttribute("aria-valuemax", String(years));
      bar.setAttribute("aria-valuenow", String(h.plan.next));
      fill.style.width = `${years === 0 ? 0 : Math.round((h.plan.next / years) * 100)}%`;
      status.textContent =
        h.status === "paused"
          ? `Paused: GitHub asked us to slow down. It continues by itself after ${clock(h.pausedUntil)}.`
          : h.plan.next < years ? `Reading your history… ${h.plan.next} of ${plural(years, "year")}` : "Reading your repositories…";
      return;
    }

    const d = deriveHistory(h);
    status.textContent = problem
      || (!d.hasActivity ? "Nothing to recognise yet. As you contribute, this fills in."
        : h.status === "partial" ? `Partial history. ${STOP_TEXT[h.stopReason] ?? ""}`.trim()
        : `History read on ${longDate((h.finishedAt || h.updatedAt).slice(0, 10))}.`);
    startBtn.textContent = isFinished(h) ? "Read again" : "Continue";
    paintFacts(d);
    badges.innerHTML = d.badges
      .map((b) => `<li><b>${escapeHtml(b.title)}</b> <small>${b.evidence.map(escapeHtml).join(" ")}</small></li>`)
      .join("");
    coverage.textContent = describeHistoryCoverage(d.coverage);
    disclaimer.textContent = d.badges.length ? BADGE_DISCLAIMER : "";
  }

  async function render() {
    const mine = ++seq;
    try {
      const { userId, history } = await context();
      if (mine !== seq) return;
      if (!userId) { card.hidden = true; return; }
      card.hidden = false;
      paint(history);
    } catch (e) {
      console.warn("GITSTREAK history view:", e);
      if (mine === seq) { card.hidden = false; status.textContent = "History is unavailable right now. Your data is untouched."; }
    }
  }

  startBtn.addEventListener("click", async () => {
    problem = "";
    startBtn.disabled = true;
    try {
      const r = await send({ type: BASELINE_START_MESSAGE });
      if (!r) problem = "GITSTREAK's background worker didn't answer. Try again.";
      else if (r.status !== "started" && r.status !== "already-running") problem = START_PROBLEMS[r.status] ?? START_PROBLEMS.error;
    } finally {
      startBtn.disabled = false;
      render();
    }
  });
  cancelBtn.addEventListener("click", async () => {
    await send({ type: BASELINE_CANCEL_MESSAGE });
    render();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area && area !== "local") return;
    if (changes[HISTORY_KEY] || changes[PULSE_CACHE_KEY]) { problem = ""; render(); }
  });
  for (const evt of ["gitstreak:token-saved", "gitstreak:disconnected", "gitstreak:auth-changed"]) window.addEventListener(evt, render);

  send({ type: BASELINE_RESUME_MESSAGE }); // opening the popup is a cheap moment to continue an interrupted read
  render();
  return { render };
}
