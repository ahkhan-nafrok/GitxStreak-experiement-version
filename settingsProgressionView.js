// settingsProgressionView.js
// Settings -> Progression: weekly goal, daily streak, backup, reset, and the
// "this is another account's XP" recovery. Everything shown comes from the
// progression store's snapshot(); everything changed goes through its setters.
// This view calculates nothing and is failure-isolated: if progression storage
// is broken the section says so and the rest of Settings is unaffected.
import { chromeStorageAdapter } from "./lib/storageAdapter.js";
import { createProgressionStore, PROGRESSION_KEY, CONFIG_KEY } from "./lib/progression/store.js";
import { PULSE_CACHE_KEY, cacheBelongsTo } from "./lib/accountData.js";
import { getConnectionId } from "./lib/authState.js";
import { toDateKeyUTC } from "./lib/pulse.js";
import { SYNC_PROGRESSION_MESSAGE, REFRESH_MESSAGE, REFRESH_STATE_KEY } from "./lib/refreshRunner.js";
import { DETAIL_KEY, detailFor, describeCoverage } from "./lib/activityDetail.js";

const MIN_GOAL = 1;
const MAX_GOAL = 7;
const MAX_IMPORT_BYTES = 8 * 1024 * 1024; // far above the 20,000-entry ledger ceiling, far below "someone picked a video"
const RESET_WORD = "RESET";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const longDate = (key) => `${Number(key.slice(8, 10))} ${MONTHS[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function initSettingsProgression() {
  const adapter = chromeStorageAdapter;
  const store = createProgressionStore(adapter);
  const byId = (id) => document.getElementById(id);
  const summary = byId("sp-summary");
  const mismatch = byId("sp-mismatch");
  const freshBtn = byId("sp-fresh-btn");
  const goalValue = byId("sp-goal-value");
  const goalDec = byId("sp-goal-dec");
  const goalInc = byId("sp-goal-inc");
  const goalNote = byId("sp-goal-note");
  const daily = byId("sp-daily");
  const dailyHelp = byId("sp-daily-help");
  const enrich = byId("sp-enrich");
  const coverage = byId("sp-coverage");
  const exportBtn = byId("sp-export-btn");
  const importBtn = byId("sp-import-btn");
  const importInput = byId("sp-import-input");
  const exportLink = byId("sp-export-link");
  const message = byId("sp-message");
  const resetBox = byId("sp-reset-box");
  const resetInput = byId("sp-reset-input");
  const resetBtn = byId("sp-reset-btn");
  const about = byId("sp-about");

  resetBtn.disabled = true; // armed only by typing the word
  let seq = 0;
  let todayKey = toDateKeyUTC(new Date());
  let goal = 3;

  function say(text, isError = false) {
    message.hidden = !text;
    message.textContent = text;
    message.classList.toggle("error", isError);
  }

  /** The Pulse cache for the CURRENT connection, if any: it names the account and "today". */
  async function context() {
    const connectionId = await getConnectionId(adapter);
    const stored = (await adapter.get([PULSE_CACHE_KEY]))[PULSE_CACHE_KEY] || null;
    const cache = cacheBelongsTo(stored, connectionId) ? stored : null;
    const extra = await adapter.get([DETAIL_KEY, REFRESH_STATE_KEY]);
    const state = extra[REFRESH_STATE_KEY];
    return {
      dayMap: cache?.dayMap ?? {}, todayKey: cache?.asOfDateKey ?? toDateKeyUTC(new Date()), userId: cache?.viewerId,
      detail: detailFor(extra[DETAIL_KEY], connectionId),
      enrichFailed: !!state && state.connectionId === connectionId && state.enrichment === "error",
    };
  }

  async function render() {
    const mine = ++seq;
    try {
      const ctx = await context();
      const snap = await store.snapshot({ dayMap: ctx.dayMap, todayKey: ctx.todayKey, userId: ctx.userId, recent: 0 });
      if (mine !== seq) return;
      todayKey = ctx.todayKey;
      goal = snap.config.weeklyTarget;

      goalValue.textContent = String(goal);
      goalDec.disabled = goal <= MIN_GOAL;
      goalInc.disabled = goal >= MAX_GOAL;
      goalNote.hidden = !snap.pendingTarget;
      if (snap.pendingTarget) {
        goalNote.textContent = `This week stays at ${plural(snap.week.target, "active day")}; ${snap.pendingTarget.target} starts ${longDate(snap.pendingTarget.fromKey)}.`;
      }
      daily.checked = snap.config.dailyEnabled === true;
      dailyHelp.textContent = snap.config.dailyEnabled && snap.config.dailyEnabledSinceKey
        ? `On since ${longDate(snap.config.dailyEnabledSinceKey)}. Pays XP for every 7-day run, weekends included.`
        : "Pays XP for every 7-day run, weekends included. Turning it on starts counting today; days before that never pay.";

      enrich.checked = snap.config.enrichmentEnabled === true;
      coverage.textContent = describeCoverage(ctx.detail, { enabled: enrich.checked, lastError: ctx.enrichFailed }).text;

      mismatch.hidden = !snap.accountMismatch;
      if (snap.initialized) {
        summary.textContent = `Level ${snap.xp.level} · ${snap.xp.balance} XP`;
        about.textContent = `Tracking since ${longDate(snap.about.trackingStartKey)} · scoring rules v${snap.about.rulesVersion} · days follow GitHub (UTC). Your XP stays on this device if you disconnect.`;
      } else {
        summary.textContent = snap.accountMismatch
          ? "Nothing is being tracked for the connected account yet."
          : "Tracking starts the first time Pulse loads your activity. Nothing before that earns XP.";
        about.textContent = "Days follow GitHub (UTC). Your XP stays on this device if you disconnect.";
      }
    } catch (e) {
      console.warn("GITSTREAK settings progression:", e);
      if (mine === seq) summary.textContent = "Progression data couldn't be read. Export or reset it below.";
    }
  }

  async function run(action, failure) {
    say("");
    try {
      await action();
    } catch (e) {
      console.warn("GITSTREAK settings progression:", e);
      say(e?.message || failure, true);
    }
    await render();
  }

  // ---- goal + daily streak (saved as soon as they change) ----
  const step = (delta) => () =>
    run(async () => {
      const next = Math.min(MAX_GOAL, Math.max(MIN_GOAL, goal + delta));
      if (next === goal) return;
      goal = next; // immediate feedback; render() re-reads the truth
      goalValue.textContent = String(goal);
      await store.setConfig({ weeklyTarget: next }, { todayKey });
    }, "Couldn't save the goal.");
  goalDec.addEventListener("click", step(-1));
  goalInc.addEventListener("click", step(+1));
  daily.addEventListener("change", () =>
    run(() => store.setConfig({ dailyEnabled: daily.checked === true }, { todayKey }), "Couldn't save that setting."));

  // Turning it on asks the worker for one refresh right away, so the user sees the coverage line fill in
  // instead of waiting for the next alarm. The worker owns the request budget and the back-off.
  enrich.addEventListener("change", () =>
    run(async () => {
      const on = enrich.checked === true;
      await store.setConfig({ enrichmentEnabled: on }, { todayKey });
      if (on) { try { Promise.resolve(chrome.runtime.sendMessage({ type: REFRESH_MESSAGE, manual: true })).catch(() => {}); } catch { /* worker unavailable: the next refresh does it */ } }
    }, "Couldn't save that setting."));

  // ---- export ----
  exportBtn.addEventListener("click", () =>
    run(async () => {
      const data = await store.exportData();
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
      exportLink.href = url;
      exportLink.download = `gitstreak-progression-${todayKey}.json`;
      exportLink.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      say(data.state ? "Backup downloaded. It contains your XP history and your GitHub user ID, so keep it private." : "Downloaded your settings. There is no XP to back up yet.");
    }, "Couldn't create the backup."));

  // ---- import ----
  importBtn.addEventListener("click", () => {
    importInput.value = "";
    importInput.click();
  });
  importInput.addEventListener("change", () =>
    run(async () => {
      const file = importInput.files?.[0];
      if (!file) return;
      if (file.size > MAX_IMPORT_BYTES) throw new Error("That file is too large to be a GITSTREAK backup.");
      let payload;
      try {
        payload = JSON.parse(await file.text());
      } catch {
        throw new Error("That file isn't a GITSTREAK backup (it isn't valid JSON).");
      }
      if (!confirm("Replace your current XP and settings with this backup? This can't be undone.")) return;
      await store.importData(payload); // validates first; on any problem nothing is changed
      say("Backup restored.");
    }, "Couldn't restore that backup."));

  // ---- reset (typed confirmation, no modal) ----
  resetInput.addEventListener("input", () => {
    resetBtn.disabled = resetInput.value.trim() !== RESET_WORD;
  });
  resetBtn.addEventListener("click", () =>
    run(async () => {
      if (resetInput.value.trim() !== RESET_WORD) return;
      await store.reset();
      resetInput.value = "";
      resetBtn.disabled = true;
      resetBox.open = false;
      say("Progression reset. Your goal and settings were kept.");
    }, "Couldn't reset."));

  // ---- another account's XP ----
  freshBtn.addEventListener("click", () =>
    run(async () => {
      if (!confirm("Start a new XP history for this GitHub account? The other account's XP saved on this device is deleted. Export a backup first if you want to keep it.")) return;
      await store.reset();
      try { Promise.resolve(chrome.runtime.sendMessage({ type: SYNC_PROGRESSION_MESSAGE })).catch(() => {}); } catch { /* worker unavailable: the next refresh starts it */ }
      say("Started fresh. XP starts counting from today.");
    }, "Couldn't start fresh."));

  // Anything that changes what this section shows arrives through storage.
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area === "local" && (changes[PROGRESSION_KEY] || changes[CONFIG_KEY] || changes[PULSE_CACHE_KEY] || changes[DETAIL_KEY] || changes[REFRESH_STATE_KEY])) render();
  });
  window.addEventListener("gitstreak:token-saved", render);
  window.addEventListener("gitstreak:disconnected", render);
  window.addEventListener("gitstreak:open-settings", render);

  render();
}
