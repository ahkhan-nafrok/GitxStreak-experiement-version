# GITSTREAK — Building Plan (End-to-End Blueprint)

> **Version of this plan:** 1.4 (2026-12-09, Phases 0–5 done + wiring audit + Phase 6 Step 0 probe written) · **Written:** 2026-11-24 · **Owner:** Ra9 (NAFROK)
> **Baseline:** extension `1.0.0` + Phases 0–5 and the 2026-12-07 wiring audit (context §16, patch 7), `npm test` = 44/44 files passing on Node 20 and 22.
> **How to read this doc:** §1–§4 say what we are building and where we stand. §5–§6 are the architecture and the
> rules. §7 is the phased roadmap (the plan itself). §8–§11 are tests, risks, decisions and definition of done.
> **Companion files:** share this plan together with `GITSTREAK-CONTEXT.md` (current state, APIs, data, invariants, session
> protocol) and the code dump. **Where the two docs disagree about what exists today, the context doc and the code win; this
> plan wins on what to do next.** §2 below is a summary — the context doc is its authoritative, drift-tested version.
> **Truth rule:** this is a plan, not the source of truth. If the code disagrees with it, **the code wins** — say so
> and update the doc. Every claim is tagged **[verified]** (we ran it), **[reasoned]** (derived, not run) or
> **[to verify]** (an external fact we must check before depending on it).

---

## Table of contents

1. [Vision and product principles](#1-vision-and-product-principles)
2. [Current state (what exists today)](#2-current-state-what-exists-today)
3. [What the Progression Foundation did](#3-what-the-progression-foundation-did)
4. [The target product](#4-the-target-product)
5. [Target architecture](#5-target-architecture)
6. [Rules that must not be broken (invariants)](#6-rules-that-must-not-be-broken-invariants)
7. [Phased roadmap](#7-phased-roadmap)
8. [Testing strategy and the pending-tests ledger](#8-testing-strategy-and-the-pending-tests-ledger)
9. [Risk register](#9-risk-register)
10. [Decision register](#10-decision-register)
11. [Definition of done, budgets and release](#11-definition-of-done-budgets-and-release)
12. [Out of scope (deliberately not building)](#12-out-of-scope-deliberately-not-building)
13. [Glossary](#13-glossary)

---

## 1. Vision and product principles

**GITSTREAK** is a Manifest V3 Chrome extension: a personal, read-only GitHub dashboard in the toolbar popup (380 px).
Today it shows your contribution calendar, streak and tracked repos. We are extending it into a **Developer
Progression System**: it recognizes your past, makes current activity visible, rewards sustained habits and lets you
opt into goals — **without becoming a commit-counting game.**

**What it measures, said honestly:** *GitHub-observed development activity.* Not productivity, not skill. Local work,
offline work, design, reading and unpushed changes are invisible to it, and the UI must never imply otherwise.

### Non-negotiable constraints

| # | Constraint | Meaning |
|---|---|---|
| C1 | **No user data leaves the browser** | The only network peers are `api.github.com` and the two `github.com/login/...` Device Flow endpoints. No backend, no analytics, no remote fonts/scripts, no `storage.sync`. Enforced by `test/privacy.guard.test.mjs`. |
| C2 | **Read-only toward GitHub** | No write endpoints, ever. |
| C3 | **Zero runtime dependencies, no build step** | Plain HTML/CSS/vanilla-JS ES modules. |
| C4 | **Local-first** | All progression state lives in `chrome.storage.local`. Backup = user-initiated export. |
| C5 | **Don't crash the API** | Bounded requests per sync, deadlines, no retries on POST/4xx, rate-limit aware, paced backfills. |
| C6 | **Explainable** | Every XP award, badge and metric can show *why* it exists. |
| C7 | **No false precision** | Partial data is labelled partial; "Not enough history yet" beats a fabricated zero. |

### Product principles (from the design doc, condensed)

1. Recognition without false claims — account age is not skill.
2. Meaningful activity over raw volume — a *day* qualifies; commits are not individually rewarded.
3. Consistency without punishment — **weekly** target by default; daily streak is optional and **off by default**.
4. Historical identity is separate from earned XP — **no retroactive XP, ever**.
5. One source of truth — engines own their rules; the UI renders and never calculates.
6. Deterministic and rebuildable — derived state is recomputed, not hand-maintained.
7. No global rankings or percentiles until a defensible dataset exists.
8. GITSTREAK levels are **not** professional ranks; labels stay neutral.

---

## 2. Current state (what exists today)

### 2.1 The shipped extension (v1.0.0) **[verified from the code dump]**

| Area | State |
|---|---|
| **Pulse (tab 1)** | Rolling 12-month contribution calendar with **4 intensity levels** (not binary — the old context doc was wrong), daily current streak ("today with zero = pending, not broken"), this-year total, 3 most recently pushed repos, Update button with freshness caption, cache rendered before any network call, 401 handling with toast + gear badge. |
| **Projects (tab 2)** | Up to 10 tracked repos, 4 pinned, last 6 commits of history each; add by URL/shorthand (no token needed for public) or from a picker of your owned repos; Check for Updates; repo identity = lowercase `owner/repo`; duplicate guard; sort pinned-first / never-checked-first. |
| **Settings** | Device Flow connect (primary), PAT fallback, scope tiers (`read:user` default; opt-in `repo`), Reconnect UX, masked token, Disconnect, honest "How this is protected" card. |
| **Security** | Token encrypted with a non-extractable AES-GCM key in IndexedDB (`tokenVault.js` is the only file touching IndexedDB), fail-closed decrypt, host permissions narrowed to `api.github.com/*` + `github.com/login/*`, path-injection hardening, link-origin check. |
| **Reliability** | `lib/net.js` deadlines + GET-only retry; store write queue; Device Flow state machine (storage + alarms, race-safe) in `deviceFlowRunner.js`; connection id stamps caches per account. |
| **Design system** | Monochrome on true black; **one accent, ember `#FF6A3D`, on exactly three things** (streak flame icon, streak number, today's ring); one easing curve; reduced-motion respected. |

### 2.2 Differences found between the old context doc and the code **[verified]**

- Calendar has 4 intensity levels (`contributionScale`, `getContributionLevel`), not binary.
- `pulseView.todayDateKey()` is already UTC — the "local time" gap is fixed.
- `pulseView`, `settingsView` and the picker **do** have integration tests.
- `next.md` (marked superseded) is still in the repo — delete it.
- The dump omits `.github/` and PNG icons; for local test runs we used placeholder icons. (`manifest.test.mjs` needs real icons present.)

### 2.3 Test baseline **[verified]**

44 test files pass (Node 20 and 22; the count grows each phase, see the context doc §11). Still unverified: any real-browser run, the hand-applied
view edits in a live popup, and the live GraphQL `viewer { id }` field.

---

## 3. What the Progression Foundation did

**Goal:** build the smallest correct core that everything else can sit on, and prove it holds at scale and under races.

### 3.1 The central design move

The original design doc proposed a canonical per-event pipeline (commits, PRs, reviews, releases… each with stable
event ids). That is the part most likely to crash API budgets and create mess, because the data GitHub actually
gives us is **per-day counts**, not per-commit SHAs.

**Decision: a day-level model.** Pulse already fetches `{ "YYYY-MM-DD": { count } }` in one GraphQL call. The
foundation derives *everything* from that map with pure functions. **Zero new API calls, zero new permissions.**

```
Pulse GraphQL (existing, 1 call) ──► dayMap ──► computeStreaks()  (pure, recomputed on demand)
                                          └───► deriveAwards()    (pure, stable idempotency keys)
                                                    └─► store.sync() appends unseen keys to the ledger
```

### 3.2 What was delivered **[verified — all tested]**

| Piece | File | What it does |
|---|---|---|
| Date math | `lib/progression/dateKeys.js` | UTC date-key arithmetic, ISO weeks (Mon–Sun). Matches an independent implementation for **every day 1990–2060**. |
| Streak Engine | `lib/progression/streaks.js` | Weekly active days / weekly target (1–7, default 3) / weekly streak / daily streak. Current week = *in progress* (never a premature failure). Partial first week excluded. `truncated` flag when a streak touches the data-window edge. Nothing persisted. |
| XP Engine | `lib/progression/xp.js` | Rule table (versioned), `deriveAwards()`, level curve `100 + 25(L−1)`, `explainAward()`. Live-only (no retroactive XP). |
| Store | `lib/progression/store.js` | Two keys: `gsProgression` (account-bound ledger, high-water marks) and `gsProgressionConfig` (preferences). Ledger is the only source of XP — **no stored balance, level or streak counter**. Serialized write queue; export/import with validation; reset; refuses to overwrite a corrupt or newer-schema state. |
| Entry point | `lib/progression/sync.js` | `syncProgressionFromPulse(adapter, cache)` — the only call the rest of the app makes. |
| Pulse wiring | `lib/pulse.js`, `pulseView.js` | `viewer { id }` added to the existing query; cache stamped with `viewerId`; fire-and-forget sync after a successful fetch, failure-isolated. |
| Guard rails | `test/privacy.guard.test.mjs` | Static scan: no new network path, host, `storage.sync`, beacon, remote asset; IndexedDB only in `tokenVault.js`; `lib/progression/*` imports nothing network-capable. |
| Economy tool | `scripts/simulate-xp.mjs` | Runs the real rules over personas (design §5.7). |

### 3.3 Rules shipped (`RULES_VERSION 1`)

| Rule | XP | Idempotency key | Notes |
|---|---|---|---|
| `first-active-day` | 5 | `first-active-day` | one-time |
| `weekly-target` | 20 | `weekly-target:<ISO week>` | once per week, dated the day the target was reached |
| `daily-streak-7` | 20 | `daily-streak-7:<run start>` | only while daily is enabled; only days since enabling; backfill-safe (overlap match) |
| `first-tracked-repo` | 15 | `first-tracked-repo` | skipped if repos already existed at onboarding |

### 3.4 Proven properties **[verified]**

- **No retroactive XP** — a year of history at first sync earns nothing.
- **Idempotent** — 25 repeat syncs pay nothing; a no-change sync performs *no write*.
- **Deterministic** — syncing every day for 300 days produces the same ledger as one sync at the end (this caught a real bug: `detail` once depended on *when* an award was noticed).
- **Convergent under races** — two processes (popup + future worker) with separate queues over shared storage never double-pay.
- **Safe** — corrupt state never overwritten; different GitHub account refused (`account-mismatch`); Pulse unaffected if progression fails or storage quota errors.
- **Scale** — one sync ≈ 1.8 ms median; 5 simulated years of daily syncs → 301 ledger entries, 65 KB; engines on 10 years of data < 10 ms.
- **Mutation-checked** — 8 deliberate bugs injected, all caught; 4 planted privacy leaks, all caught.

### 3.5 Known gaps the foundation left (these seed Phase 1–2) 

1. **The economy is off.** Simulation (104 weeks): a 1–2 days/week developer earns ≈ 20 XP in two years; a 7-days/week developer earns the same as a 3-days/week one (≈ 20 XP/week); level 10 takes ≈ 90 weeks. See §7 Phase 1.
2. ~~XP is evaluated only when Pulse fetches~~ — fixed in Phase 2: the worker refreshes on an alarm, at startup and after connecting.
3. The **context doc** (not the Settings screen) claimed Disconnect "leaves no account data behind" — now false for progression (fixed in the new context doc). The Settings "How this is protected" card talks only about the token and key, so it stays accurate; consider one added line saying XP is kept locally.
4. No UI exposes any of it yet (no weekly view, no XP, no settings controls).
5. Days are GitHub/UTC date keys; for UTC+5:30 users, 00:00–05:30 IST activity lands on the previous key.

---

## 4. The target product

### 4.1 The five engines (final shape)

| Engine | Answers | Foundation status |
|---|---|---|
| **Historical** | What has this developer already done? | Not started (Phase 7) |
| **Streak** | How consistently are they showing up? | **Built** (day-level) |
| **XP** | What ongoing behaviours has GITSTREAK recognized? | **Built** (4 rules; economy to retune) |
| **Progress** | How is observable activity changing? | Partial via `snapshot()` (Phases 5, 8) |
| **Challenge & Goals** | What have they chosen to work toward? | Not started (Phase 9) |

### 4.2 The end-state UI

```
┌────────────────────────────────────────────┐
│ [ Pulse ] [ Projects ] [ Progress ]   [⚙] │   ← 3 tabs + gear (Challenges tab joins in Phase 9; see D-05)
├────────────────────────────────────────────┤
│ Pulse      what happened recently          │
│ Projects   what I'm tracking                │
│ Progress   where I came from / am now       │
│ Challenges what I'm choosing to work toward │  (Phase 9)
│ Settings   how it calculates + my data      │
└────────────────────────────────────────────┘
```

> ⚠ The design doc lists tabs as Pulse / Challenges / Progress and omits **Projects**, which the app has today and which
> XP rules depend on. Decision **D-05** (§10) resolves this; the plan assumes Projects stays.

### 4.3 The user journey, end to end

| # | Step | What the system does | Delivered in |
|---|---|---|---|
| 1 | Install | Empty state with "Connect GitHub" | exists |
| 2 | Connect | Device Flow; scope tier chosen (public default); token encrypted in vault | exists |
| 3 | First fetch | Pulse loads; `viewerId` captured; progression created with **`trackingStartKey = today`** | foundation |
| 4 | **Onboarding card** | Explains: "XP starts today. Your past is recognized separately." Choose weekly target (default 3). Daily streak is opt-in. | Phase 3 |
| 5 | **Baseline assessment** | One-time, paced, resumable read of history → historical badges, **no XP** | Phase 7 |
| 6 | Daily use | Background refresh keeps data current; Pulse shows `2 / 3 active days this week` | Phases 2, 4 |
| 7 | Earn | Weekly target → +XP with an inspectable reason; "+20 XP" toast | Phases 1, 4 |
| 8 | Reflect | Progress tab: level, consistency, activity windows, recent awards, badges | Phases 5, 8 |
| 9 | Commit | Opt into a challenge; progress derived from activity since enrollment | Phase 9 |
| 10 | Maintain | Export/import backup, reset, schema migrations across updates | Phase 10 |

---

## 5. Target architecture

### 5.1 Layering (unchanged rule, extended)

`lib/` = logic with injected dependencies (adapters, clocks, network) so it runs in Node; view files own the DOM;
`popup.js` owns the shell; `background.js` only wires. **New:** `lib/progression/` imports no network, vault or GitHub module.

### 5.2 Data flow (target)

```
                    ┌───────────────────── service worker (single writer, Phase 2) ─────────────────────┐
 alarm / popup-open │  refresh orchestrator ──► lib/net.js ──► GitHub GraphQL/REST                      │
 / project-added ──►│        │                                                                          │
                    │        ├─► Pulse cache (ghContributionCache)                                      │
                    │        ├─► enrichment cache (Phase 6)                                             │
                    │        └─► lib/progression (sync → ledger)                                        │
                    └───────────────────────────────┬───────────────────────────────────────────────────┘
                                                    │ chrome.storage.onChanged
                                                    ▼
                                   popup: renders state; sends intents (start challenge, change target)
```

### 5.3 Storage map (target)

| Store | Key / DB | Written by | Introduced |
|---|---|---|---|
| Token ciphertext | `ghTokenEncrypted` + IDB `gitstreak_vault` | `tokenVault.js` | exists |
| Auth flags, connection id, scopes | `ghTokenAuthFailed`, `ghHasEverConnected`, `ghConnectionId`, `ghGrantedScopes` | `authState.js`, `connection.js` | exists |
| Pulse cache | `ghContributionCache` (now includes `viewerId`) | Pulse / worker | exists (+viewerId) |
| Tracked repos | `projects` | `projectStore.js` | exists |
| **Progression ledger** | `gsProgression` | `lib/progression/store.js` | foundation |
| **Progression config** | `gsProgressionConfig` | `lib/progression/store.js` | foundation |
| Seen-awards marker | `gsProgressionSeen` | store | Phase 4 |
| Enrichment cache | `gsActivityDetail` | enrichment module | Phase 6 |
| Historical baseline | `gsHistory` | historical module | Phase 7 |
| Challenges | `gsChallenges` | challenge module | Phase 9 |
| Schema/migration marker | `gsSchema` | migrator | Phase 10 |

**Why no IndexedDB for progression:** ledger growth is ≈ 60 entries/year (301 entries / 65 KB over 5 simulated years
at an extreme activity level) against a 10 MB `chrome.storage.local` quota. Revisit only if Phase 6 enrichment caches
outgrow it (see R-07).

### 5.4 Concurrency model

- In-process: one promise queue per adapter (WeakMap), same pattern as `projectStore`.
- Cross-process (popup + worker): no compare-and-swap exists in `chrome.storage`. We rely on **convergence**: awards are
  derived deterministically under unique keys, so overlapping syncs append identical entries and a lost write is
  re-derived next run. Preferences live in a **separate key** so a config change can never lose a sync write.
  Phase 2 additionally makes the worker the *single* writer for sync.

### 5.5 Time model

All day keys are GitHub/UTC `YYYY-MM-DD`; ISO weeks (Mon–Sun) are string arithmetic on those keys. This **deviates** from
design §6.5 (IANA-timezone re-bucketing) because GitHub's calendar is already bucketed; we cannot re-bucket day counts
into another timezone. See **D-08**. Re-evaluate in Phase 6 if per-event timestamps become available.

---

## 6. Rules that must not be broken (invariants)

### 6.1 Existing (1–14)

1. Read-only toward GitHub. 2. `lastCheckedAt` stamped *before* the network call. 3. A commit SHA matches only if both
sides are non-null and equal. 4. `repoMeta` is display-only. 5. Cached data renders before any network call.
6. Today with 0 contributions is "pending", never a broken streak. 7. Only `tokenVault.js` touches IndexedDB or the
token's storage format. 8. All `projects` mutations go through the store queue. 9. All connect/disconnect effects go
through `lib/connection.js`. 10. Only the two vetted scope strings may be requested. 11. Every `fetch` goes through
`lib/net.js`; never auto-retry a POST or a 4xx. 12. Don't dispatch `auth-changed` from an `auth-changed` handler.
13. No color outside the ember accent. 14. Dynamic HTML escaped; no inline handlers.

### 6.2 New from the foundation (15–19)

15. **Progression writes only through `lib/progression/store.js`.** Never write `gsProgression*` elsewhere.
16. **No stored balance, level or streak counter.** Derive from the ledger + day map.
17. **A ledger entry's `detail` may depend only on what was earned, never on when it was noticed.**
18. **`lib/progression/*` imports no network, vault or GitHub module** (enforced by the privacy guard).
19. **Pulse must never depend on progression.** Sync is fire-and-forget and failure-isolated.

### 6.3 Proposed for later phases (adopt when the phase starts)

20. **The UI never calculates XP, streaks, badges or challenge completion** — it renders engine output.
21. **Every new network call declares a budget** (max calls per sync/backfill) and is covered by a test that asserts the cap.
22. **Rule changes bump `RULES_VERSION`; old entries are never rewritten.** Corrections are explicit adjustment entries.
23. **Challenge definitions are immutable after enrollment.**
24. **Any new `getElementById` target must exist in `popup.html`.** The fake DOM parses its id list from that file and throws on unknown ids, so there is no separate registry to update.
25. **Colour discipline for progression UI:** XP bars, badges, levels and challenge bars are monochrome; ember stays on the three existing things.

---

## 7. Phased roadmap

Phases are ordered so that **every phase ships something usable and leaves `npm test` green.** Sizes: **S** ≈ ½–1 day,
**M** ≈ 2–4 days, **L** ≈ 1–2 weeks. Gates marked ⛔ must be resolved before the phase starts.

```
P0 Foundation ✅ ─► P1 Stabilize & decide ─► P2 Background orchestration ─► P3 Onboarding & Settings
                                                                                   │
        P10 Hardening & release ◄─ P9 Challenges ◄─ P8 Full Progress Engine ◄─ P7 Historical ◄─ P6 Enrichment
                                                                                   ▲
                                          P4 Pulse upgrade ─► P5 Progress tab ─────┘ (value ships before enrichment)
```

---

### Phase 0 — Progression Foundation ✅ DONE

See §3. Exit: 31/31 test files at the time (32 with the drift guard), privacy guard green, mutation-checked.
**Residual (do in Phase 1):** real-browser verification — load unpacked, connect, open Pulse once, then in popup DevTools:
`chrome.storage.local.get(["gsProgression","gsProgressionConfig"], console.log)` → expect a `userId` and, if you contributed today, a `first-active-day` entry.

---

### Phase 1 — Stabilize and decide (Size: S) ✅ DONE (rules v2)

> Shipped 2026-12-01: D-01, D-02, D-18; context §3.4 has the live rules and simulation numbers. Left over: run rules v2
> in a real browser; the optional Settings note about local XP moves to Phase 3. The scope below is the original brief.

**Goal:** close the loose ends the foundation exposed before building UI on top of it.

**Scope**
1. **Real-browser verification** of the foundation (checklist above) and of the `viewer { id }` GraphQL field **[to verify]**.
2. **Economy retune (⛔ decision D-01).** The numbers (§3.5) show under-target developers get nothing and effort above 3 days/week is flat. Recommended change: add a **`active-day` rule — +2 XP per distinct active day**, key `active-day:YYYY-MM-DD`, naturally capped at 7/week. Then re-run `scripts/simulate-xp.mjs`, choose the curve (current `100+25(L−1)` vs flatter `50+10(L−1)`), and lock values.
   - Ledger impact: ≤ 1 entry per active day → ≈ 250–365/yr → 5 years ≈ 1,800 entries ≈ 360 KB. Acceptable; if not, store active-day XP as a per-week aggregate (key `active-days:<ISO week>`, amount recomputed upward by *adjustment entries*, see D-12).
   - Raise `MAX_LEDGER` accordingly (currently 5,000).
3. **Disconnect behaviour (⛔ decision D-02).** The Settings card is already accurate (token + key only); confirm the decision, optionally add one line to it, and keep the context doc's §7.3 in sync: Disconnect removes the token and cached GitHub data but **keeps XP**; progression is deleted only by an explicit reset.
4. **Docs/housekeeping:** delete `next.md`; replace the context doc with the true state (this plan §2); add invariants 15–19; confirm CI runs `npm test` on Node 20 + 22.
5. **Rule-table versioning policy** written down: any amount change ⇒ `RULES_VERSION` bump; old entries untouched.

**Deliverables:** updated `xp.js` (rule + constants), `simulate-xp.mjs` output captured in the doc, optional one-line Settings note, context doc kept in sync (the drift test enforces file/key/event/API facts).

**Tests to write (pending):**
- [ ] `progression.xp.test.mjs`: `active-day` pays once per distinct day; ≤ 7/week; none before trackingStart; ten commits one day = one award.
- [ ] `progression.store.test.mjs`: determinism test extended to the new rule (daily-sync ≡ one-shot).
- [ ] `progression.scale.test.mjs`: ledger size/time re-measured with the denser rule (5-year run).
- [ ] `settingsView.integration.test.mjs`: if a note about local XP is added to the Settings card, it is present and makes no claim that Disconnect removes progression.
- [ ] Economy regression: a test that asserts the simulation's persona table stays within agreed bands (e.g. 2 days/week reaches level 2 within N weeks).

**Exit criteria:** values locked in the decision register; simulation table pasted into this doc; manual load-unpacked pass ticked; 32+ files green.
**Risks:** over-rewarding frequency pushes users toward daily habits (violates principle 3) — mitigate by keeping the per-day rule small relative to the weekly reward.

---

### Phase 2 — Background orchestration (Size: M) ✅ DONE

> **Shipped as built (differences from the scope below):** worker-only fetching via `gitstreak:refresh` messages (no in-popup fallback, one code path); TTLs 15 min (popup-open) / 90 min (alarm, startup); alarm every 180 min, first after 15; backoff persisted in `gsRefreshState` per connection, clamped 1 min–1 h; `gitstreak:sync-progression` for the project-added trigger (no network); `GitHubRateLimitError` added to `lib/github.js`; Pulse cache stamped `schemaVersion: 2` (legacy unversioned still read, newer ignored); after Device Flow connects, the worker refreshes immediately. Invariant 21 adopted. Tests: `refreshRunner` (28), `background.wiring` (11), `pulseRefresh.integration` (10). **Residual:** not yet run in a real browser — see the manual checklist in the context doc handoff. D-08 (UTC vs commit-timezone day buckets) is still open and should be settled before Phase 6.

**Goal:** make progression independent of the popup being open, and make the worker the single writer.
This is already on your "open work" list; it is a **prerequisite** for honest XP timing.

**Scope**
1. **Refresh orchestrator** in `lib/` (injected deps, runs in Node): one function — fetch contribution calendar + last-pushed → write Pulse cache → `syncProgressionFromPulse`. Both the worker and the popup's manual **Update** call it (via message), so there is one code path.
2. **Alarm:** `chrome.alarms` periodic refresh (proposal: every 3 h; 1-minute platform minimum is irrelevant) plus `onStartup`/`onInstalled` re-arm. Skips when no token or when `ghTokenAuthFailed` is set.
3. **Short Pulse TTL** (replace "same UTC day" staleness) so a day rollover and mid-day commits are picked up.
4. **Popup renders from storage:** subscribe to `chrome.storage.onChanged` for `ghContributionCache` / `gsProgression`; the popup stops fetching on open except on explicit Update.
5. **Project-added trigger:** adding the first tracked repo triggers a progression sync immediately (closes the "pays at next fetch" gap).
6. **Rate-limit posture:** one GraphQL + one REST call per refresh; honor `x-ratelimit-*` headers by backing off; never refresh while the last result was a 403/429 until reset.
7. `schemaVersion` on the Pulse cache.

**Deliverables:** `lib/refreshRunner.js` (name provisional), `background.js` wiring (alarm + message handlers), `pulseView.js` slimmed to render + intents.

**Tests to write (pending):**
- [ ] `refreshRunner.test.mjs`: happy path; 401 sets auth-failed and stops; network error keeps cache; rate-limit backoff; concurrent triggers coalesce to one run; never two in flight.
- [ ] Alarm lifecycle test mirroring `deviceFlowRunner.test.mjs` (lost alarm re-armed on startup).
- [ ] Cross-process test: popup-triggered and alarm-triggered refresh overlapping → one ledger, no duplicates (extends the existing convergence test).
- [ ] `pulseView.integration.test.mjs`: renders on `storage.onChanged`; no fetch on open when cache within TTL; Update click → message → render.
- [ ] `background.js` wiring test (currently no automated test — a known gap).
- [ ] **API budget test (invariant 21):** a refresh makes exactly ≤ 2 requests.
- [ ] `privacy.guard.test.mjs` still green (no new hosts/permissions).

**Exit criteria:** closing the popup for a day and reopening shows the week's XP already paid; no duplicate awards; request count per refresh asserted.
**Risks:** MV3 worker lifecycle (30 s idle kill) — the orchestrator must be a single bounded async run, never a long loop (R-03). Alarm drift on laptop sleep is acceptable (awards are derived, so late is fine).

---

### Phase 3 — Onboarding and Settings controls (Size: M) ✅ DONE

> **Done so far:** first-run card shown once after the first sync (`state.firstRun` + `config.onboarded`; installs older than the card never see it; Reset doesn't bring it back; awards are announced only after the user presses Start); the same card reused as **Edit goal** from Pulse (a change starts next Monday, and the toast says which date); UTC day-boundary note on Pulse ("Days follow GitHub (UTC) · new day at 5:30 AM", hidden for UTC users); empty Pulse state now lists the three steps. **Settings → Progression** (`settingsProgressionView.js`): goal stepper 1–7 (saves at once; says when a change starts), daily-streak toggle with its own explanation and start date, Export / Import backup (size cap, JSON + schema validation, confirm before replacing, nothing changes on failure), Reset with a typed `RESET` (no modal; goal and settings kept), "Start fresh for this account" for another account's XP (also asks the worker to begin tracking), and an about line (tracking since, rules version, UTC days, XP stays after Disconnect). The Pulse edit card no longer repeats "Weekly goal". Manual checklist still open: labels, focus order and reduced-motion in a real browser.

**Goal:** the user can *see and control* what the engines are doing; first run explains the rules honestly.

**Scope**
1. **Onboarding card** (shown once, after first successful connect + sync, tracked in `gsProgressionSeen`/flag): "XP starts today. Your history is recognized separately and earns no XP." Pick weekly target (1–7, default 3); daily streak toggle (default off) with one line of explanation.
2. **Settings → Progression section:**
   - Weekly active-day target (stepper 1–7) with definition beside it (design §11.4: "don't bury definitions").
   - Daily streak on/off (enabling starts its XP eligibility today; explained).
   - **Export backup** (JSON download), **Import backup** (validated, replaces), **Reset progression** (typed confirm).
   - Account mismatch state: "This progression belongs to a different GitHub account" with **Start fresh for this account** (calls `reset()`).
   - Coverage / about line: rules version, tracking started on `<date>`, data window.
3. **Disconnect behaviour** per the Phase 1 decision (add a short "your XP stays on this device" note if wanted).
4. **Timezone note** (read-only): states that days follow GitHub's UTC buckets (D-08), with a link to why.

**Deliverables:** `popup.html` sections, `settingsView.js` handlers, `popup.css` (monochrome); every new element id added to `popup.html` (the fake DOM reads ids from it).

**Tests to write (pending):**
- [x] (as `settingsProgression.integration.test.mjs`) target stepper persists + clamps; daily toggle sets `dailyEnabledSinceKey`; export produces a valid backup; import rejects malformed and leaves data untouched; reset requires confirmation and keeps preferences; account-mismatch banner + "Start fresh".
- [x] Every new element id exists in `popup.html` (invariant 24) — the strict fake DOM fails the view tests otherwise.
- [x] Onboarding shown exactly once; not shown to an existing install that already has a ledger. (`pulseOnboarding.integration.test.mjs`, `progression.store.test.mjs`)
- [x] Download/upload path test using a fake `Blob`/`File` (no network).
- [ ] Accessibility checks (labels, focus order, reduced-motion) as a manual checklist item.

**Exit criteria:** a fresh install walks connect → onboarding → settings changes → export → reset → import and ends with identical state.
**Risks:** copy that over-promises. Keep to the honest labels in §12 / design §12.

---

### Phase 4 — Pulse upgrade (Size: M) ✅ DONE (XP block, weekly line, award toast; D-03 shown-not-rewarded)

**Goal:** surface the Streak and XP engines on the screen users already look at, without breaking the visual identity.

**Scope**
1. **Streak area** (design §11.1): `2 / 3 active days this week` (7 small day pips Mon–Sun from `week.days`), `4-week streak`, and the daily streak **only when enabled**. Remove the ambiguous generic "0 days" label for non-daily users. Ember stays on the streak flame/number/today ring only (invariant 13/25).
2. **New-award feedback:** after a refresh pays XP, a single non-blocking toast ("+20 XP — Weekly target met") using `explainAward()`. Driven by `gsProgressionSeen` (awards newer than the last-seen marker) so it fires once even if the worker paid while the popup was closed.
3. **Compact XP line** under the streak: `Level 3 · 140 / 175 XP` (monochrome bar).
4. **Existing-user migration (D-03):** users who already have a long daily streak should not see it vanish. Recommended: daily streak is **shown (not rewarded)** for installs that existed before the update, with a one-time note; new installs follow the off-by-default rule. XP for daily still requires enabling.

**Deliverables:** `pulseView.js` render functions fed by `snapshot()`, `popup.html`/`popup.css`.

**Tests to write (pending):**
- [ ] `pulseView.integration.test.mjs`: weekly line renders `n / target`; daily hidden when disabled, shown when enabled; today-pending messaging preserved; toast fires once per new award and not on re-render; no toast on first-ever sync with no awards.
- [ ] Snapshot contract test: the view only reads fields the snapshot documents (guards against the UI recomputing — invariant 20).
- [ ] Visual rule test: no color tokens other than ember appear in the new CSS (invariant 25) — a static scan like the privacy guard.
- [ ] Migration test: pre-update install with `projects`/Pulse cache but no progression → sync initialises without retroactive XP and the daily streak display is preserved.
- [ ] `calculateYearTotal` unit test (a known gap) added while touching Pulse.

**Exit criteria:** Pulse shows week progress + level; behaves correctly for users with daily off/on; no regression in existing 29 pulse/settings cases.
**Risks:** 380 px density; keep one new row, not a new card.

---

### Phase 5 — Progress tab, V1 (Size: L) — ✅ DONE (2026-12-06)

**Goal:** ship the scoreboard using only what the day-level model can honestly provide. (Everything needing later data shows an explicit "Not available yet / Not enough history yet".)

**Gate D-05 — resolved:** Projects is its own nav tab; tabs = Pulse · Projects · Progress, Challenges added in Phase 9.

**As built / deviations:** section A shows "tracking since" and data coverage only — the Pulse cache holds no login/avatar, and adding one would mean new data in the one refresh request (invariant 21); deferred. Sections E–G are a single "Coming later" card with no fake numbers. Sparkline = 12 weekly bars (darker = complete week). Performance is covered by a `progressMetrics` budget test (<25 ms/call for 800 days), not a DOM render timing.

**Scope — sections (design §11.3)**
- **A. Identity header:** GitHub login/avatar (already fetched or from `/user`), "tracking since `<date>`", data coverage / last sync. *Account age and badges: placeholders until Phase 7.*
- **B. XP and level:** level, XP into level / needed, progress bar, **recent XP transactions with reasons**, one line: "GITSTREAK levels are not skill ratings."
- **C. Consistency:** weekly active days / target, current and longest weekly streak (with `truncated` note), daily streak if enabled, weekly-target completion rate (**numerator/denominator shown**, partial weeks excluded).
- **D. Activity windows (from dayMap):** active days and total contributions for 7/30/90/365 days, trend vs previous equivalent period. The count definition is disclosed ("GitHub contributions, as shown on your profile").
- **E–G (shipping, historical badges, current challenge):** collapsed "coming soon" rows, **not** fake zeros.

**Deliverables:** `progressView.js` (new view file), tab wiring in `popup.js`/`popup.html`, `lib/progression/metrics.js` (pure window/trend/completion-rate functions; the view must not compute them).

**Tests (written, passing):**
- [x] `progression.metrics.test.mjs`: window counts vs brute-force reference; trend with empty previous period ("Not enough history yet", not ∞/NaN); completion-rate denominator excludes the in-progress and partial-coverage weeks; truncation handling.
- [x] `progressView.integration.test.mjs` (fake DOM): renders from `snapshot()`; renders empty state when uninitialised; recent transactions show reasons; no element reads engine internals.
- [x] Performance (metrics, see above): 365-day map < budget (see §11).
- [x] New ids exist in `popup.html`. Tab switching is the existing generic `data-tab` handler (no per-tab state is reset); not separately unit-tested — verify by hand.

**Exit criteria:** the Progress tab is truthful with only day-level data; every number has a definition and a date range.
**Risks:** scope creep into charts — keep to text + one bar + one sparkline at most (380 px).

---

### Wiring audit — 2026-12-07 (between Phase 5 and Phase 6)

**Fixed (each with a test that fails without the fix):** a forced refresh (manual Update, a fresh connection) joining a background run that skipped the network now gets its own run; an empty calendar answer can no longer replace a good Pulse cache; restoring a backup is no longer announced as new XP; an announce request survives a plain repaint overtaking it; every popup view starts in isolation. New `popup.boot.test.mjs` closes the "popup.js has no test" gap and covers tab switching.

**Found, deliberately not fixed (record, then decide):**
- **Generic errors (network, 5xx) have no backoff.** Only rate limits do. Every popup open during a GitHub incident sends a GraphQL + REST pair (invariant 21 holds per run, not per hour). Candidate: a 1-minute soft backoff for non-manual runs. Revisit in Phase 6 when the budget grows.
- **Cross-process import race.** `importData` runs in the popup's queue and `sync` in the worker's. A sync that read the old state just before an import can write it back over the restored backup (window = one storage write). Phase 10: route import through the worker, or add a state revision check.
- **`tokenVault.js` never closes the IndexedDB connection it opens** (one per `getToken`). Harmless today; close it in `tx.oncomplete` as an edit-only change during Phase 10.
- **No `minimum_chrome_version`** in the manifest although the code needs `AbortSignal.timeout` and promise-returning extension APIs. Add with the store-listing work (Phase 10).
- **`gsProgression` is read and fully validated on every snapshot** (O(ledger)). Fine at 1,566 entries over 5 years (≈1 ms); revisit only if Phase 6 raises the entry rate.

---

### Phase 5b — Projects v2: auto-discovered repos (PROPOSED, not scheduled; Size: M–L)

**Origin:** owner's vision (2026-12-06), never in the original docs. The Projects tab auto-lists the user's repos: the ~5 most recently pushed plus ~5 "ghosted" ones (stalled repos worth a second look). *Which* ghosted repos are chosen is deliberately a future decision (D-19).

**Recommendation (advisor view):**
- **Recent-5 is nearly free.** Pulse already caches `lastPushedRepos` from the single GraphQL request (invariant 21). Raising the count adds payload, not requests.
- **Ghosted-5 is the real productivity feature** (it resurfaces unfinished work and forces a ship / park / archive decision), but pure randomness is the wrong selector: it surfaces forks, archived and throwaway repos and reads as arbitrary guilt. Prefer a *deterministic* score (not archived, not a fork, last push 30+ days ago, ranked by past investment such as commit count / stars), optionally rotated by ISO week so the list is stable for a week instead of jittering on every open.
- **Give every ghosted card a way out:** Snooze 30 d and Hide (local state). A nag list with no exit gets ignored or disabled.
- **No XP for touching ghosted repos** without a rules-version bump; otherwise a trivial commit to a dead repo becomes a farm. Keep curated "Tracked" repos on top and unchanged (they carry the `first-tracked-repo` rule); auto-listed repos are *not* tracked.
- **API budget:** discovery of old repos does not fit in the 1+1 refresh. Run it as its own worker reason (`repo-index`, TTL 24 h, own backoff, own cache key) behind a message; the popup still never calls GitHub. Amend invariant 21 for that reason only.
- **Risks:** private repo names appear (local only, needs the token's repo visibility); an unbounded account (1,000+ repos) needs paging caps; stale index after rename/delete must degrade quietly.

**Open decision D-19:** ghosted selection rule (deterministic score vs seeded rotation vs random). Must be settled before building.

---

### Phase 6 — Data enrichment: per-repo, PR, review, release (Size: L) — **the API-risk phase**

**Goal:** unlock the rules and metrics that need *what* was done and *where* — safely.

**⛔ Step 0 — Spike (S, mandatory before any build).** Using a real token, answer in writing (append results to this doc):
1. GraphQL `contributionsCollection`: maximum date range per query (believed 1 year) **[to verify]**; fields available and their cost: `commitContributionsByRepository(maxRepositories)`, `pullRequestContributions`, `pullRequestReviewContributions`, `issueContributions`, `restrictedContributionsCount` **[to verify]**.
2. Whether commit contributions give per-repo **per-day** counts (the natural "repo×day" unit) **[to verify]**.
3. Which day bucket GitHub uses (UTC vs profile timezone) — compare a known commit timestamp to the calendar day **[to verify]**; this settles D-08.
4. Query cost / node-limit headroom and `rateLimit { cost remaining }` for the proposed query.
5. Release data: `repositories(ownerAffiliations: OWNER, isFork: false) { releases { totalCount } }` pagination and cost **[to verify]**.
6. With the public-only scope tier, what is invisible (private repos) and how coverage should be labelled.
7. Does `/user/repos` + author-filtered commits (`?author=login`) give a cheap, accurate "my commits to tracked repo" signal for **Check for Updates** optimisation? **[to verify]**

**Step 0 status (2026-12-09): the probe is written and tested offline; the real run is the owner's.** `scripts/spike-phase6.mjs` (read-only, ~20 requests, hard cap 40, prints a redacted JSON report; `test/spike.phase6.test.mjs` proves its verdict logic in both bucketing worlds, its read-only behaviour, its cap and its redaction). It maps onto the seven questions as: Q1 → `q1_maxRange`, Q2 → `q2_fields` (+ `calendarVsEvents`), Q2/repo×day → `q3_repoPerDay`, Q3 (D-08) → `q4_dayBucket.verdict`, Q4 → `q5_cost`, Q5 → `q6_releases`, Q6 → `q7_visibility`, Q7 → `q7_authorFilter`. Record the pasted answers below, then settle D-08 and unlock the build.

**Spike results (fill in from the pasted report; nothing below is verified until it is):**

| Question | Answer | Run on (tier, date) |
|---|---|---|
| Q1 max `contributionsCollection` range | _pending_ | |
| Q2 fields available and cost | _pending_ | |
| Q2 repo×day counts exist | _pending_ | |
| Q3 day bucket (D-08) | _pending_ | |
| Q4 query cost / node headroom | _pending_ | |
| Q5 releases pagination and cost | _pending_ | |
| Q6 what the public-only tier hides | _pending_ | |
| Q7 `?author=` filter accuracy and cost | _pending_ | |

**Scope (after the spike)**
1. **Canonical unit = repo×day activity** (not per-SHA events): `{ date, repoId, repoFullName?, isPrivate, isFork, commitCount, prCount, reviewCount, issueCount }`. Private repos store id + counts only (no names/URLs by default).
2. **Budgeted fetch:** a single enrichment query per refresh over a short recent window (e.g. last 14 days) — incremental; deeper history only in the one-time baseline (Phase 7). Declared cap in code and tested (invariant 21).
3. **Repo identity migration:** tracked repos move from lowercase `owner/repo` to a stable repo id (rename-safe) with a legacy-id fallback; migration is idempotent and tested.
4. **New XP rules (RULES_VERSION 2):** *tracked-project update* (+5, once per tracked repo per day, **capped per day** across repos to prevent the "track 10 repos" multiplier), *first verified release* (+50), *Project Comeback* (+15 after 45 days inactive, provisional). Overlap policy written down (D-09).
5. **Check for Updates optimisation:** attribute commits to the user (author filter) so XP can never come from someone else's commits in a tracked public repo; fewer calls per check.
6. **Coverage states** (Verified / Partial / Unavailable / Pending refresh) attached to enrichment results, shown as **one line per page**, not per metric.

**Deliverables:** `lib/activityDetail.js` (parse/normalise, pure), `lib/enrichRunner.js` (orchestrated by Phase 2's runner), `gsActivityDetail` cache, rule additions in `xp.js`, repo-id migration in `projectStore.js`.

**Tests to write (pending):**
- [ ] Parser tests on recorded GraphQL fixtures incl. malformed, empty, partial, restricted-only, and `errors[]`-with-200 responses.
- [ ] **Budget tests:** exactly N requests per refresh; pagination capped; `Link`/cursor handling; rate-limit (403 + remaining 0) and 429 back-off; no retry on POST/4xx.
- [ ] Rule tests: per-day-per-repo idempotency; daily cap across repos; comeback needs a fresh inactivity interval; release pays once; replay/backfill never pays pre-tracking days.
- [ ] Determinism: day-by-day replay ≡ one-shot (extend the foundation test to repo×day events).
- [ ] Identity migration: rename, case change, duplicate add, legacy ids, idempotent re-run.
- [ ] Attribution test: commits by others in a tracked repo earn nothing.
- [ ] Privacy guard: private repo names absent from enrichment cache unless explicitly allowed; still no new hosts.
- [ ] Failure isolation: enrichment failure never blocks the base Pulse refresh or day-level XP.

**Exit criteria:** spike answers recorded; new rules live behind `RULES_VERSION 2`; request budget asserted; Pulse unaffected by enrichment failures.
**Risks:** R-01 (API shape differs from belief), R-02 (rate limits), R-07 (storage growth). Mitigation: spike first; ship enrichment behind a feature flag in config until budgets are proven on a real account.

---

### Phase 7 — Historical Engine and baseline onboarding (Size: L)

**Goal:** recognize what the developer has *already done* — once, paced, resumable, with **no XP** (locked decision).

**Scope**
1. **Baseline job** (runs in the worker, one-time after connect, resumable via a stored cursor): account `createdAt`, year-by-year contribution history back to account creation (each request within the max range, **paced**, hard cap on years per run), owned non-fork repositories, release counts. Records **coverage** (what was retrievable) per source.
2. **Dimensions, independent (design §4.2):** Longevity (account age vs observed history span — shown as two separate facts), Builder (original repos created; forks excluded), Consistency (distinct active days/weeks, longest observed run), Shipping (verified releases, merged PRs if retrieved), Exploration (**omitted from V1 unless a meaningful signal emerges**).
3. **Badges (one-time, with evidence):** e.g. Early Footprint, Long Arc, Repository Founder, Returning Builder, Steady History, First Release, Release Track. Names and **thresholds are provisional**: derive them from measured distributions (own account + a few volunteers), never intuition (design §4.3).
4. **Onboarding UX:** "Reading your history… 3 of 8 years" with cancel; partial result is explicitly *partial*, refreshable. A partial history is **never** shown as no history.
5. Stored as `gsHistory`: aggregates + evidence references, not raw payloads. Rules version stamped.
6. **Edge cases handled:** brand-new account; old account with little visible activity; private repos not visible on the public tier; deleted/renamed/archived repos; forks; pagination/rate-limit interruption; GitHub backfilling contributions; user switches account (baseline keyed by `userId`).

**Tests to write (pending):**
- [ ] Baseline runner state-machine tests modelled on `deviceFlowRunner.test.mjs`: resume after worker kill, cancel mid-run, rate-limit pause, partial completion, never two at once.
- [ ] Dimension classification tests per edge case above; deterministic for the same evidence + rules version.
- [ ] **"Historical never creates XP"** test: run a full baseline over a rich history and assert the ledger is unchanged.
- [ ] Badge evidence tests: each badge carries its evidence and wording that disclaims experience/skill claims.
- [ ] Account-age ≠ active-history test (old account, recent first activity → no Longevity badge).
- [ ] Budget test: total requests ≤ cap for a 15-year account; pacing delays asserted with fake timers.
- [ ] Account switch: baseline for user B never mixes with user A.
- [ ] Privacy guard unchanged; no repo names stored for private repos.

**Exit criteria:** a veteran account gets a truthful baseline with coverage notes and zero XP; a new account gets a short, honest "nothing to recognize yet".
**Risks:** R-01/R-02; thresholds invented from intuition (mitigated by D-10); long runs hitting secondary rate limits (pace + cap).

---

### Phase 8 — Full Progress Engine + Project Comeback (Size: M)

**Goal:** fill the Progress tab's remaining sections and make every metric definition-complete.

**Scope**
1. Sections E–G become real: shipping (verified releases, first release date, projects with releases — releases ≠ tags ≠ deployments), project activity (most active tracked repo by observed events; "no observed activity in the last 30 days", never "dead project"), historical badges panel with evidence, current-challenge summary slot.
2. **Metric quality contract (design §7.4):** each metric ships with a plain-language definition, explicit date range, source, last-updated time, completeness state and calculation version — rendered through one shared component.
3. **Snapshots:** derived `progressStats` cache, rebuildable, versioned.
4. Incremental computation only (no whole-history recompute on popup open).

**Tests to write (pending):**
- [ ] Every metric has numerator, denominator, range, source (a contract test that fails when a metric is registered without them).
- [ ] Partial data is never shown as a complete total; coverage text appears.
- [ ] Snapshot rebuild equals incremental result (determinism).
- [ ] "Most active repository" uses observed activity, not stars/quality.
- [ ] Responsiveness test with a large synthetic history.

**Exit criteria:** no section of the Progress tab shows a placeholder or an unexplained number.

---

### Phase 9 — Challenge & Goals Engine + Challenges tab (Size: L)

**Goal:** voluntary, bounded commitments with no punishment.

**Scope**
1. **Engine** (`lib/progression/challenges.js`, pure + store): states `available → active → completed | expired | cancelled` (no punitive "failed"). **Definition immutable after enrollment** (invariant 23): id/template, start/end, scope, goal type+target, qualifying types, reward, rules version.
2. **Progress is derived**, not accumulated: computed from the day map / repo×day activity **on or after enrollment** — so no retroactive progress, no double counting, and nothing to desync.
3. **Templates (unambiguous measurement):** Activity ("12 active days in 20 days"), Project-focused ("3 active days on repo X in 7 days" — needs Phase 6), Shipping ("publish a verified release in 30 days" — needs Phase 6), Personal goal (**labelled self-reported** when not verifiable).
4. **Rewards:** one-time per instance; repeats of a template have a cooldown/bounded reward; no stacking with ordinary XP unless an explicit rule says so (D-09).
5. **Cancellation:** free, keeps all earned XP; no automatic restart.
6. **UI:** Challenges tab — active cards (goal, what counts, progress bar, time left, reward, verified/partial), templates, history. Progress tab's summary row links here.

**Tests to write (pending):**
- [ ] No progress before enrollment; definition stable if rules/rewards change afterwards.
- [ ] Completion reward issued exactly once (re-sync, restart, race); cancel/expire never remove XP.
- [ ] Two challenges matching one event follow the written stacking policy.
- [ ] Repo-scoped challenge when the repo is renamed/transferred/deleted/inaccessible.
- [ ] Challenge ends while the extension was closed → resolved correctly on next sync.
- [ ] Self-reported goals never produce "verified" status or verified-only rewards.
- [ ] Cooldown test for repeating a template; farming test (cancel + restart).
- [ ] Challenges-tab integration test in the fake DOM; new ids exist in `popup.html`.

**Exit criteria:** a user can start, track, complete, cancel and repeat challenges with no way to farm or be penalised.

---

### Phase 10 — Hardening, migration and release (Size: M–L)

**Goal:** make it safe to update, recover and publish.

**Scope**
1. **Schema versioning and migrations:** `gsSchema` marker; forward-only migrations with tests; a state from a **newer** build is never clobbered (already true for `gsProgression`; extend to every key).
2. **Recovery:** corrupted derived caches rebuilt from source; `status: "corrupt"` paths surfaced in Settings with *Restore from backup* / *Reset*; quota-exceeded handling (graceful degradation: Pulse keeps working).
3. **Backup:** export/import covers every `gs*` key; backup format versioned; integrity checks.
4. **Rules lifecycle:** `RULES_VERSION` policy exercised (a v1→v2 upgrade test proves old awards are untouched); adjustment/reversal entries implemented for corrections (D-12).
5. **Performance & budgets:** assert §11 budgets in tests; popup open → first paint from cache stays instant.
6. **Accessibility and polish:** keyboard path through every control, ARIA for progress bars, `prefers-reduced-motion`, contrast on monochrome UI.
7. **Store listing readiness:** permission justifications (`storage`, `alarms`, two GitHub hosts), a plain privacy statement ("nothing leaves your browser except requests to GitHub"), screenshots, version `1.x`.
8. **Final manual QA** on a clean Chrome profile: install → connect (both scope tiers) → onboarding → baseline → a week of use → export/reset/import → disconnect/reconnect same and different account → uninstall/reinstall + import.

**Tests to write (pending):**
- [ ] Migration chain tests (vN→vN+1, idempotent, newer-schema refusal) for every key.
- [ ] Interrupted-write simulations: browser closes between steps; worker killed mid-baseline; ledger/derived cache mismatch repaired.
- [ ] Storage quota error injection across all writers.
- [ ] Extension-update simulation (old state + new code).
- [ ] End-to-end scripted scenario in the fake DOM covering the §4.3 journey.
- [ ] Full privacy guard + manifest guard in CI.

**Exit criteria:** §11 definition of done met for the release; CI green on Node 20 + 22; manual QA checklist signed off.

---

## 8. Testing strategy and the pending-tests ledger

### 8.1 Principles (what has worked in this project)

1. **Change code and tests together; run `npm test` before calling anything done.**
2. **Pure engines get property/reference tests**, not just examples: compare against a deliberately naive implementation over thousands of seeded random histories (done for weekly streaks, ISO weeks, level maths).
3. **Replay ≡ one-shot** is the core determinism test for every derived system.
4. **Storage mocks must clone on get/set and add jitter** — shared-reference mocks hide lost-update bugs.
5. **Mutation-check important tests:** inject the bug, confirm a test fails (done for the foundation: 8/8).
6. **Static guards for architectural rules** (privacy guard, manifest guard; add a colour-discipline guard in Phase 4).
7. **Separate processes per test file** (`scripts/run-tests.mjs`) because tests install globals.
8. **State clearly what was verified (ran) vs reasoned (didn't run).**
9. **Add every new DOM id to `popup.html`** (the fake DOM parses ids from it and throws on unknown ones by design).

### 8.2 Pending-tests ledger

| Area | Pending test | Phase |
|---|---|---|
| Existing gap | `calculateYearTotal` unit test | 4 |
| Existing gap | `background.js` wiring ✅ (P2) · `popup.js` / `toast.js` tests | 3 |
| Existing gap | `integration.test.mjs` mirrors `checkForUpdates` instead of running the real function (drift risk) | 6 |
| Existing gap | One-off dedupe of pre-existing duplicate projects (guard only stops new ones) | 6 |
| Economy | `active-day` rule + economy band regression | 1 |
| Orchestration | ✅ refresh runner, alarm lifecycle, overlap convergence, API-budget cap (Phase 2) | 2 |
| Settings/onboarding | controls, export/import/reset, account-mismatch UX, onboarding-once | 3 |
| Pulse UI | weekly line, daily visibility, award toast once, colour guard, migration of existing users | 4 |
| Progress V1 | metrics reference tests, view integration, empty/partial states | 5 |
| Enrichment | fixtures, budgets, rate limits, rules v2, identity migration, attribution | 6 |
| Historical | resumable baseline, edge cases, no-XP proof, evidence, pacing | 7 |
| Progress Engine | metric-contract, snapshot determinism | 8 |
| Challenges | no-retro, immutability, one-time reward, cooldown, scope edge cases | 9 |
| Hardening | migrations, recovery, quota injection, E2E journey, a11y | 10 |
| Manual | load-unpacked pass (foundation), per-phase checklists, final clean-profile QA | 1, each, 10 |

### 8.3 Suite shape (target)

Current: 44 files. Expected by release: ≈ 50–60 files, still dependency-free (`node:assert`, `node:test` where already used),
still `npm test` in one command, still < ~60 s locally.

---

## 9. Risk register

| ID | Risk | Likelihood | Impact | Mitigation | Phase |
|---|---|---|---|---|---|
| R-01 | GitHub API coverage/field shapes differ from our beliefs (range limits, per-day repo counts, bucket timezone) | Med | High | **Phase 6 spike before building**; fixtures from real responses; feature flag | 6, 7 |
| R-02 | Rate limits / secondary limits from backfill or frequent refresh | Med | High | Request budgets asserted in tests; pacing; header-aware back-off; no retry on 4xx/POST | 2, 6, 7 |
| R-03 | MV3 worker killed mid-work | High | Med | Bounded single-run jobs; state in storage; alarms re-arm; resumable cursors; convergent derivations | 2, 7 |
| R-04 | Economy rewards the wrong behaviour (farming, or gating out irregular schedules) | Med | High | Simulation before locking; per-day caps; no per-commit rules; rule versioning | 1, 6 |
| R-05 | UI quietly recalculates engine logic and drifts | Med | Med | Invariant 20; snapshot-contract tests; metrics module is pure and tested | 5 |
| R-06 | Trust: XP/levels/badges read as skill or seniority claims | Med | High | Neutral labels; "not a skill rating" copy; badge wording reviewed against design §12 | 4, 5, 7 |
| R-07 | `chrome.storage.local` growth (enrichment caches, activity-day ledger) | Low | Med | Budgets in §11; compaction/aggregation; revisit IndexedDB only if measured need | 1, 6 |
| R-08 | Cross-process write races lose data | Low | Med | Separate keys for config; convergent derivation (tested); worker single-writer | 2 |
| R-09 | Existing users' daily streak appears to vanish when weekly becomes default | Med | Med | D-03 migration; one-time note | 4 |
| R-10 | Local-only data lost on uninstall / profile reset | Med | Med | Export/import in V1; clear copy that XP is local; reminder after milestones | 3, 10 |
| R-11 | Chrome Web Store review friction on permissions/privacy | Low | Med | Minimal permissions; written privacy statement; privacy guard in CI | 10 |
| R-12 | UTC bucketing disagrees with a user's local day (e.g. IST) | High | Low–Med | Disclosed in Settings; verify bucket rule in spike; revisit if per-event timestamps become available | 3, 6 |
| R-13 | Over-engineering relative to a 380 px popup | Med | Med | Day-level model first; value ships every phase; cut list in §12 | all |

---

## 10. Decision register

**Status key:** 🔒 locked · 🟡 provisional (needs validation) · ⛔ open (must decide before its phase)

| ID | Decision | Status | Notes |
|---|---|---|---|
| D-01 | Economy: `active-day` +2; curve `50+10(L−1)` | 🔒 2026-12-01 | Shipped in rules v2. Numbers in context §3.4. |
| D-02 | Disconnect keeps XP (token + GitHub cache removed); reset is explicit | 🔒 2026-12-01 | Context §7.3. |
| D-03 | Existing installs keep seeing their daily streak (shown, not rewarded) | 🔒 applied in P4 | New installs: daily off. |
| D-04 | Weekly target default 3, range 1–7, configurable | 🔒 | Design §6.2. |
| D-05 | Navigation: where Projects lives (Pulse · Projects · Progress; Challenges joins in P9) | ✅ decided 2026-12-06: Projects stays its own tab | Design doc omitted Projects. |
| D-19 | Projects v2: how "ghosted" repos are chosen (recommended: deterministic score, weekly rotation, snooze/hide) | ⛔ before P5b | Owner deferred it; see Phase 5b. |
| D-06 | Historical activity never grants XP | 🔒 | Design §4.5. |
| D-07 | XP is derived from data under idempotency keys; ledger is the only truth; no stored balance | 🔒 | Foundation. |
| D-08 | Day buckets = GitHub/UTC keys; ISO weeks on those keys (deviates from design §6.5) | 🔒 UTC, labelled | GitHub's current (Enterprise Server 3.16) docs say contributions are timestamped in UTC; a 2014 GitHub blog post says commit-timestamp timezone. Unresolved on github.com itself, so the UI states the UTC rule and shows the local time the next day starts. Still confirm in the P6 spike with a real commit near midnight. |
| D-09 | Reward stacking: one award per (rule, subject); different rules may stack on a day; challenge rewards distinct from activity XP | 🟡 | Write the full matrix in P6/P9. |
| D-10 | Badge names/thresholds from measured distributions, not intuition | 🔒 principle / 🟡 values | P7. |
| D-11 | No IndexedDB for progression (revisit only on measured need) | 🔒 | Foundation. |
| D-12 | Corrections use explicit adjustment/reversal entries, never silent rewrites | 🟡 design; not yet built | P10 (earlier if D-01 needs aggregate-then-adjust). |
| D-13 | Level labels stay neutral ("Level N"); no Engineer/Architect/Veteran tiers unless clearly framed as GITSTREAK ranks | 🟡 | Design §5.7. |
| D-14 | Exploration dimension ships only if it yields a meaningful, explainable signal | 🟡 | P7. |
| D-15 | Progression survives account re-connect of the *same* user; a different user is refused until reset | 🔒 | Tested. |
| D-16 | Local-first V1; no backend; no global rankings/percentiles | 🔒 | Design §1.1, §14. |
| D-17 | Late-arriving/backfilled GitHub data: may change stats, **never** creates retroactive XP; paid awards are never revoked automatically | 🟡 | Document policy for repairing recently finalized weeks (bounded) in P2/P6. |
| D-18 | Weekly reward 7 / 13 / 20 for target 1 / 2 / ≥3; target changes start next Monday; past weeks keep their target (XP and streaks) | 🔒 2026-12-01 | Closes a retroactive-XP hole found in Phase 1. |

---

## 11. Definition of done, budgets and release

### 11.1 Definition of done (every phase)

- [ ] Code and tests change together; `npm test` green on Node 20 and 22 (CI).
- [ ] New/changed behaviour has tests listed in its phase; important ones are **mutation-checked**.
- [ ] `privacy.guard.test.mjs` and `manifest.test.mjs` green (no new host/permission unless deliberately allow-listed in the same change).
- [ ] New DOM ids added to `popup.html`; no inline handlers; dynamic HTML escaped.
- [ ] Invariants §6 intact; new invariants added to this doc.
- [ ] Phase's manual load-unpacked checklist ticked on a real profile.
- [ ] `GITSTREAK-CONTEXT.md` updated in the same change (the drift test fails until files/keys/events/API facts match); "verified vs reasoned" stated in the hand-off; a **Handoff block** (context §0.4) printed at session end.

### 11.2 Budgets (assert in tests where possible)

| Budget | Target | Foundation actual |
|---|---|---|
| Requests per refresh (steady state) | ≤ 2 (calendar GraphQL + last-pushed REST); ≤ 3 with enrichment | 2 |
| Baseline backfill | ≤ 1 request per year of history + O(1) repo pages, paced, capped per run | n/a |
| `progression.sync` (365-day window) | < 10 ms median | ≈ 1.8 ms |
| `snapshot()` | < 5 ms | ≈ 0.7 ms |
| Engines on 10 years of data | < 50 ms | ≈ 7–9 ms |
| `chrome.storage.local` footprint (progression) | < 1 MB at 5 years | 65 KB |
| Popup first paint from cache | no network wait (invariant 5) | holds |
| New runtime dependencies | 0 | 0 |

### 11.3 Release plan

| Version | Contains |
|---|---|
| **1.1.0** | Phases 1–4: tuned economy, background refresh, onboarding + settings, Pulse weekly view + XP toast |
| **1.2.0** | Phase 5: Progress tab V1 |
| **1.3.0** | Phase 6: enrichment + repo-aware XP rules (flagged until budgets proven) |
| **1.4.0** | Phases 7–8: historical baseline, badges, full Progress Engine |
| **1.5.0** | Phase 9: Challenges |
| **2.0.0** (or 1.6) | Phase 10: hardening complete, store-ready |

Each release: bump `manifest.json` + `package.json`, run the manual QA checklist, tag, keep the previous version's
export format importable.

---

## 12. Out of scope (deliberately not building)

- A backend, accounts, cloud sync, leaderboards, public profiles, global percentiles.
- Any write to GitHub (comments, stars, issues, anything).
- A per-commit event store / per-SHA ledger (the day-level and repo×day models replace it).
- Tamper-proofing XP. It is local data the user can edit; XP is motivation, not a credential. Anti-abuse stays at "remove obvious mechanical farming", not adversarial defence.
- Productivity, code-quality or skill scoring; "developer age"; professional rank titles.
- Chrome notifications (would add a permission) — in-popup toasts only for V1.
- Telemetry or crash reporting that leaves the browser.
- Framework/bundler migration.

---

## 13. Glossary

- **Active day** — a UTC date key with contribution count > 0. Ten commits = one active day.
- **Weekly target** — N active days within one ISO week (default 3).
- **Weekly streak** — consecutive ISO weeks that met the target. The current week is *in progress* and never a premature break.
- **Daily streak** — consecutive active days; today with zero is *pending*. Optional, off by default.
- **dayMap** — `{ "YYYY-MM-DD": { count } }`, the data Pulse caches from GitHub's contribution calendar.
- **Ledger** — append-only list of XP awards; the only source of XP. Balance and level are derived.
- **Idempotency key** — stable id of an award (e.g. `weekly-target:2026-W48`); an award with a known key is never paid twice.
- **trackingStartKey** — the first UTC day that may earn XP; set at first sync. Nothing earlier ever pays.
- **High-water mark** — persisted personal best (longest streak), kept even after the data scrolls out of the 12-month window; tracked per weekly target.
- **Coverage** — how much of the needed source data was actually retrieved; drives Verified/Partial/Unavailable labels.
- **Convergent** — overlapping writers produce the same final state because derivation is deterministic and keyed.
- **Repo×day** — the proposed enrichment unit: activity counts per repository per day.
- **Baseline** — the one-time historical assessment at onboarding; produces badges and dimensions, never XP.

---

### Appendix A — File map (target)

```
manifest.json            background.js            popup.html/.css/.js
pulseView.js   projectsView.js   settingsView.js   progressView.js [P5]   challengesView.js [P9]   toast.js
lib/
  github.js  net.js  deviceFlow.js  deviceFlowRunner.js  connection.js  accountData.js  authState.js  scopes.js
  tokenVault.js (only IndexedDB user)  storageAdapter.js  projectStore.js  pulse.js
  refreshRunner.js [P2]  activityDetail.js [P6]  enrichRunner.js [P6]  baselineRunner.js [P7]
  progression/
    dateKeys.js  streaks.js  xp.js  store.js  sync.js            (foundation)
    metrics.js [P5]  history.js [P7]  badges.js [P7]  challenges.js [P9]  migrate.js [P10]
scripts/  run-tests.mjs  simulate-xp.mjs
test/     (32 files today → ~50–60)  helpers/ fakeDom.mjs  fakeIndexedDB.mjs  memoryAdapter.mjs
```

### Appendix B — Immediate next actions (the first week)

0. Put `GITSTREAK-CONTEXT.md` in the repo root (so `context.drift.test.mjs` runs), delete the stale `next.md`, and start every session with the three files + the context §0.5 starter prompt.
1. Load unpacked; run the foundation checklist (Phase 0 residual). **Report back what `gsProgression` contains.**
2. Decide **D-01** (economy), **D-02** (Disconnect keeps XP), **D-03** (existing daily streak), **D-05** (navigation).
3. Implement Phase 1 (rule + copy + docs), re-run the simulation, lock the table.
4. Start Phase 2 (refresh runner) — it unblocks honest XP timing and everything after it.
5. In parallel, run the **Phase 6 spike** on a real token; its answers de-risk Phases 6–9 and settle D-08.
