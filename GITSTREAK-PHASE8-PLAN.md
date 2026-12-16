# GITSTREAK — Phase 8 Build Plan (Progress engine completion, no new XP)

> **Status:** built (browser check pending) · **Parent:** `GITSTREAK-BUILDING-PLAN.md` §7 Phase 8 · **Builds on:** Phase 6 (`gsActivityDetail`) and Phase 7 (`gsHistory`).

## 1. Goal
Make every number on the Progress tab explained, and replace the "Coming later" placeholder with something real: what the user's **tracked projects** show. Start collecting the one piece of evidence Project Comeback needs, so it can be judged on real data later.

## 2. Decisions
- **D-27 — no `progressStats` snapshot cache.** The plan asked for a derived, versioned cache. Measured: Progress metrics for 15 years of days take a few ms, the project view for 200 repos well under 25 ms, history facts for 19 years under 50 ms (budget tests assert it). A cache adds a staleness bug class (stale numbers after an import, reset or rule change) for no measured gain, so it is **deferred until a budget test fails**. Incremental computation is satisfied the same way: nothing recomputes more than the current windows.
- **D-28 — Project Comeback XP is split from Phase 8.** The rule needs a repo to be quiet for 45 observed days, which cannot be verified in the owner's browser for weeks. Phase 8 ships the **observation recorder** (`gsRepoMemory`, no XP) so the evidence accumulates from today. The XP rule (+15, once per repo per quiet spell, at most one per ISO week, provisional) is **Phase 8b**, judged against the recorded data.
- **D-29 — project activity wording.** "Most active" = most commits GitHub attributed to the user in the observed 14 days among **tracked** repos. Stars, size and quality are never inputs. Quiet repos read "N days since the last commit we saw" or "none seen in N observed days", only over days that were actually watched; nothing says dead, abandoned or inactive.
- **D-30 — the metric contract is code, not prose.** `lib/progression/metricContract.js` registers each metric with definition, range, source, kind, completeness, calculation version (and numerator/denominator for rates). The view renders "About these numbers" from it. A test fails if a `data-metric` in `popup.html` is unregistered, if a registered metric is not shown, or if an entry is missing a field.
- Shipping (releases) and badges stay on the History card: no account we can reach has a release, so a Shipping section would be an empty promise. First-release XP stays deferred (D-22). The challenge slot waits for Phase 9; the placeholder card is gone.

## 3. What was built
| Slice | Files | Tests |
|---|---|---|
| 8.1 Contract | `lib/progression/metricContract.js`, `data-metric` markers in `popup.html` | `metricContract.test.mjs` (6) |
| 8.2 Recorder | `lib/repoMemory.js` (pure), `lib/enrichRunner.js` writes `gsRepoMemory`, `lib/accountData.js` wipes it | `repoMemory.test.mjs` (9), 3 added to `enrichRunner.test.mjs` |
| 8.3 Project activity | `lib/progression/projectActivity.js` (pure) | `projectActivity.test.mjs` (12, includes the three budgets) |
| 8.4 UI | `progressView.js` Projects card + "About these numbers", `popup.html`, `popup.css` | 6 added to `progressView.integration.test.mjs` |

## 4. `gsRepoMemory`
`{schemaVersion:1, connectionId, viewerId, updatedAt, records:{ "<repoId>": {observedFromKey, observedThroughKey, lastActiveKey|null} }}`. Tracked repos only (≤ 200), ids and dates only, no name. Overlapping or adjacent enrichment windows extend one record; a window that does not touch the previous one **restarts** it, so quiet days are never guessed across a gap. Deleted when repo-aware XP is switched off and on Disconnect.

## 5. Exit criteria
No placeholder card left on Progress; every shown number has a registered definition (test); partial data is labelled; budgets asserted; no XP rule changed (`RULES_VERSION` stays 3).

## 6. Deferred
Project Comeback XP (8b, needs recorded data), first-release XP and Shipping section (need a release-bearing account), snapshot cache (D-27), challenge summary (Phase 9).
