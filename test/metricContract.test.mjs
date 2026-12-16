// test/metricContract.test.mjs — every number on the Progress tab is defined (design §7.4).
// Run with: node test/metricContract.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CALC_VERSION, METRICS, metricList, validateMetric } from "../lib/progression/metricContract.js";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok  - ${name}`); }
  catch (e) { failed++; console.error(`FAIL  - ${name}\n        ${e.stack || e.message}`); }
}
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = readFileSync(path.join(root, "popup.html"), "utf8");
const used = [...html.matchAll(/data-metric="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/));

await test("every registered metric honours the contract (definition, range, source, kind, completeness, version)", () => {
  assert.ok(metricList().length >= 10);
  for (const m of metricList()) assert.equal(validateMetric(m), null, m.id);
  for (const [key, m] of Object.entries(METRICS)) assert.equal(key, m.id);
  assert.ok(Object.isFrozen(METRICS));
});

await test("the validator rejects each missing field, so a half-defined metric cannot be registered", () => {
  const good = { ...METRICS["goal-rate"] };
  for (const f of ["id", "label", "definition", "range", "source", "numerator", "denominator"]) {
    assert.notEqual(validateMetric({ ...good, [f]: "" }), null, `blank ${f}`);
    const { [f]: _, ...rest } = good;
    assert.notEqual(validateMetric(rest), null, `no ${f}`);
  }
  assert.notEqual(validateMetric({ ...good, kind: "average" }), null);
  assert.notEqual(validateMetric({ ...good, completeness: "probably" }), null);
  assert.notEqual(validateMetric({ ...good, calcVersion: 0 }), null);
  assert.notEqual(validateMetric(null), null);
});

await test("every rate states a numerator and a denominator", () => {
  const rates = metricList().filter((m) => m.kind === "rate");
  assert.ok(rates.length >= 1);
  for (const m of rates) assert.ok(m.numerator && m.denominator, m.id);
});

await test("every number shown in popup.html is registered, and every registered metric is shown", () => {
  assert.ok(used.length >= 10, "popup.html carries data-metric markers");
  assert.deepEqual(used.filter((id) => !METRICS[id]), [], "shown but not defined");
  assert.deepEqual(Object.keys(METRICS).filter((id) => !used.includes(id)), [], "defined but not shown");
});

await test("definitions never claim skill, quality or a dead project", () => {
  const text = metricList().map((m) => `${m.definition} ${m.range} ${m.source}`).join(" ");
  assert.doesNotMatch(text, /\b(senior|expert|abandoned)\b/i);
  for (const m of metricList()) assert.ok(!/\bis dead\b|\babandoned project\b/i.test(m.definition), m.id);
});

await test("the calculation version is carried on every metric", () => {
  assert.ok(Number.isInteger(CALC_VERSION) && CALC_VERSION >= 1);
  for (const m of metricList()) assert.equal(m.calcVersion, CALC_VERSION);
});

console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
