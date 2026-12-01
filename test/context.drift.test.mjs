// test/context.drift.test.mjs — GITSTREAK-CONTEXT.md vs the code.
// The context doc is how every new session learns the system, so a stale line
// there becomes a wrong change later. This fails when the doc and the code
// disagree about version, files, storage keys, events, rules or progression
// exports. Fix the doc (or the code), never this test, when it fails.
// Run with: node test/context.drift.test.mjs
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
let passed = 0, failed = 0;
async function test(name, fn) { try { await fn(); passed++; console.log(`  ok  - ${name}`); } catch (e) { failed++; console.error(`FAIL  - ${name}\n        ${e.message}`); } }
const read = (p) => readFileSync(path.join(root, p), "utf8").replace(/\r\n/g, "\n");

const DOC = "GITSTREAK-CONTEXT.md";
assert.ok(existsSync(path.join(root, DOC)), `${DOC} must live in the repo root`);
const doc = read(DOC);
const section = (n) => {
  const m = new RegExp(`^## ${n}\\. [\\s\\S]*?(?=^## )`, "m").exec(doc);
  assert.ok(m, `section ${n} missing from ${DOC}`);
  return m[0];
};

function walk(dir) {
  const out = [];
  for (const n of readdirSync(path.join(root, dir)).sort()) {
    if (n.startsWith(".") || n === "node_modules" || n === "icons") continue;
    const rel = dir ? `${dir}/${n}` : n;
    if (statSync(path.join(root, rel)).isDirectory()) out.push(...walk(rel));
    else if (/\.(m?js|html|css|json)$/.test(n)) out.push(rel);
  }
  return out;
}
const files = walk("");
const sources = files.filter((f) => !f.startsWith("test/") && !f.startsWith("scripts/"));
const code = sources.filter((f) => f.endsWith(".js")).map(read).join("\n");
const found = (re) => [...new Set([...code.matchAll(re)].map((m) => m[1]))];
const missing = (names, text) => names.filter((n) => !text.includes(n));

await test("version and test-file count match", () => {
  const { version } = JSON.parse(read("manifest.json"));
  assert.ok(doc.includes(`**Manifest version:** \`${version}\``), `manifest is ${version}`);
  const count = files.filter((f) => f.startsWith("test/") && f.endsWith(".test.mjs")).length;
  assert.ok(doc.includes(`**Test files:** **${count}**`), `there are ${count} test files`);
});

await test("the file map lists every file, and lists no file that doesn't exist", () => {
  const map = section(4);
  assert.deepEqual(missing(files.map((f) => (f.startsWith("test/") && f.endsWith(".test.mjs") ? f : path.basename(f))), map), []);
  const mentioned = map.match(/\b(?:lib|test|scripts)\/[\w./-]+\.(?:m?js)\b/g) || [];
  assert.deepEqual(mentioned.filter((f) => !existsSync(path.join(root, f))), []);
});

await test("every storage key in the code is in the data model", () => {
  const keys = found(/["']((?:gs|gh)[A-Z]\w+)["']/g);
  assert.ok(keys.length >= 10, "key scan found too little");
  assert.deepEqual(missing([...keys, "projects"], section(6)), []);
});

await test("every event, message and alarm name in the code is documented", () => {
  // "gitstreak:*" are events/messages; alarm names are the "gitstreak-*-poll|refresh" strings
  // (other "gitstreak-*" literals are error codes and the backup format id).
  const names = found(/["'`](gitstreak:[a-z-]+|gitstreak-[a-z-]+-(?:poll|refresh))["'`]/g);
  assert.ok(names.length >= 8, "event scan found too little");
  assert.deepEqual(missing(names, section(7)), []);
});

await test("every progression export is in the API reference", async () => {
  const api = section(5);
  for (const f of files.filter((x) => x.startsWith("lib/progression/"))) {
    const names = Object.keys(await import(`../${f}`));
    assert.deepEqual(missing(names, api), [], f);
  }
});

await test("the rules table matches RULES (version, ids, amounts)", async () => {
  const { RULES, RULES_VERSION } = await import("../lib/progression/xp.js");
  const features = section(3);
  assert.ok(features.includes(`\`RULES_VERSION\` = ${RULES_VERSION}`), `RULES_VERSION is ${RULES_VERSION}`);
  for (const [id, rule] of Object.entries(RULES)) {
    assert.match(features, new RegExp(`^\\| \`${id}\` \\| ${rule.amount}\\b`, "m"), `${id} = ${rule.amount}`);
  }
});

console.log(`\n${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
