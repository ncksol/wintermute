# Scored eval runs on request, through a relay

Date: 2026-12-10. Status: design, not built.

## Intent

The user, or an agent working for the user, should be able to start a scored eval
run ad hoc: on the current head of `main`, or on the current head of a branch
that is about to merge to `main`, as an end-to-end test that includes the scored
eval. Today only the user can start one, by signing in as `alan-purring` and
dispatching the holdout's `eval` workflow by hand with a full SHA.

The agents that develop Wintermute are the agents being scored. They must never
see the private holdout (`alan-purring/wintermute-holdout`): its hidden tests and
reference solutions, its baselines and results, its run logs or its evidence
artifacts. They already see what is public: the report comment that `eval-run`
posts to `ncksol/wintermute`.

The repository is moving away from pull requests, so a run must work without a PR.

## Goals

- One command, run by the user or by an agent, starts a scored (`trials`) or
  infrastructure (`check`) run on the current head of `main` or of a named branch
  of `ncksol/wintermute`.
- The requester can find out what happened to its request without holdout
  access: refused (and why), queued, running, or finished, and which stage
  failed when there is no report.
- The requester reads the result from a public comment on a locked tracking
  issue in `ncksol/wintermute`.
- Spend is bounded: one eval at a time, at most 10 admitted scored trials per UTC
  day, and at most 20 relay dispatches of any kind per UTC day.
- Nothing an agent can reach (a credential, a repository it can write, a log or
  artifact it can read) gives it access to the holdout's contents, logs or
  artifacts, or to the relay's secret.

## Non-goals

- Changing the Wintermute agents (`wintermute-core`, `wintermute-peon`) or the
  plugin so that they run this before merging. The plugin isn't touched, so it
  gets no version bump.
- Moving the pin automatically. The user still reviews and moves `PIN_SHA` by hand.
- Requesting a baseline run. `baseline=true` stays a manual dispatch by the user.
- Blocking merges on a result (commit statuses, required checks or rulesets).
- Running a branch's own eval host code, grader or workflow. See "The pinned kit".
- Making a trial tamper-proof against a malicious plugin. The README's accepted
  risk stands: inside a trial, the App and agents can read the narrow model PAT
  and reach the model API. The cap bounds admitted trials (each capped by the
  driver at $15 and 45 minutes), not what a malicious plugin could do with that
  PAT. Use a short-lived, Copilot-Requests-only model PAT, as today.

## Anti-goals

These would make the change a failure even if it worked:

- Any identity or token an agent can use gains Contents, Actions (read or write),
  Secrets or Variables access to the holdout, or Contents, Secrets, Variables,
  Workflows or Administration access to the relay.
- Anyone other than the user's own identities can start a run or spend the model
  budget.
- An agent can raise the cap, skip the busy check or change what the relay does
  by merging to `main`, pushing a branch, or rerunning an old relay run.
- The relay script prints holdout API responses, error text, log lines or
  artifact contents.
- The holdout starts polling.

## Constraints

- Agents act as `ncksol` (through `gh`) and may merge to `main` without asking.
  So no guard in `ncksol/wintermute` can stop them, and nothing that holds a
  holdout credential may run code an agent can change without the user's review.
  Only `alan-purring` is out of the agents' reach. Every `alan-purring` step is
  done in the browser, and agents must never reach a broad `alan-purring`
  credential, a holdout credential or a signed-in `alan-purring` browser
  session. The one exception is the relay-only requesters' PAT (owner
  `alan-purring`, the relay repository only, Actions: read and write): it is
  the only `alan-purring` credential allowed in the agents' Keychain. Nothing
  else of `alan-purring`'s may be on a machine agents use: no `gh` login, no
  Git credential (a credential manager stores one on an HTTPS clone or push),
  no SSH key, and not the holdout PAT.
- A fine-grained PAT's `write` always includes `read`. Actions: read covers
  workflow runs, their logs and artifacts. Actions: write adds dispatch, rerun
  (including with debug logging), cancel, delete runs and logs, enable and
  disable workflows, and OIDC subject customization. Secrets, Variables,
  Contents, Workflows and Administration are separate permissions. Holdout run
  logs and evidence artifacts can contain hidden-test output, so an agent may
  never hold a token with Actions access to the holdout.
  ([permissions table](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens#repository-permissions-for-actions))
- `GITHUB_TOKEN` is scoped to its own repository, so a dispatch to another
  repository needs a PAT or an app token.
- The create-workflow-dispatch API returns the new run's `workflow_run_id` and
  `html_url` (always on API version `2026-03-10`; with `return_run_details: true`
  on `2022-11-28`; `gh workflow run` from 2.87.0 prints the run URL).
  ([changelog](https://github.blog/changelog/2026-02-19-workflow-dispatch-api-now-returns-run-ids/))
- The workflow-runs API doesn't return a dispatch's inputs. It returns
  `display_title`, the evaluated `run-name` of the top-level workflow, which can
  use `inputs`. This design sets `run-name` only on the dispatched (caller)
  workflow.
- Concurrency: by default (`queue: single`) a group keeps one pending run and a
  new one cancels the older. `queue: max` keeps up to 100 pending in FIFO order
  when `cancel-in-progress` is false.
  ([syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#concurrency))
- `workflow_dispatch` needs the workflow file on the target repository's default
  branch. A rerun uses the original run's workflow file and commit, but reads
  `vars` at run time.
- The existing gate rules (`evals/lib/gate.mjs`) stay in force: the pin is proven
  first; Git reads are anonymous and REST reads drop the token on 401/403; fork
  commits are never accepted; run jobs repeat the whole decision, and the report
  and reject jobs repeat the pin's proof only.
- Polling-free: the user rejected a scheduled holdout workflow.

## Approaches

The user chose **push** over pull, and the **relay repository** among the push
options.

1. **Relay repository (chosen).** A new private repository owned by
   `alan-purring` holds one workflow and one secret, a PAT that may dispatch the
   holdout's workflows. Agents get a separate PAT that may only use Actions in the
   relay. The relay validates and limits requests, then dispatches the holdout's
   `eval`. Cost: one more repository and two PATs to rotate.
2. **A holdout Actions: write PAT given straight to agents.** Rejected: it reads
   every holdout run's logs and evidence artifacts, and can rerun, cancel and
   delete runs.
3. **A cloud function holding the holdout PAT behind its own key.** Rejected:
   it needs its own hosting, authentication and hardening for no gain over the
   relay.
4. **Pull: a scheduled holdout workflow that reads requests from a locked public
   issue.** Rejected by the user ("No polling"). At a 5-minute schedule it is also
   about 8,600 billed job runs a month.

## Design

### Overview

```mermaid
sequenceDiagram
  participant A as Agent or user (relay PAT)
  participant R as Relay repo (alan-purring, private)
  participant H as Holdout (alan-purring, private)
  participant P as ncksol/wintermute (public)
  A->>R: dispatch relay.yml action=request (request_id, branch, mode, tasks, trials)
  R->>P: resolve branch head (anonymous ls-remote)
  R->>H: list eval runs (busy, caps, duplicate request_id)
  R->>H: dispatch eval.yml (sha, branch, mode, tasks, trials, request_id)
  R-->>A: relay log: dispatched + holdout run id, or refused + code
  H->>P: eval-run at PIN_SHA (gate, run, report or reject)
  H->>P: comment on locked tracking issue (request= in marker)
  A->>P: read tracking-issue comments since the request
  A->>R: dispatch relay.yml action=status (only if no comment after a timeout)
  R-->>A: relay log: status, conclusion, per-job outcomes
```

### The pinned kit

Today the run job takes `plugin/` **and** `evals/tasks/` from the tested commit,
and `stage.mjs` stages each task's `instruction.md`, `task.toml`, `environment/`
and `harness/` from there; the host code, grader and workflow come from the pin.

**User decision:** task inputs come from the pin. Otherwise an agent could change
a task's instructions, seed or budget on a branch and score itself against it
without review, and free `check` runs would return the hidden oracle's verdict on
the changed task. So:

- The run job checks out only `plugin/` from the tested commit.
- `stage.mjs` stages task inputs from the pinned kit's `evals/tasks/` and the
  hidden tests and solution from the holdout, as before. The holdout's hidden
  files must match the pinned task versions.
- This applies to every run, manual or relayed (a design call: one rule, and a
  relayed run can't be told apart by the gate except by `request_id`).

Task, host code, grader and workflow changes on a branch are therefore not
exercised until the user reviews and pins them. The user may pin a branch head
for that (see "Gate").

### The relay repository

- Owner and name: `alan-purring/wintermute-eval-relay`, private. It must not be
  owned by `ncksol` or any account whose token an agent holds with Contents or
  Administration access there. It has no collaborators, deploy keys or apps,
  keeps only its default branch and no tags (a requester chooses the dispatch
  ref), and is edited only in the browser.
- Content: one workflow, `.github/workflows/relay.yml`, copied from a template in
  `evals/relay.yml` with `PIN_SHA` replaced by a reviewed `ncksol/wintermute`
  commit. Like `eval-run.yml`, it only wires inputs to a tested script: it fetches
  the kit at `PIN_SHA` anonymously, checks `rev-parse HEAD == PIN_SHA`, and runs
  `node evals/scripts/relay.mjs`. The relay's pin is separate from the holdout's.
- Rerun guard: a repository variable `RELAY_PIN` holds the current reviewed pin.
  The first step fails unless `PIN_SHA == vars.RELAY_PIN`. Because `vars` are read
  at run time, rerunning an old relay run that has an older pin fails, so a fixed
  relay bug can't be replayed. Agents can't change variables.
- Trigger: `workflow_dispatch` only, with inputs `action` (`request` or
  `status`), `request_id`, `branch`, `mode`, `tasks` and `trials`. No `sha`, `pr`
  or `baseline` input. All inputs reach the script through `env:`, never through
  `${{ }}` in a `run:` block.
- `run-name`: `relay <action> <request_id>`. The requester finds its relay run by
  the URL that `gh workflow run` prints, not by searching titles.
- Concurrency: `request` runs use group `wintermute-eval-relay` with
  `queue: max` and `cancel-in-progress: false`, so bursts queue rather than cancel
  each other. `status` runs use a per-run group, so they never displace a request.
- Permissions: `permissions: {}` for `GITHUB_TOKEN`. One secret,
  `HOLDOUT_DISPATCH_PAT`, passed only to the script step through `env`.
- Actions settings: allow GitHub-authored actions only, pin every action by full
  SHA, as `eval-run` does.

### Relay commands (`evals/scripts/relay.mjs`, logic in `evals/lib/relay.mjs`)

The script's own output is a fixed set of lines: the action, the `request_id`,
one code from a closed list, and the fields named below. A top-level handler maps
every exception to `relay_error`, with no message or stack. The script never
echoes an invalid input. (GitHub adds its own "Set up job" and "Complete job"
steps, prints each step's `env` values, raw inputs and the `RELAY_PIN` value
included, before the step runs, and shows the raw `request_id` in the run
title; a debug rerun adds runner diagnostics. Secrets stay masked there, and
the script prints nothing else.)

**`request`**, in this order, stopping at the first refusal:

1. Validate inputs. Code: `invalid_input`.
   - `request_id` (required): `^[a-z0-9][a-z0-9-]{7,39}$`.
   - `branch`: empty (means `main`) or `^(?!HEAD$)[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$`,
     no `..`, no `//`, no trailing `/` or `.lock`, then
     `git check-ref-format refs/heads/<branch>`.
   - `mode`: `check` or `trials`. `tasks`: the gate's rules, then canonicalised
     (trimmed, comma-joined) before use. `trials`: 1 to 5.
2. Resolve the branch's head SHA with anonymous `ls-remote` on
   `ncksol/wintermute`. Code: `branch_not_found`.
3. Read the holdout's `eval.yml` runs. Active runs are read separately from the
   day's history. If any page fails or the history can't be read completely,
   refuse with `history_unavailable`.
   - Busy: any run that is `queued`, `waiting`, `requested`, `pending` or
     `in_progress`. Code: `busy`.
   - Duplicate: any run created on the last 30 UTC calendar dates, today
     included, whose title carries the same `request_id`. Code:
     `duplicate_request`.
   - Dispatch cap: at most 20 `eval.yml` runs created since 00:00 UTC, of any
     mode, counting this one. Code: `cap_reached`.
   - Trial cap: the sum of tasks × trials over today's `trials`-mode runs whose
     gate admitted them (a `run` job started; read from the run's jobs list), plus
     this request, at most 10. A title that can't be parsed counts as 10. Code:
     `cap_reached`.
4. Dispatch `eval.yml` on the holdout's default branch with `sha`, `branch`
   (`main` or the branch), `mode`, canonical `tasks`, `trials`, `request_id`, an
   empty `pr` and `baseline=false`, asking for run details. Then wait (bounded,
   about 30 seconds) until that run id appears in the runs list, so the next
   queued request sees it. Print `dispatched`, the SHA and the holdout run id. A
   failed dispatch prints `dispatch_failed` and the HTTP status only. A dispatch
   whose response is lost prints `dispatch_unknown`; the requester must use
   `status` and never retry blindly with a new `request_id`.

**`status`**: validate `request_id`; find the holdout run whose title carries it.
Print `not_found`, or the run id, the status normalised to `queued`
(`queued`, `waiting`, `requested`, `pending`), `in_progress` or `completed`, the
run conclusion, and each job's name and conclusion (`gate`, `run (<key>)`,
`report`, `reject`). Job names are fixed by `eval-run.yml`, so this is safe to
print. A completed run's Actions conclusion is not the eval's result; the result
is the comment.

How the requester reads `status` when there is no comment:

| Jobs | Meaning |
| --- | --- |
| `gate` failed, nothing else ran | pin not allowed or gate error; only the user can look |
| `reject` failed after posting nothing | its pin recheck failed, or the comment PAT failed |
| `report` failed | pin recheck failed (pinned branch moved), report build failed, or the comment PAT failed |
| `report` succeeded, no comment | no comment target (`trackingIssue` is `null` at the pin) |

### Holdout caller (`evals/holdout-caller.yml`)

- New inputs: `branch` and `request_id`, both default empty, passed to
  `eval-run`.
- `run-name`, fixed fields first and `|`-delimited, a character no input allows:
  `eval|req=<request_id or ->|mode=<mode>|trials=<n>|ref=<branch, pr:N or ->|tasks=<tasks>`.
  With the length limits above it stays well under GitHub's title limit even with
  10 tasks. One parser in `evals/lib/relay.mjs` and the template share this
  format, and a unit test holds them together.
- Manual dispatches by the user keep working. With `branch`, `pr` and
  `request_id` empty, the rules are today's.

### Reusable workflow (`.github/workflows/eval-run.yml`)

- Add `branch` and `request_id` to `workflow_call.inputs`.
- Pass them as `EVAL_INPUT_BRANCH` and `EVAL_INPUT_REQUEST_ID` to the gate step and
  to the run job's full recheck. The report and reject jobs get them through the
  gate record (`EVAL_GATE`), as other inputs do today.
- The run job's checkout of the tested commit becomes sparse on `plugin/` only;
  `stage.mjs` gets the pinned kit's `evals/tasks/` as its task source.
- The report job computes the kit comparison (see "Report").

### Gate (`evals/lib/gate.mjs`)

- New inputs:
  - `branch`: empty, or the relay's branch rule. With `pr` set, any non-empty
    `branch` is `invalid_input`.
  - `request_id`: empty (recorded as `null`, for manual dispatches) or the relay's
    pattern.
  - Invalid values are `invalid_input`, and the gate's own output never echoes
    them (Actions metadata can still show the raw input).
- Commit rule for `sha`:
  - `pr` set: unchanged.
  - `branch` empty or `main`: `sha` must be on `main` (unchanged rule). The result
    applies to that exact SHA even if `main` moves on.
  - another `branch`: `sha` must equal `git.headOf(branch)`. A branch that doesn't
    exist is `sha_not_allowed`; a different head is `head_mismatch`.
- Pin rule: on `main`, or the confirmed head of an open PR (unchanged), or the
  current head of a branch of `ncksol/wintermute` (new: one anonymous
  `ls-remote --heads`, exact SHA match). The proof records `pin.branch` (the
  matching branch name, or `null`). `pinProven` and `rejectedContext` accept
  `onMain`, an integer `pr` or a non-null `branch`. Whether the PR path stays
  alongside the branch path is left to the builder.
- `baseline` additionally needs `branch` empty or `main`. The baseline
  eligibility check in `report-build.mjs` gets the same condition.
- `recheck`: the run job's full recheck repeats the branch rule, so a push to the
  tested branch before a trial job starts fails that job (`host_error` in
  trials mode). A push during the last job isn't caught. The result still
  belongs to the SHA it names. The report and reject jobs' pin-only recheck
  accepts a branch-head pin; if that branch moved and no other proof holds,
  nothing is posted, as for a PR pin today.
- Comment target: unchanged. The PR when `pr` names an existing PR, otherwise
  the tracking issue, otherwise none.
- Contracts: `gate@2` (new inputs and `pin.branch`), `rejection@2` and `run@2`
  (new fields), with their validators in `report-schema.mjs`
  (`runContext`, `rejectedContext`) and codes in `eval-run-codes.mjs`.

### Report (`evals/lib/report-*.mjs`)

- The comment marker becomes
  `<!-- wintermute-eval run=<id> attempt=<n> request=<request_id or -> -->`.
  The table gains `Branch` and `Request` rows. Rejection comments gain the same.
- The `results` branch record (`runs/<run-id>-<attempt>.json`, `run@2`) gains
  `branch`, `requestId` and `kit`.
- Kit comparison: the report job fetches the tested `sha` with
  `git fetch --depth 1` (no checkout) and diffs it against the pin over the
  pinned kit paths: `evals/` except `evals/test/`, `evals/README.md`, and
  `evals/vally/`, plus `.github/workflows/eval-run.yml`. Harness and task
  Markdown count because trials use them as inputs; scored runs don't use
  the Vally suite.
  The result (`same`, `differs` or `unknown` when the fetch fails) is stored in
  `run.json`, so the comment step renders it. `differs` adds a row: "this run
  used the pin's eval kit and tasks, not the tested commit's". A failed fetch
  never stops the report.

### Tracking issue

- The user creates an issue in `ncksol/wintermute` for eval reports, locks it,
  and puts its number in `evals/eval-run.json` (`trackingIssue`). Owners and
  collaborators can still comment on a locked issue, so the comment PAT
  (`ncksol`) keeps working.
- Locking keeps third parties out. It doesn't stop agents, which act as
  `ncksol`, from posting or editing a comment that looks like a report.
  **User decision:** accept that. The comment is a convenience; when it matters,
  the user opens the `Run` link as `alan-purring`. The holdout's `results`
  branch stays the authoritative record.
- Every run without a PR reports there. Agents read it with
  `gh api 'repos/ncksol/wintermute/issues/<N>/comments?since=<request time>&per_page=100' --paginate`
  and match `request=<id>` in the marker and the `Run` link's id with the id the
  relay printed.

### Credentials and setup (done by the user in the browser as `alan-purring`, except where a step says `ncksol`)

Order matters: the gate reads `trackingIssue` from the pinned kit.

1. As `ncksol`: create and lock the tracking issue, merge its number into
   `evals/eval-run.json`, together with or before the gate and report changes.
2. Review that commit and move the holdout's `eval.yml` to the new
   `holdout-caller.yml` with `PIN_SHA` at it. Set the holdout's Actions
   retention to at least 30 days (the duplicate check reads runs created on the
   last 30 UTC calendar dates).
3. Create `alan-purring/wintermute-eval-relay` (private), add `relay.yml` from
   the template with the same reviewed `PIN_SHA`, set `RELAY_PIN` to it, and set
   the Actions allow-list.
4. Create `HOLDOUT_DISPATCH_PAT`: fine-grained, owner `alan-purring`, repository
   `wintermute-holdout` only, Actions: read and write, nothing else. Store it as
   a relay secret and nowhere else.
5. Create the agents' relay PAT: fine-grained, owner `alan-purring`, repository
   `wintermute-eval-relay` only, Actions: read and write, nothing else. As
   `ncksol`, store it in the macOS Keychain so `/usr/bin/security` can read it
   without a prompt, for example
   `security add-generic-password -U -s wintermute-eval-relay -a relay -T /usr/bin/security -w`.
   Agents use it for one `gh` command at a time:
   `GH_TOKEN=$(security find-generic-password -s wintermute-eval-relay -w) gh workflow run relay.yml --ref main -R alan-purring/wintermute-eval-relay ...`.
6. Give both PATs an expiry and a rotation reminder. An expired holdout PAT shows
   as `history_unavailable` or `dispatch_failed`; an expired relay PAT as a `gh`
   401.
7. Before agents use the relay: with the requesters' PAT, request one `check`
   run with a new `request_id` and confirm the comment lands on the tracking
   issue. Run `status` for that same `request_id` while `RELAY_PIN` matches,
   and let it finish. Then, as `alan-purring`, set `RELAY_PIN` to another
   value, rerun that finished status run, confirm its first step fails, and
   set `RELAY_PIN` back.

To move the relay pin later: review the diff, then change the value on the
`RELAY_PIN_SHA:` line of `relay.yml` and `RELAY_PIN` together. Change only that
value: a replace-all of `PIN_SHA` would rename the variable too.

### What an agent can and can't do

With the relay PAT, an agent can dispatch the relay workflow, list relay runs,
read relay logs and rerun current-pin relay runs (reruns repeat every check). It
can also cancel or delete relay runs and logs, and disable the relay workflow;
that only hurts the agents' own access and the relay's audit trail, and the user
re-enables it. It can't read or change the relay's files, secrets or variables
through the API (the value of `RELAY_PIN` does show in relay run logs, by
design), and it has no access to the holdout. As `ncksol`, it can push branches and merge
to `main`, but the relay and the holdout run only code from pins the user
reviewed. Anything that can read the Keychain on the user's machine can spend up
to the caps, as far as the caps are enforced (see the last call below); that is
the access the user asked for.

### Agent-facing docs

`evals/README.md` gains a section "Requesting a run" with the exact commands:
dispatch a request and keep the printed relay run URL; read its status line and
holdout run id; read tracking-issue comments since the request time; fall back
to `status` after a timeout, with backoff. It explains each relay code, the
"no comment" table above, and that agents must not push to, rebase or delete a
tested branch until its comment appears. The "eval-run" sections describe the
branch rule, the new inputs, branch pins and the relay setup.
`.github/copilot-instructions.md` gets one line in "The eval kit" pointing at
that section.

## User decisions

- Push through a relay repository; no polling.
- Runs on the head of `main` or of any branch of `ncksol/wintermute`; no PR needed.
- A locked tracking issue receives reports; the relay refuses when busy; a daily
  cap on scored trials.
- Pin moves and baselines stay manual.
- Task inputs come from the pin.
- Forged comments are accepted as a risk; the `Run` link and the holdout's
  `results` branch are authoritative.

## Left to the builder

- The parser and the exact `run-name` layout, within the rules above.
- How `relay.mjs` pages the runs and jobs APIs, within "fail closed".
- Whether `provePin` keeps the open-PR path alongside the branch-head path.
- File and function names inside `evals/lib/` and the test layout, following the
  kit's conventions (`node:test`, no dependencies, Node.js 22.16 or later).
- The README wording.

## Calls made in this design (not user decisions)

- The relay is owned by `alan-purring`, pinned like the holdout caller, and
  guarded against stale reruns by `RELAY_PIN`.
- `request_id` is chosen by the requester and must not be used by any holdout
  run created on the last 30 UTC calendar dates, today included.
- Caps: 10 admitted scored trials and 20 dispatches per UTC day. Gate-refused runs
  don't count toward the trial cap. A title that can't be parsed counts as the
  full trial cap; unreadable history refuses.
- The relay refuses rather than queues when the holdout is busy; relay requests
  themselves queue (`queue: max`).
- `status` reports per-job outcomes, not log text.
- The kit comparison covers the pinned kit, including task and harness inputs,
  and never blocks the report.
- Agents keep the relay PAT in the macOS Keychain.
- Existing `pr` support stays, for the user's manual dispatches.
- Task inputs come from the pin for manual runs too, not only relayed ones.
- The caps are enforced against the holdout's visible run history only. The
  relay waits about 30 seconds for each dispatch to be listed, but nothing
  records a dispatch that GitHub hasn't listed yet, so when GitHub lists runs
  late, or relay runs are cancelled during that wait, successive requests that
  read the same stale history can each be admitted, with no guaranteed maximum
  overshoot. A hard guarantee would need a durable admission mechanism. The
  user did not decide this residual risk.
