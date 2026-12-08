// pulseProgressView.js
// The weekly-target / XP block on Pulse. It only paints what the progression
// store's snapshot() returns; no streak, XP or level is calculated here.
//
// Pulse must never depend on progression (invariant 19): every entry point
// swallows its own failures and at worst leaves this block hidden.
import { createProgressionStore } from "./lib/progression/store.js";
import { toDateKeyUTC } from "./lib/pulse.js";
import { showToast } from "./toast.js";
import { createOnboarding } from "./pulseOnboardingView.js";

const DAY_LETTERS = ["M", "T", "W", "T", "F", "S", "S"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const shortDate = (key) => `${Number(key.slice(8, 10))} ${MONTHS[Number(key.slice(5, 7)) - 1]}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "Days follow GitHub (UTC) · new day at 5:30 AM" for anyone whose clock isn't UTC; "" for those whose is. */
export function utcDayNote(now = new Date()) {
  if (now.getTimezoneOffset() === 0) return "";
  const nextUtcMidnight = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  const at = nextUtcMidnight.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return `Days follow GitHub (UTC) · new day at ${at}`;
}

export function createPulseProgress(adapter) {
  const store = createProgressionStore(adapter);
  const byId = (id) => document.getElementById(id);
  const root = byId("pulse-progress");
  const weekText = byId("pulse-week-text");
  const weekStreak = byId("pulse-week-streak");
  const pips = byId("pulse-week-pips");
  const xpBlock = byId("pulse-xp");
  const level = byId("pulse-level");
  const xpText = byId("pulse-xp-text");
  const bar = byId("pulse-xp-bar");
  const fill = byId("pulse-xp-fill");
  const last = byId("pulse-xp-last");
  const note = byId("pulse-xp-note");
  const dayNote = byId("pulse-day-note");
  const editBtn = byId("pulse-goal-edit");

  let editing = false; // the card is open as "Edit goal"
  let lastCache = null;
  const onboarding = createOnboarding({
    store,
    onFinished: async ({ mode, target }) => {
      editing = false;
      if (!lastCache) return;
      await render(lastCache, { announce: mode === "first" });
      if (mode === "edit") await confirmGoal(lastCache, target);
    },
  });
  editBtn.addEventListener("click", () => {
    editing = true;
    if (lastCache) render(lastCache);
  });

  let seq = 0; // a newer render() or clear() makes an in-flight one drop its result
  // "Announce what was earned" is a request, not a property of one paint: a newer plain repaint
  // may overtake the call that carried it, so it stays pending until a paint actually delivers it.
  let announceWanted = false;

  function clear() {
    seq++;
    announceWanted = false;
    lastCache = null;
    editing = false;
    onboarding.hide();
    root.hidden = true;
    xpBlock.hidden = true;
    note.hidden = true;
    pips.innerHTML = "";
    for (const el of [weekText, weekStreak, level, xpText, last, note]) el.textContent = "";
  }

  function paintWeek({ week, weekly }) {
    const today = toDateKeyUTC(new Date());
    // A cache from an earlier week (e.g. offline) must not be labelled "this week".
    const isThisWeek = today >= week.startKey && today <= week.endKey;
    const label = isThisWeek ? "this week" : `in week of ${shortDate(week.startKey)}`;
    weekText.textContent = `${week.activeDays} / ${week.target} active days ${label}${week.met ? " ✓" : ""}`;
    weekStreak.textContent = weekly.current > 0
      ? `${weekly.current}${weekly.truncated ? "+" : ""}-week streak`
      : weekly.longest > 0 ? `Best: ${plural(weekly.longest, "week")}` : "";
    pips.innerHTML = week.days
      .map((active, i) => {
        const classes = ["pp-pip", active ? "is-active" : "", isThisWeek && i === week.todayIndex ? "is-today" : ""];
        return `<span class="${classes.filter(Boolean).join(" ")}"><i></i>${DAY_LETTERS[i]}</span>`;
      })
      .join("");
    pips.setAttribute("aria-label", `${plural(week.activeDays, "active day")} of a target of ${week.target}`);
    dayNote.textContent = utcDayNote();
    dayNote.title = "GitHub counts contributions by UTC day, so a day here ends when UTC midnight passes, not at your local midnight.";
  }

  function paintXp({ initialized, accountMismatch, xp, recent }) {
    xpBlock.hidden = !initialized;
    note.hidden = !accountMismatch;
    note.textContent = accountMismatch ? "XP saved on this device belongs to another GitHub account." : "";
    if (!initialized) return;
    level.textContent = `Level ${xp.level}`;
    xpText.textContent = `${xp.xpIntoLevel} / ${xp.xpForNext} XP`;
    fill.style.width = `${Math.round(xp.pct * 100)}%`;
    bar.setAttribute("aria-valuemax", String(xp.xpForNext));
    bar.setAttribute("aria-valuenow", String(xp.xpIntoLevel));
    const newest = recent[0];
    last.textContent = newest ? `+${newest.amount} XP · ${newest.reason}` : "No XP yet — your next active day counts.";
    last.title = last.textContent;
  }

  /** After "Edit goal → Save": say what was saved and when it starts (a change applies from next Monday). */
  async function confirmGoal(cache, target) {
    try {
      const snap = await store.snapshot({ dayMap: cache.dayMap, todayKey: cache.asOfDateKey, userId: cache.viewerId ?? "", recent: 0 });
      const when = snap.pendingTarget ? `, from ${shortDate(snap.pendingTarget.fromKey)}` : "";
      showToast(`Goal saved: ${plural(target, "active day")} a week${when}`, { key: "goal-saved" });
    } catch (e) {
      console.warn("GITSTREAK progression view:", e);
    }
  }

  async function announceNewAwards(userId) {
    const awards = await store.takeUnseenAwards({ userId });
    if (!awards.length) return;
    const total = awards.reduce((sum, a) => sum + a.amount, 0);
    const biggest = awards.reduce((a, b) => (b.amount > a.amount ? b : a));
    const more = awards.length > 1 ? ` (+${awards.length - 1} more)` : "";
    showToast(`+${total} XP — ${biggest.reason}${more}`, { key: "xp-awards" });
  }

  /** @param {{dayMap:object,asOfDateKey:string,viewerId?:string}} cache the Pulse cache */
  async function render(cache, { announce = false } = {}) {
    const mine = ++seq;
    if (announce) announceWanted = true;
    try {
      if (!cache?.dayMap || !cache.asOfDateKey) return clear();
      lastCache = cache;
      // `?? ""` so a cache without an identity never shows anyone's XP.
      const userId = cache.viewerId ?? "";
      const snap = await store.snapshot({ dayMap: cache.dayMap, todayKey: cache.asOfDateKey, userId, recent: 1 });
      if (mine !== seq) return;
      const own = !!cache.viewerId && snap.initialized && !snap.accountMismatch;
      const firstRun = own && snap.needsOnboarding;
      if (own && (firstRun || editing)) {
        // The card replaces the block while it is open, and awards stay unannounced
        // until the user has seen the rules: they are toasted when they press Start.
        onboarding.show({ mode: firstRun ? "first" : "edit", todayKey: cache.asOfDateKey, config: snap.config });
        root.hidden = true;
        return;
      }
      editing = false;
      onboarding.hide();
      paintWeek(snap);
      paintXp(cache.viewerId ? snap : { ...snap, initialized: false, accountMismatch: false });
      editBtn.hidden = !own;
      root.hidden = false;
      if (announceWanted && cache.viewerId) {
        announceWanted = false;
        await announceNewAwards(userId);
      }
    } catch (e) {
      console.warn("GITSTREAK progression view:", e);
    }
  }

  return { render, clear };
}
