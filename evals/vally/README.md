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
- For live model runs: the GitHub Copilot CLI, signed in, and
  `EVALUATE_USE_HOST_COPILOT_HOME=1` in your shell so Vally uses that sign-in.
- Optional: `VALLY_TELEMETRY_OPTOUT=1` turns off Vally telemetry.
- Behind an npm proxy, run `npm ci` and `npm install` in your normal
  environment so `~/.npmrc` applies. Don't run them under `env -i` or with a
  scratch `HOME`.

## Commands

From this directory:

```bash
npm ci
npm test              # offline unit tests for the program graders and helpers
npm run lint          # strict Vally lint of plugin/skills/ and cases/
npm run oracle        # golden trajectories pass; runs without them fail
npm run matrix:dry-run
npm run eval          # live ci suite, default model gemini-4-neon
npm run eval:skills   # live skills-only suite (no peon-rules)
npm run matrix        # live 4-model experiment
npm run serve         # local Vally results dashboard
```

`npm test`, `npm run lint`, `npm run oracle` and `npm run matrix:dry-run` call
no model and cost nothing. Run them after any change here, under
`plugin/skills/`, or to `plugin/com.github.copilot/agents/wintermute-peon.agent.md`.

To run one named suite, or another model:

```bash
npx vally eval --suite peon-rules
npx vally eval --suite ci --model claude-sonnet-5.5
```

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
- `skills-only`: `pr-commands`, `project-guards` and `trigger-safety`.
- `all`: every stimulus, whatever its `gate` tag.

## Quarantine

A stimulus that fails or flakes because of a gap in the current `plugin/`
prompts, not because of the eval, is tagged `gate: quarantine` in its
`eval.yaml`. The `ci` suite then leaves it out until a `plugin/` change fixes
the prompt and sets the tag back to `gate: ci`. Run quarantined stimuli with:

```bash
npx vally eval --tag gate=quarantine
```

## Experiments

`experiments/model-matrix.experiment.yaml` runs every eval spec on
`gemini-4-neon` (the baseline), `gpt-6.2-sol`, `claude-sonnet-5.5` and
`claude-opus-5.5`. It is a manual comparison, not part of CI. Results go to
`vally-experiment-results/`; compare runs with `npx vally compare`.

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
  the check.
