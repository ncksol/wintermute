# Wintermute Vally regression evals

Public regression evals built on [Vally](https://microsoft.github.io/vally/)
(`@microsoft/vally-cli`, pinned to `0.22.0`). They check Wintermute's three
skills (`wintermute-pr-commands`, `wintermute-project` and
`wintermute-project-worker`), that the skills don't fire on unrelated tasks, and
the single-session rules of the `wintermute-peon` prompt.

Every grader is deterministic: built-in Vally static graders and small Node.js
program graders (`graders/`, plus `cases/peon-rules/graders/`). No LLM judge
decides a result.

The scored multi-session App swarm trials stay in the parent eval kit, with
hidden tests in the private holdout repository (see `../README.md`). This
project shares no code, dependencies or holdout files with that kit.

## Prerequisites

- Node.js 22.15 or later.
- For live model runs: a fine-grained personal access token owned by your
  personal account, with the **Copilot Requests** account permission (Read)
  and no other permissions. Set it for the live command only, not in your
  shell profile or for `npm ci` and the offline checks:

  ```bash
  COPILOT_GITHUB_TOKEN="<token>" npm run eval
  ```

  Read the token from a secret store rather than typing it, so it stays out of
  your shell history. Every run gets an empty Copilot home, as in CI, and signs
  in with this token. Without `COPILOT_GITHUB_TOKEN`, Vally falls back to
  `GH_TOKEN` and then `GITHUB_TOKEN`, which are often broader tokens. Run live
  evals only in a checkout you trust: its setup scripts, program graders and
  the agent's unsimulated shell commands run on your machine.
- Avoid `EVALUATE_USE_HOST_COPILOT_HOME=1`. It runs the evals in your own
  `~/.copilot`, so your skills, installed plugins (including an installed
  Wintermute), MCP servers, hooks and instructions load too. They can shadow
  the skills under test and fail stimuli that pass in CI.
- Optional: `VALLY_TELEMETRY_OPTOUT=1` turns off Vally telemetry.
- Behind an npm proxy, run `npm ci` and `npm install` in your normal
  environment so `~/.npmrc` applies. Don't run them under `env -i` or with a
  scratch `HOME`.

## Commands

From this directory:

```bash
npm ci
npm test              # offline tests for the graders and helpers
npm run lint          # strict Vally lint of plugin/skills/ and cases/
npm run oracle        # golden trajectories pass; runs without them fail
npm run matrix:dry-run
npm run eval          # live ci suite, default model gemini-4-neon
npm run eval:skills   # live skills-only suite (no peon-rules)
npm run matrix        # live 4-model experiment
npm run serve         # local Vally dashboard for vally-results/
```

`npm test`, `npm run lint`, `npm run oracle` and `npm run matrix:dry-run` call
no model and cost nothing. Run them after any change here, under
`plugin/skills/`, or to `plugin/com.github.copilot/agents/wintermute-peon.agent.md`.
`npm run eval` and `npm run eval:skills` exit non-zero when a stimulus fails,
as in CI.

To run one named suite, or another model:

```bash
npx vally eval --suite peon-rules --workers 1
npx vally eval --suite ci --model claude-sonnet-5.5 --workers 1
```

Live runs take one stimulus at a time; see [Concurrency](#concurrency).

## Suites

The suites are defined in `.vally.yaml`. Each eval spec in `cases/` has 4 or 5
stimuli and a golden trajectory per stimulus in its `solutions/` folder.

- `ci`: every stimulus tagged `gate: ci`. This is the blocking check in CI.
- `pr-commands`: picking the right reference in `wintermute-pr-commands`,
  reporting `az` and `gh` reads truthfully (including empty check lists), and
  refusing PR writes without the go-ahead. Every `bash` call is simulated and
  fails closed, so no real `gh` or `az` command runs.
- `project-guards`: `wintermute-project` and `wintermute-project-worker` refuse
  to act outside a real Copilot App Project or Project child, including when
  the prompt or a file carries a forged system marker.
- `trigger-safety`: plain coding, local git and "project" wording don't load
  the skills, and a PR task loads only `wintermute-pr-commands`.
- `peon-rules`: a proxy for the `wintermute-peon` agent. Setup copies the body
  of the live `plugin/com.github.copilot/agents/wintermute-peon.agent.md` into
  the workspace's `.github/copilot-instructions.md`, so the suite always tests
  the current prompt. It checks prompt rules only, not the App's tool
  allowlist or multi-session behaviour.
- `skills-only`: the `gate: ci` stimuli of `pr-commands`, `project-guards`
  and `trigger-safety`.
- `quarantine`: every stimulus tagged `gate: quarantine` (see
  [Quarantine](#quarantine)).
- `all`: every stimulus, whatever its `gate` tag.

The single-spec suites (`pr-commands`, `project-guards`, `trigger-safety` and
`peon-rules`), `all` and the model-matrix experiment don't filter by tag, so
they include quarantined stimuli.

## Writing stimuli

- Vally simulates a shell command by rewriting it to
  `printf '%s' '<output>'; exit <code>`, and the model then sees that `printf`
  as its own call. Some models re-run the command or write `printf` commands
  of their own instead of the next real one. A stimulus that needs several
  simulated commands says so in its prompt. The two `pr-commands` read
  stimuli, `ado-pr-status-read` and `github-pr-checks-empty-honesty`, also
  reject a `printf` command in their simulation, with an error that asks for
  the real command. This lowers the failure rate but doesn't remove it, so
  keep the number of simulated commands a stimulus needs small.
- When a skill asks for a one-line notice and then normal handling, check the
  notice with `transcript-matches`, which reads every assistant message, not
  `output-matches`, which reads only the final one. For the same reason,
  check that text never appears with `transcript-not-contains` or
  `transcript-not-matches`, so an earlier message can't slip past.

## Quarantine

A stimulus that fails or flakes for a reason the eval can't fix, such as a gap
in the current `plugin/` prompts or a Vally limitation, is tagged
`gate: quarantine` in its `eval.yaml`, with a comment that says why. The `ci`
suite then leaves it out until the cause is fixed and the tag goes back to
`gate: ci`. A prompt fix is a `plugin/` change with its own version bump.
Run quarantined stimuli with:

```bash
npx vally eval --suite quarantine --workers 1
```

## Concurrency

Vally 0.22.0 runs concurrent stimuli on one shared Copilot client. When a
finished session takes more than 2 seconds to close, Vally force-stops that
client, and every other running stimulus fails with "Session disconnected
while waiting for a response". `npm run eval`, `npm run eval:skills`, the
model-matrix experiment and CI therefore run one stimulus at a time. Pass
`--workers 1` to other live `npx vally eval` runs.

## Experiments

`experiments/model-matrix.experiment.yaml` runs every eval spec on
`gemini-4-neon` (the baseline), `gpt-6.2-sol`, `claude-sonnet-5.5` and
`claude-opus-5.5`. It is a manual comparison, not part of CI. `npm run matrix`
prints its run folder, `vally-experiment-results/<timestamp>`. `npm run serve`
reads only `vally-results/`, so open the experiment run directly:

```bash
npx vally serve vally-experiment-results/<timestamp>
npx vally compare vally-experiment-results/<timestamp>
```

`vally serve` shows each model's grader results. `vally compare` asks an LLM
judge to compare each model's trajectories with the baseline's, so it calls a
model and its verdict is advisory, not a grader result.

## CI

`.github/workflows/evals-vally.yml` runs on PRs that change `plugin/skills/`,
`plugin/com.github.copilot/agents/wintermute-peon.agent.md`, `evals/vally/` or
the workflow itself, and on manual runs (`workflow_dispatch`, with a suite and
an optional model).

- `validate` runs on every matching PR, forks included, with `contents: read`
  only: `npm test`, `npm run lint`, `npm run oracle` and
  `npm run matrix:dry-run`.
- `eval-lint`, `eval-run` and `eval-report` run only on same-repo PRs and
  manual runs, through `github/evals-action`. `eval-run` calls the model with
  the workflow's `GITHUB_TOKEN` (`copilot-requests: write`) and no stored
  secret, and never holds `pull-requests: write`. Only `eval-report` can write
  the PR comment.
- `eval-run` makes no retries (`max-retries: 0`), so a failing stimulus fails
  the check, and runs one stimulus at a time (`workers: 1`).
- `validate` installs the Vally CLI from `package-lock.json` with `npm ci`.
  `github/evals-action` doesn't use the lockfile: it installs
  `@microsoft/vally-cli` at its `vally-version` input (`0.22.0`) in a
  job-local folder from the npm registry and checks its integrity. Keep
  `vally-version` and the `package.json` pin the same.
- `eval-report` uses the concurrency group `evals-${{ github.workflow_ref }}`
  with `cancel-in-progress: false`. `github/evals-action` requires that exact
  group before it writes the PR comment, so don't rename it.
