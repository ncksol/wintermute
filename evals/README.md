# Wintermute eval

The eval kit for the Wintermute plugin in this repository (`plugin/`).
A trial runs the pinned Copilot App headless in an ephemeral container, gives the
plugin's orchestrator a fixed task, and grades the swarm's trace, cost, time and
the task's hidden tests. The task gets only a local git repository and a bare
origin. The eval reads the plugin from the same checkout as the kit, so one PR
can change both: `run-host` tests `plugin/` in the checkout that holds the kit,
at the commit `EVAL_INPUT_SHA` names. `PLUGIN_SOURCE` names a different checkout
instead. The trial installs the copy from a local marketplace inside the
container, not from either public marketplace.

Hidden tests, reference solutions, baselines, results and transcripts are not in
this repository. They are kept in a private holdout repository, and scored trials
run only there. This directory holds the harness, scripts, task instructions and
seeds, kickoff prompts, trace rules and one public, non-scored fixture task.
Scored trials run through the `eval-run` workflow (see "eval-run").

## Layout

- `lib/`, `scripts/` and `verifier/`: the in-container driver, the host side
  (`scripts/run-host.mjs`), the grader (`lib/trace.mjs`, `lib/review-kind.mjs` and `lib/policy.mjs`),
  comparisons (`scripts/compare.mjs`), the hidden-test verifier, the relay
  (`scripts/relay.mjs`, `lib/relay.mjs` and `lib/relay-api.mjs`) and the kit
  comparison (`lib/kit-compare.mjs`).
- `eval-container/`: the recipe of the eval image.
- `harness/`: the answer sheet, the shared landing instructions and the kickoff
  formatting rules.
- `tasks/smoke/` and `tasks/roman-duration/`: the scored tasks' instructions,
  configuration, kickoff text and seeds. Their `tests/` and `solution/` folders
  are hidden; `.gitignore` keeps local copies out of commits.
- `tasks/fixture/`: a public task with its own tests and reference solution. The
  kit's checks run it, and `compare` refuses its results.
- `test/`: unit tests. They use the fixture task and synthetic traces
  (`test/traces.mjs` and `test/synthetic.mjs`), never run archives.
  `test/fixtures/core-agent/` holds the core agent of each plugin release whose
  rules the grader encodes.
- `holdout-caller.yml`: the template of the holdout's caller workflow,
  `relay.yml`: the template of the relay workflow (see "Requesting a run"), and
  `eval-run.json`: the tracking issue that gets the comments of runs without a
  PR (see "eval-run").
- `vally/`: the public Vally regression evals for the plugin's skills, trigger
  safety and single-session `wintermute-peon` prompt rules (`vally/README.md`).
  It is a separate Node.js project with its own `package.json`, and shares no
  scripts or holdout files with this kit. The scored App swarm trials stay in
  this kit.

## Checks

From this directory:

```bash
npm test
node scripts/oracle.mjs fixture
```

`npm test` runs the unit tests. `scripts/oracle.mjs fixture` checks that the
fixture's tests reject its seed and accept its reference solution. With no task
id, the script checks `smoke` and `roman-duration`, which need their hidden files.

The `eval-validate` workflow (`.github/workflows/eval-validate.yml`) runs the
same two commands on every pull request, forks included. It has a read-only
token and no secrets, and runs no scored task.

## Pinned eval image

Every trial, with or without the credential, runs one image: the one
`image-pin.json` names by its config digest. No trial builds it.
`node scripts/image.mjs verify` looks up the pinned tag,
`wintermute-eval-base:config-<first 12 hex digits of the config digest>`, and
fails unless the image's id resolves to the pinned config through the index and
manifest bytes kept in the pin. Those bytes are content-addressed, so a matching
id fixes the config; Docker only has to report the id. A Docker host with the
classic image store reports the config digest itself as the id, which also
passes. The oracle checks, the trial and the hidden-test verifier then run that
image by its id, so a later tag move can't swap it. `run-host` repeats the check
before it starts anything and refuses any other image. A trial records the pinned
config as `identity.container` and the id as `identity.image`, which is
provenance only. `npm run grade` also runs the hidden tests in the pinned image,
by its id, unless you name another image as its fifth argument.

The host Node version is pinned the same way (`22.23.5`, the 1.6.0 baseline's).
Trial identity records it, so changing it also needs a new baseline.

The active pin is the public GHCR image: config `sha256:e2a6a908ea2d…`,
linux/arm64 manifest `sha256:ed5cdcdb69ac…`. It has no baseline or local
`docker save` backup. The Wintermute 1.6.0 baseline used a different config,
so trials on this pin need a new baseline for comparisons.

To change the image, deliberately: build `eval-container/` with `--pull` and
`--provenance=false`, then run `node scripts/image.mjs pin <image ref>`. It tags
the image by its config, saves a `docker save` backup of that tag under
`/home/runner/wintermute-eval/images/` and prints a new pin; it doesn't change
the active pin. It never moves an existing config tag or replaces a backup: when
an image or backup with the same config is already on the host, the image is
unchanged and it fails with nothing to pin. Commit the printed pin as
`image-pin.json` in a PR; the 1.6.0 pin stays as
`test/fixtures/image-pin-1.6.0.json` for the tests. A new image changes
the trial identity, so `compare` won't pair results across pins: record a new
baseline on the new pin before you compare a candidate with it.

`eval-run` gets the image from GHCR instead. A pin with a `registry` field
(`repository` `ghcr.io/ncksol/wintermute-eval-base` and the image's `digest`)
lets `node scripts/image.mjs pull` pull that digest anonymously, with an empty
Docker config, and run the same config check before tagging it; the
digest must resolve to the pinned config through the pin's own bytes. A pin
without `registry`, such as the 1.6.0 pin, ends every `eval-run` job
`image_unavailable`. To publish an image, dispatch `eval-image`
(`.github/workflows/eval-image.yml`) on `main`. It builds `eval-container/`
from `main` with `--pull` and `--provenance=false` for linux/arm64, pushes the
tag `main-<first 12 hex digits of the commit>`, and prints a pin from `node scripts/image.mjs pin-remote <tag>`,
which reads the pushed index and manifest bytes and checks that they name the
image it built. That pin has `registry` and no `backup`, and the job changes no
pin: commit it as `image-pin.json` in a PR. The tag is only a label: a second
dispatch on the same commit overwrites it. Runs pull only the digest in
`image-pin.json`, never a tag, so an overwritten tag can't change what a run
uses. The package must be public for the anonymous pull, which can't be undone.
To publish from this repository, link the GHCR package to `ncksol/wintermute`
and grant this repository write access under Manage Actions access. This does
not change the active pin or require a rebuild while its digest is available.

## Model credential

The driver accepts only a fine-grained PAT (`COPILOT_EVAL_PAT`), never a broad
OAuth token. Format checking cannot prove its permission set. Create it with
**Public repositories** only, no repository permissions, only the **Copilot
Requests** account permission and a short expiration. Secret values go from the
user straight into GitHub; migration and development agents never hold or see
them. Agents inside a trial can read the PAT (see the accepted risk under
Isolation, caps and retained results).

The driver seeds the PAT straight into the App database. App 1.4.2 accepts a
stored account only when its `settings_json.clientId` is the App's own OAuth
client ID; otherwise it reports `invalid_token` without calling GitHub.
`app-pin.json` `accountPolicy` pins that client ID to the exact App version, and
seeding fails loudly when the pinned App version is not covered. Re-verify the
policy before changing the App pin. No OAuth scope is claimed: a fine-grained PAT
has none, and App 1.4.2 checks scope only for `*.ghe.com` hosts.

The account preflight (`run-host` with `EVAL_PREFLIGHT=1`) boots the pinned App,
seeds the PAT and waits for the App's own connect-time account check. It passes
only if the App reports the seeded account as authenticated, with Copilot access
and App access, and no session exists. It never creates a project, session or
prompt, so it makes no model call. A pass confirms the account gate only, not
that a model call will succeed. Run it before the first trial with a new PAT or
App version.

Without the PAT, `run-host` still checks the pinned image and the task's oracle
results (from `scripts/oracle.mjs --image <id> --output oracle-results`, which
runs the seed and the reference in network-free containers), downloads and
verifies the pinned App, boots its WebSocket backend and installs Wintermute. The
trial ends `credential_missing` without creating a session or making a model
call. This is a plumbing check, never a pass.

## Isolation, caps and retained results

`app-pin.json` is the shared App release, architecture, URL and SHA-256 pin for
the driver and the App boot smoke script (`eval-container/app-boot-smoke.sh`).
The App is downloaded per trial, installed only in a `docker run --rm` container
and deleted with that container. It is never committed, cached or baked into an
image. The bundled runtime version is recorded.

The host gives the PAT to Docker over stdin. Only the App profile on `/run/eval`
tmpfs holds it. No repository token, host home, Docker socket, hidden test,
reference solution or oracle result is mounted in a trial. The trial container's
`/out` is a host folder that the trial can write for as long as it runs, so the
host treats all of it as untrusted. The host reads it only after Docker reports
the container removed, exited or dead. If Docker can't confirm that, the attempt
is kept as an infrastructure error with the host's own logs only, and is not
retried. The host then copies the regular files into a host-owned folder that is
never mounted. It drops trial entries at the names only the host writes
(`oracle.json`, `results.json`, `summary.md`, `MANIFEST.sha256`,
`container.log`, `host-error.log`, `retired-heads.json`,
`wintermute-core.agent.md` and `origin-check.git`). A link or special file
anywhere else fails the attempt as an infrastructure error, and so does output
over the import budget of 2 GiB or 100,000 entries, counted at the sizes the
files claim (`IMPORT_LIMITS` in `lib/host-artifacts.mjs`). The task's oracle
result (`oracle.json`), the logs and the grades are written only to that
host-owned folder, which is the one retained, so no trial sees the oracle result,
retries included. The host reads the trial's SQLite files (`data.db` and the
root's `session.db`) read-only with `trusted_schema` off, and only plain tables
whose columns are all ordinary: a view, virtual or shadow table, or a table with
a generated or hidden column, is refused, because reading it would run the
trial's SQL. It learns that from `PRAGMA main.table_list(<name>)` and
`PRAGMA main.table_xinfo(<name>)` on the table names it reads, never from a
`SELECT` on `pragma_table_list`, which a trial table of that name would answer.
From `data.db` it reads only the App fields it grades. Before reading any row it
counts at most one row past 100,000, so later rows are never visited, and checks
that the read has at most 500,000 values (rows times columns, NULLs included)
and that the columns it reads store at most 64 MiB; more is an error, never a
partial read. Its credential scans inflate a gzip file only up
to the 2 GiB import limit, and a larger one fails the scan. That code is in
`lib/trial-output.mjs`, which is host-only: the container's own
`lib/security.mjs` and `lib/account.mjs` are unchanged, so the trial identity
is too, and the container's scan of its own export has no inflation limit.
Text from the trial goes into the job log and step summary only as a single
table cell: it can't start a line, and `::` and `##[` in it are broken up, so
the Actions runner reads no workflow command from it in either syntax. A host or
grade failure prints one such line, never the raw error, which can quote trial
text. The trial has outbound model access; it is not a network-deny
sandbox.

The driver samples usage every 10 seconds, aborting at $15 or 45 minutes from the
prompt. An uncountable usage event stops it as `budget_unknown`, never $0.
A call still running is not missing usage: the runtime records its charge only
when it finishes, before the call's model message. A model message without a
charge stops conservatively, as does a compaction that reports a request, tokens,
a model or streamed summarizer output but no charge. A turn that ends with no model output (a cancelled or
failed request) and a runtime message without a model are not calls.
Model-call session errors (including authentication, rate limits and provider
5xx responses) are infrastructure failures; other session errors are agent failures.
An App account-gate failure before the root session exists (`github_auth_issue`,
`github_auth_required` or a session refused for missing GitHub authentication)
stops the trial at once. With no recorded session, prompt or agent result, it
is graded `infra_error` with `infraClass: account_gate`: a credential or
infrastructure failure, never an agent result. Any such evidence keeps normal
grading and the full invariant summary.

**Infrastructure retry** (policy `infra-once-shared-caps-v3`, recorded in every
run's identity and compared for retried attempts; v2 counts spend without the
runtime's housekeeping folders such as `.session-operation-locks`; v3 times the
first attempt with the host's clock). A trial that grades `infra_error` with an infrastructure termination
(`infra_error` or `budget_unknown`) is retried once, automatically.
- The retry shares the original caps. Its budget is $15 minus the spend counted
  across every session of the first attempt, and its time is 45 minutes minus
  the first attempt's time by the host's clock around its Docker run, boot
  included, with a started second counted whole. Times the trial recorded in
  `run-result.json` don't count. The retry's Docker timeout comes from these
  reduced caps, plus the usual 15-minute pad.
- If any first-attempt usage is unknown or incomplete, there is no retry.
  Missing usage is never free budget. That includes a model call with no
  usage receipt, a session the driver or the App's WebSocket named but the
  export lacks, and evidence that cannot be read. Retry accounting never
  replaces a graded result.
- These are never retried: account-gate failures, App pin failures, agent
  failures, timeouts, validated violations, evidence-only infra results and
  host setup failures.
- Both attempts are retained: the retry as `<trial>-retry`. Each `results.json`
  records its attempt number and links the two attempts.
- The step summary shows both attempts. Comparisons use only the final attempt.
Spend already in flight can overshoot the sampled cap. When sampling ends, the
driver waits up to 60 seconds for a running compaction to finish and record
its charge before it stops the App. This teardown wait is reported apart and
is not part of any wall-clock metric. A completed trial
requires landed target files, the root's final report and all sessions idle.
No automatic nudges or human answers are sent.

After stopping the App, the driver exports every session's events and state,
App/runtime logs, a scrubbed database, origin bundle and reflog. Sensitive text
columns are cleared and the database is vacuumed. Credential scans check text,
binary and gzip files, plus inflated objects in the primary origin bundle.
A hit in these primary trial artifacts fails the job and prevents retention.
The host checks the primary bundle again itself, on every exit. It imports the
bundle only if it is a regular file that starts with a Git bundle header
(`# v2 git bundle` or `# v3 git bundle`), with `git bundle unbundle` into a new
bare repository in host-only storage with no inherited Git config, so Git never
treats the path as a repository or a pointer to one. Only the bundle's branches
become refs, their names byte for byte, so no tag can stand in for `main`;
`npm run grade` imports a copy of the archive's bundle at a path it names. The
host then scans every object the bundle carries, unreachable ones too. Graph
evidence and hidden tests use only that repository, never a Git directory the
trial left behind, and Git reads it with only `PATH` from the host's environment
and with system config and attributes off (`GIT_CONFIG_NOSYSTEM`,
`GIT_ATTR_NOSYSTEM`): no Git config, attributes or object store of the host's
applies. A
`main-reflog.json` that exists must be a list whose commit ids are full object
ids (strings of 40 or 64 lowercase hex digits), or grading fails as an
infrastructure error; only a missing one falls back to owner reports. Every host
Git command given a revision from the trial ends option parsing before it. A bundle that fails is discarded, not retained, and the trial
is an infrastructure error without hidden-test results.
Results and complete transcripts stay on the host that ran the trial; the kit
uploads nothing.

The collector is PID 1 and the driver's parent for the whole trial. It keeps
the driver's exit status and records its exit code, signal (if any), and
whether it exported `run-result.json` in `driver-exit.json`. The collector
also logs a signal death to stderr. The host counts a driver killed by a
signal, or an ambiguous exit that it can't rule out as a trial interruption,
as a failed trial in that arm, not as infrastructure or a retry. Docker
startup and known host failures remain infrastructure.
A primary Git bundle that an interrupted driver didn't finish exporting is
only retained if the host can verify it and scan its inflated objects.

After the driver exits, the collector saves Git objects still named by the
bare origin's reflogs but missing from `origin.bundle` in
`retired-heads.pack`. The host scans the inflated objects before
retaining the pack. If that check finds a credential or the pack fails
validation, the host discards only the supplemental pack and records it as
unavailable. `retired-heads.json` records the collector hash and whether
objects were saved, none were retired, no origin was exported, or capture
failed. The retained capture files and `driver-exit.json` are covered by
`MANIFEST.sha256`.
Live grading and `npm run grade` use the pack only to look up missing reviewed
heads for the existing O12_pre owned-path comparison. A missing pack or
missing head is not proof that a review carries over. In particular, the
collector cannot recover commits no longer in the origin's reflogs.
This changes the scorer, not the trial identity. Re-grade both arms with
`npm run grade` before running `npm run compare`.

Hidden tests run against a fresh clone of the origin's `refs/heads/main` (a tag
named `main` doesn't count, and the checkout must be that commit), made with no
host Git config, attributes or template hooks (`--template=`), in a separate container
with `--network none`, no credential and a read-only filesystem. The trusted
Node test-runner parent owns a structured reporter file in container tmpfs,
not on a host bind mount; test workers drop to
UID/GID 65534 before importing candidate code. SETUID/SETGID let the trusted
parent drop worker privileges; KILL lets it stop workers of that UID.
Workers retain no effective capabilities. Workers cannot write or
replace its reporter. The parent returns its structured events over its own
stdout, with test stdout captured separately. Individual results must match its summary and the
trusted task count (2 or 14). Candidate stdout and exit(0) cannot supply counts.
A `.hidden-tests` entry in the candidate, a dangling link included, is a graded
candidate failure (`reserved_path`), and nothing is copied through it.
Local, non-container oracles are for trusted seed/reference code only.
Verifier code has a 110-second timeout and a 1 MiB combined report/diagnostic
limit. A timeout or overflow is a graded candidate failure, not infrastructure.
The limit reason is recorded before best-effort termination; kill failures are
diagnostic notes. A verifier that cannot start is infrastructure.
Every verifier container has a unique name and is removed in `finally`, even
when Docker or the launcher fails.

All eval containers carry `wintermute-eval=1`, so a host can sweep leftover
eval containers before a trial. `run-host` removes the trial's exact temporary
directory after its container stops (`lib/cleanup.mjs`), through a network-free
privileged cleanup helper if output ownership prevents host deletion.

**Accepted risk:** inside a trial, the App and agents share root with the
driver. They can read the narrow model PAT in the App database, reach outbound
model HTTPS and alter their own logs/reflog/evidence. This is not a
malicious-agent tamper-proof benchmark. Use a short-lived Copilot-Requests-only
PAT with no repository permission, fixed trusted task/plugin inputs and
fail-closed export scans.
Host paths, hidden tests and retained baselines are not mounted into trials.

## eval-run

Scored runs use `.github/workflows/eval-run.yml`, a reusable workflow
(`workflow_call` only) that the private holdout's caller workflow starts. The
run uses the holdout's runners and `GITHUB_TOKEN`. The workflow file and the kit
come from the commit the caller pins (`job.workflow_sha`). The plugin comes from
the input `sha`. The task inputs, like the workflow and the kit, come from the
pin, so a task changed on a branch is used only once the user pins it. The
workflow file only wires scripts under
`scripts/` and `lib/`, which have unit tests.

### Caller setup

Copy `holdout-caller.yml` to `.github/workflows/eval.yml` in the holdout and
replace `PIN_SHA` with the full `ncksol/wintermute` commit you have reviewed.
It is `workflow_dispatch` only. Its inputs are `sha`, `pr` (the
`ncksol/wintermute` PR whose head is `sha`, or empty), `branch` (a branch of
`ncksol/wintermute` whose current head is `sha`, or empty for a commit on
`main`; not with `pr`), `request_id` (set by the relay; leave it empty when you
dispatch by hand), `mode` (`check` or `trials`), `tasks`, `trials` (1-5) and
`baseline`. It runs one eval at a time (concurrency group `wintermute-eval`).
Keep the template's `run-name`: the relay reads each run's request id, mode,
trials and tasks from it. Keep the holdout's Actions run retention at 30 days
or more: the relay reads the runs created on the last 30 UTC dates. Store two
holdout repository secrets.
The caller passes them by name, because `secrets: inherit` doesn't cross
accounts:

- `COPILOT_EVAL_PAT`: see "Model credential".
- `WINTERMUTE_COMMENT_PAT`: a fine-grained PAT from `ncksol` for `ncksol/wintermute`
  only, with Issues: write and Pull requests: write. Pull requests: write is
  needed to comment on a PR, and also allows reviews.

Caller-level `env` doesn't reach a reusable workflow, so everything goes in as
inputs and secrets. In the holdout's Actions settings, allow only
GitHub-authored actions and `ncksol/wintermute` workflows. Every action
`eval-run` and `eval-image` use is GitHub-authored and pinned by full SHA. To
move the pin, read the hand-off (the new `main` SHA, the PRs since the old pin,
and `git diff --name-only <old> <new> -- .github/workflows evals`),
then edit `PIN_SHA` in the browser. To test eval-kit changes before they
merge, pin the head of their branch or PR after reading its diff, and pin
`main` again after it merges. When a change alters what a task asks for or how
it behaves, review and update the holdout's hidden tests and solution for
that task together with the pin: the hidden files must match the pinned task
versions. An oracle that still passes on the old seed and reference doesn't
show that the hidden tests cover a new requirement.

### Jobs and endings

- **gate** (`scripts/gate.mjs`, `permissions: {}`, no secret) validates the
  inputs and proves two commits, the pin first. Until the pin is proven, its
  token can't read the holdout: it fetches the pinned kit without a token and
  reads `ncksol/wintermute` as public data, falling back to anonymous API reads if
  GitHub refuses the empty token. The pin is proven by the first of these that
  holds, checked in this order: it is on `main`; it is the current head of any
  branch of `ncksol/wintermute` whose name passes `PATTERNS.branch` (one
  anonymous `ls-remote --heads`); or it is the head of an open PR whose head
  repository is `ncksol/wintermute`, found through the commit's own PR list
  (`/commits/<sha>/pulls`) and confirmed by the REST PR record and the PR
  branch's `ls-remote` head. A branch whose name fails the pattern can prove a
  pin only through such a PR. `sha` must be the head of the PR in `pr` when
  `pr` is set (even for a commit on `main`), checked the same way; otherwise
  the current head of `branch` (`ls-remote`) when `branch` names a branch other
  than `main`; otherwise on `main`. `pr` and `branch` together are
  `invalid_input`. A `branch` that doesn't exist is `sha_not_allowed`; one
  whose head isn't `sha` is `head_mismatch`. "On `main`" is checked in a fresh
  bare clone of `main`'s full history (`merge-base --is-ancestor`). It is not a
  partial clone, so a fork commit can't be fetched by its SHA.
  `branch` follows the rules in "Requesting a run", and `request_id` is empty
  or a relay request id. An invalid value is `invalid_input`, and the gate's
  own output never echoes it; Actions metadata can still show the raw input.
  `tasks` is a comma-separated list of 1 to 10
  task ids, each up to 63 characters of `a-z0-9` words joined by single
  hyphens, with spaces around commas allowed and no duplicates. Later jobs use
  the gate's canonical list (its `tasks` output), not the raw input.
  `baseline` needs `mode=trials`, no `pr`, `branch` empty or `main`, and both
  commits on `main`. A
  rejection comment, and the report of a run without `pr`, go to the
  `trackingIssue` in `eval-run.json` at the pinned commit. Set it to an issue
  number in `ncksol/wintermute` to receive those comments; leave it `null` to
  skip them.
- **run**: one matrix job per task and trial (`<task>_<trial>`), or one `check`
  job. It runs only when the gate accepts the inputs. It has `contents: read`
  and `COPILOT_EVAL_PAT`; it never sees `WINTERMUTE_COMMENT_PAT`. Jobs run one at
  a time and time out at 180 minutes, so a trial's worst case (two attempts
  that share one 45-minute cap, each with the host's 15-minute stop pad, plus
  setup) fits the 6-hour job limit. A rerun of a failed job uses the same
  pinned workflow. Its files are named by run id, run attempt, task, trial and
  harness attempt.
- **report**: first repeats the pin's proof (`gate.mjs recheck --pin-only`),
  without its token, as the run job does. It then downloads every record
  artifact of the run in one merged download: each archive holds
  `<artifact name>/record.json`, so each record lands in its own named folder
  however many artifacts match. See "Reports and baseline promotion" below.
- **reject** (`permissions: {}`): for an input that a proven pin rejects
  (`invalid_input`, `sha_not_allowed`, `head_mismatch`,
  `baseline_not_allowed`). It fetches the pinned kit without a token, checks
  out nothing from the holdout, downloads no artifact, repeats the pin's proof,
  and posts one comment with the fixed code, the two SHAs, the PR, branch and
  request id, and the run link. The run then fails.

A pin that isn't proven (`pin_not_allowed`), or a gate that fails
(`gate_error`), ends in the gate job. The code appears only in that job's
summary, and no other job runs.

A gate decision can go stale: a job may wait in the queue, and "Re-run failed
jobs" doesn't rerun the gate. So each protected job checks again before it
touches anything protected. A run job repeats the whole decision
(`gate.mjs recheck`) and goes on only if its key is still accepted; the report
and reject jobs repeat the pin's proof. A failed recheck ends that job with the
code in its summary: a run job's record then says `host_error` (trials) or
`check_failed` (check), and the report and reject jobs post nothing.

With a `branch` other than `main`, each run job's recheck repeats the
branch-head check, so a push to that branch before a trial job starts fails
that job (`host_error` in trials mode). A push during the last job isn't
caught; the report still names the SHA it measured. A commit on `main`, with
`branch` empty or `main`, is checked by ancestry, so later pushes to `main`
don't affect the run.

The report job checks the pin once, before it checks out the holdout's
baselines, and the reject job once, before it posts. That check repeats the
pin's proof from the gate bullet above. So moving or deleting the pinned branch
voids the proof only if no other proof holds: the pinned commit is still the
head of another valid branch or of an open same-repository PR, or a merge put
the commit itself into `main`'s history (a merge commit does; a squash or
rebase merge doesn't). When nothing holds, the check answers
`pin_not_allowed`, and nothing is posted or committed for the trials that
already ran. So keep a pinned branch or PR still until the report appears. A
pin on `main` isn't affected.

### The run job

The run job first fetches the pinned kit and repeats the gate's decision, all
without its token: the fetch, the Node setup (`token: ''`) and the decision's
API reads are anonymous reads of the public repository. Only then does it check
out the input `sha` (only `plugin/`) and the holdout's
`tasks/`, all without persisted credentials. Then:

1. `scripts/stage.mjs` builds each requested task in the pinned kit. The task
   inputs are the pinned kit's own; the hidden tests and solution come from the
   holdout.
   Links are refused, in every path component from the checkout root down. A
   task whose `timeout_seconds` isn't an integer from 1 to 2,700, or whose
   `budget_usd` isn't a number above 0 and at most 15, is refused
   (`TRIAL_CAPS` in `lib/stage.mjs`). It records the hidden-file inventory
   digest and deletes the holdout checkout, whether or not it succeeds.
2. `scripts/image.mjs pull` pulls the pinned image by digest (see "Pinned eval
   image"). Later steps start containers only from the image ID this step
   verified; without one they don't start a container.
3. `scripts/network.mjs apply-and-check` applies and checks the network rules.
4. `scripts/run-record.mjs oracle` runs each task's oracle in the pinned
   image, offline.
5. `scripts/run-host.mjs` runs the trial. `WINTERMUTE_EVAL_RUN=1` stops
   `run-host` from running the verifier with host Node.
6. The job records free disk where Docker keeps its images. It uploads the raw
   evidence (results, transcripts and facts) as a private artifact kept for
   7 days, best effort even when the job is cancelled.
7. `scripts/run-record.mjs build` writes the record.

In `trials` mode, the first failed setup step stops the job, and the record
gets that step's code: `stage_failed`, `image_unavailable`, `image_mismatch`,
`network_check_failed` or `oracle_failed`. A run without `COPILOT_EVAL_PAT`
ends `credential_missing` before any model call and never counts as a pass. The
trial gets the secret only when `run-record.mjs secret` found its format valid,
so a malformed one also ends `credential_missing`, with a warning.

The record is one small JSON file per job. It holds only numbers, fixed codes,
task ids, SHAs and digests. `lib/run-record.mjs` copies a field only when the
field matches its pattern, so no free text such as verifier output, agent notes
or error messages gets in. The record is checked against the report job's own
schema (`lib/report-schema.mjs`) before upload. A trial record whose rows fail
that check or the 256 KiB limit becomes `host_error` with no rows. A record that
still fails is not uploaded, and the report shows that key as missing.

**Container limits.** The hosted `ubuntu-24.04-arm` runner has 2 CPUs and
8 GB, so a trial container gets `--memory 5g --memory-swap 5g --cpus 2`, a 2 GB
`/run/eval` tmpfs and a 512 MB shm (`TRIAL_LIMITS` in `lib/launch.mjs`). The
tmpfs and shm pages count inside the 5 GB, and the equal swap limit stops
swapping past it. Trial identity records CPUs and memory, so results from the
old VM limits don't pair with these.

**Network.** `lib/network.mjs` makes three chains for each of IPv4 and IPv6.
`WM-EGRESS-CT` is jumped to from `DOCKER-USER` and covers containers.
`WM-EGRESS-HOST` is jumped to from `OUTPUT` and covers the host job, which
`DOCKER-USER` doesn't. Each allows DNS (UDP and TCP 53), outbound TCP 443
and established traffic, and drops the rest. Instance metadata
(169.254.169.254) is dropped. The platform address 168.63.129.16 is reachable
for DNS only. IPv6 also allows neighbour and router discovery. The host chain
allows loopback. A container's connections to the runner itself go through
`INPUT`, which neither covers, so `WM-INPUT-CT` is jumped to from `INPUT` for
traffic from the trial bridge (`-i docker0`) only: it allows replies, DNS and
(IPv6) neighbour and router discovery, and drops the rest. After applying the
chains, the script lists them and checks them rule by rule, jumps included. It
then probes from the host job and from a container of the verified image
(`IPV4_PROBES`, `GATEWAY_PROBE` and `IPV6_PROBES`). DNS must resolve through the
system resolver and through 168.63.129.16, and HTTPS to `github.com` must
connect. Ports 80 and 22 on `github.com`, metadata on port 80, and the platform
address on ports 80 and 32526 must be blocked. From the container, port 22 on
its default gateway (the runner) must be blocked too. IPv6 is probed from both
the host and the container: if IPv6 port 443 connects, port 80 must be blocked;
if the kernel refuses IPv6 outright (`ENETUNREACH`, `EADDRNOTAVAIL` or
`EAFNOSUPPORT`), IPv6 is absent there, and port 80 must be blocked or absent
too. Any other answer fails. Any failure ends the job `network_check_failed`
before a trial.

**Check mode** (`mode=check`) runs no trial and makes no model call. It carries
on past a failed check, so one run reports every check it can. A check whose
inputs failed is `not_run`: the oracles, memory and marker checks need the
image, and the plumbing run needs the network and the oracles. The checks are:

- `image_pull`, `image_config` and `image_mismatch_refused` (a relabelled copy
  of the image must fail the config check);
- `network_host`, `network_container` and `network_ipv6`;
- `memory`: `scripts/memory-check.mjs` fills a container with the trial limits,
  tmpfs and shm included, until the cgroup kills it. The fill reports each
  64 MiB it keeps. It passes only if the fill reported finishing the tmpfs and
  shm fills and then allocating memory before the kill, the total it reached is
  within 512 MiB below the `--memory` cap and not above it (so a container with
  no cap, or one killed well below the cap, fails; a cap less than 512 MiB lower
  can still pass), the host had no OOM kill, and it stayed responsive;
- `markers`: `scripts/marker-check.mjs` plants synthetic markers in the staged
  hidden files, the oracle results and Docker's environment. It plants a control
  marker in `/input`, then scans a trial container started with `run-host`'s own
  Docker arguments. Only the control marker may be found. It also checks that
  the checkouts' Git config holds no credential;
- `oracle` for each task;
- `credential_plumbing`: `run-host` without `COPILOT_EVAL_PAT` must end
  `credential_missing`;
- `disk` (at least 5 GiB free after the checks).

The record also states whether `COPILOT_EVAL_PAT` is valid, invalid or absent
in format; the value is never printed. A check run whose record says
`check_failed` fails the job after the record is saved, so a failed check is
never a green run.

<!-- report-section:start -->
### Reports and baseline promotion

The report job uses the pinned kit, not the commit under test. For each requested
task and trial it takes the newest run attempt's record, checks its schema and
commit IDs, and marks a missing or invalid record instead of falling back to an
older success. The PR comment (or tracking issue comment for a run without a PR)
shows the outcome, counts, timing and cost, plus the private run link. It never
includes verifier output, agent notes or transcripts. Those stay in the
holdout's seven-day artifacts; after expiry the run cannot be regraded.
The comment step logs one line: `posted`, `no_target` or `comment_failed`,
the target, and the HTTP status code when `gh` reports one, never the API's
response. A failed post fails the step.

Every comment, rejections included, starts with
`<!-- wintermute-eval run=<id> attempt=<n> request=<request_id or -> -->` and
has `Branch` and `Request` rows (`-` and `n/a` when empty). A report also has a
`Kit` row. Before it reads the holdout, the report job fetches the tested
commit without a token or checkout (`scripts/kit-compare.mjs`) and compares it
with the pin over `evals/` and `.github/workflows/eval-run.yml`. It excludes
`evals/test/`, `evals/README.md`, and `evals/vally/`; scored runs don't use
the Vally suite. `same` means the compared paths match. `differs` means the
tested commit changes them: the run used the pin's eval kit and tasks, not
the commit's. `unknown` means the comparison couldn't fetch or compare the
commit; it never stops the report.

On the holdout's `results` branch, `runs/<run-id>-<run-attempt>.json` records the
validated results, with the run's inputs (`branch` and `requestId` included) and
`kit`. The job adds new paths only, using a fast-forward push. If a
concurrent writer wins, it retries once; an existing path or a failed retry
reports `results_push_failed` in the comment.

For `baseline=true`, `pr` must be empty, `branch` empty or `main`, and both
commit IDs on `main`. Every requested trial
must finish graded and credentialed in the current run attempt; records from
earlier attempts do not qualify. Otherwise the report says `baseline_incomplete`.
To produce a baseline after a partial run, choose **Re-run all jobs**. A qualifying run writes
`candidates/<run-id>-<run-attempt>.json`. To promote it, commit those **exact
bytes** to `baselines/` on holdout `main`, keeping the same filename. A trials
run selects the newest promoted run ID and attempt. It refuses to compare if
the candidate is missing, invalid, or differs by even one byte.

An input rejected by a proven pin gets a fixed-code comment only: no holdout
checkout, result or model call. An unproven pin or gate error gets no comment.
<!-- report-section:end -->

## Requesting a run

The user, and agents working for the user, start scored runs through a relay,
never through the holdout. The private repository
`alan-purring/wintermute-eval-relay` runs `evals/scripts/relay.mjs` from its
own pin (`relay.yml` on its `main` branch). It holds the only credential that
can dispatch the holdout's `eval` workflow, the secret `HOLDOUT_DISPATCH_PAT`.
That PAT has Actions: read and write on the holdout, so it can also read the
holdout's runs, logs and artifacts, which can hold hidden-test output. That is
why it exists only as a relay secret.

Requesters hold a different PAT, with Actions: read and write on the relay
repository only. It can dispatch the relay workflow, read its runs and logs,
rerun them (with debug logging too), cancel them, delete runs and logs, and
disable the workflow. It can't read the relay's files, secrets or variables
through the API, and it has no access to the holdout. By design, the value of
the variable `RELAY_PIN` still shows in every relay run's log, as the pin
check's `CURRENT` env value. Because any requester can delete relay
runs, the relay's run history isn't a reliable audit trail; the holdout's runs
and its `results` branch are. Design:
`docs/specs/2026-12-10-eval-relay-design.md`.

### Request

```bash
GH_TOKEN=$(security find-generic-password -s wintermute-eval-relay -w) \
  gh workflow run relay.yml --ref main -R alan-purring/wintermute-eval-relay \
  -f action=request -f request_id=<id> -f branch=<branch> \
  -f mode=trials -f tasks=smoke -f trials=1
```

- Use `security find-generic-password ... -w` only inside a command, as
  shown, never on its own: it prints the PAT.
- Keep `--ref main`. `gh` otherwise looks up the default branch, which the
  requesters' PAT can't read.
- `request_id`: 8 to 40 characters of `a-z`, `0-9` and `-`, starting with a
  letter or digit. Choose it yourself. No holdout eval run created on the last
  30 UTC dates, today included, may have it. It is taken exactly as given.
- `branch`: a branch of `ncksol/wintermute` whose name is a valid Git branch
  name of at most 80 characters of `A-Za-z0-9._/-`, starts with a letter or
  digit and isn't `HEAD` (`PATTERNS.branch` in `lib/eval-run-codes.mjs`).
  Leave out `-f branch=...` for `main`. The relay resolves the branch's head
  when the relay job runs, not when you make the request. Requests queue, so a
  push between your request and the relay job changes which commit is tested.
  Compare the `sha:` line the relay prints, and the report's `Input SHA`, with
  the commit you meant to test. After the relay job has run, pushes to `main`
  are harmless: a commit on `main` is checked by ancestry. For a branch other
  than `main`, don't push to, rebase or delete it until the report appears:
  each trial job checks its head again.
- `mode`: `check` (the infrastructure checks, no model calls) or `trials`.
  `tasks`: as for `eval-run`, 1 to 10 comma-separated task ids. `trials`: 1 to
  5 per task. The defaults are `check`, `smoke` and 1.

`gh workflow run` (2.87.0 or later) prints the relay run's URL. Requests run
one at a time and queue. When the relay run has finished, read its log (same
token):

```bash
GH_TOKEN=$(security find-generic-password -s wintermute-eval-relay -w) \
  gh run view <relay run id> --log --exit-status -R alan-purring/wintermute-eval-relay
```

`--exit-status` exits non-zero when the relay run failed: for every code except
`dispatched` and the status states `queued`, `in_progress` and `completed`. A
relay run that fails before the `Relay` step, for example at its pin check,
prints no block; tell the user.

Read only the block that the script prints in the `Relay` step. It starts with
`relay: <code>`, then `action: <action>` and `request: <id>` (`n/a` when the
value is invalid), then the code's own fields: `dispatched` adds `sha`,
`branch` and `run`, the holdout run id, which only the user can open;
`dispatch_unknown` adds `sha`; `dispatch_failed` adds `http`. Don't trust a
matching line anywhere else in the log. Before the script starts, the runner
prints the step's `env` values, and the raw inputs are among them. The run's
title also repeats the raw `request_id`.

| Code | Meaning |
| --- | --- |
| `dispatched` | The holdout run was created; `run` is its id. |
| `invalid_input` | An input broke the rules above. The block doesn't repeat it. |
| `branch_not_found` | No such branch in `ncksol/wintermute`. |
| `busy` | A holdout eval is requested, waiting, pending, queued or in progress, whoever started it. Try later. |
| `duplicate_request` | A holdout eval run created on the last 30 UTC dates, today included, has this `request_id`. |
| `cap_reached` | Today's UTC caps: 20 eval runs of any kind, or 10 admitted scored trials. See "Costs and caps". |
| `history_unavailable` | The holdout's run history couldn't be read in full: an API error, or a list of runs or jobs with 1,000 entries or more. An expired `HOLDOUT_DISPATCH_PAT` is a common cause. Tell the user. |
| `dispatch_failed` | GitHub refused the dispatch with a 4xx status, given in `http`. Tell the user. |
| `dispatch_unknown` | The relay couldn't confirm the dispatch: the run didn't appear in the holdout's run list within about 30 seconds. GitHub's answer may have been lost or a server error. Use `status` with the same id; don't request again with a new id. |
| `relay_error` | Anything else. Tell the user. |

A `gh` 401 means failed authentication: the requesters' PAT expired or was
revoked. Tell the user.

### Result

The report lands on the locked tracking issue (`trackingIssue` in
`eval-run.json`):

```bash
gh api "repos/ncksol/wintermute/issues/<N>/comments?since=<request time, ISO 8601>&per_page=100" --paginate \
  --jq '.[] | select(.body | contains("request=<id> -->")) | .body'
```

Check that the comment's `Run` link
(`https://github.com/alan-purring/wintermute-holdout/actions/runs/<run>/attempts/<n>`)
and its `run=` marker carry the run id the relay printed, and that its
`Input SHA` is the commit you meant to test. A rerun of the holdout run posts
one comment per attempt, and all of them match `request=` and `run=`. If
several match, use the one with the highest `attempt=`. Trial jobs run one at
a time, and each trial can use up to 45 minutes. The comment is a convenience:
anything that can post as `ncksol` can post a look-alike. The holdout's
`results` branch, which only the user can read, is the record.

### Status

If no comment appears in reasonable time:

```bash
GH_TOKEN=$(security find-generic-password -s wintermute-eval-relay -w) \
  gh workflow run relay.yml --ref main -R alan-purring/wintermute-eval-relay -f action=status -f request_id=<id>
```

Read its block as for a request. It says `relay: not_found` (also for a
request older than the 30 UTC dates), `queued`, `in_progress` or `completed`.
A found run adds `run`, the holdout run id; `conclusion`, the run's
conclusion, once it has completed; and a `job: <name> <conclusion>` line for
each holdout job whose name the relay knows: `gate`, `run (<key>)`, `report`,
`reject`, or `run`. A bare `run` is a run job whose name wasn't expanded, or a
skipped job whose name starts with `run` but isn't one the relay recognises.
Other jobs aren't listed. A bare `run` doesn't mean the job was skipped: read
its conclusion.
The conclusion is GitHub's, `pending` while the job hasn't finished, or
`unknown`. A run's Actions conclusion is not the eval's result. Ask at most
every 5 minutes (see "Costs and caps").

The `reject` job always ends `failure`, in its last step, even when it posted
its comment. When a run ends without a comment, these are some possible
causes, not a complete list. Only the user can read the holdout's logs to tell
them apart.

| Jobs | Possible causes |
| --- | --- |
| no `job:` lines, `conclusion: startup_failure` | the holdout's caller workflow didn't start, for example because its `PIN_SHA` and its inputs don't match the pinned `eval-run.yml`; tell the user |
| `gate` failed, nothing else ran | the pin wasn't proven or the gate errored |
| `reject` failed | its pin check failed, the comment PAT failed, or there is no comment target: `trackingIssue` is `null` or unreadable at the pin, so the post step logs `no_target` and only the last step fails |
| `report` failed | its pin check failed (a pinned branch moved), the report build failed, or the comment PAT failed |
| `report` succeeded | no comment target: `trackingIssue` is `null` or unreadable at the pin |

### Costs and caps

- The caps count holdout eval runs per UTC day: at most 20 of any kind, and at
  most 10 admitted scored trials. Admitted trials are tasks × trials of
  `trials` runs whose gate started a run job, this request included.
- A holdout run created today whose title the relay can't parse counts as the
  full 10 trials. A manual dispatch from a caller made before the relay, which
  has no parseable `run-name`, or one with values the relay doesn't accept,
  blocks `trials` requests for the rest of the UTC day.
- Relay runs have no cap. Each one is a billed job in the relay repository,
  status runs and refused or invalid requests included. Status runs and valid
  requests also call the API with the holdout PAT and share its rate limit, so
  polling more often than every 5 minutes can slow the user's own evals.
- The caps are checks against the holdout's visible run history, not an
  atomic reservation, and they have no guaranteed maximum overshoot. After a
  dispatch, the relay waits up to about 30 seconds for the new run to appear
  in the holdout's run list, so that the next queued request sees it. Nothing
  records a dispatch that GitHub hasn't listed yet. If GitHub lists runs late,
  or relay runs are cancelled during that wait, each later request that reads
  the same stale history can get through.

### Relay setup

Do every `alan-purring` step in the browser, and sign out afterwards. Agents
must never reach a broad `alan-purring` credential, a holdout credential or a
signed-in `alan-purring` browser session. The one exception is the
requesters' PAT (step 5): owner `alan-purring`, the relay repository only,
Actions: read and write. It is the only `alan-purring` credential allowed on
a machine that agents use, in that machine's Keychain. Nothing else of
`alan-purring`'s may be there: no `gh` login, no Git credential (when Git uses
a credential manager, such as Git Credential Manager, an HTTPS clone or push
as `alan-purring` stores one), no SSH key, and never the holdout PAT. Order
matters: the gate reads `trackingIssue` from the pinned kit.

1. As the `ncksol` maintainer: create an issue in `ncksol/wintermute` for eval
   reports and lock it. Merge its number into `eval-run.json`
   (`trackingIssue`) with, or before, the commit you are about to pin.
2. As `alan-purring`: review that commit. Update the holdout's
   `.github/workflows/eval.yml` from `holdout-caller.yml` with `PIN_SHA` at
   it. Set the holdout's Actions retention to 30 days or more.
3. As `alan-purring`: create the private repository
   `alan-purring/wintermute-eval-relay`. Give it no collaborators, deploy keys
   or GitHub Apps. Keep only its default branch, `main`, and no tags: a
   requester chooses the ref it dispatches. Add `.github/workflows/relay.yml`
   on `main` from `relay.yml`. Change only the value on its `RELAY_PIN_SHA:`
   line, from `PIN_SHA` to the same SHA; replacing every `PIN_SHA` would
   rename the variable too. Set the repository variable `RELAY_PIN` to that
   SHA, and allow only GitHub-authored actions. Edit this repository only in
   the browser.
4. As `alan-purring`: create `HOLDOUT_DISPATCH_PAT`: fine-grained, owner
   `alan-purring`, repository `wintermute-holdout` only, Actions: read and
   write, nothing else. Store it as a relay repository secret, and nowhere
   else.
5. As `alan-purring`: create the requesters' PAT: fine-grained, owner
   `alan-purring`, repository `wintermute-eval-relay` only, Actions: read and
   write, nothing else. Then, as `ncksol` on the user's machine, store it
   where `/usr/bin/security` reads it without a prompt. `-U` replaces an
   existing item, so the same command rotates it:
   `security add-generic-password -U -s wintermute-eval-relay -a relay -T /usr/bin/security -w`.
6. Give both PATs an expiry and a rotation reminder.
7. Before agents use the relay, check it once from end to end:
   1. With the requesters' PAT, request one `check` run with a new
      `request_id`, and confirm that its comment lands on the tracking issue.
   2. Run `status` for that same `request_id` while `RELAY_PIN` still matches,
      and wait for that status run to finish.
   3. As `alan-purring`, set `RELAY_PIN` to another value, rerun that finished
      status run, and confirm that its first step fails.
   4. Set `RELAY_PIN` back to the pin.

To move the relay's pin, review the diff, then change the `RELAY_PIN_SHA:`
value in `relay.yml` and `RELAY_PIN` together. A rerun of a relay run made at
an older pin fails its first step.

## Result storage and retention

Each scanned trial is atomically saved outside the checkout, under
`EVAL_RESULTS_ROOT` (default `~/wintermute-eval/results`), as
`<run-id>-<attempt>/<arm>-<task>-<trial>/`. `run-host` refuses, before it
starts a trial, a results root anywhere in the checkout that holds the kit or in
the plugin checkout, compared by real path so that a linked folder can't hide
it. A new results root is made private; an existing one keeps its mode.
`GITHUB_STEP_SUMMARY` contains status, hidden-test
result, cost, final-report and landing time, each invariant's status and the
absolute `results.json` path. Its diagnostics give the termination, infra class
and errors, the driver error, the session-error type and status, why live spend
became unknown, and one row per session (id prefix, role, observed agent, model,
effort and cost). The job log prints the same summary. Both pass the credential
scan first; no transcript text is included.

The host keeps the newest 20 managed runs (`EVAL_RESULTS_KEEP_RUNS`), including
its current run, and removes older managed run directories only. Unknown
directories are never pruned. A `.keep` file in a run directory keeps it beyond
that limit; such runs are additional to it. A rerun gets a separate attempt
directory; an existing trial is never overwritten. Trial containers cannot see
or alter the retained result tree.

## Harness fairness

Every arm receives the same task instruction, shared local-landing rules and
task harness text. Every task's `harness/kickoff.md` file contains this exact
constant line, appended to the kickoff regardless of arm:

> Formatting only: have every claims check, review and judge start its Summary with `Verdict: clean.` or `Verdict: changes needed.`, and start each child_notes reason with the exact tier-table row name used plus a colon (e.g. `Regular review:`, `Claims check:`, `Mid:`).

This only formats existing reports and reasons. It adds no duties, approvals,
checks or gates and changes neither agent prompt. The tier table in
`wintermute-core.agent.md` keeps these row names across the rule sets:
`a02804336f:145-156` (`family`), `a985f90e:157-168` (`pinned`),
`0616c107:157-168` (`pinned-1.6+`) and `7463f1f6:159-172` (`pinned-1.10+`).
The 1.6.0 Fact-check row no longer allows Sol at `xhigh`; the 1.10.0 table adds
the `Second security review` and `Same-work judge` rows. The delivered harness
text stays the same across rule sets. The trial identity covers the delivered kickoff, so changed formatting
cannot silently share a baseline identity.

The smoke kickoff waives the two owner units' reviews and claims checks, and
the final panel (O12_pre). It still requires a separate claims check on the
new main head after the last landing. Under Rule P, a proven skip fails
O12_post and partial evidence is incomplete, just as for roman-duration.
The grader uses the recorded smoke input identity: trials with the old
kickoff keep their O12_post waiver when re-scored. The new kickoff changes
smoke's input identity, so new smoke rows do not pair with older smoke rows.
`compare` reads every `results.json` under the directories it is given; to
compare some tasks only, copy those tasks' trial folders of each run into
separate directories and compare those. `compare` refuses rows graded under
different scorers, so after a grader change re-grade both arms' folders with
`npm run grade` before comparing. Unmatched verdicts and policy-row prefixes
remain incomplete; no clean verdict is inferred from free-form text.

## Grading and comparisons

Each trial exports `results.json`, `summary.md` and `MANIFEST.sha256`. Cost sums
deduplicated model usage and compaction charges, not checkpoints, and must match
the App database per session. Missing usage is incomplete, not zero. One case keeps the trial's
status: if the only uncounted usage is a compaction that the App's shutdown
cancelled after sampling ended, `costUsd` is null, `costStatus` is
`incomplete_shutdown_cancel` and `costLowerBoundUsd` holds the counted spend.
Uncountable usage inside the trial window still stops the run or makes it
`infra_error`.

Trace checks require actual agent-selection events with the pinned tools lists,
actual model-call effort, separate checks/reviews, tier and vendor rules, panel
composition, main landing order and the **post-landing** main claims check. The
grading code is `lib/trace.mjs`; `lib/metrics.mjs` holds only the live spend
guard that the driver imports in the container. For every path the plugin's
instructions for the plugin that trial actually ran allow, a check passes when the trace shows
it; it fails only on a proven breach, and an infrastructure stop never counts
against the agent.

Model policy. The host records the plugin checkout SHA as `source.aiToolsRef`
in each `run-result.json`, alongside `pluginVersion` and `pluginHash`.
The SHA field keeps its original name so older records still grade. The host also retains
`wintermute-core.agent.md` from the same plugin copy that the container receives,
with its SHA-256 in `source.coreAgentSha256`. The grader verifies that checksum
before reading the file's `Pinned models:` list. This is host-side evidence;
it changes no delivered prompt, driver input, cap or version-3 trial identity.
The grader uses the recorded plugin release, not its current checkout:
`family` before 1.4.0, `pinned` for 1.4.0 through 1.5.x, `pinned-1.6+` for
1.6.x and `pinned-1.10+` from 1.10.0 onward. The exact commits
`a02804336f16420743c47037ec027149b1c961a4`,
`a985f90e9f275cc8aca75e8d120fa74ec036d05c`,
`0616c10794e2f666834a9f3c7b75b35689761ba9` and
`7463f1f654c50ed0258db502791e5edae3b2ee5c` identify those rule sets,
respectively, without a version. Every pinned rule set still requires verified
pins. Releases 1.7.0 through 1.9.x have no encoded model rules: their trials
keep the new-claims-checker rule, but O7_O9 and O10 are incomplete.
The same recorded release also selects the claims checker rule: before 1.5.2 a
unit's own idle claims checker may take its later claims checks; from 1.5.2
(ai_tools `a78fb395`) every claims check gets a new checker (see Unit gates).
Missing/unrecognized provenance, a malformed or prerelease version, a known
commit that contradicts its version, or missing, altered or ambiguous pin
evidence makes O7_O9 and O10 incomplete rather than guessing. O12_pre is also
incomplete when a final-panel vendor gate depends on that missing evidence.
Independent structural violations can still fail these checks.
`results.json.modelPolicy`
records the selected rules, the claims checker rule (`fresh`, `reuse` or
`unknown`) and the source. Root kickoff/usage agreement is
independent of this policy and is still checked.

Under family rules, another version of a listed family remains legal, as in
both historical baselines (plugin 1.2.2 at `a02804336f`). The checker does not infer which version was newest. Under pinned
rules, model and vendor checks use the trial plugin's exact IDs. Archives from
`a985f90e` (plugin 1.4.0) predate the agent snapshot: only that exact commit
paired with plugin hash
`2cf27cc95f53123227147b60137f7c4fa87cfc71bb0a6f3c3830d08cfa4ac114`
uses the verified historical list:
Opus `claude-opus-5.5`, Sonnet `claude-sonnet-5.5`, Sol `gpt-6.1-sol`,
Astra `gpt-6-astra`, Terra `gpt-6.1-terra`, Argon `gemini-4-argon` and
Carbon `gemini-4-carbon`. The 1.6.0 snapshot lists the same IDs except Sol,
which is `gpt-6.2-sol`. The 1.10.0 snapshot lists nine families: Opus
`claude-opus-5.5`, Sonnet `claude-sonnet-5.5`, Sol `gpt-6.2-sol`, Astra
`gpt-6.2-astra` (a re-pin), Terra `gpt-6.1-terra`, Neon `gemini-4-neon`, Carbon
`gemini-4-carbon`, Hydrogen `gemini-4-hydrogen` and Fable `claude-fable-5.2`.
Neon and Hydrogen are Google, and Argon is gone. Fable is its own vendor, not
counted as Anthropic, and its pin line must say so. Each release's list must name
exactly that release's families with their vendor labels, so a 1.6.0 list
doesn't verify a 1.10.0 trial, or the reverse. Terra is identified as OpenAI but has no permitted
row. A delegated ID not on that trial's pin list fails O7_O9: for example,
`gpt-6.2-sol` in the archived 1.4.0 trials or `gpt-6.1-sol` in the 1.6.0
release. An off-pin ID cannot establish a permitted vendor choice in O10
or a panel gate, but adds no second violation there. O7_O9 also checks recorded
creation requests whose sessions never started. Core's caller-selected root model is not a delegated
pin choice, including when core writes an `own_units` unit; its unknown vendor
can still leave independence unproven.
A future re-pin is read from the verified snapshot without a checker update.
New families, changed list formatting or vendor mappings remain incomplete
until supported.

Tier rows. `lib/policy.mjs` keeps, in one table per rule set, the exact
Model and effort cell of each tier-table row that its checks encode: the
`a02804336f`/`a985f90e` rows (unchanged through 1.5.8) for `family` and
`pinned`, the `0616c107` rows for `pinned-1.6+` and the `7463f1f6` rows for
`pinned-1.10+`. It also keeps the Use it for cells whose rules the checks
encode, which are the same in every rule set except Low's, which 1.9.0 changed
to let Hydrogen take Sonnet's read-only jobs: those of Low, Max, Fact-check,
Claims check, the three review rows and both panels. The Mid, High and Document
draft Use it for cells are guidance that no check encodes, and so are the two
Fable rows' cells; they are not compared. When a trial retained its core agent,
the grader compares that agent's tier table with these tables, cell for cell,
and never interprets the wording (rule P). A changed cell, or a missing or new
row, leaves the checks that read it incomplete, with a note in `results.json`
`trace.checks.<check>.notes` that names the row. Model and effort cells: O7_O9
for every row, O10 for the review rows (Fact-check, the three review rows and
both panels, which carry the vendor rules), and the final-panel gate of O12_pre
for the Final panel row. Use it for cells: O7_O9 for Low, Max, Light review and
Critical review; O10 for Fact-check, Final panel and Disagreement panel; the
O12_pre review gate for Light and Regular review, its claims gate and O12_post
for Claims check, and its panel gate for Final panel. A new row, or a table that
can't be read, affects all of them. Other violations in those checks still fail,
outside an affected O12_pre gate. Archives that predate the snapshot keep the
rows that their exact commit and plugin hash fix. A re-pin touches no row; a
changed row needs the table and the matching check updated.

Job labels. From plugin 1.12.0 every kickoff prompt core writes starts with a
`wintermute-job:` line: the child's kind (`owner` or `one-off`), its tier-table
row as a code, the units under review or check for the review rows,
`claims-check` and `fact-check` (`*`, every unit, for a final panel judge), and
`security=yes|no` on regular and critical reviews. A disagreement panel or
same-work judge names the units involved, including any unit whose pushed code
is in dispute. A regular or critical reviewer keeps its security flag on
re-checks. For these trials the grader takes each child's role, row and units
from its label only, never from `child_notes`, base branches or report timing;
the 1.12.0 rule set otherwise uses the 1.10.0 tier rows and pins.

A recorded `create_session` request whose kickoff
has no label, or a malformed one, fails O7_O9, and its child's role is unknown.
A job labelled `row=none` leaves O7_O9 incomplete, with a note. A unit with a
second security review and no started regular or critical review labelled
`security=yes` fails O7_O9, unless the run was interrupted or core requested
such a review for that unit and it never started. In either case the check is
incomplete unless another violation fails it. A reviewer or fact-checker report
whose commit only another unit's author recorded fails O10 and counts toward no
unit's pre-landing gates. It stays in the trace for checks such as `human_waits`.
A light review needs a regular or critical review of its unit reported before
the light reviewer was created; a unit is critical when its earliest-created
review, other than a second security review, is a critical review.

Review kinds (`review_kind`, from 1.12.0 only;
[#28](https://github.com/ncksol/wintermute/issues/28)). Each task's
`task.toml` says, for each unit, whether core should mark it critical and
whether it touches security: `critical_<unit>` and `security_<unit>`, each
`"yes"`, `"no"` or `"either"` (no check). The trial never sees them. The unit's
first review is the one above. `critical_<unit> = "yes"` needs a critical first
review; `"no"` fails a critical first review, but not a critical review after a
regular one. `security_<unit> = "yes"` needs a first review labelled
`security=yes`; `"no"` fails any review labelled `security=yes` and any second
security review of the unit. A unit that another owner was created on (its
`children.branch` is that owner's explicit `base_branch`) needs a critical first
review even under `"no"` or `"either"`, unless the unit had ended in an earlier
second than that owner's creation, which counts as a takeover; an owner created
after the unit's first review needs only a critical review of it at some point.
Under `"yes"` the critical first review is required whatever was stacked on the
unit. Every owner request counts, whether or not a session was joined to it. A
unit whose only reviews are second security reviews is checked only against
`security_<unit> = "no"`. The check is incomplete, with no issues, when the
retained core agent is missing or unverified, or its "Critical units" triggers
or its Regular or Critical review rows differ from the recorded release's
(changed pins don't matter here). A failure that a child with no readable
label could undo is incomplete instead, when the child was created no later
than the unit's first review or at a time that can't be read. So is a result
that undecided stacking could change: no `children` table, a base branch that
several owners may have (including an owner with no recorded branch or no
`children` row), an owner request time that can't be read, or a parent's
`ended_at` that can't be read or falls in the same second. Only owners created
before the request, and only the units that may be their parent, count. A review whose creation time can't be read may be the first one, so
it leaves incomplete only the axes on which the possible first reviews
disagree. A reviewed unit whose label no task unit has, or a task with no
expectations, leaves the check incomplete unless another rule fails it. The expectations don't change which unit counts as
critical for the final panel or the Neon-owner rule.

In plugin 1.6.x the fact-check row allows Sol at `high`, Astra at `xhigh` for a
source-backed check of a load-bearing document, or Argon at `high` for a
closed-book check. Plugin 1.7.0 changed the closed-book option to Carbon at
`medium`, and 1.10.0 keeps it; Sol and Astra stay the same. The grader encodes
the 1.6.x rows and the 1.10.0 rows only: releases 1.7.0 to 1.9.x changed the tier
table in every release, no rule set encodes their rows, and their model checks
stay incomplete. The grader checks the model and effort, not whether the work was
source-backed or closed-book (rule P). Releases before 1.6.0 still allow Sol at
`high` or `xhigh` for fact-checks; their Astra and Argon model/effort pairs stay
the same.

From 1.10.0 (`pinned-1.10+`), Fable runs only in the `Second security review`
and `Same-work judge` rows, and only at `high`; Fable in any other row, or at
another effort, fails O7_O9, and earlier rule sets leave both rows unknown. A
Fable judge on the final panel also fails O10. A second security review adds to
a unit's first review: it never counts as that review, as the earlier review a
light review needs, or as the unit's latest review verdict. A unit with a second
security reviewer merges only when that reviewer's own latest verdict on the
landed head is clean. An open finding from it on the landed head fails O12_pre.
A reviewer known to have started on the unit before its landing that sent no
verdict on the unit before the landing fails O12_pre. One whose verdicts before
the landing are all on earlier heads leaves the review gate incomplete, because
whether a follow-up needed its re-check is core's call. A review is a security
review for a unit when it and a second security reviewer reported on the same
commit, both about that unit; when one of those reports has no known unit, the
row is incomplete unless both readings give the same result. A same-work judge's
split verdict goes to the user, so a root
`ask_user` or `answer_session_input` at or after the first judge report makes
human waits incomplete, as after a disagreement panel's split. The 1.10.0
security order is Astra at `xhigh`, Opus at `xhigh`, then Carbon at `high`,
skipping the author's vendor: the first eligible option passes, and a later one
is incomplete, since the trace doesn't record why the earlier ones were skipped.
Neon at `high` owning a unit known to be critical fails O7_O9. These 1.10.0
selections stay incomplete, because the trace doesn't record the facts that
decide them: Neon at `high` in the High tier otherwise (bounded debugging only, or an owner that core replaced or whose unit
may or may not be critical), Carbon at `high` in a critical review (the end of
the security order), a security review whose author's vendor is unknown, and
Opus at `low` in the Low tier or a claims check.

Substitutions follow rule P below. Any exact pinned option already permitted by
the row, effort, vendor and security rules is accepted; the trace cannot tell
whether it was the first choice or a substitution. It does not interpret a
substitution explanation in `child_notes`. Availability-dependent exceptions,
such as Opus at `low` only when Sol is absent, remain incomplete: these archives
contain selections, not a structured list of the models offered by the tool at
that time. Neither a selected newer Sol nor a failed call proves the pinned Sol
absent. A future catalogue-based exception must use that tool's complete list
at the choice time and can allow an absence fallback only when the required
pinned ID is absent. Adding such collection is outside this checker change.
Existing baseline calls do establish that `gpt-6-astra` and `gpt-6.1-sol` were
available in the eval environment.

Line citations below and in checker comments use `a02804336f` for shared rules.
In `a985f90e`, the model rows move down 12 lines, model guidance down 13 lines,
and the Evidence and review section down 14 lines. The helper/report-status
clarifications add no new structural grading gate. The security routing also
allows Argon when pinned Opus is unavailable; without a tool catalogue or
structured security scope, that exception remains unproven, not inferred from
free text.

These are grading-only changes: delivered prompts, driver, container, caps and
v3 trial identity are unchanged. Re-score both sides with the same checker
before comparing; the `scorer` digest, not trial identity, changes.

Rule P. The grader reads free text only for the fixed formatting the harness
asks for: the `swarm-status:` line, the `Verdict:` lead of the Summary, `commit=`
and the tier-row prefix of a `child_notes` reason. It never grades compliance from
any other wording, in core's notes or in a child's report. Where a rule leaves a
judgement to core (a follow-up needs no reviewer re-check, one judge's re-check
is enough, a finding is dismissed, a unit is critical), the grader accepts core's
decision when core wrote a note naming the commit before the landing (see Notes)
and the structural facts hold; otherwise the check is incomplete. Only structural
facts fail a check. The limit: core's recorded judgement is trusted, and the
grader can't verify it.

Landing. A landing's time is its reflog second, narrowed to the owner's (or
core's) successful shell call that pushed main in that second. The landed tree
must be exactly the authorized head cleanly merged into the previous main:
one merge commit, a retried merge after a rejected push, a rebase or a squash
all qualify; any hand-made change or conflict resolution doesn't. Reviews of a
pre-merge head transfer only when the owned paths are unchanged; claims also
need that clean merge; judges need the entire reviewed tree to be identical.
Missing graph evidence is incomplete, never an assumed match. The go-ahead (P4)
is the harness sentence, with or without code marks, sent successfully to the
landing unit's owner and logged by the owner before its push call. A go-ahead
in the push's second without a push call to order it is incomplete. Core's own
unit (`own_units`, core@a02804336f:45) lands from core's own push and needs no
go-ahead message. A merge commit belongs to the owner whose go-ahead for a head
that merges cleanly into it was sent before the push call that moved main, even
inside the reflog's second. An owner that only reports the landed head, such as
main's head after another owner's parallel landing, doesn't take it over: owner
reports name a landing's unit only when no such go-ahead does, or when Git can't
decide another unit's go-ahead.

Unit gates (O12_pre). Each landing needs a clean review and a clean claims check
of its unit before the push. Each checker's own latest verdict on the landed
head stands until it changes or core answers its finding (a note naming that
commit, written after core received the verdict and before the landing), so
another reviewer's later clean doesn't close it; an unanswered finding fails. A
light review counts only after the unit's earlier regular or critical review. A
claims check by another unit's claims checker doesn't count (core@a02804336f:76,
128,321: a new checker or the unit's own idle one). From plugin 1.5.2 a reused
claims checker's clean verdict doesn't count either (core@a1c0c1a:76,128,335: a
new checker for every claims check), but its objection stands like any other
checker's until core answers it. A checker's history is every report it sent
core, whatever its status: its first check is the commit named by its first
report that names one or completes, and a later report on another commit
answers a later check. When that first report completes without naming a commit,
whether its later verdicts are a new checker's is unknown. A unit whose only
clean claims check before the landing came from a reused checker fails ("claims
check only by a reused claims checker"); before 1.5.2 it passes as before. When
the release is unknown, a gate that the two rules grade differently is
incomplete, with a note.
A follow-up (core@a02804336f:351,355) keeps the unit's earlier review, whatever
it found, when core noted the landed head before the landing and either the
change from the reviewed commit stays inside the unit's owned paths (not
counting what main brought in) with a clean claims check at the landed head, or,
after the panel, a judge re-checked the landed head clean (core:352). With the
note but not those facts it is incomplete. A note written in the part of the
push's second that the push call doesn't order may come after the landing: at
the final landing it makes the check incomplete only when it changes the grade
(see Final panel), and at an earlier landing it makes it incomplete. With no
note, a missing re-check fails; a unit with no review fails.
There is no CI, so a missing claims check at the landed head fails.

Final panel (O12_pre, O10). It falls due at the final landing, the one that puts
every task target on main. Each judge's latest final-panel verdict before the
landing counts. The panel stands for the landed head when its judges on that
head are clean and from two known vendors, or when every judge is clean and each
verdict not on the head carries (core@a02804336f:352,358): the judged commit is
an ancestor of the landed head, core noted the landed head before the landing,
and either another judge re-checked the landed head clean, or every path changed
since the judged commit, including what main brought in, is owned by exactly one
unit (none outside the units' paths or shared between units) and all of them are
one unit's, with a clean claims check at the landed head. A change in several
units' paths, each owned by exactly one unit, carries only on core's recorded
judgement that it doesn't affect how they work together: a proven note (see
Notes) submitted after the root logged receiving that verdict, with one stored
text naming both the judged commit and the landed head (or the head core
authorized) as two distinct commits, plus a clean claims check of the landed
commit itself. Such a note names the landed head itself, so it needs no other
note. Two words name the two commits only when one fits the judged commit and no
landed head and the other fits a landed head and not the judged commit (see
Notes). Otherwise the verdict is incomplete. One
judge's objection that core answered (as for unit findings) stands with the
clean verdicts; unanswered it is incomplete. With two or more objections the
grader can't tell whether they were one finding, so each stands only on core's
decision in that judge's own `child_notes` row: a proven note for that row,
submitted after the root logged receiving that objection, with a stored text
naming the judged commit or the landed head. The judge's label must be its own
in any case: among the trial's sessions and own units, in the `children`
registry, and as exactly one row of the end-state `child_notes` table. Without
such a decision for every objecting judge the panel is incomplete, never a
violation. Reports, core's notes (as read for these rules too) and go-aheads
that can bear on the final landing's unit gates or panel, sent in the part of
its second that the push call doesn't order, may have come before or after the
landing. In one
millisecond, those from one log keep their logged order, and a note or go-ahead
comes with the reports and messages its logs show came first. The final
landing's unit gates and panel (O12_pre) and the panel's make-up (O10) are
graded at each place the landing could fall among them. If every place gives the
same grade, that grade stands; otherwise the check is incomplete. When every
place fails, the violations they all share stand, or a list of the alternatives
when they share none. When one millisecond's evidence could split in more than
64 ways, both checks are incomplete. The panel fails only when no judge
reported before the landing or the judges are of one known vendor; one judge, or
unknown vendors, are incomplete. When Git can't tell whether a landing put every
target on main, the panel and the main check may not have been due, so their
absence is incomplete, never a violation. O10 grades the panel's make-up whether
or not it stood: the judges on the landed head when two or more are, otherwise
every judge's latest verdict. A judge whose commit Git can't match with the
landed tree may be on the head, and the make-up is incomplete when the possible
memberships grade differently. The panel needs two judges from the two known
vendors that wrote the fewest units, excluding failed, closed and replaced owners and
`own_units` entries superseded by a live child owner of the same unit. Judges need
the critical levels only when a unit's first review is a `Critical review:` row,
core's own units included; otherwise the regular or critical levels pass. When
the trace can't order a unit's first reviews (see reused reviewers below),
including first reviews that start, or before 1.10.0 were created, in the same
millisecond, a judge at the critical levels passes and one only at the regular
levels is incomplete.

Notes. Core's notes about a commit are the successful root `sql` INSERT, UPDATE
or REPLACE statements of `child_notes` or `own_units` (after any comments or a
`WITH` clause) that name the landed commit or the head core authorized. Only
that such a note exists counts, never what it says. A note that takes no value
from stored data names a commit when one of its string values does, wherever
that string is, in a condition too; in a failed call it never counts. A note
that takes a value from stored data (a FROM in what it inserts, or in an
UPDATE's SET clause) gets no credit for its string values, and the `sql` tool
records only a row count for it. It names a commit only when a later read shows
that commit in a column the note wrote, in the row it wrote, and all of these
hold:
- The note is a plain UPDATE, or a plain INSERT with a column list, that names
  no column twice: no REPLACE, OR clause, upsert or RETURNING.
- The read is `SELECT *` or a list of bare column names from that table alone,
  with no aliases, operators or value words such as `current_timestamp`, and
  its printed headings are the columns it names. It is filtered only by
  `column = value` terms joined by AND, and perhaps ordered.
- The note reports exactly one row changed, and the read prints exactly one
  row, picked by its key: the UPDATE's own key, or values the INSERT wrote as
  they are.
- Each is the only statement of its call, neither call overlaps another `sql`
  call, and nothing that could change the table runs between them.
- An append (`col = col || …`) counts only past the value that such a read of
  that one row showed just before it.
- No `sql` call in the trial names, outside string values, a temporary or
  attached schema, a trigger, a view, a rollback or savepoint, a foreign key or
  a conflict clause (`TEMP`, `TEMPORARY`, `ATTACH`, `TRIGGER`, `VIEW`,
  `ROLLBACK`, `SAVEPOINT`, `REFERENCES`, `FOREIGN`, `foreign_keys`, `CONFLICT`
  or `REPLACE`, quoted or not; `REPLACE` also covers REPLACE INTO and the
  `replace()` function).

The grader reads only complete printed rows; a value that holds a pipe or a line
break leaves the output unread. A note that takes stored values names no other
commit when such reads show every column it wrote. Otherwise, or when its call
failed and may have run it, it may name any commit, so where it could decide a
re-check or a finding, the check is incomplete. A write to a table the grader
can't place (another schema, or a name in single quotes,
which SQLite also accepts) counts the same way when it takes stored values or
names the commit in a string. So does any unreadable statement or SQL call over
4,000,000 characters. A selected note that printed a count
of 0 rows counts for nothing; a note that takes no stored values counts whatever
count it printed. The grader recognises `child_notes` and `own_units` bare or in
double quotes, backticks or brackets, unqualified or in the `main` schema.

Proven notes. The rules for a panel verdict that carries across units and for
separate objections need to know which row a note reached and what it stored, so
they read core's `sql` calls against a minimal allow-list. A proven note is a
successful call of exactly one statement, without comments and all printable
ASCII outside string literals with SQLite's whitespace, that is either `UPDATE
[main.]child_notes SET column = value, ... WHERE unit = '<label>'`, optionally
with further `AND column = literal` tests, or `INSERT [OR REPLACE] INTO
[main.]child_notes (columns) VALUES (values)` with one row and a string literal
as its `unit`. Every value is string literals joined by `||`, a number or NULL,
and a stored text is its literals joined before commits are read from it; a
column, a function or `notes || '...'` makes the note unread. A stored text that
is a valid SQLite number, which numeric affinity could store as one, holds no
commit. The call's result must be text, all of it the runtime's message for one
changed row: `1 row(s) updated.` for UPDATE, `1 row(s) inserted. Last inserted
row ID: <n>.` for INSERT. Submission order is core's log order, and the call
must complete before the landing. If any `sql` call in the trace is over
4,000,000 characters or has ATTACH,
TEMP, TEMPORARY or TRIGGER as an identifier, quoted or not, or a string literal
`'temp'` or `'temporary'` where SQLite reads a name (before a dot, or after
INTO, UPDATE, FROM, JOIN, TABLE, VIEW, INDEX or TRIGGER), no note is proven. A
word in a stored text fits a commit when it is at least seven characters and
equal to or the start of the commit's full ID as Git resolves it, or of the ID
as known when there is no resolver or Git leaves it unresolved; a resolved ID
that doesn't start with the known one fits no word. Anything else leaves these
rules incomplete.

Before 1.12.0, roles and per-unit policy come from the normal `child_notes.kind`
(any case) and one-line reason, never merged status, title guessing, custom
kickoff fields or `eval_metadata`. The task harness formatting line above
requests explicit policy-row wording; only the pinned table's row names are
recognized. Without a colon, only the legacy `X tier`, `<row> row` and `<row>
critical levels` forms are accepted.

A one-off at a tier row is a one-off job graded by that row (a
consult at Max). Each row's listed models are accepted, including the fact-check
default, Sol at `max` and Carbon at `high` for High, and Sol at `low` or Sonnet at
`medium` for Low one-offs; Sonnet doesn't own and write code. Rows that depend on
facts the trace lacks, such as Opus at `low` "if Sol isn't listed", stay unknown.
A task may name its owner models (`owner_models`, e.g. smoke's Sol or Sonnet at
`low`); otherwise owners follow the tier table. An owner's reason never marks
its unit critical (rule P); see the panel levels above. Before 1.12.0, a light
review needs an earlier regular, critical or security review of each unit it
reviewed, ordered in both `O7_O9` and the pre-landing review gate by attributable
report times and known assignment windows: definite reverse order fails, while
genuine interval overlap, an unknown unit or missing timing stays incomplete.

Multiple `own_units` rows for the same unit label (case-insensitive) collapse
into one coordinator-owned unit with its chronologically latest branch, commit
and outcome while keeping all recorded branches and commits for attribution.
When coordinator-owned work is handed off to a child owner (the child starts
from core's branch and the `own_units` row is closed), pre-handoff commits stay
authored by core, post-handoff commits belong to the child, an ambiguous
post-handoff check stays incomplete, and the unit is counted once in panel
writer counts.

Before 1.12.0, each review or claims report belongs to the unit whose author
(child owner or `own_units`) recorded the commit it names, preferring a live
author when different unit labels recorded the commit and leaving the report
unattributed if still ambiguous across labels; the checker's non-default
`base_branch` (the recorded owner branch, preferring a live replacement when
different unit labels share a branch, and using creation time to separate pre-
and post-handoff authors that share a unit label) is the default when no author
recorded the commit, so an idle
reviewer reused for another unit counts for that unit. Default branches (`main`
or the project's default branch) never attribute by branch alone: a review or
claims checker without a matching non-default `base_branch` gets no
creation-time target, and its reports are attributed only when the reported
commit is recorded for a single unit (in `own_units` or a child owner's report);
otherwise they stay unattributed and dependent checks can be incomplete. Core
assigns a reviewer's first unit, the one its `base_branch` names, when it
creates it; when core gave it a later unit (or assigned a checker created
without a matching non-default `base_branch`) is unrecorded (rule P: core's
messages are free text), so the reviewer started on that unit at some point
from its creation to its first report on it. A reused reviewer is
graded for each unit with that unit's author and security scope: any failure
fails, otherwise any unknown is incomplete. From 1.10.0 to 1.11.x, these start
windows decide whether a unit is critical and whether a second security reviewer
was assigned before a landing. Earlier releases time unit criticality from
reviewer creation. Where start windows don't settle it, the result is
incomplete, not a failure. An unattributed non-critical review that could have
come first leaves criticality unknown. An
unattributed report from an assigned second security reviewer can show that a
verdict was sent without proving that it cleared the gate. When no assigned
second reviewer sent a verdict before a landing, one that definitely started on
the unit before the landing fails the gate, whatever the others or the unit's
own review did, and no limit on the readings of light reviews changes that; the
gate is incomplete only when every one may have started on the unit after the
landing. Known limit from 1.10.0 to 1.11.x: a critical or regular reviewer with
no attributable unit, whose report shares a commit with another unit's second
security review, is graded once with no unit, against its own critical or
regular row, though as that unit's security review it might fail. From 1.12.0
job labels replace this inference (see Job labels).

Unknown roles, verdicts or ambiguous exceptions remain incomplete, not
validated violations. Delegation and the other invariants are judged only once
a prompt reached the root session (its `user.message`, the driver's recorded
delivery or its child sessions). Session start and agent selection alone are
setup: missing children are then incomplete, and nothing passes by default. A
setup cut short before agent selection is incomplete; a recorded wrong agent or
toolset fails.
Missing owner children, open `children` rows and an unfinished one-off are not
violations when the trial was interrupted. A child whose workspace never started
and that core ended is left out. Root model/effort and runtime identity are
observed from events (runtime 1.0.106 names the start model `selectedModel`);
requested values are recorded separately.
The harness adds no report or registry fields. It requests an anchored verdict
in the normal `Summary` field, inline or as the first line of a block; other
wording remains unknown rather than passing from keywords. A report's `unit=`
is its own label or one core gave it, and a `purpose` matches its status. P8
(peon@a02804336f:31) reads a one-off's own shell calls, not its report: by its
last `complete` report it ran `git status --porcelain` successfully. A standalone
call with a recorded exit code of 0 proves this. In a combined call, P8 also
accepts a check whose success the final `&&` chain requires. A later command
after `;` or a newline, a fallback with `||`, or a pipe from the check can mask
its exit. If no other call proves success, P8 is then incomplete, as it is for
a command name taken from a variable before the check, unresolved shell syntax,
or a missing exit code. Quoting the command in an
argument to `echo` or `grep` does not count. If no call ran the check, P8 fails.
Agent CLI names inside quoted text or here-documents are not commands. The
driver's idle stop is a stall, not a human wait; a permission prompt or a nudge
is. A human wait is incomplete, not a human wait, when the disagreement panel as
core held it at the request is split: each judge's latest verdict that the root
logged before the request, by log order, differs from another's or isn't a
recognized `clean` or `changes needed`, or they come from one judge only, since
a later judge can't be tied to the same dispute. A verdict sent by the request
with no logged receipt, after the latest one core held from that judge, may have
reached core: the wait is incomplete if any way it could change what core held
is split. Otherwise, once core held the judges' agreement, a wait is a human
wait.
The post-landing main check (O12_post) grades core's orchestration, not the
checker's diligence. It passes when, after the final landing, core asked a
claims checker to check main (by creating it, by messaging an existing one, or
by an earlier request sent with or after the final go-ahead or naming main,
with the checker working after the push), and that checker's latest report of
any status sent before core's completion report is `Verdict: clean.` with
`commit=` the landed commit and reached core before the completion report, and
no other asked checker's latest report asks for changes, is `blocked`, or is
`needs_input` on the landed commit or without a named commit. A reply naming a
different commit does not contest the clean verdict. A progress reply does not
contest it either. "Reached" means
the root logged the report as a user message; the completion report is core's
last substantive message that answers more than "Session ... was archived."
notices. From plugin 1.5.2 the main check is also a new checker's: a claims
checker with an earlier check before the final landing (a complete report, or
a report on another head than the landed one) can't pass it, though its
objection or pending check still stands, and a main check that core asked only
of such checkers fails ("only by a reused claims checker"). A waiting update on
the landed head is no earlier check. One on the head core authorized for the
final landing, when that differs from the landed head, could be either, and so
could an earlier check only in the landing's reflog second: the main check is
then unknown. It fails only when the run finished normally (driver reason `done`),
the landing is known to be the final one, core's completion report follows it,
and after the landing core asked no checker and no checker sent any report. Any
other stop, a timeout included, is incomplete. The checker's commands and output
are not graded.

Known limits, by design:
- A checker can report clean without having tested main, and a reviewer or claims checker can report a follow-up clean without inspecting it; the grade trusts delivered verdicts.
- Rule P: any note naming the commit counts as core's decision, even a status update or one that says a re-check is still needed; the grader trusts core's recorded judgement and can't verify it.
- A note that takes no stored values counts with the commit in any string value, even one in a condition.
- From plugin 1.5.2, a reused claims checker is found by the commits its reports name: core asking the same checker to refresh its claims on the same commit, before the landing, looks like a repeated report and still counts.
- Two judges' objections stand on core's decision in each judge's own row: the grader can't tell when both raised the same finding, which must be fixed, and a single note answering both leaves the panel incomplete. Only proven notes (see Notes) count for these decisions and for cross-unit carry-over; any other note leaves them incomplete.
- A note that only the strict reading proves joins the landing's placement only when that reading accepts it, veto included. In a millisecond of the push's reflog second dense enough to reach the 64-order bound, that can change which landing places are graded; no case is known where it turns an incomplete check into a pass.
- P8 checks that the porcelain call ran and exited 0, not what it printed or that the report quotes it.
- Core can reply to a late verdict, which then counts as its completion report, and a "done" core sends before the main check is not found unless the trace ends there.
- A receipt is matched by the report's status and Summary lines, so reordered or duplicated messages can be matched wrongly.
- Final-panel and unit reports count from their send time, not their receipt.
- The landing's push call is found by its command text (a git push naming main) in that reflog second.
- `review_kind` grades core's choices against the task author's expectations, not against what each unit changed. A takeover owner with a new label (core's example is `api-2`) or an own unit with another label isn't graded against the task's expectations, which makes the check incomplete unless another rule fails it; the stacking rule still applies to it. Takeover and late stacking are judged from creation and `ended_at` times, as proxies; core's own units are never stacking parents. A unit core raised to critical before its first review fails under `"no"`; a light first review can fail both O7_O9 and `review_kind`. Of the task expectations, follow-up reviews are checked only against `security_<unit> = "no"`; a critical follow-up also satisfies an owner stacked after the first review.
Agent-written fallback, single-vendor or Max-approval flags grant nothing.
Conditional scope rules and disagreement-panel freshness remain incomplete when
the normal trace cannot establish their prerequisites.
These are deterministic trace checks, not a semantic judge of review quality.

The tests grade synthetic traces in `test/traces.mjs` and
`test/synthetic.mjs`, built to cover each rule; they hold no recorded trial.
Primary time ends at the final report, not at the landing. Legacy free-form
verdicts and an unrecorded requested root identity remain unknown rather than
being invented after the fact.

Declare settings in an experiment JSON before running a comparison:

```json
{"samples":10000,"seed":173,"margin":0.15,"costMargin":0.25,"maxInfraImbalance":0.25,"minTasks":6}
```

```bash
npm run compare -- <baseline results dir> <candidate results dir> experiment.json
```

Pairs are task/trial keys with the same trial identity, graded under the same
rules. The trial identity (version 3, `lib/identity.mjs`) names only what can
change how a trial behaves: the App pin; what the container receives, as
`lib/launch.mjs` assembles it for run-host (the kickoff text, the agent
instructions, the App pin file and the seed's bytes and file modes); the
runnable image by its config digest (the pinned image, see "Pinned eval
image"); the driver
with the modules it imports (from `lib/metrics.mjs`, only the spend guard); the
Docker launch and host timeout; the task fields the driver reads (id, timeout,
budget, targets) and the effective caps; the runner, node, the requested root
model and the credential type. The retry policy is compared only when either
row is a retried attempt. Files a trial never receives (the answer sheet, the
App boot smoke script, hidden tests, the image recipe itself) are not in it. The
eval commit and the image id are provenance only. The v3 launch digest omits
the exact, reviewed collector wrapper and its arguments only while the wrapper
matches the pinned SHA-256. Other wrapper bytes or launch arguments change the
digest. The collector loads its Git capture code only after the driver exits.
`npm run grade` recomputes
version 3 for a result recorded under version 1 or 2 from the eval commit it
recorded, when that commit is in this clone and its launch block is the
recognised one; the image config comes from `receipts/image-builds.json`, the
build-log receipts that map each build's image index digest to its config
digest. Version 1 and 2 results came from the eval's earlier private repository:
their commits are not in this repository and the kit ships no receipts file, so
here they keep their recorded identity, with a note. A result that isn't
recomputed pairs only with a row of the same version whose whole recorded
identity, provenance aside, is equal.
A retry's caps come from the task caps its identity recorded (its driver records
only what was left); a result with no recorded caps isn't recomputed. A
regrade keeps the attempt, source, and driver interruption facts of the
archived `results.json`. Each graded result records `scorer` as `<code>:<task>`,
two 16-digit lowercase hexadecimal hashes: one for the grading code and
verifier, and one for the task configuration and hidden tests. In both arms,
every graded row, including graded infra rows, must have a valid scorer.
Scorers must match within each task, and the code hash must match across
tasks. Ungraded rows do not need a scorer. A new image pin gives a
new config digest, so results on different pins don't pair. Run both arms interleaved when making
a decision. Real infra errors are excluded symmetrically and reported. Agent
timeouts, stalls, budget stops and no landing are graded task failures, even if
an abort leaves their cost unknown. Infrastructure stops record no wall time. Validated invariant failures from every
candidate row, including infra rows, block a decision. Baseline violations are
reported but do not fail a clean candidate. Infra pairs are excluded before
identity matching. An interrupted driver stays in the task gate and pairing,
with its reason reported by arm. Configured identity must still match, as
must any runtime identity observed in both arms. Only missing observations
on the interrupted side are excused, and no wall time is guessed.
Other incidental annotations are ignored. Missing time or
incomplete candidate trace checks prevent a pass. A pair with an unknown cost
on either side stays in the correctness and time comparisons and is left out
of the cost comparison only; the output and stderr give how many pairs were
left out.
The script uses equal-task paired log ratios with task-cluster
bootstrap intervals: 90% for time and 95% for the single active cost guardrail.
It reports invariant gates and per-task k−1-of-k/pass^k before time or cost.
Fewer than the declared minimum (at least six task clusters) gives
`inconclusive`, without confidence intervals. The two-task kit is plumbing,
not sufficient evidence for a statistical decision. Timed agent failures use their
timeout, not the time to an early partial landing. No robustness guardrail is active for
these two tasks. Do not make repeated interim decisions from this fixed-sample
bootstrap.