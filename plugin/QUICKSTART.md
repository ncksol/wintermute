# Wintermute quick start

Wintermute is a plugin for the GitHub Copilot app that runs a team of agent sessions for you. You describe the work to one orchestrator agent, `wintermute-core`. It plans the work, hands each part to its own child session, has the results reviewed and checked, and brings you only the decisions that need you. A dashboard shows what every session is doing, what it costs and what waits on you.

## What you need

- The GitHub Copilot app. The orchestrator creates and tracks child sessions with the app's session tools, such as `create_session`, so run it in the app.
- The `copilot` command-line tool, to install the plugin.
- A strong model at a high reasoning level for the orchestrator session itself (see [Which model to run it on](README.md#which-model-to-run-it-on)). The orchestrator gives child sessions, reviews and checks models from three vendors: Anthropic (Opus, Sonnet), OpenAI (Astra, Sol) and Google (Neon, Carbon), and has work reviewed by a vendor other than the one that wrote it. It uses one exact, pinned version of each model (for example `gpt-6.2-sol` for Sol), listed in the "Models and effort" section of `wintermute-core.agent.md`; when a pinned model isn't offered, it uses another pinned option from the same tier that still fits the job and its vendor rules, or asks you. If your account has only some of these vendors, or you want the work limited to one vendor, say so in your first message.
- Only if you want the dashboard in a browser: Node.js 18 or later, and a SQLite reader to read Copilot's data: Node.js 22.15 or later (23.10 or later on the 23.x line), or the `sqlite3` command-line tool on your `PATH`. In the app, the dashboard runs on the Node.js that ships with Copilot.
- Optional: the `gh` CLI, signed in, to show the state of the swarm's GitHub pull requests in the dashboard. For Azure DevOps, the `az` CLI, signed in, with its `azure-devops` extension installed.

## Install

```bash
copilot plugin marketplace add ncksol/wintermute
copilot plugin install wintermute@wintermute
```

Then start a new session, or restart the Copilot app, so that the agents and the dashboard load.

If you installed Wintermute earlier from the `ai-tools` marketplace (`wintermute@ai-tools`), uninstall that copy first: it gets no new releases, and the two copies clash. See [Moving from the ai-tools marketplace](README.md#moving-from-the-ai-tools-marketplace).

## Start a swarm

1. In the Copilot app, start a new session in the repository you want to work on.
2. Before your first message, pick `wintermute-core` as the session's agent: from the composer's **+** menu, or with `/agent`. Its full ID is `wintermute:wintermute-core`.
3. Pick a strong model at a high reasoning level for this session. There's no single recommended setup; see [Which model to run it on](README.md#which-model-to-run-it-on).
4. Describe the work: the goal, the repository, any spec or brief file, and what needs your approval.

Always run `wintermute:wintermute-core` as a top-level session. Never start it as a child of another session or as a sub-agent of another agent: it is the coordinator of its own swarm.

## What happens next

- **A plan.** For substantial work, the orchestrator shows you how it splits the work into units. It waits for your approval when you ask for that, or when something is unclear.
- **Child sessions.** Each unit gets its own child session, which runs as `wintermute:wintermute-peon`. The orchestrator picks each child's model and reasoning effort, runs independent units in parallel, and stacks a unit that builds on another on its parent's branch. Children can't start agents of their own; they ask the orchestrator instead.
- **The dashboard.** When the orchestrator creates its first child session, it opens the swarm dashboard in the app's side panel.
- **Questions for you.** Every question the orchestrator asks starts with a tag that names the units it concerns, for example `[unit=api] ...`, `[unit=api need=pr] ...` for a PR go-ahead, or `[unit=* need=plan] ...` for the whole plan. The dashboard lists open questions as "Needs you".
- **Go-aheads before PRs.** Before a PR is opened, taken out of draft or merged, the orchestrator brings the go-ahead to you, unless you have told it to decide.
- **Who handles a PR.** The child that owns a PR handles the jobs that need its knowledge of the work, such as fixes, review comments and rebases. The orchestrator does simple PR jobs, such as checking CI, merging after your go-ahead or retargeting, itself or through a cheap one-off session.
- **Reviews and checks.** Before a unit merges, a model from another vendor reviews it, and a separate session checks the author's claims (tests, CI, scope) at the pushed commit. Two judges from two vendors check the last PR before it merges.
- **The end.** The orchestrator reports the result, open risks and any skipped reviews, then archives the finished child sessions.

## In a Copilot app Project

A [Copilot app Project](https://docs.github.com/en/copilot/how-tos/github-copilot-app/working-with-projects) can't run `wintermute-core` as its agent, but it can follow the same rules through the plugin's `wintermute-project` skill. In the Project, start a message with `/wintermute-project`, followed by your request. The Project then plans the work, gives substantial work to child sessions or sub-agents with a model and effort for each, and has every PR reviewed and checked. Opening, publishing or merging a PR needs your go-ahead: the Project asks unless you already gave it standing permission for that action. Its Overview and Inbox work as usual. To turn wintermute off, ask the Project to. The [README](README.md#projects) has the details.

## Open the dashboard

In the app, the dashboard opens by itself when the orchestrator creates its first child session. If you closed it, or want it in another session, ask the agent to open the swarm dashboard canvas (canvas id `swarm-dashboard`). It shows the swarm of the session it was opened in.

In a browser, run the launcher from the installed plugin and open the address it prints, `http://127.0.0.1:7927/` by default:

```bash
cd ~/.copilot/installed-plugins/wintermute/wintermute
npm start
```

To look around before you run a real swarm, `npm start -- --demo` serves a sample swarm instead of your data. The [dashboard guide](DASHBOARD.md) shows what each view means.

## Update

```bash
copilot plugin update wintermute@wintermute
```

Then start new sessions to get the updated agents; a running session keeps the agents it started with. To update the dashboard in the app, restart the app, or reload extensions in every open session: a dashboard server that already runs on port 7927 keeps serving the old version. If you started the dashboard with the launcher, stop it with Ctrl+C and run `npm start` again in the plugin folder; restarting the app doesn't replace it. `curl -s http://127.0.0.1:7927/api/health` shows the version that serves the port.

## Read more

- [Dashboard guide](DASHBOARD.md): every view of the dashboard, with screenshots, and how it decides what is stuck.
- [README](README.md): the agents, the dashboard's port and privacy, commands and troubleshooting.
- [CHANGELOG](CHANGELOG.md): what each release contains.
- The agent prompts, [`wintermute-core`](com.github.copilot/agents/wintermute-core.agent.md) and [`wintermute-peon`](com.github.copilot/agents/wintermute-peon.agent.md): the exact rules the agents follow, including the model tiers.
