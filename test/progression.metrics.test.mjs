// test/progression.metrics.test.mjs — lib/progression/metrics.js
// Checked against a deliberately naive reference, plus the honesty edge cases:
// no baseline, partial coverage, in-progress week, hostile input.
import assert from "node:assert/strict";
import { windowStats, completionRate, weeklySeries, progressMetrics, WINDOWS } from "../lib/progression/metrics.js";
import { addDays, weekStartKey, diffDays } from "../lib/progression/dateKeys.js";
import { mulberry32, randomDayMap } from "./helpers/memoryAdapter.mjs";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok  - ${name}`); }
  catch (e) { failed++; console.error(`FAIL  - ${name}\n        ${e.stack || e.message}`); }
}

const TODAY = "2026-12-06"; // a Sunday
const cfg = (n = 3) => ({ weeklyTarget: n, targetHistory: [] });

// Reference: walk every day, no cleverness.
function refWindow(map, today, days, offset) {
  let total = 0, active = 0;
  for (let i = 0; i < days; i++) {
    const c = map[addDays(today, -(offset + i))]?.count || 0;
    total += c; if (c > 0) active++;
  }
  return { total, active };
}

await test("windows match the brute-force reference across random maps", async () => {
  for (let seed = 1; seed <= 40; seed++) {
    const r = mulberry32(seed);
    const span = 30 + Math.floor(r() * 400);
    const map = randomDayMap(r, TODAY, span, 0.2 + r() * 0.6, { addDays });
    for (const days of WINDOWS) {
      const w = windowStats(map, { todayKey: TODAY, days });
      const cur = refWindow(map, TODAY, days, 0);
      assert.equal(w.total, cur.total, `seed ${seed} days ${days}`);
      assert.equal(w.activeDays, cur.active);
      const covered = span >= days * 2;
      assert.equal(w.previous !== null, covered, `previous presence seed ${seed} days ${days}`);
      if (w.previous) {
        const prev = refWindow(map, TODAY, days, days);
        assert.equal(w.previous.total, prev.total);
        assert.equal(w.previous.activeDays, prev.active);
      }
    }
  }
});

await test("trend: up / down / flat with rounded percentages", async () => {
  const m = {};
  for (let i = 0; i < 7; i++) m[addDays(TODAY, -i)] = { count: 3 };   // 21 now
  for (let i = 7; i < 14; i++) m[addDays(TODAY, -i)] = { count: 2 };  // 14 before
  const up = windowStats(m, { todayKey: TODAY, days: 7 });
  assert.deepEqual(up.trend, { direction: "up", pct: 50 });
  const dn = windowStats({ ...m, ...Object.fromEntries([...Array(7).keys()].map((i) => [addDays(TODAY, -i), { count: 1 }])) }, { todayKey: TODAY, days: 7 });
  assert.deepEqual(dn.trend, { direction: "down", pct: 50 }); // 7 vs 14
  const flat = windowStats(Object.fromEntries([...Array(14).keys()].map((i) => [addDays(TODAY, -i), { count: 1 }])), { todayKey: TODAY, days: 7 });
  assert.deepEqual(flat.trend, { direction: "flat", pct: 0 });
});

await test("empty previous period gives no trend (never Infinity/NaN) and says why", async () => {
  const m = {};
  for (let i = 14; i < 30; i++) m[addDays(TODAY, -i)] = { count: 0 }; // covered, but empty
  for (let i = 0; i < 7; i++) m[addDays(TODAY, -i)] = { count: 4 };
  for (let i = 7; i < 14; i++) m[addDays(TODAY, -i)] = { count: 0 };
  const w = windowStats(m, { todayKey: TODAY, days: 7 });
  assert.equal(w.trend, null);
  assert.equal(w.trendReason, "no-baseline");
  assert.equal(w.total, 28);
});

await test("previous period not covered by the data gives no-history, and covered=false flags a partial window", async () => {
  const m = {};
  for (let i = 0; i < 10; i++) m[addDays(TODAY, -i)] = { count: 1 };
  const w = windowStats(m, { todayKey: TODAY, days: 7 });
  assert.equal(w.trend, null);
  assert.equal(w.trendReason, "no-history");
  assert.equal(w.covered, true);
  const wide = windowStats(m, { todayKey: TODAY, days: 90 });
  assert.equal(wide.covered, false);
  assert.equal(wide.previous, null);
});

await test("empty and hostile maps never throw or produce non-finite numbers", async () => {
  for (const map of [{}, null, undefined, { "garbage": { count: 5 }, "2026-12-01": { count: -4 }, "2026-12-02": { count: NaN }, "2026-12-03": {}, "2026-12-04": { count: "7" } }]) {
    const all = progressMetrics(map, { todayKey: TODAY, config: cfg() });
    for (const w of all.windows) {
      assert.ok(Number.isFinite(w.total) && Number.isFinite(w.activeDays));
      assert.ok(w.total >= 0);
    }
    assert.ok(Number.isFinite(all.completion.met) && Number.isFinite(all.completion.total));
  }
  assert.throws(() => windowStats({}, { todayKey: "nope", days: 7 }));
  assert.throws(() => windowStats({}, { todayKey: TODAY, days: 0 }));
});

await test("completion rate: matches reference, excludes the week in progress and partly covered weeks", async () => {
  for (let seed = 1; seed <= 30; seed++) {
    const r = mulberry32(seed + 100);
    const span = 20 + Math.floor(r() * 200);
    const map = randomDayMap(r, TODAY, span, 0.1 + r() * 0.7, { addDays });
    const target = 1 + Math.floor(r() * 5);
    const got = completionRate(map, { todayKey: TODAY, config: cfg(target) });
    // reference
    const start = addDays(TODAY, -(span - 1)); // coverage start
    let met = 0, total = 0;
    for (let i = 12; i >= 1; i--) {
      const ws = addDays(weekStartKey(TODAY), -7 * i);
      if (ws < start) continue;
      let a = 0;
      for (let d = 0; d < 7; d++) if ((map[addDays(ws, d)]?.count || 0) > 0) a++;
      total++; if (a >= target) met++;
    }
    assert.deepEqual({ met: got.met, total: got.total }, { met, total }, `seed ${seed}`);
    assert.ok(got.met <= got.total && got.total <= 12);
  }
});

await test("completion rate: this week never counts, even when its target is already met", async () => {
  const mon = weekStartKey(TODAY);
  const m = {};
  for (let i = 0; i < 40; i++) m[addDays(TODAY, -i)] = { count: 0 };
  for (let i = 0; i < 7; i++) m[addDays(mon, i)] = { count: 1 };
  const got = completionRate(m, { todayKey: TODAY, config: cfg(3) });
  assert.ok(got.weeks.every((w) => w.weekStart < mon));
});

await test("completion rate uses the target in force in each past week (history-aware)", async () => {
  const mon = weekStartKey(TODAY);
  const m = {};
  for (let i = 0; i < 60; i++) m[addDays(TODAY, -i)] = { count: 0 };
  // 2 active days in each of the last 3 completed weeks
  for (let w = 1; w <= 3; w++) { m[addDays(mon, -7 * w)] = { count: 1 }; m[addDays(mon, -7 * w + 1)] = { count: 1 }; }
  const config = { weeklyTarget: 3, targetHistory: [{ fromKey: "1970-01-05", target: 2 }, { fromKey: addDays(mon, -7), target: 3 }] };
  const got = completionRate(m, { todayKey: TODAY, config, weeks: 3 });
  assert.deepEqual(got.weeks.map((w) => [w.target, w.met]), [[2, true], [2, true], [3, false]]);
});

await test("no data at all: completion is 0/0 and series is all partial zeros", async () => {
  const c = completionRate({}, { todayKey: TODAY, config: cfg() });
  assert.deepEqual({ met: c.met, total: c.total }, { met: 0, total: 0 });
  const s = weeklySeries({}, { todayKey: TODAY });
  assert.equal(s.length, 12);
  assert.ok(s.every((x) => x.activeDays === 0 && x.partial));
});

await test("weekly series: oldest first, contiguous Mondays, in-progress week marked partial", async () => {
  const r = mulberry32(7);
  const map = randomDayMap(r, TODAY, 400, 0.5, { addDays });
  const s = weeklySeries(map, { todayKey: TODAY });
  assert.equal(s.length, 12);
  for (let i = 1; i < s.length; i++) assert.equal(diffDays(s[i - 1].weekStart, s[i].weekStart), 7);
  assert.equal(s.at(-1).weekStart, weekStartKey(TODAY));
  assert.equal(s.at(-1).partial, true);
  assert.ok(s.slice(0, -1).every((x) => !x.partial));
  assert.ok(s.every((x) => x.activeDays >= 0 && x.activeDays <= 7));
});

await test("future-dated keys never leak into this week's series", async () => {
  const tue = "2026-12-01";
  const m = { [tue]: { count: 1 }, "2026-12-05": { count: 9 } };
  const s = weeklySeries(m, { todayKey: tue });
  assert.equal(s.at(-1).activeDays, 1);
});

await test("performance: a full year of windows + completion + series stays far inside a frame budget", async () => {
  const map = randomDayMap(mulberry32(3), TODAY, 800, 0.6, { addDays });
  const t0 = performance.now();
  for (let i = 0; i < 20; i++) progressMetrics(map, { todayKey: TODAY, config: cfg() });
  const per = (performance.now() - t0) / 20;
  assert.ok(per < 25, `progressMetrics took ${per.toFixed(2)} ms per call`);
});

console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
