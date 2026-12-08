# GITSTREAK — Project Context (Session Handoff Reference)

> **Last updated:** 2026-12-07 · **Manifest version:** `1.0.0` · **Describes:** the code after patches 1–7
> (patch 4 = Plan Phase 1 rules v2 + Phase 4 Pulse XP UI; patch 5 = Plan Phase 2 background refresh; patch 6 = Plan Phase 5 Progress tab; patch 7 = wiring audit fixes; patch 8 = Phase 6 Step 0 probe, §16) · **Test files:** **44** (all passing at this snapshot)
> **Companion files:** `GITSTREAK-BUILDING-PLAN.md` (what to build next) and the **code dump** (the truth).
> **Drift guard:** `test/context.drift.test.mjs` fails `npm test` when this file and the code disagree about
> files, storage keys, events/messages, test files, version or the progression API. If it fails, update this doc.

---

## 0. READ FIRST — how to use this doc (humans and LLMs)

### 0.1 The three files and who wins

| File | Answers | Wins when… |
|---|---|---|
| **Code dump** | What actually exists | **Always.** Code beats both docs on "what exists". |
| **This context** | How the system works today; APIs, data, invariants, traps | Beats the plan on "how it works now". |
| **Building Plan** | What to build next, in what order, with which decisions and tests | Beats this doc on "what to do next". |

If any two disagree: **say so, trust the code, propose the exact doc edit.** Do not silently pick one.

### 0.2 Start-of-session protocol (for the assistant)

1. Read this file fully, then the Plan's **decision register** and **the current phase's section**.
2. **Diff before building:** compare the dump's file list and the plan's phase deliverables against §4. State differences first.
3. State the session goal as `Phase N / step`. If that phase has an open ⛔ decision, **stop and ask one question** — don't guess.
4. **Never invent** file names, function signatures, storage keys, element ids, or GitHub API fields. If it is not in the dump or this doc, say *"not in what I've been given"* and ask for the file. Anything the plan tags **[to verify]** stays unverified until a result is recorded.
5. Prefer **small find/replace edits**; write whole files only when creating them. Security-critical files (`lib/tokenVault.js`, `lib/connection.js`) are **edit-only**.
6. **Change code and tests together.** Run `npm test`. Report **verified (ran)** vs **reasoned (did not run)** separately.
7. Respect the invariants (§12). If the task seems to require breaking one, stop and flag it.
8. At the end, print the **Handoff block** (§0.4) and list the doc edits owed.

### 0.3 Which files to attach for which task (so a session stays small and exact)

Always attach: **this context + the Building Plan.** Then the code below (paths are full relative paths).

| Task type | Attach (minimum) |
|---|---|
| Progression engines / store / rules | `lib/progression/*`, `test/progression.*.test.mjs`, `test/helpers/memoryAdapter.mjs`, `lib/pulse.js`, `lib/projectStore.js` |
| Pulse UI | `pulseView.js`, `pulseProgressView.js`, `pulseOnboardingView.js`, `settingsProgressionView.js`, `test/settingsProgression.integration.test.mjs`, `test/pulseOnboarding.integration.test.mjs`, `test/pulseRefresh.integration.test.mjs`, `popup.html`, `popup.css`, `lib/pulse.js`, `lib/progression/*`, `toast.js`, `test/helpers/fakeDom.mjs`, `test/pulseView.integration.test.mjs`, `test/progression.pulseWiring.test.mjs` |
| Settings / onboarding UI | `settingsView.js`, `popup.html`, `popup.css`, `popup.js`, `lib/connection.js`, `lib/authState.js`, `lib/scopes.js`, `lib/progression/store.js`, `test/helpers/fakeDom.mjs`, `test/settingsView.integration.test.mjs` |
| Projects | `projectsView.js`, `lib/projectStore.js`, `lib/github.js`, `popup.html`, `test/helpers/fakeDom.mjs`, `test/projectsView.*.test.mjs`, `test/projectStore.*.test.mjs` |
| Background / refresh orchestration (Plan P2) | `background.js`, `lib/refreshRunner.js`, `test/refreshRunner.test.mjs`, `test/background.wiring.test.mjs`, `test/helpers/fakeWorker.mjs`, `lib/deviceFlowRunner.js`, `lib/net.js`, `lib/github.js`, `lib/pulse.js`, `lib/accountData.js`, `lib/authState.js`, `lib/connection.js`, `lib/storageAdapter.js`, `lib/progression/*`, `pulseView.js`, `test/deviceFlowRunner.test.mjs` |
| Auth / vault / Device Flow | `lib/tokenVault.js`, `lib/deviceFlow.js`, `lib/deviceFlowRunner.js`, `lib/connection.js`, `lib/authState.js`, `lib/scopes.js`, `background.js`, `test/helpers/fakeIndexedDB.mjs`, related tests |
| Cross-cutting (P2, P6, P10) or doubt | the **whole dump** |

`popup.css` is ~1,170 lines — attach it only for UI work.

### 0.4 Handoff block — print this at the end of every session; paste it at the start of the next

```
## SESSION HANDOFF — <date>
Phase / step:
Done — verified by running:
Done — reasoned, NOT run:
Files added/changed (path — one line each):
Tests: <N> files passing; failing: <list or none>
Decisions made (ID → choice):
Decisions still open:
Doc edits owed (context / plan):
Next step:
Gotchas discovered:
```

### 0.5 Session starter (paste as your first message)

> Context, Building Plan and code dump attached. Follow the start-of-session protocol in the context §0.2.
> Today's goal: **Phase __ / step __**. First: list any differences between the dump and the context's file map,
> then tell me which decisions block this goal. Don't write code until I confirm.

---

## 1. What it is

**GITSTREAK** is a Manifest V3 **Chrome extension** — a personal, **read-only** GitHub dashboard in the toolbar popup
(380 px wide). Today it shows:

1. **Pulse** — contribution calendar (last 12 months, 4 intensity levels), current daily streak, this-year total,
   3 most recently pushed repos.
2. **Projects** — a curated board of tracked repos (pinning, "did anything change since I last looked?").
3. **Settings** — connect/disconnect GitHub (Device Flow or pasted token), token in an encrypted local vault.

Plus a **progression system** — weekly/daily streak engine, XP ledger, levels — fed by the same data Pulse fetches (§3.4) and
shown on Pulse (weekly line, pips, level/XP bar, award toast). A background worker refreshes the data (§7.5).

**Principles:** read-only toward GitHub · no backend · no analytics · **zero runtime dependencies** · no build step ·
**no user data leaves the browser** (talks only to GitHub; enforced by a test, §9).

**Owner:** Ra9 (NAFROK). Package `GIT-STREAK`, extension `GITSTREAK`, version `1.0.0`.

### 1.1 Where we are in the plan (update this block every session)

| Item | State |
|---|---|
| Plan phase | **Phases 0–5 done** (foundation, rules v2, background refresh, onboarding + settings, Pulse XP UI, Progress tab). **Phase 6 Step 0 (the API spike): the probe script is written and tested offline (`scripts/spike-phase6.mjs`); the owner runs it with a real token and the answers are pasted into Plan §7 Phase 6.** Nothing in Phase 6 is built before they are recorded. |
| Decided | D-01 (rules v2, curve `50+10(L−1)`), D-02 (Disconnect keeps XP), D-03 (daily streak shown, not rewarded), D-05 (Projects stays its own tab), D-18 (target changes and weekly reward). Open: **D-19** (ghosted-repo rule, before Phase 5b) |
| Real-browser verification | Foundation (rules v1) **verified** on a real profile: state created, `first-active-day` paid. **Rules v2 not yet run in a browser.** |
| `viewer { id }` GraphQL field | **Verified** live (matches `gsProgression.userId`) |

---

## 2. Tech stack & constraints

| Area | Choice |
|---|---|
| Platform | Chrome MV3; popup (`popup.html`) + module service worker (`background.js`) |
| Language | Vanilla JS ES modules (`"type": "module"`), no framework, no bundler |
| Styling | One CSS file (`popup.css`), CSS variables, mask-image SVG icons |
| Tests | Node ≥ 20, plain scripts + `node:assert` (one file uses `node:test`), **no framework**; `npm test` |
| CI | GitHub Actions, Node 20 + 22 — **workflow file is not in the dump; verify it exists in the repo** |
| Permissions | `storage`, `alarms` |
| Host permissions | `https://api.github.com/*`, `https://github.com/login/*` |
| Not present | content scripts, `externally_connectable`, `web_accessible_resources`, remote code, custom CSP, `optional_permissions` |

`test/manifest.test.mjs` pins the permission list and checks every file the manifest references exists (**it needs the
real `icons/*.png`, which are not in the dump**). `test/privacy.guard.test.mjs` pins the network/storage boundary (§9).

---

## 3. Features as built

### 3.1 Pulse (tab 1)
- **Calendar:** rolling last-12-months window (UTC), GitHub's week columns (Sun–Sat). Grid cells from
  `buildContributionGrid` carry a boolean `contributed`, but **painting uses 4 intensity levels**
  (`contributionScale` = 95th percentile of active days, `getContributionLevel` → 1..4; 0 = none). Month labels
  appear only where the month changes (`getUTCMonth`). Drag/touch scrolling with momentum; opens scrolled to
  the present. Today's cell gets the **ember ring**.
- **Current streak (daily):** consecutive days with ≥ 1 contribution walking back from today. **Today with zero is
  "pending", not broken.** A missing day = zero day. A streak longer than the fetched window truncates at the edge.
- **This Year:** sum of the current calendar year's counts (`calculateYearTotal`; tested in `pulse.test.mjs`).
- **Last Pushed:** the 3 most recently pushed repos (`GET /user/repos?sort=pushed`), account-wide.
- **Update button:** "Click to Update" with the freshness caption inside it.
- **Caching:** last good data stored and **rendered first, before any freshness check or network call**. Stale if
  `asOfDateKey` ≠ today (UTC) **or** `lastPushedRepos` is not an array (`pulseView.load`); an explicit Update click
  always refetches.
- **Auth failure (401):** cache stays, `ghTokenAuthFailed` set, gear badge appears, toast only on an explicit Update.
- **Empty state:** no token → "Connect GitHub" opens Settings.
- **Progression hook:** after a successful fetch, `pulseView` stamps `viewerId` into the cache and calls
  `syncProgressionFromPulse` (fire-and-forget; failure only `console.warn`s). Since Phase 2 the **worker** does this; Pulse then paints the
  weekly line, pips, level/XP bar and the one-time award toast from `store.snapshot()` (`pulseProgressView.js`).

### 3.2 Projects (tab 2)
- Up to **10 tracked repos** (`MAX_TRACKED`), **4 pinned** (`MAX_PINNED`), last **6** commits per repo (`MAX_HISTORY`).
- **Add by URL/shorthand** (`owner/repo` or github.com URL) — public repos work with **no token**.
- **Add from GitHub picker:** the connected account's **owned** repos, alphabetical, 30/page, "Load more" via `Link`
  header, filter box, already-tracked shown as "Tracked". Needs a token; 401 triggers the shared auth-failure UX;
  with the public-only scope it lists public repos only.
- **Sort:** pinned first; then most recent commit; a never-checked repo sorts to the top of its group.
- **Detail card:** pin/unpin, Check for Updates, last-checked, last GitHub commit, history (short SHA + date), Back,
  delete (confirm; only removes it from GITSTREAK).
- **Check for Updates** = stamp `lastCheckedAt` → fetch latest commit → append to history if SHA new → best-effort
  `repoMeta` refresh (display-only). ⚠ It records the latest commit by **anyone**, not the user.
- **Repo identity:** id = lowercase `owner/repo`; the same repo can't be added twice (any casing/URL style), enforced in
  the store; legacy slug ids still work. A 409 reads "This repo has no commits yet…".

### 3.3 Settings (gear swaps the whole view; tab bar becomes "Settings" + Back)
- **Connect GitHub (Device Flow)** — primary; short code + `github.com/login/device`; checkbox **"Include my private
  repos"** selects the broader scope tier (default off).
- **Personal access token** — collapsed fallback: *Test Connection* (login + scopes; fine-grained tokens report
  scopes as unknown) → *Save Token*.
- **Connected row:** masked token, **Disconnect**. If the saved token is failing, the label is bolded and the connect
  options reappear as **Reconnect GitHub**.
- **Intro banner (only while disconnected):** first-run copy vs "your connection was removed or stopped working"
  (driven by `ghHasEverConnected`, which Disconnect never clears).
- **Access note:** one line describing the scopes GitHub actually granted.
- **"How this is protected"** card (vault explanation + honest limits). Its Disconnect sentence is about the **token
  and key**; it makes **no claim about progression data**.
- **Gear badge dot:** pulsing when there's no token or the saved token is failing.
- **Settings → Progression** (`settingsProgressionView.js`): goal stepper, daily-streak toggle, export/import, typed-`RESET` reset, "start fresh" for another account's XP.

### 3.4 Progression system (foundation in patch 3; UI added by Phases 3–5)

A **derived** system: everything is computed from the per-day contribution map Pulse already caches
(`dayMap = { "YYYY-MM-DD": { count } }`). **No new API calls, no new permissions, no IndexedDB.**

- **Active day** = a UTC date key with `count > 0`. Ten commits = one active day.
- **Weekly target** = N active days in one ISO week (Mon–Sun); default **3**, clamped **1–7**. A change applies from
  **next Monday** (immediately on or before the first tracking day). `targetHistory` keeps what each week was judged by.
- **Weekly streak** = consecutive ISO weeks that met the target. The **current week is in progress**: met → counts;
  unmet → neither counts nor breaks. Weeks only partly inside the data window are not evaluated; `truncated` is true
  when a streak runs up to the window edge.
- **Daily streak** = consecutive active days (same "today pending" rule as Pulse). **Optional, off by default** for XP.
- **XP is live-only:** nothing before `trackingStartKey` (the UTC day of the first sync) can earn XP.
- **Ledger** (`gsProgression.ledger`) is the only source of XP. Balance, level and streaks are **derived**.

**Rules (`RULES_VERSION` = 2; one table in `lib/progression/xp.js`)**

| Rule id | XP | Idempotency key | Notes |
|---|---|---|---|
| `first-active-day` | 5 | `first-active-day` | one-time |
| `active-day` | 2 | `active-day:YYYY-MM-DD` | every distinct active day (max 7/week); contribution volume is irrelevant |
| `weekly-target` | 20 | `weekly-target:<ISO week>` | 7 at target 1, 13 at target 2, 20 at target ≥ 3; once per week; dated the day the target was reached |
| `daily-streak-7` | 20 | `daily-streak-7:<run start>` | only while daily enabled; only days since enabling; one per run (overlap-matched so a GitHub backfill can't pay twice) |
| `first-tracked-repo` | 15 | `first-tracked-repo` | skipped if repos already existed at onboarding |

Level curve: cost to leave level L = `50 + 10·(L−1)`. Measured with `scripts/simulate-xp.mjs` (default target 3):
1 day/week reaches level 2 in 23 weeks, 2 days in 12, 3 days in 2; level 10 takes 31 weeks at 3 days/week and 24 at 7.
Guarded by `test/progression.economy.test.mjs`. Aiming above 3 never earns more and can miss the weekly reward.

**Upgrading from rules v1:** old entries are never rewritten; `active-day` counts only from the day of the upgrade
(`ruleStart`). Any future rule declares `since: <version>` in `RULES` and gets the same treatment.

Not built: tracked-project update, first release, milestones, Project Comeback (need per-repo/release data), the
3-day milestone (overlap with the weekly target unresolved), the Historical and Challenge engines, the Challenges tab.

---

## 4. File map (full relative paths; line counts approximate)

```
package.json                         scripts: test -> node scripts/run-tests.mjs; engines node>=20
manifest.json                        MV3 manifest (version 1.0.0)
background.js                  93    Service worker — thin wiring: device-flow runner + refresh runner (alarm, startup, messages)
popup.html                    454    UI shell; 140 element ids (the fake DOM learns ids from THIS file)
popup.css                    1249    One stylesheet; design tokens in :root
popup.js                      132    Tab switching, gear toggle, badge, event routing
pulseView.js                  557    Tab 1 (calendar, streak, last pushed, Update). Never fetches: asks the worker, renders from storage
pulseProgressView.js          160    Pulse weekly-target / XP block + UTC day note + "Edit goal"; paints store.snapshot() only, failure-isolated
pulseOnboardingView.js         89    First-run card, reused as "Edit goal": picks the weekly goal + daily streak, saves through store.setConfig
projectsView.js               594    Tab 2 (exports sortProjectsForList for tests)
settingsView.js               366    Settings (connection)
progressView.js               158    Tab 3 (Progress): level/XP + reasons, consistency, activity windows. Read-only; paints snapshot() + metrics.js, never calls GitHub, failure-isolated
settingsProgressionView.js    191    Settings → Progression: goal stepper, daily toggle, export/import, typed-confirm reset, "start fresh" for another account
toast.js                       67    One shared toast: showToast(message,{actionLabel,onAction,duration,key})
icons/                               icon16/48/128.png — NOT in the code dump

scripts/run-tests.mjs           76   Runs every test/*.test.mjs as its own process
GITSTREAK-CONTEXT.md                 this file (checked by test/context.drift.test.mjs)
GITSTREAK-BUILDING-PLAN.md           roadmap and decision register

scripts/simulate-xp.mjs         59   Economy simulation over personas (not part of npm test)
scripts/spike-phase6.mjs      ~330   Phase 6 Step 0 API probe: read-only, run once by hand with a real token, prints a redacted report (never shipped; tested offline by spike.phase6.test.mjs)

lib/github.js                  301   Read-only REST + GraphQL wrapper, GitHubAuthError, GitHubRateLimitError, repo-name validation
lib/net.js                      59   Deadlines + GET retry; NetworkError; the only place fetch() is called
lib/pulse.js                   248   Pure: date/range math, calendar parsing, grid, levels, streak, year total, staleness, parseViewerId
lib/projectStore.js            212   Tracked-repo store with a serialized write queue
lib/tokenVault.js              211   Encrypted token vault (WebCrypto + IndexedDB); the ONLY file touching indexedDB
lib/storageAdapter.js           24   Promise wrapper over chrome.storage.local (popup/worker side)
lib/authState.js                69   Small non-secret flags: auth-failed, has-ever-connected, connection id, scopes
lib/deviceFlow.js              139   Device Flow HTTP + pure parsers/interpreters
lib/deviceFlowRunner.js        225   Device Flow state machine, all side effects injected
lib/connection.js               33   saveConnection / disconnect — the only connect/disconnect side-effect path
lib/accountData.js              23   Pulse cache key + schema version, cacheBelongsTo(), clearAccountData()
lib/refreshRunner.js           222   THE refresh path: single-flight run (fetch → cache → progression), TTL, rate-limit backoff, alarm helper, message handler
lib/scopes.js                   51   Scope tiers + describeAccess()

lib/progression/dateKeys.js     80   Pure UTC date-key math + ISO weeks
lib/progression/streaks.js     192   Streak Engine (pure)
lib/progression/xp.js          135   XP Engine (pure): rules, levels, deriveAwards, explainAward
lib/progression/store.js       261   Persistence: ledger, config, export/import, reset; serialized queue
lib/progression/sync.js         19   syncProgressionFromPulse — the single entry point from the app
lib/progression/metrics.js     120   Read-side numbers for the Progress tab (pure): activity windows + trend, weekly-goal completion rate, weekly series

test/helpers/fakeDom.mjs             Strict fake popup: DOM + chrome + window; ids parsed from popup.html
test/helpers/fakeIndexedDB.mjs       Only the IndexedDB surface tokenVault.js uses
test/helpers/memoryAdapter.mjs       makeAdapter({jitterMs,shared}), mulberry32, randomDayMap
test/helpers/fakeWorker.mjs          attachWorker(world): the real refresh runner answering the popup's messages in a fake world

test/authState.connection.test.mjs   test/authState.test.mjs        test/connection.test.mjs
test/context.drift.test.mjs          test/deviceFlow.scope.test.mjs  test/deviceFlow.test.mjs
test/deviceFlow.transport.test.mjs   test/deviceFlowRunner.test.mjs  test/github.edgecases.test.mjs
test/github.test.mjs                 test/integration.test.mjs       test/manifest.test.mjs
test/module2.test.mjs                test/net.test.mjs               test/privacy.guard.test.mjs
test/progression.dateKeys.test.mjs   test/progression.disconnect.test.mjs test/progression.economy.test.mjs
test/progression.pulseWiring.test.mjs test/progression.scale.test.mjs
test/pulseProgress.integration.test.mjs test/design.guard.test.mjs
test/popup.boot.test.mjs     test/spike.phase6.test.mjs
test/progressView.integration.test.mjs test/progression.metrics.test.mjs
test/pulseOnboarding.integration.test.mjs test/settingsProgression.integration.test.mjs
test/refreshRunner.test.mjs          test/background.wiring.test.mjs test/pulseRefresh.integration.test.mjs
test/progression.store.test.mjs      test/progression.streaks.test.mjs
test/progression.xp.test.mjs         test/projectStore.concurrency.test.mjs
test/projectStore.identity.test.mjs  test/projectsView.integration.test.mjs
test/projectsView.picker.test.mjs    test/pulse.test.mjs             test/pulseView.integration.test.mjs
test/scopes.test.mjs                 test/settingsView.integration.test.mjs
test/sortProjectsForList.test.mjs    test/tokenVault.test.mjs
```

> The dump's paths carry the author's local folder prefix (`AI-Token-OPtimizer(experiement-version)\…`, Windows
> backslashes). Ignore the prefix; paths above are repo-relative.

**Layering rule:** `lib/` holds logic with injected dependencies (adapters, clocks, network) so it runs in Node; view
files own the DOM; `popup.js` owns the shell; `background.js` only wires. `lib/progression/*` additionally imports **no**
network, GitHub or vault module.

---

## 5. Progression API reference (exact; do not guess signatures)

All `todayKey`/date values are `"YYYY-MM-DD"` UTC strings. `dayMap` is `{ [dateKey]: { count:number } }`.

### `lib/progression/dateKeys.js`
`keyToDayNumber(key)→int|null` · `dayNumberToKey(n)→key` · `isValidDateKey(key)→bool` · `addDays(key,delta)→key` ·
`diffDays(a,b)→int (b−a)` · `weekdayIndex(key)→0..6 (Mon=0)` · `weekStartKey(key)→Monday key` · `isoWeekId(key)→"2026-W48"` ·
`eachDay(from,to)→key[]` · `maxKey(a,b)`. Invalid keys throw (except the `keyToDayNumber`/`isValidDateKey` probes).

### `lib/progression/streaks.js`
Constants `WEEKLY_TARGET_DEFAULT`(3) `WEEKLY_TARGET_MIN`(1) `WEEKLY_TARGET_MAX`(7). `clampWeeklyTarget(n)` (non-integer → 3).
`activeDayKeys(dayMap,{todayKey,fromKey?})→sorted key[]` · `coverageStartOf(dayMap)→key|null` · `dailyRuns(sortedKeys)→[{startKey,endKey,length}]` ·
`weeklyTargetHits(dayMap,{target,todayKey,fromKey?})→[{weekId,weekStart,reachedOn,activeDays}]` ·
`computeStreaks(dayMap,{todayKey,target})→`
`{ coverage:{startKey,endKey}|null, week:{id,startKey,endKey,activeDays,target,met,days:bool[7]}, weekly:{current,longest,truncated,weeksEvaluated}, daily:{current,longest,todayPending,truncated} }`.
Also re-exports `eachDay`, `weekdayIndex`.

### `lib/progression/metrics.js`
Constants `WINDOWS`(7,30,90,365) `COMPLETION_WEEKS`(12) `SERIES_WEEKS`(12).
`windowStats(dayMap,{todayKey,days})→{days,from,to,total,activeDays,covered,previous|null,trend:{direction,pct}|null,trendReason:"no-history"|"no-baseline"|null}` — a trend exists only when the previous window is fully covered AND non-zero.
`completionRate(dayMap,{todayKey,config,weeks?})→{met,total,weeks[]}` — completed, fully covered weeks only; each judged by `targetForWeek`.
`weeklySeries(dayMap,{todayKey,weeks?})→[{weekStart,activeDays,partial}]` · `progressMetrics(dayMap,{todayKey,config})→{windows,completion,series}`.
`BASELINE_WEEK_KEY` · `normalizeTargetHistory(raw)→[{fromKey,target}]` · `targetForWeek(config,weekStartKey)→1..7`.
`weeklyTargetHits` and `computeStreaks` accept `targetFor(weekStart)` to judge each week by its own target; hits include `target`.

### `lib/progression/xp.js`
`RULES_VERSION`, `RULES` (frozen table), `DEFAULT_CURVE {base:50,step:10}`, `weeklyRewardFor(target)` ·
`levelFromXp(xp,curve?)→{level,xpIntoLevel,xpForNext,pct,totalAtLevelStart}` · `balanceOf(ledger)→number` ·
`deriveAwards({dayMap,todayKey,trackingStartKey,config,trackedRepoCount,preclaimed?,existing?,ruleStart?})→candidate[]`
(candidate = `{key,ruleId,ruleVersion,category,amount,occurredOn,detail}`; sorted by date then key) ·
`explainAward(entry)→string` (reason text is **rendered**, not stored).

### `lib/progression/store.js`
Constants `PROGRESSION_KEY`(`gsProgression`) `CONFIG_KEY`(`gsProgressionConfig`) `SEEN_KEY`(`gsProgressionSeen`) `SCHEMA_VERSION`(1) `MAX_LEDGER`(20000) `EXPORT_FORMAT`.
`DEFAULT_CONFIG` = `{weeklyTarget:3, targetHistory:[], dailyEnabled:false, dailyEnabledSinceKey:null}` (+ optional `onboarded:true` once the first-run card is finished) · `normalizeConfig(raw)` ·
`validateState(state)→errorString|null` · `normalizeUserId(id)→string|""` (non-empty string `[0-9A-Za-z_=-]{1,64}` or positive safe integer).
`createProgressionStore(adapter)` returns:

| Method | Returns / behaviour |
|---|---|
| `sync({userId,dayMap,todayKey,trackedRepoCount?,now?})` | `{status:"ok",newAwards,state}` · `{status:"no-identity"}` · `{status:"account-mismatch"}` · `{status:"corrupt",reason}`. Creates state on first call (`trackingStartKey = todayKey`). Writes **only if something changed**. |
| `setConfig(patch,{todayKey})` | normalized config; a new target starts next Monday (see §3.4); enabling daily records `dailyEnabledSinceKey = todayKey`; only strict `true` enables |
| `getConfig()` / `getState()` | config / validated state or `null` |
| `snapshot({dayMap,todayKey,curve?,recent?,userId?})` | `{initialized,accountMismatch,needsOnboarding,about:{trackingStartKey,rulesVersion,createdAt}\|null,config,pendingTarget:{fromKey,target}\|null,xp:{balance,…levelFromXp},week(+todayIndex),weekly,daily:{enabled,…},coverage,recent:[entry+reason]}`; works before the first sync; with `userId`, another account's XP is hidden (`accountMismatch`) |
| `takeUnseenAwards({userId})` | ledger entries (+`reason`) not yet announced, oldest first; marks them announced in `gsProgressionSeen` (once each) |
| `exportData(now?)` / `importData(payload)` | backup JSON `{format,schemaVersion,exportedAt,state,config}` / validated replace (throws, changes nothing, on a bad backup) |
| `reset()` | sets `gsProgression` to `null` (keeps config) |

Ledger entry: `{key,ruleId,ruleVersion,category,amount,occurredOn,awardedAt,detail}`. `detail` may hold only what was
earned (e.g. `{weekId,target}`), never when it was noticed (invariant 17).

### `lib/progression/sync.js`
`syncProgressionFromPulse(adapter, cache, {now?})` — needs `cache.viewerId`, `cache.dayMap`, `cache.asOfDateKey`; reads
the tracked-repo count from `projectStore`; returns the store's `sync` result.

### Other APIs you will touch
`createProjectStore(adapter)` → `{list,get,create(id,name,repo),remove,removePrivate,updateLastChecked,addCommitHistoryEntry,updateRepoMeta,setPinned}` ·
`saveConnection(adapter,token,{scopes})` · `disconnect(adapter)` · `parseViewerId(graphqlData)` (in `lib/pulse.js`) ·
`ghGraphQL(query,variables,token)` · `getRecentlyPushedRepos(token,count)` · `listUserRepos(token,{page,perPage})` ·
`getLatestCommit` · `getRepoMeta` · `parseRepoInput` · `repoKeyOf` · `fetchWithTimeout` / `fetchGetWithRetry` / `netConfig` (in `lib/net.js`).

---

## 6. Data model (everything on disk)

### `chrome.storage.local`
| Key | Shape / meaning |
|---|---|
| `projects` | `{ [id]: { name, repo, lastCheckedAt, commitHistory:[{sha,commitDate}], pinned, repoMeta:{description,language,stars,isPrivate,pushedAt}\|null } }`. `lastCommitAt` is **derived** from `commitHistory[0]`. New ids = lowercase `owner/repo`; legacy ids are slugs. |
| `ghContributionCache` | `{ connectionId, viewerId, asOfDateKey, dayMap, grid:[week][7]{date,contributed}\|null, lastPushedRepos:[{fullName,isPrivate,pushedAt,htmlUrl}], fetchedAt }`. `viewerId` (GitHub node id) is `null`/absent until the first fetch after patch 3. |
| `ghTokenEncrypted` | `{ ciphertext, iv }` (base64), AES-GCM; never plaintext |
| `ghTokenAuthFailed` | boolean — saved token started returning 401 |
| `ghHasEverConnected` | boolean — set once, **never cleared by Disconnect** |
| `ghConnectionId` | random UUID minted on every save, deleted on disconnect; caches are trusted only if stamped with it |
| `ghGrantedScopes` | array of scopes GitHub granted, or `null` = unknown |
| `gsDeviceFlowSession` | in-progress Device Flow `{deviceCode,interval,expiresAt,userCode,verificationUri,failures,lastPollAt}` |
| `gsDeviceFlowLastResult` | unacknowledged terminal Device Flow error (for a popup that was closed) |
| `gsProgression` | `{schemaVersion:1,rulesVersion,ruleStart?:{ruleId:dateKey},userId,trackingStartKey,createdAt,preclaimed:[],ledger:[entry],highWater:{weekly:{"<target>":n},daily:n},firstRun?:true}` — account-bound; written **only** by `lib/progression/store.js`; **survives Disconnect** |
| `gsProgressionConfig` | `{weeklyTarget,targetHistory,dailyEnabled,dailyEnabledSinceKey,onboarded?}` — preferences; separate key on purpose; `sync` never writes it |
| `gsRefreshState` | `{connectionId,backoffUntil,lastSuccessAt,lastError:{at,kind}\|null}` — rate-limit backoff and last outcome of the refresher, per connection; written only by `lib/refreshRunner.js` |
| `gsProgressionSeen` | `{id:"<userId>|<createdAt>",count}` — how many ledger entries the popup has announced; written only by `store.js` (`takeUnseenAwards`, and `importData`, which marks a restored backup as already seen) |

`userId` = `viewer.id` (GitHub node id, string). Reserved for later phases (do not use yet): 
`gsActivityDetail`, `gsHistory`, `gsChallenges`, `gsSchema`.

### IndexedDB
DB `gitstreak_vault` → store `keys` → record `token-key`: a **non-extractable** AES-GCM-256 `CryptoKey`. **Nothing else
uses IndexedDB** (the progression data is at most ~420 ledger entries/year and lives in `chrome.storage.local`).

---

## 7. Architecture & flows

### 7.1 Events and messages
**Popup-internal `window` CustomEvents**

| Event | Dispatched by | Handled by |
|---|---|---|
| `gitstreak:open-settings` | Pulse CTA, toasts | popup.js (opens Settings, focuses token input) |
| `gitstreak:token-saved` | settingsView | popup.js (jump to Pulse); pulseView reloads |
| `gitstreak:auth-changed` | settingsView, pulseView, projectsView | popup.js (refresh badge) |
| `gitstreak:disconnected` | settingsView | pulseView, projectsView (re-render) |

> ⚠ **Never make a handler for `gitstreak:auth-changed` call code that dispatches `gitstreak:auth-changed`** (Pulse does,
> after a refresh and when the worker flags the token) — it loops. That's why Pulse listens to `token-saved`/`disconnected` instead.

**`chrome.runtime` messages (popup → worker):** `gitstreak:start-device-flow` `{includePrivate}` ·
`gitstreak:cancel-device-flow` · `gitstreak:poll-device-flow-now` · `gitstreak:query-device-flow-status` ·
`gitstreak:ack-device-flow-status` · **`gitstreak:refresh`** `{manual}` (answers `{status}`: `ok` · `fresh` · `no-token` · `auth-failed` · `rate-limited{until}` · `superseded` · `error{message}`) · **`gitstreak:sync-progression`** (pay XP from the current cache, no network; sent when a repo is tracked). **Worker → popup broadcast:** `gitstreak:device-flow-status` with `status` ∈
`code_ready` · `pending` · `slow_down` · `success` · `cancelled` · `error`. The worker ignores any message whose
`sender.id` isn't this extension. The alarms are `gitstreak-device-poll` and **`gitstreak-refresh`** (every 180 min, first after 15; re-armed on worker start, install and browser startup).

### 7.2 Device Flow (the delicate part)
Chrome kills an MV3 worker after ~30 s idle, so a long `setTimeout` poll loop dies silently. Therefore: state lives in
**storage**; `chrome.alarms` wakes the worker for **one** poll each time; the open popup also sends
`poll-device-flow-now` every `interval + 1 s`. `lib/deviceFlowRunner.js` guarantees: transient `network` errors don't end
the flow (4 consecutive do); any other error is terminal; a poll in flight when you cancel/restart can't save a token or
resurrect the session/alarm (epoch + `deviceCode` check); never polls faster than GitHub's interval and never two at
once; lost alarms are re-armed on open/startup; expired codes are retired. On success the worker calls
`saveConnection(...)` itself — the popup need not be open. No `client_secret` exists anywhere. Residual window: a Cancel
landing while the token is already being saved can't un-save it (user can Disconnect).

### 7.3 Connect / disconnect (`lib/connection.js`)
- `saveConnection(adapter, token, {scopes})`: save encrypted token → mint new `ghConnectionId` → record scopes → clear
  `ghTokenAuthFailed` → set `ghHasEverConnected`.
- `disconnect(adapter)`: delete token **and** vault key → clear auth-failed → wipe the Pulse cache, connection id and
  scopes → remove tracked **private** repos. **It does not touch `gsProgression` or `gsProgressionConfig`** (decision
  D-02, tested in `progression.disconnect.test.mjs`). It does not revoke on GitHub.
- A different GitHub account connecting later is **refused by `sync`** (`account-mismatch`) until `reset()`.

### 7.4 Network layer
`lib/net.js`: every request has a deadline (15 s; GraphQL 20 s). **GETs** retry once on network error/timeout/5xx with
backoff; **POSTs and any 4xx are never retried**. Failures surface as `NetworkError`. `lib/github.js`: typed
`GitHubAuthError` on 401 (REST and GraphQL, including a 200 whose `errors[]` says "Bad credentials"); typed
`GitHubRateLimitError {status, retryAtMs}` for a primary limit (403 + remaining 0), a secondary one (403 + Retry-After, 429) and GraphQL `RATE_LIMITED`; distinct messages for 404; owner/repo validated and URL-encoded; REST pins
`X-GitHub-Api-Version`; `ghGraphQL` fails fast without a token. **Only `lib/net.js` calls `fetch()`.**

### 7.5 Refresh and the progression sync (current flow, Plan Phase 2)
```
WORKER (single writer)   lib/refreshRunner.js  run({reason})          reasons: alarm · startup · connected · popup-open · manual
  single flight: concurrent triggers share ONE run. A FORCED trigger (manual, connected) that joined a non-forced run which
    skipped the network (fresh / no-token / skipped auth-failed / superseded) gets its own run right after — never the skip
  no token → no-token | backoff active → rate-limited (even for manual; nothing is sent)
  not manual: auth already failed → skip | cache fresh (today UTC AND younger than TTL) → fresh
     TTL: popup-open 15 min, alarm/startup 90 min; manual and connected always go
  ghGraphQL(CONTRIBUTION_QUERY incl. viewer{id}) + getRecentlyPushedRepos        [exactly 1 + 1 requests, invariant 21]
  connection id changed? → superseded, nothing written
  an answer with NO calendar days is malformed (GitHub lists every day, zeros included) → status error, cache untouched, no sync
  write ghContributionCache {schemaVersion,connectionId,viewerId,asOfDateKey,dayMap,grid,lastPushedRepos,fetchedAt}
  connection id changed again? → remove the cache, superseded
  clear ghTokenAuthFailed; write gsRefreshState
  syncProgressionFromPulse(...)   // after the cache is on disk; a failure is logged, never changes the result
  401 → flag ghTokenAuthFailed (only if still the same connection) | rate limit → gsRefreshState.backoffUntil = clamp(reset, 1 min..1 h)

POPUP   pulseView.load()
  render the cache that belongs to the current connection id (invariant 5)
  fresh (same rule, popup-open TTL) and not an Update click → done, no message
  else send gitstreak:refresh {manual} → show the {status}; the data itself arrives through storage
  chrome.storage.onChanged: repaint on a new cache, re-render + announce awards on gsProgression, auth-changed when ghTokenAuthFailed flips
```
Today = `cache.asOfDateKey` (UTC). XP is now evaluated by the **worker** (alarm every 3 h, browser startup, right after Device Flow
connects, whenever the popup asks) so a day's XP is paid without the popup being open; the popup shows it (and a one-time
toast) the next time it opens. Tracking a repo sends `gitstreak:sync-progression`, so `first-tracked-repo` pays at once.
A cache with no `schemaVersion` is a legacy v1 cache and is still read; one from a NEWER build is ignored.

### 7.6 Concurrency model
- **In-process:** one promise queue per storage adapter (`WeakMap`) for both `projectStore` and the progression store.
  A rejected mutation doesn't poison the queue. Reads don't queue.
- **Cross-process:** since Phase 2 the worker is the only fetcher, so refresh writes don't race; the popup still writes
  config and projects. `chrome.storage` has no compare-and-swap. Progression is **convergent**: awards are
  derived deterministically under unique keys, so overlapping syncs append identical entries and a lost write is
  re-derived next run. Preferences live in a **separate key** so a config change can't lose a sync write (and vice
  versa). Tested with two separate queues over shared storage and jitter.
- **Never write the `projects` key from anywhere except `projectStore.js`; never write `gsProgression*` except from
  `lib/progression/store.js`.**

---

## 8. Auth, scopes & access

| Tier | Scope requested | Gives you | Trade-off |
|---|---|---|---|
| **Public (default)** | `read:user` | Contribution calendar + streak (incl. private-repo contribution *counts* if the profile setting is on), public repos | No private repos |
| **Private (opt-in)** | `repo read:user` | + listing/tracking private repos | `repo` is **read/write on all private repos**; OAuth Apps have no read-only option. The app only reads, but the token could write. |
| **PAT fallback** | whatever the user's token has | same logic | Fine-grained PATs don't expose scopes (shown as unknown) |

Only the two vetted scope strings can be requested; the worker honors only a strict boolean `true`. Existing tokens keep
their scope until the user reconnects. **Future (not built):** a GitHub App with read-only Contents + Metadata for real
read-only private access.

---

## 9. Security & privacy model

**Protected, and how**
- Token encrypted with a **non-extractable** AES-GCM key in IndexedDB; only ciphertext + IV in `chrome.storage.local`;
  fresh random IV per encryption; decrypt failures **fail closed**; Disconnect deletes ciphertext and key.
- The token is only sent to `api.github.com` and the two `github.com/login/...` Device Flow endpoints; never logged;
  no content scripts exist.
- All dynamic `innerHTML` goes through `escapeHtml`; default MV3 CSP blocks inline script; Device Flow
  `verification_uri` must be on `https://github.com`; the worker accepts messages only from this extension.

**"No user data leaves the browser" — enforced, not promised.** `test/privacy.guard.test.mjs` statically scans shipped
source and fails on: any `fetch()` outside `lib/net.js`; XHR/WebSocket/EventSource/`sendBeacon`/`importScripts`; any
absolute URL other than `api.github.com`, `github.com`, or the SVG namespace; remote fonts/scripts/styles in
`popup.html`/`popup.css`; `chrome.storage.sync`; IndexedDB outside `lib/tokenVault.js`; any import of net/github/vault
from `lib/progression/*`; any change to permissions or host permissions. (Mutation-checked with planted leaks.)
The progression ledger holds rule ids, amounts and dates only — **no repo names, no URLs**.

**Honest limits (don't over-claim)**
- Non-extractable blocks script-level key export; it does **not** stop someone who copies the browser profile, or
  malware running as the user. Progression data is plaintext in `chrome.storage.local`.
- The "private" scope tier is read/write at the token level (§8).
- "Last Pushed" uses `/user/repos`, which can include repos you collaborate on.
- XP is local and user-editable: it is motivation, not a credential. **Do not add tamper-proofing.**

---

## 10. Design system

- **Monochrome on true black** (`#000`), flat matte "glass" cards (10 px blur, 8 % white borders).
- **One accent: ember `#FF6A3D`**, scoped to exactly three things: the streak **flame icon**, the streak **number**,
  and **today's calendar ring**. Nothing else uses color — states are carried by weight, opacity, borders, or the
  pulsing-dot animation. (XP bars, badges, levels, challenge bars must be monochrome too.)
- Tokens in `:root` (`--glass-*`, `--text-*`, `--accent-*`, `--ember`, `--radius-*`). **One easing curve** (`--ease`) plus a
  spring for press feedback; purpose-scoped durations (`--dur-press/hover/motion`). `prefers-reduced-motion` respected.
- Layout: one pill nav containing tabs + gear; the Update CTA and its freshness caption are one unit; "needs attention"
  always uses the same `pulse-attn` animation. Font stack `Inter → system`; mono for repo names, SHAs, times, numbers.

---

## 11. Tests

Run everything: **`npm test`** → `scripts/run-tests.mjs` runs each `test/*.test.mjs` as its own Node process (tests install
globals); non-zero exit = fail. Works the same on Windows, macOS, Linux, CI.

| File | Covers | Count |
|---|---|---|
| `pulse.test.mjs` | date keys, range, calendar parsing/grid, levels, staleness, streak rules | 33 |
| `module2.test.mjs` | `projectStore` basics, caps, history FIFO, migration safety, missing-SHA regression | 30 |
| `projectStore.concurrency.test.mjs` | overlapping mutations, cap atomicity, queue doesn't poison | 9 |
| `projectStore.identity.test.mjs` | one repo = one project across input styles | 7 |
| `integration.test.mjs` | check-for-updates scenarios (**mirrors** the real function), `lastCheckedAt` on failure | — |
| `projectsView.integration.test.mjs` | the **real** `projectsView.js` vs fake DOM + storage + mocked fetch | — |
| `projectsView.picker.test.mjs` | the "Add from GitHub" picker flow | 16 |
| `sortProjectsForList.test.mjs` | list ordering | 8 |
| `pulseView.integration.test.mjs` | the **real** `pulseView.js` | 29 |
| `settingsView.integration.test.mjs` | the **real** `settingsView.js` | 23 |
| `github.test.mjs` / `github.edgecases.test.mjs` | REST/GraphQL wrapper, 401 typing, retry, validation / 409, status codes | 42 / 5 |
| `net.test.mjs` | deadline + retry policy | 10 |
| `deviceFlow.test.mjs` | pure parsers/interpreters (uses `node:test`) | 12 |
| `deviceFlow.transport.test.mjs` / `deviceFlow.scope.test.mjs` | request shape, errors, link origin / scope allow-list | 8 / 8 |
| `deviceFlowRunner.test.mjs` | the state machine incl. **cancel/restart races** | 23 |
| `scopes.test.mjs` | scope tiers, strict-boolean opt-in | 6 |
| `tokenVault.test.mjs` | real WebCrypto + fake IndexedDB | 24 |
| `authState.test.mjs` / `authState.connection.test.mjs` / `connection.test.mjs` | flags, connection id, connect/disconnect effects | 6 / 5 / 6 |
| `manifest.test.mjs` | permission/blast-radius guard (needs real `icons/*.png`) | 6 |
| `privacy.guard.test.mjs` | the "nothing leaves the browser" static guard (§9) | 9 |
| `context.drift.test.mjs` | this document vs the code (files, keys, events, tests, version, rules, progression API) | 6 |
| `progression.economy.test.mjs` | agreed XP-economy bands per developer pattern | 4 |
| `progression.dateKeys.test.mjs` | ISO weeks vs an independent implementation for every day 1990–2060 | 7 |
| `progression.streaks.test.mjs` | weekly/daily rules; 1,500 random histories vs a brute-force reference; agrees with `calculateCurrentStreak` | 15 |
| `progression.xp.test.mjs` | rules, no retroactive XP, backfill overlap, levels | 19 |
| `progression.store.test.mjs` | idempotency, **replay ≡ one-shot**, corrupt/mismatch refusal, config, target changes, v1→v2 upgrade, export/import (a restore is never re-announced), races | 42 |
| `progression.pulseWiring.test.mjs` | the real `pulseView.js` pays XP; failures can't affect Pulse | 4 |
| `refreshRunner.test.mjs` | single flight (incl. forced joiners), TTL, 401, rate-limit backoff, races, API budget, malformed calendar, cross-process convergence | 31 |
| `background.wiring.test.mjs` | the real `background.js`: listeners, alarm lifecycle, messages, startup | 11 |
| `pulseRefresh.integration.test.mjs` | popup side: no message when fresh, manual Update, repaint on storage change, rate-limit/unreachable states | 10 |
| `settingsProgression.integration.test.mjs` | Settings card: stepper clamps/next Monday, daily toggle, export, import validation + confirm, round trip, typed reset, other-account recovery, storage failure | 14 |
| `pulseOnboarding.integration.test.mjs` | first-run card once, goal/daily saved, Edit goal (next Monday), Cancel, survives repaint, failed save, other account, UTC day note | 14 |
| `progression.metrics.test.mjs` | windows/completion vs brute-force reference, no-history/no-baseline trends, hostile input, perf | 12 |
| `progressView.integration.test.mjs` | Progress tab: empty/mismatch states, honest trends, escaping, read-only, ids in popup.html | 13 |
| `pulseProgress.integration.test.mjs` | weekly/XP block through the real `pulseView.js`: toast once, an overtaken announce is not lost, mismatch, stale week, damaged state | 8 |
| `design.guard.test.mjs` | ember only on flame/streak number/today ring; progression CSS greys only | 2 |
| `progression.disconnect.test.mjs` | Disconnect keeps XP; different account refused; reset | 5 |
| `progression.scale.test.mjs` | 10-year engines, 5-year daily-sync simulation, ledger ceiling | 5 |
| `spike.phase6.test.mjs` | the Phase 6 probe against a mocked GitHub: UTC / author-local / inconclusive verdicts, read-only, request cap, redaction of token, login and repo names | 12 |
| `popup.boot.test.mjs` | the real `popup.js`: boot, tab switching, Settings gear/Back, token-saved → Pulse, one broken view can't stop the others | 5 |

**Infrastructure notes**
- `test/helpers/fakeDom.mjs` is **strict**: `getElementById` **throws on an id that isn't in `popup.html`**. The id list is
  **parsed from the real `popup.html`** — there is **no hand-kept registry**. So: any new `getElementById` target must be
  added to `popup.html`; the harness learns it automatically. (The previous context doc said otherwise — it was stale.)
- Storage mocks **clone on get/set** and add jittered latency — a shared-reference mock hides lost-update bugs.
  `test/helpers/memoryAdapter.mjs` provides this (`makeAdapter({jitterMs, shared})`, seeded `mulberry32`).
- Tests that boot views with the real vault need a `globalThis.crypto` fallback (`(await import("node:crypto")).webcrypto`).
- Mutation-checked: runner race guards (5 tests fail when disabled), store queue (8 of 9), progression (8 deliberate bugs
  all caught), privacy guard (4 planted leaks all caught).
- Timing assertions are deliberately loose; the printed numbers in `progression.scale.test.mjs` are the real signal.

---

## 12. Invariants — rules that must not be broken

1. **Read-only toward GitHub.** No write endpoints, ever.
2. **`lastCheckedAt` is stamped *before* the network call**, regardless of outcome.
3. **A commit SHA only "matches" if both sides are non-null and equal.** Missing SHAs always record as a change.
4. **`repoMeta` is display-only** — never influences pin/sort/history logic or blocks a check.
5. **Cached data renders before any network call**; a failed refresh must never blank the UI.
6. **Today with 0 contributions is "pending", never a broken streak.**
7. **Only `tokenVault.js` touches IndexedDB or the plaintext token's storage format**; the vault key is never exported.
8. **All `projects` mutations go through the store's queue.**
9. **All connect/disconnect side effects go through `lib/connection.js`.**
10. **Only the two vetted scope strings may be requested.**
11. **Every `fetch` goes through `lib/net.js`** (deadline). Never auto-retry a POST or a 4xx.
12. **Don't dispatch `auth-changed` from an `auth-changed` handler.**
13. **No color outside the ember accent.**
14. Dynamic HTML must be escaped; no inline handlers.
15. **Progression writes only through `lib/progression/store.js`.** Never write `gsProgression*` elsewhere.
16. **No stored balance, level or streak counter.** Derive from the ledger + day map.
17. **A ledger entry's `detail` may depend only on what was earned, never on when it was noticed.**
18. **`lib/progression/*` imports no network, vault or GitHub module** (enforced by the privacy guard).
19. **Pulse must never depend on progression.** The cache is written first; the sync is failure-isolated and cannot change a refresh's result.

**Invariant 22** (adopted from Plan §6.3 in Phase 1): **rule changes bump `RULES_VERSION`;** old ledger entries are never
rewritten, new rules declare `since` and never pay the past, and every week is judged by the target in force then.

**Invariant 21** (adopted in Phase 2): **a refresh makes exactly one GraphQL and one REST request** (asserted in `refreshRunner.test.mjs`);
after a rate limit nothing is sent until the time GitHub named. **The popup never calls GitHub** — only the worker's refresh runner does.

Proposed for later phases (adopt when the phase starts; see Plan §6.3): the UI never calculates XP/streaks/badges/
challenge completion · challenge definitions immutable after enrollment · new `getElementById` targets exist in
`popup.html` · progression UI is monochrome.

---

## 13. Status and verification state

**Done**
- Core extension (Pulse, Projects incl. picker, Settings, vault, Device Flow, shared toast, first-run/degraded states).
- **Patch 1** hardening · **Patch 2** scope tiers + repo-keyed identity · **Patch 3** progression foundation (§3.4, §16).

**Verified (ran): `npm test` → see handoff for this snapshot's count** — including the real `pulseView.js`, `settingsView.js` and
`projectsView.js` integration tests, the 8 progression test files, and the privacy/manifest/context guards.
(Run in a sandbox with placeholder `icons/*.png`.)

**Not verified**
- **Rules v2 in a real browser** (the v1 foundation was verified). Do a load-unpacked pass: connect → open Pulse once → in the popup's DevTools console run
  `chrome.storage.local.get(["gsProgression","gsProgressionConfig","ghContributionCache"], console.log)`. Expect
  `gsProgression.rulesVersion` = 2 and — if you contributed today — an
  `active-day:<today UTC>` ledger entry. Expect `ghContributionCache.viewerId` to be set.
- A CI run of this patch (`.github/workflows/test.yml` exists, Node 20 + 22).
- Every GitHub API behaviour tagged **[to verify]** in the Plan (Phase 6 spike).

---

## 14. Known gaps & open work

**Open product decisions:** D-19 (ghosted-repo selection, Plan Phase 5b). D-08 is settled as "UTC, labelled" but still to be confirmed in the Phase 6 spike. D-03 and D-05 are decided. **Next phase:** Plan Phase 6, Step 0 — the API spike (no build before its answers are recorded). Phases 1–5 are complete.

**Open engineering work** (all scheduled in the Plan): per-repo/PR/release enrichment (spike first) · Historical baseline · Progress metrics · Challenges · migrations/recovery.
Also: GitHub App migration for read-only private access; one-off dedupe of duplicate projects already in storage.

**Known limitations of what exists**
- Background refresh runs only while Chrome is running; a laptop asleep at the alarm time refreshes at the next wake or popup open (awards are derived, so late is fine).
- Days are GitHub/UTC date keys. For UTC+5:30 users, 00:00–05:30 IST activity lands on the previous key; ISO week
  boundaries inherit this. (Plan decision D-08; verify the bucket rule in the Phase 6 spike.)
- Weekly streak only looks back across the 12-month window; `highWater` keeps personal bests beyond it. A user away
  > 12 months loses awards for weeks that scrolled out.
- Check for Updates records the latest commit by anyone (not user-attributed) — never derive XP from it.
- Pulse cache written before patch 3 has no `viewerId`; progression waits (`no-identity`) until the next fetch.

**Test gaps:** `toast.js` has no direct automated test (`popup.js` is covered by `popup.boot.test.mjs`) · `integration.test.mjs` mirrors `checkForUpdates` instead of running the real one
(drift risk).

**Minor / cosmetic:** a failed first check after a picker add is only `console.warn`ed · `escapeHtml` (DOM-based,
duplicated in two views) doesn't escape quotes (not exploitable under MV3's CSP, but a shared pure helper would remove
the class of bug).

---

## 15. Corrections vs the previous context doc (so nothing stale survives)

| Previous doc said | Reality (verified in code) |
|---|---|
| Calendar is **binary** (contributed or not) | **4 intensity levels** (`contributionScale`, `getContributionLevel`); only the grid's `contributed` flag is boolean |
| `pulseView.todayDateKey()` uses local time; month labels use local `getMonth()` | **Fixed**: `todayDateKey()` = `toDateKeyUTC(new Date())`; labels use `getUTCMonth()` |
| `pulseView`, `settingsView`, picker flow have **no** automated tests | They **do**: `pulseView.integration` (29), `settingsView.integration` (23), `projectsView.picker` (16) |
| Register new DOM ids in the fake DOM | **Wrong**: ids are parsed from `popup.html`; add the id there |
| Disconnect "leaves no account data behind" | True of the **token and GitHub-derived cache**; **progression is deliberately kept** (D-02). Settings copy never made the claim |
| Cache stale if "not from today or lacks `lastPushedRepos`" | Correct, but implemented in `pulseView.load` (`isContributionCacheStale` only checks the date) |
| 12 test files / no progression | **33** test files; progression foundation present |
| `next.md` is a context addendum | Superseded; **deleted** in patch 4 |
| `.github/workflows/test.yml` and `icons/*.png` listed as present | Both are **absent from the dump** — verify in the repo |

---

## 16. Patch history

| Patch | Added / changed |
|---|---|
| **1** | `lib/net.js`, `deviceFlowRunner.js`, `connection.js`, `accountData.js`; rewrote `background.js`, `github.js`, `deviceFlow.js`, `projectStore.js` (queue), `authState.js` (+connection id); manifest host permission; `scripts/run-tests.mjs`, CI; Reconnect UX; Pulse reload on `token-saved`/`disconnected`; tests (`net`, `projectStore.concurrency`, `deviceFlowRunner`, `deviceFlow.transport`, `authState.connection`, `connection`, `manifest`) + rewritten `github.test.mjs` |
| **2** | `lib/scopes.js`; scope tiers in Device Flow/runner/background; granted-scope recording; "Include my private repos" checkbox + access note; repo-keyed ids + duplicate guard; empty-repo 409 message; security copy; tests (`scopes`, `deviceFlow.scope`, `projectStore.identity`, `github.edgecases`) |
| **3** | **Progression foundation:** `lib/progression/{dateKeys,streaks,xp,store,sync}.js`; `viewer { id }` + `parseViewerId` in `lib/pulse.js`; `viewerId` + fire-and-forget sync in `pulseView.js`; `scripts/simulate-xp.mjs`; tests (`progression.*` ×7, `privacy.guard`, `context.drift`); helper `test/helpers/memoryAdapter.mjs`; invariants 15–19 |
| **4** | **Rules v2 (Phase 1):** `active-day`, target-scaled weekly reward, curve `50+10(L−1)`, target history (changes start next Monday), `ruleStart` upgrade path, `MAX_LEDGER` 20,000; tests (`progression.economy`, `context.drift`, extended store/xp); `next.md` removed |
| **5** | **Background refresh (Plan Phase 2):** `lib/refreshRunner.js`, alarm `gitstreak-refresh`, `gitstreak:refresh` / `gitstreak:sync-progression`, `GitHubRateLimitError`, Pulse cache `schemaVersion: 2`; the popup stopped fetching |
| **6** | **Progress tab (Plan Phase 5):** `progressView.js`, `lib/progression/metrics.js`, `.pg-*` CSS; Phases 3–4 UI (`pulseOnboardingView.js`, `pulseProgressView.js`, `settingsProgressionView.js`) |
| **7** | **Wiring audit:** a forced refresh is never answered by a skipped background run; an empty calendar answer can't replace a good cache; restoring a backup no longer replays the ledger as a new-XP toast; an announce request survives being overtaken by a plain repaint; every popup view starts in isolation (`popup.js` `safeInit`); tests (`popup.boot`, extended `refreshRunner`, `progression.store`, `pulseProgress`) |
| **8** | **Phase 6 Step 0:** `scripts/spike-phase6.mjs` (read-only API probe, redacted report) + `test/spike.phase6.test.mjs`; no extension code changed |

---

## 17. Working on this project — rules and traps

- **The code is the source of truth.** Diff shared files against this doc and call out differences before building.
- **Change code and tests together**; run `npm test` before calling anything done; say what was **run** vs **reasoned**.
- **New `getElementById` targets go in `popup.html`** (the fake DOM learns them from it).
- **Small, reviewable find/replace edits** for security-critical files (`tokenVault.js`, `connection.js`).
- Anything touching auth, scopes, storage keys or disconnect behaviour needs a test in `connection.test.mjs`,
  `authState*.test.mjs`, `deviceFlowRunner.test.mjs` or `progression.disconnect.test.mjs`.
- **Adding a storage key, event/message, source file, test file or progression export?** Add it here too — the drift test
  (`context.drift.test.mjs`) will fail until you do.
- **Traps that already bit this project:** tests that silently stopped matching the code · a fake DOM that throws on unknown
  ids · a handler loop on `auth-changed` · a shared-reference storage mock hiding lost updates · `detail` fields that
  depended on observation time (broke replay ≡ one-shot) · a user id of `false` becoming the string `"false"`.
- **Never** introduce `chrome.storage.sync`, a new host permission, a second IndexedDB user, a new `fetch` site, a remote
  asset, or a stored XP balance. The guards will fail; don't "fix" the guard — fix the change.
