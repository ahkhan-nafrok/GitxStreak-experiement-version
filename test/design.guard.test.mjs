// test/design.guard.test.mjs — colour discipline (invariants 13 and 25): the
// ember accent stays on exactly three things, and the progression block adds
// no colour of its own.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

let passed = 0, failed = 0;
function test(name, fn) { try { fn(); passed++; console.log(`  ok  - ${name}`); } catch (e) { failed++; console.error(`FAIL  - ${name}\n        ${e.message}`); } }

const css = readFileSync(new URL("../popup.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => ({ sel: sel.trim(), body }));

test("the ember accent is used by the flame icon, the streak number and today's ring only", () => {
  const users = rules.filter((r) => /var\(--ember\)|#ff6a3d/i.test(r.body) && r.sel !== ":root").map((r) => r.sel);
  assert.deepEqual(users.sort(), [".gh-cal-cell.is-today", ".pulse-flame-icon", ".pulse-stat-value-flame"]);
});

test("progression styles use only greys (design tokens or white alpha)", () => {
  const mine = rules.filter((r) => /\.pp-|\.pulse-progress|\.sp-|\.settings-progress|\.pg-/.test(r.sel));
  assert.ok(mine.length > 5, "selector scan found too little");
  for (const r of mine) {
    assert.ok(!/#[0-9a-f]{3,8}|hsl|ember/i.test(r.body), r.sel);
    for (const m of r.body.matchAll(/rgba?\(([^)]*)\)/g)) assert.match(m[1], /^255, 255, 255/, r.sel);
  }
});

console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
