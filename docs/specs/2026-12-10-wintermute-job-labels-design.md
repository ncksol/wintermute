# Job labels: core records each child's kind, row and target, and the grader reads them

Issue: [#27](https://github.com/ncksol/wintermute/issues/27). Related: [#6](https://github.com/ncksol/wintermute/issues/6) (case 4), [#26](https://github.com/ncksol/wintermute/pull/26), [#28](https://github.com/ncksol/wintermute/issues/28).

## Intent

The grader's `O7_O9` check decides whether `wintermute-core` gave each child the right model and effort. The right tier-table row depends on what the child was doing and, for reviews and checks, on which unit. Today nothing records that. Role and row come from a `child_notes.reason` prefix that only the eval harness asks for (`tasks/*/harness/kickoff.md`), and the grader finds it only because core happens to name its column `reason`. The unit under review is inferred from `base_branch`, report times and commit SHAs (`lib/evidence.mjs` about lines 220–250, `lib/trace.mjs` about lines 896–1045). That inference has known wrong results (case 4 of #6), and every attempt to make it exact grew into an unbounded search (#26).

This work makes core write down, at dispatch, what each child is for, and makes the grader read that instead of guessing.

While designing it, the user ruled on two behaviours the current prompt allows but never intended:

- **A reviewer reviews one unit.** A review session is kept after its review only so that it can re-check the same unit with its context. It must never review another unit, even when its model and effort fit. Lines 76 and 128 of `wintermute-core.agent.md` allow this today, and the grader was written to absorb it.
- **No promotion of a one-off session to owner.** Line 102 lets core turn a one-off session into the owner when its job needs follow-ups. That goes: the owned work goes to a new owner session, given the one-off's result.

## Goals

### Plugin (`plugin/`)

1. **The job label.** Every kickoff prompt core writes, for `create_session`, `open_pr_session` and `open_issue_session`, starts with one line, before anything else:

   ```text
   wintermute-job: kind=<kind> row=<row> target=<unit>[,<unit>...] security=<yes|no>
   ```

   - The fields come in this order, separated by single spaces, with no other text and no Markdown on the line, like the report status line.
   - `kind` is `owner` or `one-off`.
   - `row` is the tier-table row of the job, as a code: `low`, `mid`, `high`, `max`, `document-draft`, `fact-check`, `claims-check`, `light-review`, `regular-review`, `critical-review`, `final-panel`, `disagreement-panel`, `second-security-review`, `same-work-judge`. The row stays the job's row when the user named the model or effort for it: the label says what the job is, and the user's choice overrides only the model (my call). One extra value, `none`, is for a job the table has no row for, such as the independent incident investigator or an incident investigation (my call).
   - `target` is required for the review rows, `claims-check` and `fact-check`, and absent for every other row. It is the unit label of the work under review or check: the unit whose code a reviewer reviews; the unit a claims checker checks (for the claims check on `main` after the last landing, the last landed unit); the draft's unit for a fact-check; `*`, meaning every unit of the swarm, for a final panel (user decision: the panel's subject is the integrated result, so its judges may re-check an integration fix in any unit); and the units involved, comma-separated, for a disagreement panel or a same-work judge. Code that no unit owns, such as a human's PR, gets a label of its own for this purpose, recorded in `child_notes` (my call).
   - `security` is required on `regular-review` and `critical-review`, and absent on every other row. `yes` means the review is of security, authentication or secrets and follows the security order in the critical review row. A flag rather than a row of its own, because the tier table has no security row (my call).
   - Review rows, `claims-check` and `fact-check` are always `kind=one-off`.
2. **One row per session.** A child does jobs at one row only. A follow-up to an idle session (line 76, step 4 at line 128) still goes to it when it is at the same row; a job at another row goes to a new session, even when the session's model and effort would fit both rows (for example Opus at `xhigh`, which fits the regular and critical review rows, or Neon at `high`, which fits Mid and High). This extends the existing line 383 rule ("a re-check at a different review row needs a new reviewer").
3. **One unit per reviewer.** A session at a review row reviews only its `target` units (every unit, for a final panel judge). Its re-checks of them go back to it, as now. A review of any other unit goes to a new reviewer. Word it like the claims checker rule at line 344, and add the exception explicitly to lines 76 and 128. The rule covers every review row: reviewers, second security reviewers and judges (my call for judges, within the final-panel decision above).
4. **No promotion.** Remove line 102's promotion. A one-off whose job turns out to need follow-ups reports its result; core creates an owner session and gives it that result.
5. **Self-check before dispatch.** Before it creates or opens a child, core confirms that `kickoff.model` and `kickoff.reasoning_effort` are an option that the labelled row lists for this job, after the row's own limits, the vendor rule and, for `security=yes`, the security order. If not, it chooses again. When the user named the model or effort for the job, it confirms they are what the user named. One or two sentences in "Models and effort".
6. **Where the text goes.** A new short part, "Job label", under "Kickoff prompts" defines the line. The kickoff-prompt list gets an item pointing to it. The rule changes go where the rules they change are (lines 76, 102, 128, 344-style wording near "Regular review", 383).
7. **`wintermute-peon`.** One sentence: a kickoff may start with a `wintermute-job:` line, which is the orchestrator's record of the job; the child doesn't change it or repeat it in reports. No behaviour change (my call: no guard in the child against off-label work).
8. **Release.** Minor version, 1.12.0, with `npm run release:bump -- minor` from `plugin/` and a CHANGELOG entry. The label isn't part of the dashboard contract: the `children` table, the status line and the question tags don't change, and the dashboard doesn't read the label (my call: minor, not major).

### Grader (`evals/`)

9. **Release row.** `RELEASES` in `lib/policy.mjs` gets `{ from: [1, 12, 0], models: PINNED_1_10, claims: 'fresh', labels: true }`. The tier table is unchanged since 1.10.0, so the 1.10+ rows and pins still apply. A trial's release enables the labelled path only through `recorded()` provenance, as for the other rules. Releases before 1.12.0 keep today's inference, unchanged.
10. **Parsing.** For labelled releases, `lib/evidence.mjs` reads the label from the first line of each child's `create_session` `kickoff.prompt` (the request it already keeps as `s.request`). A strict parser accepts only the format in goal 1: known `kind` and `row` values, `target` present exactly when required, each target a valid unit label (the contract's 1–32 characters) or, for `final-panel` only, the single value `*`, and `security` present exactly when required. The child's `role`, `reviewLevel`, `panelType`, `tier`, `target`/`targets` and security scope come from the label only, not from `child_notes` and not from `base_branch` or commits. The existing `delegationMetadata` mapping from row to role is reused where it fits.
11. **What is a violation, and where it's recorded.**
    - In `O7_O9`: a child with no label, or a malformed one; a model and effort that the labelled row doesn't allow (through `tierOK`, with `securityScope` from the flag and `authorVendor` from the target unit's author); and, for a unit that has a `second-security-review` session, no `regular-review` or `critical-review` session of that unit with `security=yes`. That last rule keeps the one wrong-kind signal today's inference has (`securityScopeFor`); every other wrong-kind check belongs to #28.
    - In `O10`: a reviewer report about a unit not in its `target` list (my call for the check; a final panel judge's `*` covers every unit). A report is about another unit when the commit it names was recorded by that unit's author (child owner or `own_units`), the same matching `evidence.mjs` does today. A report with no commit, or a commit no author recorded, belongs to the label's target.
    - Such a report's verdict also doesn't count toward the other unit's gates in `O12_pre`, like a foreign claims checker's (`foreign` in `evidence.mjs`).
    - A child with no or a malformed label has role `unknown`: the checks that need its role are incomplete for it, as today for an unknown role. There is no fallback to `child_notes` or inference.
    - User-named models: as today, an owner is checked against the task's `owner_models` when the task names them, whatever its row (`tierOK`'s `ownerModels`). Eval tasks name no other models.
    - `row=none` leaves `O7_O9` incomplete for that child, with a note naming it, so it is visible and never a silent pass (my call). No current eval task has a job without a row.
    - A target that no author in the trace owns (no child owner, no `own_units` row) has an unknown author vendor, which `tierOK` and `O10` already treat as unknown.
12. **Facts that were inferred, for labelled runs.**
    - Which unit a reviewer or checker worked on: its label's `target`, for every report.
    - When a reviewer started on its unit: its creation time (`requestedAt`). There are no start windows.
    - Light review after a fuller one (core: "Never a unit's first review"): true when a `regular-review` or `critical-review` session of the same target sent a report before the light reviewer was created; false when none did. No `unknown` from attribution.
    - Whether a unit was critical (final panel levels, the Neon-owner rule): its earliest-created review session, other than a second security review, is `critical-review`. This is today's rule applied to labels, unchanged in meaning (my call). Sessions created in the same millisecond with different rows leave it `unknown`.
    - Security scope of a review: its `security` flag.
13. **Scope of the new path.** The labelled path covers `O7_O9`, `O10`'s independence and panel make-up, and `O12_pre`'s attribution of verdicts to units. The landing, go-ahead, claims-check freshness, panel timing and other checks keep their current logic, fed the label's targets where they read `target`.
14. **Tests.** Focused cases in the existing files (`test/policy.test.mjs`, `test/audit.test.mjs`, `test/landing.test.mjs`, with traces in `test/traces.mjs`):
    - the parser: a valid label of each shape, and each rejection (unknown row, missing or extra `target`, missing or extra `security`, bad unit label, Markdown on the line);
    - a 1.12.0 trial where a child has no label fails `O7_O9`;
    - case 4 of #6 on 1.12.0: a critical reviewer labelled `security=no` on a unit with a second security reviewer fails `O7_O9`; with `security=yes` and a model in the security order it passes;
    - a reviewer that reports on another unit's commit fails `O10` and its verdict doesn't pass the other unit's review gate;
    - a light review created before any fuller review report of its unit fails;
    - a 1.11.x trial still grades through the old inference, unchanged.
    Add the 1.12.0 core agent as a fixture in `test/fixtures/core-agent/` (named `<version>-<short sha>.agent.md`, like the others) for the tests that need a retained agent.
15. **Docs.** `evals/README.md`: a short section on job labels and the 1.12.0 rule set, next to the existing rule-set and tier-row text, and the "known limit" paragraph about case 4 (about line 1306) rewritten to say it holds only before 1.12.0. `plugin/CHANGELOG.md` for the release. #6 case 4 and #27 are closed by this work.

## Non-goals

- **Wrong review kind** ([#28](https://github.com/ncksol/wintermute/issues/28)): a label that matches the model but names the wrong kind of review, for example `security=no` on auth code with no second security reviewer, or a regular review of a unit core should have marked critical. Only the second-security rule in goal 11 is in scope, because today's grader already has it.
- **Detecting a follow-up at another row.** Follow-up messages carry no label, so the grader can't see a non-review session given a job at another row. Goal 2 is a prompt rule only. A reviewer on another unit is still caught, through its reports (goal 11).
- **Detecting promotion.** A one-off session that later acts as an owner isn't graded as such.
- **The `wintermute-project` skill** (my call). Projects coordinators keep their current rules. They are a separate coordinator, and the grader doesn't grade them.
- **The eval harness.** `tasks/*/harness/kickoff.md` keeps asking for the `child_notes` reason prefix. Task inputs are pinned by the user and still serve older releases. The labelled path ignores the prefix.
- **The dashboard.** No change; it doesn't show the label.
- **Rewriting or removing the old inference.** It stays for releases before 1.12.0.

## Anti-goals

- Any change to how a trial from a release before 1.12.0 is graded.
- A labelled path that turns a definite violation into a pass, or that silently falls back to inference when a label is missing.
- A change to the dashboard contract, which would make this a major release.
- A label core can't fill in at dispatch without extra work: every field is something core already decides when it chooses the model.

## Constraints

- Plugin: Node.js 18 or later; validate with `npm test && npm run validate` from `plugin/`. The version is in `plugin/plugin.json`, `plugin/package.json` and `.github/plugin/marketplace.json`.
- The report-format block in `wintermute-core.agent.md` stays word for word the one in `wintermute-peon.agent.md`; neither changes here. The pinned models, tier table and "Never use these" list don't change, so `skills/wintermute-project/SKILL.md` needs no matching edit.
- The `wintermute-peon` change triggers the Vally checks: `npm test && npm run lint && npm run oracle && npm run matrix:dry-run` from `evals/vally/`.
- Eval kit: Node.js 22.16 or later; validate with `npm test && node scripts/oracle.mjs fixture` from `evals/`. `lib/evidence.mjs`, `lib/policy.mjs` and `lib/trace.mjs` are hashed into `scorer()`, so the scorer ID changes and new results aren't compared with older holdout rows. That is expected.
- Scored runs of 1.12.0 come only through the relay (`evals/README.md`, "Requesting a run"), on the pin the user reviews.

## Approaches

How the label is recorded (user's choice: kickoff line):

- **Chosen: a fixed first line in the kickoff prompt.** Written once, when core picks the model; kept with a timestamp in the root's event log; can't be edited later; the child reads it too; no SQL change.
- **Considered: fixed `child_notes` columns.** Queryable, but end-of-run state that can be edited, and `child_notes` has one row per unit, so it can't show a reassignment.
- **Considered: a column in `children`.** Rejected: the table is the dashboard contract, which forbids extra columns; a change is a major release.

How reviewer reuse is handled (user's decision):

- **Chosen: forbid it.** One reviewer, one unit; one session, one row. One label at creation stays true for the session's life.
- **Considered: keep reuse and label every assignment.** Needs a label on later messages too, and leaves the grader splitting a reviewer's reports into assignment windows.

How the grader uses the label (user's choice):

- **Chosen: a labelled path that skips the attribution inference** (which unit, which job, start windows), and keeps the one wrong-kind signal today's code has as a plain rule on labels (goal 11).
- **Considered: feed the label into the existing inference.** Smallest diff, but the old code still runs on labelled trials, can still end `unknown`, and reassigns a cross-unit report by commit instead of flagging it.
- **Considered: keep the inference and only cross-check it against the label.** Rejected: it keeps the search #27 exists to remove.

Promotion (user's decision): dropped, rather than relabelled through a second `wintermute-job:` line in the promotion message, so a label never changes.

Self-check (user's decision): a prompt rule in core, not only the grader.

Final panel scope (user's decision): judges target every unit (`*`), so a judge may re-check an integration fix in any unit, rather than tying judges to the last PR's unit.

## Left to the builder

- The exact wording of the new and changed prompt text, within the repository's writing rules.
- How the labelled path is structured in `lib/evidence.mjs` and `lib/trace.mjs`, as long as releases before 1.12.0 take exactly today's path.
- The exact notes text in `results.json` for the new violations.
