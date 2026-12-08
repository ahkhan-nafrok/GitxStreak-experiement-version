// test/popup.boot.test.mjs — the REAL popup.js booted against the strict fake popup.
// popup.js owns the shell (tabs, the Settings gear, the badge) and starts every view,
// and until now nothing exercised it. Run with: node test/popup.boot.test.mjs
import assert from "node:assert/strict";
import { setup, settle, makeElement } from "./helpers/fakeDom.mjs";

if (!globalThis.crypto?.subtle || !globalThis.crypto?.randomUUID) globalThis.crypto = (await import("node:crypto")).webcrypto;

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok  - ${name}`); }
  catch (e) { failed++; console.error(`FAIL  - ${name}\n        ${e.stack || e.message}`); }
}

const TABS = ["pulse", "projects", "progress"];

/** A fake popup with the tab buttons and panels popup.js looks up by selector. */
function shell({ breakId } = {}) {
  const w = setup();
  const buttons = TABS.map((tab) => {
    const b = makeElement(`tab-btn-${tab}`);
    b.dataset = { tab };
    if (tab === "pulse") b.classList.add("active");
    return b;
  });
  const panels = [...TABS, "settings"].map((t) => w.el(`tab-${t}`));
  panels[0].classList.add("active");
  document.querySelectorAll = (sel) => (sel === ".tab-btn" ? buttons : sel === ".tab-panel" ? panels : []);
  document.querySelector = (sel) => (sel === ".tab-btn.active" ? buttons.find((b) => b.classList.contains("active")) ?? null : null);
  if (breakId) {
    const real = document.getElementById;
    document.getElementById = (id) => {
      if (id === breakId) throw new Error(`simulated: ${id} is broken`);
      return real(id);
    };
  }
  const activePanel = () => panels.filter((p) => p.classList.contains("active")).map((p) => p.id);
  const activeTab = () => buttons.filter((b) => b.classList.contains("active")).map((b) => b.dataset.tab);
  return { w, buttons, activePanel, activeTab };
}
let booted = 0;
const boot = async (opts) => {
  await settle(100); // the previous test's views finish their async work first
  const s = shell(opts);
  await import(`../popup.js?boot=${++booted}`); // a fresh evaluation per test: popup.js runs on import
  await settle(100);
  return s;
};
const errors = [];
const realError = console.error;
console.error = (...a) => { errors.push(a.map(String).join(" ")); };

await test("boots on Pulse with every view started and the Settings badge lit (no token yet)", async () => {
  const { w, activePanel, activeTab } = await boot();
  assert.deepEqual(activePanel(), ["tab-pulse"]);
  assert.deepEqual(activeTab(), ["pulse"]);
  assert.equal(w.el("settings-badge-dot").hidden, false, "no token -> the gear asks for attention");
  assert.equal(w.el("pulse-token-prompt").hidden, false, "Pulse started and shows its connect prompt");
});

await test("tab buttons switch panels, one at a time", async () => {
  const { buttons, activePanel, activeTab } = await boot();
  await buttons[2].click();
  assert.deepEqual(activePanel(), ["tab-progress"]);
  assert.deepEqual(activeTab(), ["progress"]);
  await buttons[1].click();
  assert.deepEqual(activePanel(), ["tab-projects"]);
  await buttons[0].click();
  assert.deepEqual(activePanel(), ["tab-pulse"]);
});

await test("the gear opens Settings and Back returns to the tab you came from", async () => {
  const { w, buttons, activePanel } = await boot();
  await buttons[2].click(); // Progress
  await w.el("settings-toggle-btn").click();
  assert.deepEqual(activePanel(), ["tab-settings"]);
  assert.equal(w.el("tabs-main").hidden, true);
  assert.equal(w.el("settings-nav-label").hidden, false);
  await w.el("settings-toggle-btn").click();
  assert.deepEqual(activePanel(), ["tab-progress"]);
  assert.equal(w.el("tabs-main").hidden, false);
  assert.equal(w.el("settings-nav-label").hidden, true);
});

await test("opening Settings twice does not lose the way back; a saved token always lands on Pulse", async () => {
  const { w, buttons, activePanel, activeTab } = await boot();
  await buttons[1].click();
  w.emit("gitstreak:open-settings");
  w.emit("gitstreak:open-settings"); // Pulse's CTA and a toast action can both fire it
  assert.deepEqual(activePanel(), ["tab-settings"]);
  w.emit("gitstreak:token-saved");
  assert.deepEqual(activePanel(), ["tab-pulse"]);
  assert.deepEqual(activeTab(), ["pulse"]);
  assert.equal(w.el("tabs-main").hidden, false);
});

await test("ISOLATION: a view that throws while starting does not stop the others", async () => {
  errors.length = 0;
  const { w, buttons, activePanel } = await boot({ breakId: "new-project-btn" }); // only the Projects view asks for it
  assert.ok(errors.some((e) => /projects view failed to start/.test(e)), "the failure is reported, not swallowed silently");
  assert.equal(w.el("pulse-token-prompt").hidden, false, "Pulse (started before) works");
  await buttons[2].click();
  assert.deepEqual(activePanel(), ["tab-progress"], "the shell still switches tabs");
  assert.equal(w.el("pg-empty").hidden, false, "Progress (started AFTER the broken view) started and shows its prompt");
});

console.error = realError;
console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
