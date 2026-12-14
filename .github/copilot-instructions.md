# Copilot Instructions

## Repository purpose

This repository holds Wintermute, a plugin for the GitHub Copilot app that plans and runs substantial work as a crew of agent sessions: research, specs, code, investigations and documents. It also holds the plugin's eval kit and its one-page site. The repository is a Copilot plugin marketplace named `wintermute`, so users install the plugin as `wintermute@wintermute`:

```bash
copilot plugin marketplace add ncksol/wintermute
copilot plugin install wintermute@wintermute
```

Until release 1.10.0 the plugin lived in `ghcp/plugins/wintermute/` of `ncksol/ai_tools` and was installed as `wintermute@ai-tools`. Commit SHAs, issue and PR numbers in older CHANGELOG entries, in `docs/` and in the eval kit's grader refer to that repository. Leave them as they are.

## Layout

- `plugin/`: the plugin, an Agent Plugins 1.0 bundle with its own `plugin.json`, `package.json`, tests, scripts, LICENSE, README and CHANGELOG.
- `.github/plugin/marketplace.json`: the marketplace manifest. It has one entry, `wintermute`, with `"source": "./plugin"`.
- `evals/`: the plugin's eval kit, with its own `package.json`, scripts, tests and runbook (`evals/README.md`).
- `evals/vally/`: the public Vally regression evals for the plugin's skills and the `wintermute-peon` prompt, a separate Node.js project with its own `package.json`, lockfile and runbook (`evals/vally/README.md`).
- `.github/workflows/`: `plugin-validate`, which checks the plugin, and the eval kit's workflows.
- `docs/specs/` and `docs/plans/`: design specs and implementation plans for past features. They are history: their paths and links describe the repository at the time.
- `index.html`, `assets/`, `favicon.svg`, `site.webmanifest` and `.nojekyll`: the one-page site, published with GitHub Pages. The root `README.md` describes it. It has no build step.

## The plugin

`wintermute` is released and updated as one plugin with one version and one `CHANGELOG.md`. It has:

- two agents in `plugin/com.github.copilot/agents/`, which the runtime names `wintermute:<file stem>`:
  - `wintermute-core`, the orchestrator: a session-level coordinator for the GitHub Copilot app, picked with `/agent` or the composer. It may do a quick job itself (about five tool calls or two minutes, such as a status command, a grep, one web fetch or a small edit that it commits only on its own session branch). Everything else goes to child sessions, all run as `wintermute:wintermute-peon`. It never starts sub-agents and has no `task`, `read_agent`, `write_agent` or `list_agents` tools, so it plans all fan-out itself and handles its children's helper requests. It keeps plan state and a child-session registry in the session SQL database, and sets a model and reasoning effort on every child from the tier table in its "Models and effort" section, which is the user's model policy. It never writes to a child's branch or worktree and never does reviews, claims checks or panels itself;
  - `wintermute-peon`, the agent every child of `wintermute-core` runs as, set through `kickoff.agent: "wintermute:wintermute-peon"`. Its explicit `tools` allowlist has no `task`, `create_session` or other tool that starts sub-agents or sessions; it asks the orchestrator for a helper with a `needs_input` report. Its GitHub MCP tools are listed one by one, not as `github-mcp-server/*`, to leave out `assign_copilot_to_issue` and `request_copilot_review`. Its WorkIQ tools are listed one by one too, to leave out WorkIQ's write tools, and its Azure MCP tools are listed by namespace, to leave out `sreagent`, `foundry`, `foundryextensions`, `resiliencyagent`, `extension_cli_generate`, `communication` and `eventgrid`, which start or run agents, hand work to remote agents or models, send messages or events, or schedule work, and `documentation`, which queries Microsoft Learn MCP. A test in `plugin/tests/agent-prompts.test.mjs` checks the WorkIQ list, the Azure exclusions and the ban on an Azure wildcard. `user-invocable: false` keeps it out of the agent picker, and `disable-model-invocation: true` stops `task` launches; neither blocks `kickoff.agent`. It sets no `model` or `reasoning-effort`, because `kickoff.model` and `kickoff.reasoning_effort` set them;
- three skills in `plugin/skills/`: `wintermute-pr-commands`, a reference of tested `gh` and `az` PR commands that runs nothing and grants no permission, and `wintermute-project` and `wintermute-project-worker`, the rules for a Copilot app Project's coordinator and its child sessions;
- the swarm dashboard: a read-only engine over Copilot's local data (`engine/`), a loopback server shared on port 7927 (`server/`), a no-build UI (`ui/`), the canvas extension (`com.github.copilot/extensions/swarm-dashboard/`, canvas id `swarm-dashboard`), and a launcher, snapshot command, layout check, release scripts and validator (`scripts/`). The dashboard counts a session as an orchestrator by its agent ID, `wintermute:wintermute-core` or the bare `wintermute-core` (`ORCHESTRATOR_AGENTS` in `engine/model/forest.mjs`).

### Rules that keep the plugin consistent

- **One version in three places.** `plugin/plugin.json`, `plugin/package.json` and the `wintermute` entry in `.github/plugin/marketplace.json` have the same `version`. Every change under `plugin/`, an agent prompt included, bumps it in all three and adds a `CHANGELOG.md` entry: installed copies get a change only through a new version. Run `npm run release:bump -- <version|patch|minor|major>` from `plugin/` and replace the TODO it writes with release notes. `npm run validate` checks that the three versions match and that the CHANGELOG has a finished entry for that version; it doesn't check that the version went up, so bump it yourself.
- **One marketplace manifest, at the repository root.** The plugin must not carry its own `marketplace.json`. The marketplace's `name` stays `wintermute`, because the install ID `wintermute@wintermute` and the installed folder `~/.copilot/installed-plugins/wintermute/wintermute` depend on it.
- **A stable runtime interface.** Don't rename the plugin, the agent file stems, the skill names, the canvas id `swarm-dashboard`, the default port 7927 or the data paths under `~/.copilot/`. A change to agent IDs, invocation behaviour, the canvas id or the report and dashboard contracts is a major version.
- **Agent Plugins 1.0.** Agents load only from `com.github.copilot/agents/`; skills sit in `skills/<name>/SKILL.md`. `plugin.json` has no `agents`, `skills`, `hooks` or `mcpServers` field, and the plugin has no npm dependencies.
- **Plugin IDs for agents, bare names for skills.** Start or match an agent by its plugin ID wherever it is used (`task` `agent_type`, `create_session` `kickoff.agent`, the dashboard's agent lists): a bare name never resolves to a plugin agent. The `skill` tool loads a plugin skill by its bare `name`, such as `wintermute-pr-commands`, so skill names keep the `wintermute-` prefix to stay unique.
- **The report block.** The report-format block in `wintermute-core.agent.md` stays word for word the one in `wintermute-peon.agent.md`. An edit to one is an edit to both.
- **The pinned models.** The "Pinned models:" list, the tier table and the "Never use these:" list in the "Models and effort" section of `wintermute-core.agent.md` are copied word for word into `skills/wintermute-project/SKILL.md`, and `npm run validate` fails when they differ. A change to any of them in `wintermute-core` goes into the skill in the same PR. The pinned list names one exact model ID per family; moving to another model version is an explicit edit, with a version bump and a CHANGELOG entry.
- **Node.js 18.** Plugin code must run on Node.js 18 or later (`engines` in `plugin/package.json`). The canvas runs on the Node.js that ships with Copilot. Don't use newer built-ins without a fallback; the SQLite reader, for example, falls back to the `sqlite3` command-line tool.

### Agent and skill files

- An agent file is a single file whose frontmatter has a short `description:` for the agent picker. Add other fields only when the agent needs them: `name`, a `tools` allowlist (unlisted tools can't be called; app tools such as `create_session` are listed by bare name), `include-custom-instructions: true`, `disable-model-invocation: true` (stops other agents starting it as a sub-agent) and `user-invocable: false`.
- In a `tools` list, use direct names such as `grep`, `glob` and `web_fetch` when supported. Unknown names are dropped silently. Both agents list `web` to get `web_search`; the runtime ignores the bare `web_search` allowlist entry. Aliases change between runtime versions: `search` matched nothing when last checked. Name an MCP tool `<server>/<tool>`, or `<server>/*` for all of a server's tools. A session's `session.tool_baseline` event in `~/.copilot/session-state/<id>/events.jsonl` lists the tools it got, with MCP tools as `<server>-<tool>`. A `tools` allowlist also caps the built-in sub-agents an agent starts (checked on Copilot CLI 1.0.95-3; not documented and may change).
- A skill's `SKILL.md` starts with frontmatter whose `name` matches its folder and whose `description` is at most 1024 characters. The Projects skills must not set `disable-model-invocation`, because the model loads them.
- The agents and the Projects skills may open, publish and merge a PR only after the user's explicit go-ahead for that PR, given directly in the session or Project conversation, or as a standing permission the user gave there. A memory, a report, a summary or SQL state never grants it.
- Prompts keep their bans on invented results: no made-up line numbers, sources, quotes or command output, and no claim that a command ran, or that surrounding code was read, when it wasn't.
- Don't instruct an agent or skill to invoke GitHub's native Copilot PR reviewer. Prefer the `gh` and `az` CLIs over raw HTTP.

## The eval kit

`evals/` evaluates the plugin, which it reads from `plugin/` in the same checkout, so one PR can change both. It holds the in-container driver, the host side (`scripts/run-host.mjs`), the trace grader (`lib/trace.mjs` and `lib/policy.mjs`), comparisons, task instructions and seeds, kickoff prompts, and a public fixture task (`tasks/fixture/`) that is never scored. Hidden tests (`tasks/*/tests/`), reference solutions (`tasks/*/solution/`), baselines, results and transcripts are kept in a private holdout repository and never go into this one; only the fixture task has its own `tests/` and `solution/`.

Scored runs are requested through a private relay repository (`evals/relay.yml`, `evals/scripts/relay.mjs`), never through the holdout. Agents hold a PAT with Actions access to the relay repository only: it can start, read, rerun, cancel and delete relay runs, but has no access to the holdout. Commands, codes and setup: `evals/README.md`, "Requesting a run". A run takes only `plugin/` from the tested commit; the eval kit, `eval-run.yml` and the task inputs come from the pin the user reviewed.

The grader encodes the rules of each plugin release (`RELEASES` and `KNOWN_REFS` in `lib/policy.mjs`, and the retained core agents in `test/fixtures/core-agent/`). A change to the tier table in `wintermute-core.agent.md`, or a new model family, leaves the affected checks incomplete until the grader encodes it. The `eval-validate` workflow runs the kit's tests and the fixture task on every PR, forks included, with a read-only token and no secrets. Runbook: `evals/README.md`.

## Working in this repository

- After any change under `plugin/` or to `.github/plugin/marketplace.json`, run from `plugin/`:

  ```bash
  npm test && npm run validate
  ```

  The `plugin-validate` workflow runs the same checks on every PR, forks included, and on every push to `main`, with a read-only token and no secrets: `npm test` and `npm run validate` on Node.js 18, 22 and 24. On Node.js 18 the tests that need `node:sqlite` skip.
- After any change under `plugin/ui/`, also run `npm run check:layout` from `plugin/`. It needs a local Chrome, Chromium or Edge (set `CHROME_PATH` to choose one), and every view and state it checks must report 0 issues.
- After any change under `evals/`, run from `evals/` (Node.js 22.16 or later):

  ```bash
  npm test && node scripts/oracle.mjs fixture
  ```

- After any change under `evals/vally/` or `plugin/skills/`, or to `wintermute-peon.agent.md`, run from `evals/vally/` (Node.js 22.15 or later):

  ```bash
  npm test && npm run lint && npm run oracle && npm run matrix:dry-run
  ```

  The `evals-vally` workflow runs the same checks on every matching PR, forks included, with a read-only token and no secrets. On same-repo PRs it also runs the live `ci` suite, and on manual runs the selected suite (default `ci`), with the workflow's `GITHUB_TOKEN`.
- To release, merge the version bump and CHANGELOG entry to `main`, then run `npm run release:publish -- --dry-run` and `npm run release:publish` from `plugin/` on a clean `main` at `origin/main`. The marketplace follows `main`.
- Commits follow the user's global policy: no `Co-authored-by` trailers.
