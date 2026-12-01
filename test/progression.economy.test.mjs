// test/progression.economy.test.mjs — guards the agreed XP economy (D-01, D-18).
// Steady synthetic developers run through the REAL rules and curve; a rule or
// curve change that moves any of them outside its band must be a deliberate edit.
import assert from "node:assert/strict";
import { deriveAwards, levelFromXp, balanceOf } from "../lib/progression/xp.js";
import { addDays } from "../lib/progression/dateKeys.js";

let passed = 0, failed = 0;
function test(name, fn) { try { fn(); passed++; console.log(`  ok  - ${name}`); } catch (e) { failed++; console.error(`FAIL  - ${name}\n        ${e.stack || e.message}`); } }

const START = "2026-01-05";
const WEEKS = 104;

function simulate(daysPerWeek, target = 3) {
  const dayMap = {};
  for (let w = 0; w < WEEKS; w++) for (let d = 0; d < daysPerWeek; d++) dayMap[addDays(START, w * 7 + d)] = { count: 1 };
  const awards = deriveAwards({
    dayMap, todayKey: addDays(START, WEEKS * 7 - 1), trackingStartKey: START, trackedRepoCount: 0,
    config: { weeklyTarget: target, dailyEnabled: false, dailyEnabledSinceKey: null },
  });
  const weeksTo = (level) => {
    for (let w = 1; w <= WEEKS; w++) {
      const end = addDays(START, w * 7 - 1);
      if (levelFromXp(balanceOf(awards.filter((a) => a.occurredOn <= end))).level >= level) return w;
    }
    return Infinity;
  };
  return { total: balanceOf(awards), weeksTo };
}

test("every kind of developer reaches level 2, including one day a week", () => {
  assert.ok(simulate(1).weeksTo(2) <= 26);
  assert.ok(simulate(2).weeksTo(2) <= 13);
  assert.ok(simulate(3).weeksTo(2) <= 3);
});

test("a 3-day developer reaches level 10 in roughly 7-8 months; early levels are not instant", () => {
  const w = simulate(3).weeksTo(10);
  assert.ok(w >= 26 && w <= 36, `got ${w}`);
  assert.ok(simulate(7).weeksTo(10) >= 20);
});

test("working every day earns at most 40% more than three days a week", () => {
  const ratio = simulate(7).total / simulate(3).total;
  assert.ok(ratio > 1 && ratio < 1.4, `got ${ratio}`);
});

test("lowering the target never pays more for the same activity beyond meeting it", () => {
  for (const days of [3, 5, 7]) {
    for (const low of [1, 2]) assert.ok(simulate(days, low).total < simulate(days, 3).total, `${days}d, target ${low}`);
  }
});

console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
