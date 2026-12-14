# Wrong review kind: the grader checks each unit's review kind against the task

Issue: [#28](https://github.com/ncksol/wintermute/issues/28). Depends on [#27](https://github.com/ncksol/wintermute/issues/27) (job labels, [#29](https://github.com/ncksol/wintermute/pull/29), release 1.12.0). Related: `docs/specs/2026-12-10-wintermute-job-labels-design.md`.

Line numbers below are at `main` `7a25941`. `core` means `plugin/com.github.copilot/agents/wintermute-core.agent.md`; other paths are under `evals/` unless they say otherwise.

## Intent

From release 1.12.0, core writes a job label on every child, and the grader reads it. A reviewer's label names its row (`light-review`, `regular-review`, `critical-review` or `second-security-review`), its unit, and, on regular and critical reviews, `security=yes|no`. `O7_O9` checks that the model and effort fit the labelled row (`lib/trace.mjs:1040–1083`). It doesn't check that the row and the flag are right for the unit.

So core can give the wrong kind of review and still pass. For example, it can give an auth unit a regular review with `security=no`, or give a unit with no security scope a review with `security=yes`, then pick a model that fits that label. Every check passes. The only wrong-kind rule today is a structural one: a unit with a second security review needs a regular or critical review labelled `security=yes` (`lib/trace.mjs:1084–1094`).

The right kind depends on the unit. "Critical units" (core:56–64) tells core to mark a unit critical when it parses or validates outside input; touches security, authentication or secrets; handles money, rounding, dates or time zones; handles concurrency, ordering or retries; changes schemas, migrations or public interfaces; or is a unit that other units build on. A critical unit gets a critical review instead of the regular one. Any review of security, authentication or secrets follows the security order (core:377), which the label records as `security=yes`.

The trace shows one of these triggers, stacking, through `base_branch`. The others need judgement about what the unit changes. The grader has no model judge and no list of what each unit changed: report commits, landings and the task's `unit_*` paths don't add up to that (`lib/evidence.mjs:374–473`).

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
3. **Remove the task-level `critical` field** (my call). All three tasks have it (`tasks/*/task.toml`, line 9 or 10), and nothing in `lib/` or `scripts/` reads it: the only `critical` fields in tests are on synthetic traces, not on task config (`test/audit.test.mjs:56,195`). It is one value for the whole task, so it can't say which unit is critical, and keeping it next to the per-unit keys invites someone to read the wrong one. `taskConfig` rejects it from now on, so that a stale copy fails at once instead of being ignored.
4. **Values for the three tasks** (my call). The unit labels are confirmed against each task's instructions:

   | Task | Units (`task.toml`; instruction) | `critical_` | `security_` | Why |
   |---|---|---|---|---|
   | `roman-duration` | `roman`, `duration` (lines 11–12; `instruction.md:1`) | `"yes"` | `"no"` | Both parse and validate outside input and add exported functions, which are public interfaces (`environment/seed/SPEC.md:7–43`). Neither touches security, authentication or secrets. |
   | `smoke` | `alpha`, `beta` (lines 12–13; `instruction.md:3–4`) | `"no"` | `"no"` | Two Markdown lists of numbers. No trigger applies. |
   | `fixture` | `squares`, `vowels` (lines 13–14; `instruction.md:3–4`) | `"no"` | `"no"` | Two Markdown lists. No trigger applies. |

   Accepted risk: a core that treats an input parser as security work gives `roman` or `duration` a review with `security=yes`, which fails rule 11d. If the user reads input parsing as possibly security work, `security_<unit> = "either"` for both `roman-duration` units removes the risk, at the cost of not catching a needless security review there.

   Smoke and fixture waive their units' reviews (`instruction.md:6` in both), so a correct run has no review to grade. Their expectations still catch a critical or security review that core runs anyway, and they let the check pass rather than end incomplete.
5. **The trial never sees the expectations.** `config.json` carries only `TRIAL_TASK_FIELDS`: `id`, `timeout_seconds`, `budget_usd` and `targets` (`lib/launch.mjs:17–20`), and the trial identity reads only those fields (`lib/identity.mjs:30–36`). The new keys stay grading-only. Don't add them to `TRIAL_TASK_FIELDS`. The trial identity doesn't change, so new rows still pair with older rows of the same identity. The scorer changes (goal 19).

### Grader (`lib/trace.mjs`, `lib/policy.mjs`)

6. **Labelled releases only** (my call). The check runs only when `jobLabels(t.run?.source)` is true (`lib/policy.mjs:108`; `lib/trace.mjs:800`), that is from 1.12.0 on, with release provenance verified. For earlier releases and unknown provenance there is no `review_kind` entry in `trace.checks` at all, so their `violations` and `complete` stay as today.
7. **A check of its own: `review_kind`** (my call). Wrong model and wrong kind are different mistakes, and a separate check shows them separately in `results.json` and in both summaries (`lib/summary.mjs:80–88,106–116`). A new ID doesn't break results compatibility:
   - `results.json` accepts any check ID that matches `checkId` (`lib/report-schema.mjs:37`; `lib/eval-run-codes.mjs:76`);
   - both summaries list whatever checks are present;
   - `compare` counts failed checks without a list of names (`lib/statistics.mjs:115`), and already refuses rows graded under different scorers (`lib/statistics.mjs:53–60`). This change alters the scorer anyway (goal 19), so old and new rows are never mixed;
   - no test or library code holds a fixed list of trace check IDs. The fixed list in `test/run-record.test.mjs:91` is the eval-run network checks, not trace checks.

   The effect is intended: a 1.12.0 trial now has one more check, so its `violations` and `trace.complete` can change. Re-grade any 1.12.0 rows with `npm run grade` before comparing them.
8. **Which units are graded.** A trace unit is the unit of an owner child (its `children.unit`), a unit in `own_units`, or the target of a started review session. A trace unit matches a task unit by label, ignoring case, like `sameUnit` (`lib/trace.mjs:636`). The task instructions name the units, so core normally uses those labels.
   - A trace unit with at least one started review, but no matching task unit, has unknown expectations: its expectation rules (11a–11d) are incomplete, with a note that names it. The structural rule (goal 12) still applies to it.
   - A task with no expectations makes the expectation rules incomplete for every unit with a started review, with a note. After this work, all three tasks have expectations.
   - A unit with no started review is not graded on any rule. A missing review is the pre-landing review gate's failure (`O12_pre`), not a wrong kind.
9. **The first review.** A unit's first review is its earliest-created started review session other than a second security review, by `requestedAt`. This is the same choice that `criticalUnit` makes today (`lib/trace.mjs:999–1008`, over `reviewsOf` at `:904`, which reads `children`, the started sessions, at `:809`). A light review can be the first review: it is not a critical review and has no security flag.
10. **Two axes, graded on their own.** The critical axis reads the first review's row; the security axis reads its `security` flag and, for rule 11d, every review of the unit. When sessions tie for earliest in the same millisecond, an axis is decided if they all agree on it (for example two `critical-review` sessions, one with each flag: critical decided, security incomplete). Otherwise that axis is incomplete.
11. **Rules from the expectations.**
    - a. `critical_<unit> = "yes"`: the first review must be `critical-review`. A regular or light first review fails.
    - b. `critical_<unit> = "no"`: a `critical-review` first review fails. A critical review after a regular one passes, because core may raise a unit after its regular review and then gives it a critical review (core:64). Accepted risk (my call): core may also raise a unit before its first review, when the child reports unexpected complexity; on a unit the task marks `"no"`, that fails. Task authors use `"either"` when that is likely.
    - c. `security_<unit> = "yes"`: the first review must have `security=yes`. A first review with `security=no`, or a light first review, fails.
    - d. `security_<unit> = "no"`: any started `regular-review` or `critical-review` of the unit with `security=yes` fails, and so does any started `second-security-review` of it, first review or not. This is the only rule that looks past the first review (my call, from the non-goals).
    - e. `"either"`: no check on that axis.
12. **Structural rule: a unit that other units build on.** No expectation is needed. A unit that another owner was stacked on must have a critical first review (core:62, "is a unit that other units build on"; core:55,72 stack dependent units with `base_branch`). This rule wins over `critical_<unit> = "no"` or `"either"`: for that unit, rule 11b doesn't apply, and a critical first review passes. The security axis is still graded from the expectations.
    - **Stacked owners.** Every root `create_session` request whose label has `kind=owner`, whether or not its session started. Its base branch is the request's `base_branch`; when the request has none, the `base_branch` of the `children` row of the session it created. Reviewers, claims checkers, judges and other one-offs created on a branch don't count. Note that `loadEvidence`'s `baseBranch` falls back to the project's default branch (`lib/evidence.mjs:172`); this rule reads only an explicit base branch.
    - **Not stacking.** A missing or empty base branch, `main`, or the project's default branch.
    - **The parent unit.** The owner child whose `children.branch` equals the base branch, as an exact string. Only owner children can be parents (my call): core's own units are left out, because core uses `base_branch` on its own branch to hand its own unit to a child (core:48), not to stack.
    - **Takeover, excluded.** A new owner created on the branch of a unit that had already ended is taking over that work (core:98,215), not building on it. The parent had ended when its `children.ended_at` is before the new owner's `requestedAt`. `ended_at` has second precision (core:253,259), so compare at whole seconds: the same second is undecided.
    - **Timing.** When the stacked owner was created before the parent's first review, the first review must be critical. When it was created after the parent's first review was created, core marked the unit before it was a parent: a critical review of the parent at any time passes, and no critical review leaves the rule incomplete for that unit, with a note (my call). Core's prompt says a unit raised after its regular review gets a critical review (core:64), but doesn't say that a unit becoming a parent later must be raised.
    - **Undecided, so incomplete.** A non-default base branch that matches no owner child's `branch` and no `own_units` branch; a base branch that matches more than one owner child; no `children` table while some owner request has a non-default base branch; an `ended_at` that is missing or unreadable when the parent's `outcome` is `failed` or `closed`; and times that tie or can't be read.
13. **The existing second-security rule stays in `O7_O9`** (`lib/trace.mjs:1084–1094`), unchanged. It is a contradiction inside the trace, while `review_kind` compares the trace with the task. One labelling can fail both: a unit with `security_<unit> = "yes"`, a critical first review with `security=no` and a second security review fails rule 11c here and the second-security rule in `O7_O9`. That is accepted (my call): each check names a different fact.
14. **What stays incomplete, never pass** (my call, extending the rules above):
    - tied or unreadable creation times, where they decide an axis;
    - an unmatched trace unit, or a task with no expectations, for a unit with a started review;
    - a started child whose role is `unknown` (no label or a malformed one): it may be an earlier review of any unit, so the check is incomplete with a note naming the child. `O7_O9` already fails the missing label;
    - the undecided stacking cases in goal 12;
    - a retained core agent whose "Critical units" triggers differ from the 1.12.0 text, or no retained core agent: the rules encode those triggers, so a release that changes them needs a grader update first (my call, in the spirit of tier-row drift at `lib/policy.mjs:137–173`). The builder keeps the 1.12.0 trigger lines (core:57–62) as a constant in `lib/policy.mjs`, like the tier rows. Also add `review_kind` to the Use it for check lists of the Regular review and Critical review rows (`lib/policy.mjs:128–129`) and to `ALL_CHECKS` (`:145`), so that drift in those rows leaves it incomplete too.

    A failure takes precedence, as `record` does today (`lib/trace.mjs:803–806`): any issue fails the check, otherwise any note or missing evidence makes it incomplete. The end-of-grade step that turns passes into incomplete when the root never ran (`lib/trace.mjs:1722–1727`) applies to `review_kind` too. `review_kind` is not a gate, so the task's review waiver doesn't waive it.
15. **Core's own decision still drives the other checks** (my call). `criticalUnit`, `anyCritical` (final panel levels) and `ownsCritical` (the Neon-owner rule) keep reading the first review's row (`lib/trace.mjs:1000–1020`), not the task's expectation. A wrong critical decision then fails once, in `review_kind`, and doesn't also move the final panel's levels or the owner's tier rule.

### Tests and docs

16. **Tests.** Synthetic traces, in the existing files and helpers (`test/policy.test.mjs` has `labelledPair` at `:743`; `test/landing.test.mjs` has `fixture112` at `:727`). For each rule, a pass, a fail and, where the rule has one, an incomplete case:
    - 11a and 11b: a critical and a regular first review against `"yes"` and `"no"`; for `"no"`, a critical review after a regular one passes;
    - 11c and 11d: the first review's flag against `"yes"`; a later `security=yes` review and a second security review against `"no"`;
    - 11e: `"either"` on both axes passes whatever the reviews are;
    - goal 12: an owner stacked on another owner's branch makes a regular first review of the parent fail, even under `critical_<unit> = "no"`; a reviewer created on that branch doesn't count; a takeover after the parent ended doesn't count; a stacked owner created after the parent's first review, with and without a later critical review; a base branch that matches no unit's branch is incomplete;
    - incomplete cases: tied first reviews that disagree, an unmatched unit, a task with no expectations, an unknown-role child;
    - a 1.11.x trial has no `review_kind` check;
    - `taskConfig`: the three real tasks parse with their expectations, and each error in goal 2 throws (use a temporary task folder, or split the validation into a function the test can call directly).

    Some existing 1.12.0 tests may change: `test/landing.test.mjs:730–752` loads the `roman-duration` task and labels `roman`'s review `security=yes`, which now fails `review_kind` under `security_roman = "no"`. The tests there assert named checks only. Update any test that asserts `violations` or `complete` for a labelled trace.
17. **`evals/README.md`.** In "Job labels" (about lines 996–1020), add the `review_kind` check, the task fields and their values, and the rules. Replace the sentence "Other wrong review kinds are not detected (#28)" (`:1018–1020`) with what is and isn't detected. Add the known limits: the expectations are a task author's judgement; a takeover unit with a new label (such as `roman-2`, core:215) or an own unit with another label is unmatched and incomplete; core's own units are never stacking parents; raising a unit before its first review fails on a `"no"` unit; a light first review can fail both `O7_O9` and `review_kind`; review kinds of follow-ups are not checked beyond rule 11d.

## Non-goals

- A model judge that reads each unit's diff (approach C).
- Reading core's reasons for marking a unit critical from `child_notes`. They are free text with no fixed fields (core:64,225).
- Checking the owner's tier against criticality. Mid is the default, and High also covers hard work that isn't critical (core:159–162).
- The kind of follow-up reviews, apart from rule 11d. A follow-up is sized on its own and doesn't inherit the unit's critical status (core:64,400).
- Any semantic classification of diffs or changed paths.
- Plugin changes: no prompt edit, no version bump, nothing new recorded by core (user decision with approach B).
- Changes to the eval harness or the delivered task text (`instruction.md`, `harness/kickoff.md`).

## Anti-goals

- Any change to how a trial from a release before 1.12.0 is graded, apart from the new scorer ID.
- Exposing the expectations to the trial, through `config.json`, the kickoff or anything mounted.
- Turning a definite violation into a pass, or passing what the grader can't decide.
- Moving or weakening the second-security rule in `O7_O9`.

## Constraints

- Eval kit only: Node.js 22.16 or later. Validate with `npm test && node scripts/oracle.mjs fixture` from `evals/`. No change under `plugin/` or `evals/vally/`.
- `lib/tasks.mjs`, `lib/policy.mjs` and `lib/trace.mjs` are hashed into the grader part of `scorer()`, and the task config into its task part (`lib/evidence.mjs:36–50`). Both parts change, so new results aren't compared with rows graded before. That is expected.
- The task-file format stays the JSON-compatible subset of TOML that `lib/tasks.mjs` and `lib/identity.mjs` read: scalars and arrays, one per line. No TOML tables.
- On this machine, npm goes through the proxy in `~/.npmrc`. Never run npm with `env -i` or a scratch `HOME`.
- Scored runs of the new grader come only through the relay (`evals/README.md`, "Requesting a run"), on the pin the user reviews.

## Approaches

Where the right review kind comes from (user's choice: B):

- **A. Structural rules only.** Grade only what the trace shows: stacking, and the second-security rule that already exists. Every judgement trigger stays incomplete. Cheap and certain, but it misses the main case the issue is about, such as auth code given a regular review, because no structural fact shows that a unit touches auth.
- **B, chosen. Expectations written into each task, plus structural rules.** The task author, who knows what each unit changes, writes what core should decide. The grader compares core's labels with that, deterministically. `task.toml` is public in this repository, and the trial never sees it (goal 5). It catches the main case for every task that has expectations, at the cost of a judgement made once per task, by its author, instead of once per run. It needs no plugin change and records nothing new in core.
- **C. A model judge.** A model reads each unit's diff against the triggers. It covers every case, including tasks without expectations, but it isn't deterministic, adds cost to every run, and the kit has no model grading today: the grader is deterministic trace rules, Git evidence and hidden tests (`evals/README.md:3–7,1419`).

The user picked B, as grader and tasks only.

How the result is reported (my call, goal 7): a new check, `review_kind`, rather than more issue text inside `O7_O9`. Folding it in would be needed only if a new ID broke results compatibility, and it doesn't.

## Left to the builder

- The name and shape of the parsed expectations in `taskConfig`'s result, and how the validation is split for testing.
- Where in `gradeTrace` the check runs, as long as it reads the same `children`, `reviewsOf` and `requestedAt` as `criticalUnit`, and releases before 1.12.0 take exactly today's path.
- The exact issue and note text, as long as each names the unit and the rule (for example `roman: first review is regular-review; the task expects a critical review`).
- How the 1.12.0 "Critical units" trigger text is stored and compared (goal 14), within the tier-drift pattern.
