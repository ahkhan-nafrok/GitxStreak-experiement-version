// pulseOnboardingView.js
// The first-run card (and the same card reused as "Edit goal"). It collects two
// choices — the weekly goal and whether to track a daily streak — and hands them
// to the progression store; it computes nothing itself. The XP shown for a goal
// comes from the engine's own weeklyRewardFor().
import { weeklyRewardFor } from "./lib/progression/xp.js";

const GOALS = [1, 2, 3, 4, 5, 6, 7];
const MAX_REWARDING_TARGET = 3; // the engine pays the same for 3 or more; say so rather than let it surprise

export function createOnboarding({ store, onFinished }) {
  const byId = (id) => document.getElementById(id);
  const card = byId("pulse-onboarding");
  const title = byId("ob-title");
  const intro = byId("ob-intro");
  const label = byId("ob-label");
  const reward = byId("ob-reward");
  const daily = byId("ob-daily");
  const errorEl = byId("ob-error");
  const startBtn = byId("ob-start");
  const cancelBtn = byId("ob-cancel");
  const goalBtns = GOALS.map((d) => [d, byId(`ob-goal-${d}`)]);

  let selected = 3;
  let ctx = null; // { mode: "first" | "edit", todayKey } while the card is open

  function paintSelection() {
    for (const [d, btn] of goalBtns) {
      btn.classList.toggle("is-selected", d === selected);
      btn.setAttribute("aria-pressed", String(d === selected));
    }
    const xp = weeklyRewardFor(selected);
    const same = selected > MAX_REWARDING_TARGET ? ` Same XP as ${MAX_REWARDING_TARGET}: aim higher just for yourself.` : "";
    reward.textContent = `Hit it and earn +${xp} XP every week.${same}`;
  }

  goalBtns.forEach(([d, btn]) => btn.addEventListener("click", () => { selected = d; paintSelection(); }));

  startBtn.addEventListener("click", async () => {
    if (!ctx || startBtn.disabled) return;
    startBtn.disabled = true;
    errorEl.hidden = true;
    const { mode, todayKey } = ctx;
    try {
      await store.setConfig({ weeklyTarget: selected, dailyEnabled: daily.checked === true, onboarded: true }, { todayKey });
      hide();
      await onFinished({ mode, target: selected });
    } catch (e) {
      console.warn("GITSTREAK onboarding:", e);
      errorEl.textContent = "Couldn't save that. Try again.";
      errorEl.hidden = false;
    } finally {
      startBtn.disabled = false;
    }
  });

  cancelBtn.addEventListener("click", async () => {
    if (!ctx || ctx.mode !== "edit") return;
    hide();
    await onFinished({ mode: "cancel" });
  });

  function hide() {
    ctx = null;
    card.hidden = true;
  }

  /**
   * @param {{mode:"first"|"edit", todayKey:string, config:object}} p
   * Re-showing while already open keeps what the user has picked so far.
   */
  function show({ mode, todayKey, config }) {
    const reopened = ctx !== null;
    ctx = { mode, todayKey };
    if (!reopened) {
      selected = config.weeklyTarget;
      daily.checked = config.dailyEnabled === true;
      errorEl.hidden = true;
    }
    const first = mode === "first";
    title.textContent = first ? "You're connected" : "Edit weekly goal";
    label.textContent = first ? "Weekly goal: active days per week" : "Active days per week; a change starts next Monday";
    intro.hidden = !first;
    startBtn.textContent = first ? "Start tracking" : "Save";
    cancelBtn.hidden = first;
    paintSelection();
    card.hidden = false;
  }

  return { show, hide, isOpen: () => ctx !== null };
}
