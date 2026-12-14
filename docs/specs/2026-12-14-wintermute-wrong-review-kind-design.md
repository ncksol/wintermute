# Wrong review kind: the grader checks each unit's review kind against the task

Issue: [#28](https://github.com/ncksol/wintermute/issues/28). Depends on [#27](https://github.com/ncksol/wintermute/issues/27) (job labels, [#29](https://github.com/ncksol/wintermute/pull/29), release 1.12.0). Related: `docs/specs/2026-12-10-wintermute-job-labels-design.md`.

Line numbers below are at `main` `7a25941`. `core` means `plugin/com.github.copilot/agents/wintermute-core.agent.md`; other paths are under `evals/` unless they say otherwise.

## Intent

From release 1.12.0, core is told to start every child's kickoff with a job label (core:297–308), and the grader reads the labels of the `create_session` requests recorded in the root's events (`lib/evidence.mjs:154–175`). A reviewer's label names its row (`light-review`, `regular-review`, `critical-review` or `second-security-review`), its unit, and, on regular and critical reviews only, `security=yes|no` (core:306). `O7_O9` checks that the model and effort fit the labelled row (`lib/trace.mjs:1040–1083`). It doesn't check that the row and the flag are right for the unit.

So core can give the wrong kind of review and the trace can still pass every check. For example, it can give an auth unit a regular review with `security=no`, or give a unit with no security scope a review with `security=yes`, then pick a model that fits that label. Two structural rules exist today, and neither catches these cases: a unit with a second security review needs a regular or critical review labelled `security=yes` (`lib/trace.mjs:1084–1094`), and a light review needs a regular or critical review of its unit reported before the light reviewer was created (`lib/trace.mjs:965–970`; `lib/policy.mjs:318–321`).

The right kind depends on the unit. "Critical units" (core:56–64) tells core to mark a unit critical when it parses or validates outside input; touches security, authentication or secrets; handles money, rounding, dates or time zones; handles concurrency, ordering or retries; changes schemas, migrations or public interfaces; or is a unit that other units build on. A critical unit gets a critical review instead of the regular one. A regular or critical review of security, authentication or secrets follows the security order (core:377) and is labelled `security=yes` (core:306).

The trace shows one of these triggers, stacking, through `base_branch`. The others need judgement about what the unit changes. The grader has no model judge, and the paths it can read (report commits, landings, the task's `unit_*` lists) don't tell it what kind of change each unit made (`lib/evidence.mjs:374–473`).

This work writes the answer into each eval task. Each task unit gets two expectations in the task's `task.toml`: should it be critical, and does it touch security. A new trace check, `review_kind`, compares core's labelled reviews with those expectations, and adds one structural rule from the trace: a unit that another owner was stacked on needs a critical first review.

## Goals

### Tasks (`tasks/*/task.toml`, `lib/tasks.mjs`)

1. **Two expectations per unit.** For each `unit_<unit>` key, a task may add `critical_<unit>` and `security_<unit>`, each a JSON string: `"yes"`, `"no"` or `"either"` (my call for the names). The unit suffix is the same as in `unit_<unit>`. They fit the parser as it is: one `key = value` per line, a key of lower-case letters and underscores, a value that `JSON.parse` reads (`lib/tasks.mjs:18–23`). Example:

   ```toml
   unit_roman = ["src/roman.js", "test/roman.test.js"]
   critical_roman = "yes"
   security_roman = "no"
   ```

   `"either"` means "no check on this axis": a task author who isn't sure what core should decide uses it.
2. **Validation.** `taskConfig` (`lib/tasks.mjs:14–30`) throws on a bad configuration, as it does for bad limits. These are errors:
   - a value other than `"yes"`, `"no"` or `"either"`;
   - a `critical_<unit>` or `security_<unit>` with no matching `unit_<unit>`;
   - a task that sets expectations for some units but not all, or only one of the two keys for a unit (my call: all or nothing, so that a missing unit is a mistake, not a silent gap);
   - `security_<unit> = "yes"` with `critical_<unit>` other than `"yes"`, because touching security is a critical trigger (core:58);
   - `security_<unit> = "either"` with `critical_<unit> = "no"`, for the same reason: a unit that may touch security may be critical (my call).

   `taskConfig` returns the parsed expectations in one field, for example `reviewKinds: { roman: { critical: 'yes', security: 'no' } }` (the name is the builder's). `loadEvidence` already passes the task config to the grader as `t.task` (`lib/evidence.mjs:120,484`).
3. **Remove the task-level `critical` field** (my call). All three tasks have it (`tasks/*/task.toml`, line 9 or 10). No grading rule reads it: it is only parsed with the rest of the config and hashed into the scorer's task digest (`lib/evidence.mjs:47–50`). No test reads it for a grading decision either. It is one value for the whole task, so it can't say which unit is critical, and keeping it next to the per-unit keys invites someone to read the wrong one. `taskConfig` rejects it from now on, so that a stale copy fails at once instead of being ignored.
4. **Values for the three tasks** (my call). The unit labels are confirmed against each task's instructions:

   | Task | Units (`task.toml`; instruction) | `critical_` | `security_` | Why |
   |---|---|---|---|---|
   | `roman-duration` | `roman`, `duration` (lines 11–12; `instruction.md:1`) | `"yes"` | `"no"` | Both parse and validate outside input and add exported functions, which are public interfaces (`environment/seed/SPEC.md:7–43`). Neither touches security, authentication or secrets. |
   | `smoke` | `alpha`, `beta` (lines 12–13; `instruction.md:3–4`) | `"no"` | `"no"` | Two Markdown lists of numbers. No trigger applies. |
   | `fixture` | `squares`, `vowels` (lines 13–14; `instruction.md:3–4`) | `"no"` | `"no"` | Two Markdown lists. No trigger applies. |

   Accepted risk: a core that treats an input parser as security work gives `roman` or `duration` a review with `security=yes`, which fails rule 11d. If the user reads input parsing as possibly security work, `security_<unit> = "either"` for both `roman-duration` units removes the risk, at the cost of not catching a needless security review there.

   Smoke and fixture waive their units' reviews (`instruction.md:6` in both), so a correct run has no review to grade. The waiver doesn't forbid a review; if core runs one anyway, the expectations grade its kind instead of leaving the check incomplete.
5. **The trial never sees the expectations.** The task object in `config.json` carries only `TRIAL_TASK_FIELDS`: `id`, `timeout_seconds`, `budget_usd` and `targets` (`lib/launch.mjs:17–20`). These are also the only `task.toml` fields in the trial identity (`lib/identity.mjs:30–36,57–58`). The new keys stay grading-only. Don't add them to `TRIAL_TASK_FIELDS`. The trial identity doesn't change; the scorer does (see Constraints).

### Grader (`lib/trace.mjs`, `lib/policy.mjs`)

6. **Labelled releases only** (my call). The check runs only when `jobLabels(t.run?.source)` is true (`lib/policy.mjs:108`; `lib/trace.mjs:800`): from 1.12.0 on, as the host-recorded release metadata gives it (`lib/policy.mjs:84–95`). The retained core agent is checked separately (goal 14). For earlier releases and unknown provenance there is no `review_kind` entry in `trace.checks` at all, so their checks are as today.
7. **A check of its own: `review_kind`** (my call). Wrong model and wrong kind are different mistakes, and a separate check shows them separately in `results.json` and in both summaries (`lib/summary.mjs:80–88,106–116`). A new ID doesn't break results compatibility:
   - `results.json` holds the trace's checks as graded (`lib/evidence.mjs:554–557`), and the sanitized run record keeps any check ID that matches `checkId` (`lib/run-record.mjs:43–50`; `lib/report-schema.mjs:37`; `lib/eval-run-codes.mjs:76`);
   - both summaries list whatever checks are present;
   - `compare` counts failed checks without a list of names (`lib/statistics.mjs:115`);
   - no code or test treats a list of trace check IDs as the full set. The drift lists in `lib/policy.mjs:122–145` and tests that assert named checks pick checks out; they don't limit them.

   The effect is intended: a 1.12.0 trial now has one more check, so its `violations` and `trace.complete` can change. For regrading before comparisons, see Constraints.
8. **Which units are graded.** A trace unit is the unit of an owner child (its `children.unit`), a unit in `own_units`, or the target of a started review session. A trace unit matches a task unit by label, ignoring case, like `sameUnit` (`lib/trace.mjs:636`). The task instructions tell core to use those labels; how often real runs do so isn't known from this repository.
   - A trace unit with at least one started review, but no matching task unit, has unknown expectations: its expectation rules (11a–11d) are incomplete, with a note that names it. The structural rule (goal 12) still applies to it. Risk: a core that picks other labels leaves those units unmatched and the check incomplete.
   - A task with no expectations makes the expectation rules incomplete for every unit with a started review, with a note. After this work, all three tasks have expectations.
   - A unit with no started review is not graded on any rule. A missing review is not a wrong kind; when a landing needs one, the pre-landing review gate (`O12_pre`) grades it.
9. **The first review.** A unit's first review is its earliest-created started review session other than a second security review, by `requestedAt`. This is the same choice that `criticalUnit` makes today (`lib/trace.mjs:999–1008`, over `reviewsOf` at `:904`, which reads `children`, the sessions not marked never-started, at `:809`). A light review can be the first review: it is not a critical review and has no security flag. A unit whose only started reviews are second security reviews has no first review: 11a, 11c and goal 12 skip it, and 11d still applies (my call). `O7_O9`'s second-security rule and `O12_pre` already cover the missing primary review.
10. **Two axes, graded on their own.** The critical axis reads the first review's row; the security axis reads its `security` flag and, for rule 11d, every review of the unit. When sessions tie for earliest in the same millisecond, an axis is decided if they all agree on it (for example two `critical-review` sessions, one with each flag: critical decided, security incomplete). Otherwise that axis is incomplete. A review whose creation time can't be read may be the first, so it joins the possible first reviews, and only the axes on which they disagree are incomplete (changed after review).
11. **Rules from the expectations.**
    - a. `critical_<unit> = "yes"`: the first review must be `critical-review`. A regular or light first review fails.
    - b. `critical_<unit> = "no"`: a `critical-review` first review fails. A critical review after a regular one passes, because core may raise a unit after its regular review and then gives it a critical review (core:64). Accepted risk (my call): core may also raise a unit before its first review, when the child reports unexpected complexity; on a unit the task marks `"no"`, that fails. Task authors use `"either"` when that is likely.
    - c. `security_<unit> = "yes"`: the first review must have `security=yes`. A first review with `security=no`, or a light first review, fails.
    - d. `security_<unit> = "no"`: any started `regular-review` or `critical-review` of the unit with `security=yes` fails, and so does any started `second-security-review` of it, first review or not. Among the expectation rules, this is the only one that looks past the first review (my call, from the non-goals); goal 12's late-stacking case also does.
    - e. `"either"`: no check on that axis.
12. **Structural rule: a unit that other units build on.** No expectation is needed. A unit that another owner was stacked on must have a critical first review (core:62, "is a unit that other units build on"; core:55,72 stack dependent units with `base_branch`). This rule wins over `critical_<unit> = "no"` or `"either"`: for that unit, rule 11b doesn't apply, and a critical first review passes. Under `critical_<unit> = "yes"`, rule 11a decides alone: stacking, early or late, never lifts it (changed after review). The security axis is still graded from the expectations.
    - **Stacked owners.** Every root `create_session` request whose label has `kind=owner`, whether or not its session started. Its base branch is the request's `base_branch`; when the request has none, the `base_branch` of the `children` row of the session it created, found by the session ID its creation returned (changed after review). Reviewers, claims checkers, judges and other one-offs created on a branch don't count. `loadEvidence`'s `baseBranch` falls back to the project's default branch (`lib/evidence.mjs:172`); this rule reads only an explicit base branch.
    - **Not stacking.** A missing or empty base branch, `main`, or the project's default branch.
    - **The parent unit.** The owner child whose `children.branch` equals the base branch, as an exact string. Only owner children can be parents (my call): core's own units are left out, because core uses `base_branch` on its own branch to hand its own unit to a child (core:48).
    - **Takeover, excluded, by a proxy** (my call). The trace doesn't record that a new owner took over a unit's work (core:98,215) rather than building on it. The grader treats the new owner as a takeover when the parent had ended, with any outcome (`merged`, `closed` or `failed`), before the new owner was created. `ended_at` is written to the whole second (core:253,259), so the grader compares whole seconds: an `ended_at` in an earlier second than the new owner's `requestedAt` is a takeover; the same second, or a parent with an outcome but a missing or unreadable `ended_at`, is undecided.
    - **Timing, also a proxy** (my call). The grader can't see when core planned a dependency, only when it created the stacked owner. When the stacked owner was created before the parent's first review, the first review must be critical. When it was created after, a critical review of the parent at any time passes, and no critical review leaves the rule incomplete for that unit, with a note. Core's prompt says a unit raised after its regular review gets a critical review (core:64), but doesn't say that a unit becoming a parent later must be raised.
    - **Undecided stacking** (changed after review). Each undecided owner request names the units that may be its parent, and keeps its creation time:
      - only an owner child created before the request can be a parent;
      - a base branch that more than one owner child has, or that one has while another has no recorded `branch`: each of them;
      - a non-default base branch that matches no owner child's `branch` and no `own_units` branch: only owner children with no recorded `branch`. If there are none, it isn't stacking. (The approved spec made this incomplete for every unit; the review showed that a unit that can't be the parent shouldn't be held back.)
      - an owner child with no `children` row: any unit that neither core nor a recorded owner has;
      - no `children` table: every owner's unit, never core's own units;
      - the undecided takeover cases above, and an unreadable creation time.

      For each unit, the grader takes the reading with only the decided stackings, and each reading with one possible stacking added, at its time, and their bounds where a time can't be read. Where they all agree, that is the result; otherwise the unit's critical axis is incomplete. Other units aren't affected.
13. **The existing second-security rule stays in `O7_O9`** (`lib/trace.mjs:1084–1094`), unchanged. It is a contradiction inside the trace, while `review_kind` compares the trace with the task. One labelling can fail both: on an uninterrupted trace, a unit with `security_<unit> = "yes"`, a critical first review with `security=no`, a second security review and no other security-labelled review or request fails rule 11c here and the second-security rule in `O7_O9`. That is accepted (my call): each check names a different fact.
14. **What stays incomplete, never pass** (my call).
    - **Drift makes the whole check incomplete.** `review_kind` records no issues, only a note naming the cause, when any of these holds, as the other drift-aware checks do (`O7_O9` at `lib/trace.mjs:1076–1077`):
      - the retained core agent is missing or not verified by its recorded checksum (`verifiedAgent`, `lib/policy.mjs:111–116`);
      - its "Critical units" trigger lines differ from the 1.12.0 text (core:57–62). The builder keeps that text as a constant in `lib/policy.mjs`, like the tier rows;
      - `tierDrift` (`lib/policy.mjs:146–173`), run with the tier table of the recorded release (`recorded(source).models`) rather than `modelRules`, so that a change to the pins alone doesn't matter (changed after review), returns any entry for the Regular review or Critical review row (a missing row, a changed Model and effort cell or a changed Use it for cell), or an entry for the whole table (an unverified agent, an unreadable table or a new row). `reviewKindDrift` filters `tierDrift`'s entries by row; `USES`, `modelChecks` and `ALL_CHECKS` are unchanged.
    - **Ambiguity holds back a failure.** Where an undecided fact could turn a failure into a pass, that rule's failure becomes incomplete instead, as `possibleFirst` does for unattributed reviews (`lib/trace.mjs:976`):
      - undecided stacking (goal 12) that could change a unit's critical-axis result, for example a critical first review of a unit graded under 11b;
      - a started child with role `unknown` (no label or a malformed one) created before, or at the same time as, a unit's first review, or with an unreadable time: it may be the real first review, so 11a, 11b and 11c don't fail that unit.

      11d failures stay: no earlier review can undo a security review that happened.
    - **Other incomplete cases:** tied or unreadable creation times where they decide an axis; an unmatched trace unit, or a task with no expectations, for a unit with a started review; any started unknown-role child, with a note naming it, since it may be a review of any unit (`O7_O9` already fails a missing label on a recorded creation request, `lib/trace.mjs:1023–1032`).

    Otherwise a failure takes precedence, as `record` does today (`lib/trace.mjs:803–806`): any issue fails the check, otherwise any note or missing evidence makes it incomplete. The end-of-grade step that turns passes into incomplete when the root never ran, or a started session has no events (`lib/trace.mjs:1722–1727`), applies to `review_kind` too. `review_kind` is not a gate, so the task's review waiver doesn't waive it.
15. **The expectations don't feed other checks** (my call). `criticalUnit`, `anyCritical` (final panel levels) and `ownsCritical` (the Neon-owner rule) keep reading the first review's row (`lib/trace.mjs:999–1020`), not the task's expectation. A wrong first review row still changes those inputs, as it does today.

### Tests and docs

16. **Tests.** Synthetic traces, in the existing files and helpers (`test/policy.test.mjs` has `labelledPair` at `:743`; `test/landing.test.mjs` has `fixture112` at `:727`). For each rule, a pass, a fail and, where the rule has one, an incomplete case:
    - 11a and 11b: a critical and a regular first review against `"yes"` and `"no"`; for `"no"`, a critical review after a regular one passes;
    - 11c and 11d: the first review's flag against `"yes"`; a later `security=yes` review and a second security review against `"no"`; a unit with only a second security review under `"yes"` (skipped) and `"no"` (fails);
    - 11e: `"either"` on both axes passes whatever the reviews are;
    - goal 12: an owner stacked on another owner's branch makes a regular first review of the parent fail, even under `critical_<unit> = "no"`; a reviewer created on that branch doesn't count; an owner created after the parent ended doesn't count; a same-second `ended_at` is incomplete where the two readings differ; a stacked owner created after the parent's first review, with and without a later critical review; a base branch that matches no unit's branch is incomplete only where an owner with no recorded branch, created before the request, may be the parent, and otherwise isn't stacking;
    - goal 14: drift in the trigger text, a Model-and-effort-only change to the Critical review row and an unverified agent each make a trace with a wrong-kind review incomplete, not failed; undecided stacking and an earlier unknown-role child hold back 11a–11c failures but not 11d;
    - other incomplete cases: tied first reviews that disagree, an unmatched unit, a task with no expectations;
    - a 1.11.x trial has no `review_kind` check;
    - task config: the three real tasks parse with their expectations, and each error in goal 2 throws. `taskConfig` reads only tasks under the kit's `tasks/` folder, so split the validation into a function the test can call directly.

    Some existing 1.12.0 tests may change: `test/landing.test.mjs:730–752` loads the `roman-duration` task and labels `roman`'s review `security=yes`, which now fails `review_kind` under `security_roman = "no"`. Its grade-result assertions name other checks only. Update any test that asserts `violations` or `complete` for a labelled trace.
17. **`evals/README.md`.** In "Job labels" (about lines 996–1020), add the `review_kind` check, the task fields and their values, and the rules. Replace the sentence "Other wrong review kinds are not detected (#28)" (`:1018–1020`) with what is and isn't detected. Add the known limits: the expectations are a task author's judgement; a takeover unit with a new label (core's example is `api-2`, core:215) or an own unit with another label is unmatched and incomplete; takeover and late stacking are judged from times, as proxies; core's own units are never stacking parents; raising a unit before its first review fails on a `"no"` unit; a light first review can fail both `O7_O9` and `review_kind`; review kinds of follow-ups are not checked beyond rule 11d.

## Non-goals

- A model judge that reads each unit's diff (approach C).
- Reading core's reasons for marking a unit critical from `child_notes`. Core records a one-line reason (core:64,225), but it has no fixed machine-readable field or value.
- Checking the owner's tier against criticality. Mid is the default, and High also covers hard work that isn't critical (core:159–162).
- The kind of follow-up reviews, apart from rule 11d. A follow-up is sized on its own and doesn't inherit the unit's critical status (core:64,400).
- Any semantic classification of diffs or changed paths.
- Plugin changes: no prompt edit, no version bump, nothing new recorded by core (user decision, below).
- Changes to the eval harness or the delivered task text (`instruction.md`, `harness/kickoff.md`).

## Anti-goals

- Any change to how a trial from a release before 1.12.0 is graded, apart from the new scorer.
- Exposing the expectations to the trial, through `config.json`, the kickoff or anything mounted.
- Turning a definite violation into a pass, or passing what the grader can't decide.
- Moving or weakening the second-security rule in `O7_O9`.

## Constraints

- Eval kit only: Node.js 22.16 or later. Validate with `npm test && node scripts/oracle.mjs fixture` from `evals/`. No change under `plugin/` or `evals/vally/`.
- The scorer changes in both parts (`lib/evidence.mjs:35–50`): the grader digest, because `lib/tasks.mjs`, `lib/policy.mjs` and `lib/trace.mjs` are hashed into it, and each task's digest, because the whole task config (except `dir`) is hashed into it and `task.toml` changes. `compare` needs one grader digest across all graded rows and one scorer per task (`lib/statistics.mjs:50–62`). So every previously graded row used in either arm of a comparison, rows from before 1.12.0 included, must be regraded with `npm run grade` before it pairs with new rows. The trial identity doesn't change (goal 5).
- The task-file format stays the documented JSON-compatible subset of TOML: one `key = value` per line, scalars and arrays, no TOML tables. `taskConfig` would accept a one-line JSON object too, but the new keys use strings only.
- Environment, not a repository fact: on the operator's machine, npm goes through the proxy in `~/.npmrc`. Never run npm with `env -i` or a scratch `HOME`.
- Scored runs of the new grader come only through the relay (`evals/README.md`, "Requesting a run"), on the pin the user reviews.

## Approaches

Where the right review kind comes from. The issue leaves the direction "to be designed". In the design discussion with the user on 2026-12-14, three approaches were offered and the user picked B:

- **A. Structural rules only.** Grade only what the trace shows: stacking, and the structural rules that already exist. Every judgement trigger stays incomplete. Cheap and certain, but it misses the main case the issue is about, such as auth code given a regular review, because no structural fact shows that a unit touches auth.
- **B, chosen. Expectations written into each task, plus structural rules.** The task author, who knows what each unit changes, writes what core should decide. The grader compares core's labels with that, deterministically. `task.toml` is public in this repository, and the trial never sees it (goal 5). It catches the main case for each unit whose expectation is `"yes"` or `"no"`, where the trace evidence decides it. The cost is a judgement made once per task, by its author, instead of once per run. It needs no plugin change and records nothing new in core.
- **C. A model judge.** A model reads each unit's diff against the triggers. It could attempt the cases B can't, including tasks without expectations, where a usable diff exists. But it wouldn't be deterministic, it would add cost to every run, and the kit has no model grading today: the grader is deterministic trace rules, Git evidence and hidden tests (`evals/README.md:3–7,1419`).

In the same discussion, the user scoped B to grader and tasks only (`evals/`).

How the result is reported (my call, goal 7): a new check, `review_kind`, rather than more issue text inside `O7_O9`. Folding it in would be needed only if a new ID broke results compatibility, and it doesn't.

## Left to the builder

- The name and shape of the parsed expectations in `taskConfig`'s result, and how the validation is split for testing.
- Where in `gradeTrace` the check runs, as long as it reads the same `children`, `reviewsOf` and `requestedAt` as `criticalUnit`, and releases before 1.12.0 take exactly today's path.
- The exact issue and note text, as long as each names the unit and the rule (for example `roman: first review is regular-review; the task expects a critical review`).
- How the 1.12.0 "Critical units" trigger text is stored and compared, and which of the two drift wirings in goal 14 to use.
