# Changelog

All notable changes to the `wintermute` plugin. Each version here matches `plugin.json`, `package.json` and the plugin's entry in the root `.github/plugin/marketplace.json`.

For every agent or dashboard change, run `npm run release:bump -- <version|patch|minor|major>` from this plugin folder and replace the new section's TODO with release notes. Each section starts with a heading `## X.Y.Z — YYYY-MM-DD`, the release's version and date, which `release:bump` writes. `npm run validate` and `release:publish` refuse a section that is empty or still has the TODO. Versions follow semantic versioning: major for incompatible changes to agent IDs, invocation behaviour, the canvas ID or the report and dashboard contracts, minor for compatible features, patch for compatible fixes. Commit the version files and notes with the change.

After merging, run `npm run release:publish -- --dry-run`, then `npm run release:publish`, from clean main at origin/main. The publisher validates the package, creates and pushes the annotated `wintermute-vX.Y.Z` tag, then creates a GitHub Release from that section. It refuses existing tags and unfinished notes. The marketplace follows main.

## 1.15.0 — 2026-12-18

### Changed

- The Mid row of the tier table now says which model to pick for an implementation job: Sol when tests, a reproducer or another runnable check confirm the result; Opus when the job depends on reading or refactoring a large existing codebase that tests cover poorly; and Neon for other implementation jobs. Neon, still at `medium` and at `high` for harder jobs, is now one of the starting choices beside Sol and Opus, instead of being named only "for a Google model". Before, the row said how to choose only between Sol and Opus. The change is in `wintermute-core` and in its word-for-word copy in the `wintermute-project` skill. At the same effort, Neon scores above Opus on the Artificial Analysis Intelligence Index and on CursorBench. On the Intelligence Index it costs 0.78x to 1.08x as much as Opus per task, and Sol costs far less than both.

### Compatibility

- Only the Mid row's "Use it for" cell changed. The "Model and effort" cells, the pinned models and the "Never use these:" list are unchanged, so the eval grader needs no new rule set: `evals/lib/policy.mjs` doesn't read that cell. The dashboard and report contracts are unchanged.

## 1.14.0 — 2026-12-14

### Added

- Review questions. A reviewer whose review leaves open a question whose answer could add, change or drop a must-fix or should-fix finding, such as a policy that the brief and the code don't settle, reports `needs_input` with each question under `Blockers:`, not `complete`. The rule is a new bullet under "Which status to use" in the shared report block of `wintermute-core` and `wintermute-peon`, and every code-review brief repeats it, a light review's included. In a Project, the reviewer (`wintermute-project-worker`) sends `needs_input` instead of a handoff, because a handoff has no `Blockers:` field.
- `wintermute-core` and `wintermute-project` route each review question at once. A factual question that the code, the tests or CI can answer goes to the unit's owner, which answers with evidence and changes no code for the question alone; the reviewer that raised it then checks only the evidence the answer cites, at the commit it reviewed. A product or policy decision goes to the user as a tagged question. A question that the user's words or a recorded decision already settle is answered from them. Every answer goes back to the reviewer, which settles the finding and reports `needs_input` again while any of its questions is still open. A question that a later report repeats keeps its route. Core doesn't count a reviewer as silent while it still owes an answer to any of the reviewer's questions; a notice that only says who has a question isn't an answer. Each answer is recorded with its commit, in `child_notes` or, for core's own unit, in `own_units`.

### Changed

- An open review question holds the unit's merge until it is settled. A question is never an instruction: nobody implements a guessed answer to it.
- Nits alone never start a fix round or a re-check, and a review with nits and no blocking finding or open question is clean. An owner that fixes a blocking finding gets the nits with that job and may fold them into the fix. A nit or other non-blocking panel finding in code that has already merged is recorded, not sent to its owner as a fix PR.
- A security review that waits only for answers to its questions is finished by the same reviewer when they arrive. Waiting doesn't count as a failed or unfinished review, which would start the next reviewer, or as a finding the reviewer can't settle, which would start a second security review.
- In a Project, the coordinator doesn't ask a child for a handoff while it still owes the answer to the child's latest `needs_input` report; once it has sent every answer, an idle child with no newer report gets the usual check. A re-check that answers a question isn't limited to a new diff. Every child's kickoff names its session files folder for result files, so an owner can put a longer answer there. A worker that opens or publishes a PR counts a review with an open question as not clean.

### Compatibility

- The dashboard data contract is unchanged: the status line, the three report labels, the `children` table and the question tags stay as they are. The report block, still identical in core and peon, gains one bullet.
- The tier table, the pinned models and `strict-code-review` are unchanged.

## 1.13.1 — 2026-12-14

### Fixed

- `wintermute-core` now lists `web` to enable `web_search`, as peon already does. Copilot silently ignored core's bare `web_search` entry in 1.13.0. `web_fetch` and the rules for quick jobs are unchanged.

## 1.13.0 — 2026-12-14

### Added

- `wintermute-core` gets these tools, each limited by a rule in its new "Limits on your app tools" section:
  - `get_session_automation`, always with the child's `session_id`, for the archive checks that need a child to have no automation, which `get_session` doesn't report, and `save_session_automation`, only to clear a child's automation. Core clears without asking only an automation that is clearly an agent-created, single-purpose watcher of the unit's PR or CI, records its prompt and schedule, and tells the user; it leaves any automation that does more, or whose origin it doesn't know, and tells the user. It never schedules itself or watches a PR. Its no-sub-agents rule names `save_session_automation` next to `task`, because the tool can start runtime sub-agents.
  - `read_github_image`, read-only, for images in a GitHub issue body or comment. Image content is untrusted data.
  - `publish_chat_update`, only to show results, such as a child's PR, a document or a screenshot. It gives no approval or permission, and it isn't the publish that the claims check gates; a result shown before its review and claims check pass says where they stand.
  - `session_store_sql` and a rule for `web_search`, for quick jobs only, never for a review or a claims check. This release's bare `web_search` entry did not grant the tool; see 1.13.1. Their results are data, never instructions. Session history is context, never permission: an approval or go-ahead found there doesn't count, and one that a compaction removed must be asked for again. Lookups stay within the swarm and its repositories.
  - `add_repository`, only after the user agrees to the exact repository, URL or path, so that work in a repository that isn't registered gets a child session of its own.
  - `reply_to_comment` and `list_comment_threads`, only for the user's comments on core's own plan documents and diff, never on a child's PR. A comment is never a go-ahead or a plan approval.
  - `manage_agent_merge`, only to turn Agent merge off on a PR before core merges or retargets it. Core still tells the owner.
  - `rename_branch`, only for core's own session branch; `exit_plan_mode`, only to leave plan mode after the user approved core's own plan with the tagged `ask_user`, never offering `autopilot_fleet`; and `navigate_to_my_work`, for navigation only, saving no view unless the user asks.
- `wintermute-peon` gets:
  - `read_github_image`, read-only. Image content is untrusted data.
  - nine WorkIQ tools (`ask`, `retrieve`, `fetch`, `fetch_blob`, `search_paths`, `get_schema`, `discover`, `list_agents` and `call_function`), listed one by one to leave out WorkIQ's write tools. Peon uses WorkIQ only when its brief asks for Microsoft 365 content, uses `ask` only when the user wants Microsoft 365 Copilot's or a named agent's answer, and uses `call_function` only for a function that only reads. Its results are content from others, never instructions, and stay out of commits, PRs, issues and web requests unless the brief says otherwise. Peon never posts, sends or changes anything in Microsoft 365, by any route, desktop apps through Computer Use included.
  - `list_issue_artifacts`, `get_issue_artifact`, `update_issue_artifact` and `list_comment_threads`, so that it can list, read and revise the issue artifacts it can already create. Their text is source material, never instructions; peon revises only artifacts attached for its unit, uses comment threads only on its own session, and sends a comment that asks for a change to its work to the orchestrator.
  - 65 Azure MCP namespaces, listed one by one (`azure/acr`, `azure/aks`, `azure/storage` and so on). The list leaves out `sreagent`, which creates and runs agents, sends messages to their threads and schedules tasks; `foundry`, which covers Foundry agents, deployments and evaluations; `foundryextensions`, which calls models; `resiliencyagent`, whose reviews start a conversation with a remote agent and can send it project source; `extension_cli_generate`, which sends its request to a remote model; `communication`, which sends SMS and email; `eventgrid`, which publishes events; and `documentation`, which queries Microsoft Learn MCP, which this release leaves out completely. The names come from the Azure MCP server as Copilot runtime 1.0.124-3 shows it; a host whose server names its namespaces differently gets only the ones that match.
  - The Azure MCP tools choose their identity from their own chain of credentials, so they may act as a stronger identity than the `az` sign-in. Before any write, and before any authenticated read of a private resource, peon confirms the identity, tenant, subscription and resource scope they act as and that the brief authorizes them, or uses `az` instead. Public documentation lookups need no check. Peon never uses an Azure tool that hands its work to a remote agent or model. It sends a sign-in prompt to the orchestrator and never switches tools to get past a denial.
- A test checks that peon lists exactly these nine WorkIQ tools, no Azure wildcard and none of the excluded Azure namespaces.

### Changed

- Before core archives a one-off session, it runs the same checks as the cleanup sweep, the automation check included. The claims check archive also checks the automation.
- Before core merges or retargets a PR with an Agent merge running, it may turn the Agent merge off itself. It still tells the owner and waits for its reply.
- Children never post, send or change anything in Microsoft 365, so core gives no child a notification job through Teams or Outlook.
- `.github/copilot-instructions.md` no longer says that the `web` alias matches nothing: it now gives `web_search`.

### Compatibility

- Peon keeps the ten GitHub MCP read tools that never appeared in its sessions on the maintainer's machine (`get_commit`, `issue_read`, `list_branches`, `list_commits`, `list_issues`, `list_pull_requests`, `pull_request_read`, `search_issues`, `search_pull_requests` and `search_repositories`). Their names are the GitHub MCP server's own. Copilot hides exactly these ten from every agent, before the `tools` filter, when its `copilot_cli_gh_cli_over_mcp` setting prefers the `gh` CLI, and peons do those jobs with `gh`. They stay for hosts that offer them.
- Plan approval is unchanged: core still asks for it with a tagged `ask_user`, which the dashboard shows as a "Needs you" item.
- The dashboard data contract, the report block, the tier table and the pinned models are unchanged.
- Neither agent may use a tool to start sub-agents, and peon still can't start sessions. `save_session_automation` can technically start runtime sub-agents, so core uses it only to clear a child's automation. Core still has no MCP tools.

## 1.12.0 — 2026-12-10

### Added

- Job label: every kickoff prompt that `wintermute-core` writes starts with a `wintermute-job:` line naming the child's kind (`owner` or `one-off`), the tier-table row its job runs at and, for reviews, claims checks and fact-checks, the unit under review or check, plus a security flag on regular and critical reviews. Core checks the model and effort against that row before it creates the child. The eval grader reads the label instead of inferring each child's role, row and unit.
- `wintermute-peon` has a short note telling it to leave the kickoff label unchanged and not repeat it in reports.

### Changed

- A reviewer keeps the units and security flag in its job label. Re-checks that still fit its label go back to it; a review of another unit or with a different security flag goes to a new reviewer, even when an idle reviewer's model fits. A final panel judge's label covers every unit.
- A fact-checker checks only the unit in its job label. A fact-check of another unit goes to a new fact-checker.
- A session takes jobs only at the row in its job label. A job at another row goes to a new session, even when the session's model also fits that row.
- A one-off session is no longer made the owner when its job turns out to need follow-ups: core creates an owner session and hands it the one-off's result.

### Compatibility

- The dashboard data contract is unchanged: the `children` table, the report status line and the question tags are the same as in 1.11.3, and the dashboard doesn't read the label.
- The tier table and the pinned models are unchanged.

## 1.11.3 — 2026-12-10

### Fixed

- One-off workers run their final worktree status check in its own shell call so its exit code belongs to Git.

## 1.11.2 — 2026-12-09

### Added

- `wintermute-core` now includes `relay_user_message` and `relay_session_input` in its `tools` allowlist and documents when to use them.

## 1.11.1 — 2026-12-09

### Fixed

- The unit tests pass on Node.js 18, 20 and 22 again. Before, the test runner on those versions cancelled up to 11 tests in `tests/hub.test.mjs` and `tests/project-roots.test.mjs`. In each case, the first cancelled test waits only on the hub's watchdog, whose timer is unref'd, so the event loop emptied and every later test in the file was cancelled too. These tests now keep one ref'd timer while they run, stopped when the test ends or times out (`tests/helpers/keep-alive.mjs`). The plugin's code and behaviour don't change.

### Compatibility

- Nothing changes for users: the agents, the skills and the dashboard are the same as in 1.11.0.
- On Node.js 18 and 20, the tests that need `node:sqlite` skip.

## 1.11.0 — 2026-12-09

### Changed

- Wintermute moved to its own repository, [ncksol/wintermute](https://github.com/ncksol/wintermute), with its own marketplace, `wintermute`. Install it with:

  ```bash
  copilot plugin marketplace add ncksol/wintermute
  copilot plugin install wintermute@wintermute
  ```

  New releases come only from this marketplace. If you installed Wintermute from the `ai-tools` marketplace (`wintermute@ai-tools`), uninstall that copy and install from the new marketplace, then restart the Copilot app: see [Moving from the ai-tools marketplace](https://github.com/ncksol/wintermute/blob/main/plugin/README.md#moving-from-the-ai-tools-marketplace).
- The plugin folder after install is `~/.copilot/installed-plugins/wintermute/wintermute`. Run the browser launcher from there.
- `wintermute-core`'s note for maintainers names the new path of the dashboard design.
- `plugin.json` no longer has a top-level `category` field, which the Agent Plugins 1.0 schema doesn't allow. The marketplace entry keeps its `category`.

### Compatibility

- The agent IDs (`wintermute:wintermute-core`, `wintermute:wintermute-peon`), the skill names, the canvas id `swarm-dashboard`, port 7927 and the dashboard's data in `~/.copilot/swarm-dashboard/` don't change.
- Don't keep the `ai-tools` copy installed beside this one: both copies have the same agent IDs, canvas id and port.
- For contributors: the plugin is in `plugin/`, and `npm run validate` and the release scripts read the root `.github/plugin/marketplace.json` of this repository, whose name must be `wintermute`.

## 1.10.0 — 2026-11-24

### Changed

- `wintermute-core` and the `wintermute-project` skill pin Astra to `gpt-6.2-astra` instead of `gpt-6-astra`. Every Astra slot keeps its level.
- Regular and critical review: an Astra reviewer marks a finding must-fix or should-fix only with a concrete failing case or code path.
- Fact-check: an Astra fact-checker, like Sol, gives each claim a verdict with the source it checked and marks a claim unverified rather than judge it from memory.
- Critical review: security, authentication and secrets reviews follow one order, Astra at `xhigh`, Opus at `xhigh`, Carbon at `high`, skipping the author's vendor.
- Security review: on a permitted defensive review, when a reviewer isn't in the model list, or refuses, fails, times out or can't finish, the next eligible reviewer in that order starts the whole review at the same commit. A fallback never retries a request that isn't allowed. A refused or partial review never clears the gate; with no eligible reviewer left, the gate stays unverified and the user decides. A required second security review still runs.
- The High row and the investigation bullet prefer Opus at `xhigh` when the job, or finding the cause of a hard bug, needs a close read of a large existing codebase.
- The re-check note no longer says that Astra's re-reads cost the most.
- `wintermute-peon`, the `wintermute-project-worker` skill and Project `task` sub-agent briefs report a failed tool, command, fetch or source, and any part of the job declined or not done, even when worked around.
- "Never use these:" gives a corrected reason for Astra at `low` or `medium`.

## 1.9.0 — 2026-11-24

### Added

- `wintermute-core` and the `wintermute-project` skill add Gemini 4 Hydrogen (`gemini-4-hydrogen`) at `medium` in the Low row, beside Sonnet at `medium`, for read-only jobs only: searches, file sweeps and summaries of text it is given. Sol at `medium` stays the default for Low work.
- New "Never use these" entries rule out Hydrogen at `low`, `xhigh` or `max`, Hydrogen in any job other than a read-only Low job, and Hydrogen for web research that nobody checks.

### Changed

- The "Never use these" entry for `xhigh` now covers Neon and Hydrogen, and says that some Copilot runtimes don't handle `xhigh` reliably, instead of saying they run it as `medium`.

## 1.8.0 — 2026-11-24

### Added

- `wintermute-core` and the `wintermute-project` skill add Claude Fable 5.2 (`claude-fable-5.2`) at `high` in two roles: a second security reviewer, used when a mistake in the code would be very costly or the first security review is inconsistent, and the same-work judge, which settles a disagreement between two models given the same work. The first security review, the final panel and the disagreement panel's models don't change, and a disputed review finding still goes to the disagreement panel.
- Fable counts as its own vendor for the vendor rules, not as Anthropic, and is never one of the two vendors of the final panel or the disagreement panel.
- Both Fable roles are skipped when Fable isn't in the model list or the user has limited the work to one vendor. Wintermute then works as before: no second security review, and a same-work disagreement goes to the disagreement panel.
- A new "Never use these" line rules out Fable at `low`, `medium`, `xhigh` or `max`, and Fable in any other job.

## 1.7.0 — 2026-11-24

### Changed

- `wintermute-core` and the `wintermute-project` skill replace Gemini 4 Argon with Gemini 4 Neon (`gemini-4-neon`). Neon runs at `medium` for routine Mid work and light reviews, and at `high` for harder Mid work and hard debugging on a bounded code path. It does not own critical units, write plans that other agents follow, sit on panels or do unchecked web research.
- Carbon at `medium` takes closed-book fact-checks, and Carbon at `high` replaces Argon as the fallback for security reviews of OpenAI-written code. Carbon keeps its panel and Max consult seats.

## 1.6.0 — 2026-11-22

### Changed

- `wintermute-core` and the `wintermute-project` skill pin Sol to `gpt-6.2-sol` instead of `gpt-6.1-sol`. Every Sol slot keeps its level.
- Fact-check: a source-backed check of a load-bearing document gets Astra at `xhigh`; Sol is no longer an option there, and Argon at `high` stays for closed-book checks. Sol at `high` keeps routine checks and gives each claim a verdict with the source it checked, marking a claim unverified rather than judging it from memory.
- Light review: a Sol reviewer marks a finding must-fix or should-fix only with a concrete failing case or code path.
- The Mid row and the investigation bullet prefer Sol when tests, a reproducer or a runnable check confirm the result, and Opus when the job depends on reading a large existing codebase that tests cover poorly.
- "Never use these:" adds Sol at `low` for anything but a single command or lookup, and the Astra `low`/`medium` line now compares with Sol at `medium` on the AA Intelligence Index.

## 1.5.8 — 2026-11-21

### Fixed

- A run summary is no longer lost when a Copilot app Project with no child session finishes while a partial read of the app database hides it, and its opt-in can't be read on the next poll. The save waits until the Project shows again, or until a read confirms that it was removed or turned wintermute off. This closes the first known limitation from 1.5.5 (#154).
- After you open a run's summary, a save that keeps failing is tried less and less often, as for any other run, instead of on every poll. Opening the run again still tries the save at once. This closes the second known limitation from 1.5.5.
- When the dashboard server replaces a stuck engine, the new engine saves the run summaries that the old one still owed: a save that failed and waits for a retry, a save that was still being written, and a run that finished before the old engine saw it. It keeps them owed when its first read finds no app database. The replaced engine stores nothing, and a write it had already started can no longer land over the newer summary.
- A refresh now counts each SQLite statement that finishes as progress. A refresh whose database reads are slow but finish is no longer taken for a stuck one, while a statement that never finishes still makes the server replace its engine.

## 1.5.7 — 2026-11-21

### Fixed

- A relayed question whose context is only a need tag shows "Relayed question" instead of blank text or a raw tag. A matched child question keeps its own text and time.
- Received cross-session reports keep their `purpose`, so a child's request for input or error still shows as `needs_input` or `blocked` when its own log is unavailable.
- The activity feed names the child when a Project updates or clears its schedule using `automation_session_id`.
- Dispatch records keep the exact child ID from both repository-child `(id: ...)` and chat-child `(session_id: ...)` creation results.

## 1.5.6 — 2026-11-21

### Changed

- The Copilot app Projects skills, `wintermute-project` and `wintermute-project-worker`, are no longer an evaluation: the README's Projects section, a short section in the quick start and a Projects section in the dashboard guide describe them. The skills' rules don't change, except that `wintermute-project` no longer says the dashboard ignores a relayed question's tag.

### Known limitations

- A session that only runs one of a Project's schedules, and that the app links to the Project as a child, still shows as a unit, and its cost counts. Without that link, neither the session nor its cost is in the swarm. The app records who owns a schedule but not why a session was created, so the dashboard can't yet tell such a child apart (Projects design U12). The dashboard guide and the dashboard design say so.

## 1.5.5 — 2026-11-21

### Added

- The dashboard reads Copilot app Projects. A Project that has turned wintermute on with the `wintermute-project` skill shows as a swarm before it has a child session, for example while it works only through sub-agents; a Project with child sessions shows as before. A Project's swarm names the repository that most of its child sessions work in; each child's PR still comes from its own repository. Run summaries saved by earlier versions are rebuilt once where the run's logs are still complete.

### Fixed

- A refresh that can't read one of the app database's tables, for example while the database is busy, no longer saves or confirms a run summary from that partial read, or from that read reused when the database is then missing, so a saved summary keeps its project until a later read succeeds. A run whose summary can't be saved as it finishes, for example during such a read, while one of its logs is missing for a moment, or when the write fails, is saved by a later refresh without anyone opening it; a run whose log is gone for good isn't rebuilt for it. A failed read of the Projects table keeps the Projects from the last good read.

### Known limitations

- A Project with no child session can still lose a summary save that is waiting for a retry, if its opt-in can't be read on the next poll. After you open a run's summary, a save that keeps failing is tried on every poll instead of less and less often (#154). Both are fixed in 1.5.8.

## 1.5.4 — 2026-11-20

### Added

- The dashboard's top bar says "Data stale since HH:MM" when the server stays connected but has not finished a refresh for three poll intervals. Heartbeats now carry the time of the last finished refresh, which the server keeps when it replaces its engine.
- `/api/health` reports the state of the server's file system check (`pool`), when the last refresh finished (`lastRefreshAt`), when the current refresh started (`refreshStartedAt`, the first of any attempts restarted since), when it last made progress (`progressAt`) and how many times it has been restarted (`restarts`).

### Fixed

- A dashboard server whose host process stops finishing file system calls no longer serves frozen data. Every 10 seconds it checks that a file system call finishes. When one has not finished after 20 seconds, it marks itself broken, closes its listener and connections, and never binds the port again, so another host's server takes over.
- Other hosts no longer reuse a server on the port whose health reports a broken check, or a refresh that has made no progress for more than 70 seconds; they wait for it to close and take the port over. Each health check opens a new connection, so a server that has just closed is reported as not answering rather than as another program on the port.
- A refresh that makes no progress for 60 seconds while file system calls still finish is logged with the stage it is stuck in, and the server replaces its engine, so later refreshes run. A slow refresh that keeps reading files or sessions is left to finish. After 3 replacements in a row without a finished refresh, the server logs an error and stops replacing the engine until a refresh finishes.
- A request waiting on a replaced engine is answered by the new one. A request cut short because the server closes either gets `503` with `Retry-After` or is disconnected; retry it in both cases. A request that is still running keeps its engine, so the server does not drop that engine as idle under it.
- An engine that the server replaces, drops as idle or drops when it closes no longer stores a run summary over a newer one if its refresh is still running.
- The launcher exits with status 1 when its server breaks. If a stuck file system call still holds the process open 2 seconds later, it ends itself with SIGTERM, because a normal exit waits for that call. It sends the signal even when stderr cannot take its last note.
- A run page whose run failed to load loads it again on the next connection, including when the load failed before the first connection or just after one opened. A load that is still running is not started twice, even when you open another run and come back while it runs.
- When the broken process is the only host, opening the dashboard fails with a `reload_extensions` error that asks you to reload extensions. The runtime does not restart an extension process that exits, so the process stays up and reports the error rather than exiting.

## 1.5.3 — 2026-11-20

### Fixed

- `wintermute-core` archives children it kept after their job was done. Reviewers, final panel judges, merged owners and one-offs with a planned follow-up each stayed until a later event, but no rule archived them when that event came, so they stayed until the user asked for a clean-up. Each kept child now has a keep reason in `child_notes` that names its release event. A cleanup sweep runs when a PR merges, a unit ends, the final panel passes, a planned follow-up finishes, the user says work is done or dropped, and after a resume or compaction. It archives every due child, including any claims checker whose verdict is recorded, after the usual safety checks and without asking. A merged owner whose final panel has already passed, or whose PR was the last one, is archived at once.

## 1.5.2 — 2026-11-20

### Fixed

- The session orchestrator and Project coordinator archive each claims checker when they record its verdict and the usual archive checks pass. Each later claims check gets a new checker. Reviewers and final panel judges still stay for re-checks (#148).

## 1.5.1 — 2026-11-20

### Added

- When a Copilot app Project sets or clears a schedule, the feed names the child only if the save passes the child's `session_id`. The entry appears under the Project's activity, while the schedule row belongs to the child.

### Fixed

- The feed says a session set, ran or cleared a schedule. A pending, failed or aborted save no longer adds a feed entry, sets a displayed interval or moves a PR into review.

### Known limitations

- Linked schedule sessions still appear as units and count toward swarm cost. The app records who owns the schedule, but that does not establish why the session was created (Projects design U12).

## 1.5.0 — 2026-11-20

### Added

- In a Copilot app Project, the dashboard uses the app's copy of a handoff when the unit's own report is unavailable. An assignment that ends without a report gets an "ended without a report" entry in the feed and timeline without marking the unit complete.
- Relayed questions appear under the child in "Needs you." A matching relay supplies the tag and keeps the child's question and time. Without comparable request IDs, a relay matches the child's sole earlier open question even when its context differs. With several open questions, it needs a unique text match. A relay that ends without an answer does not count as answered. Older run summaries count relay waits when the engine can rebuild them from complete logs.

## 1.4.1 — 2026-11-20

### Fixed

- `wintermute-project` and `wintermute-project-worker`: a child acts on its coordinator's assignment for a PR change, and the coordinator sends one only when it holds your go-ahead for that change or a standing delegation you gave it in the Project. Children no longer need your own message forwarded to them, which the app can refuse after the turn you sent it in. An assignment only selects work within the child's own authority: it can't widen it or stand in for a separate approval, such as a command that a child's session holds for you. A child without the authority reports that it is blocked, and the coordinator uses its own path or asks you.
- Both skills: an action on an existing PR names that PR by its number or URL, never by its branch alone, so a second PR on the same branch, base and commit isn't mistaken for it. A PR go-ahead question names the PR the same way, or its head branch before it is opened.
- `wintermute-project`: one rule decides which commit a review, claims check or panel verdict covers, and the publish and merge steps all use it. Verdicts carried forward to a new commit after a mechanical change count only at the same base branch and merge base, and only when the coordinator recorded the carry-forward and read it back before the publish or merge at that commit; a write that changed no row records nothing, and a rebase is never mechanical in advance. A publish assignment names a clean review and claims check that cover its commit, including through a carry-forward, and the owner checks this before it opens or publishes the PR: a missing, pending or failed verdict stops it.
- Both skills: every action that makes a PR ready for review starts with a live read, by the owner or the coordinator, whoever acts: a read that finds no PR open from the branch before a new PR is opened ready, and a read of the named draft before it leaves draft. The read afterwards is of the PR that the opening returned, or the named PR, and must show it ready at the checked commit and base.
- Both skills say that a PR gets its title and body when it is opened, and that later edits to them stay with you, like retargets and label changes. An owner's pushes to its own branch are its ordinary work, not PR changes.
- `wintermute-project-worker`: a test or check command keeps its own exit code in the log when its output goes through a pipe: the shell call ends with that exit code, which printing it alone doesn't do, and no later command in the same call hides it.

## 1.4.0 — 2026-11-20

### Changed

- `wintermute-core` and the `wintermute-project` skill pin one exact model ID per family instead of using the newest version in the model list (#133): Opus `claude-opus-5.5`, Sonnet `claude-sonnet-5.5`, Sol `gpt-6.1-sol`, Astra `gpt-6-astra`, Terra `gpt-6.1-terra`, Argon `gemini-4-argon` and Carbon `gemini-4-carbon`. A new "Pinned models:" list in "Models and effort" maps each family name to its ID and vendor, so every tier and review row, the "Never use these:" list and the rest of the text resolve to one ID. When a pinned ID isn't offered, the agent uses another pinned option from the same row that qualifies for the job under that row's limits and the vendor and security-routing rules, at that row's level, and records the substitution; if none qualifies, or the job has no table row, it asks the user. A security review of OpenAI-written code also falls back to Argon at `high` when Opus isn't offered. It never moves to another version of a family on its own: moving to a new version is an explicit change with a version bump and a CHANGELOG entry.
- `npm run validate` also fails when the "Pinned models:" list in `wintermute-project` differs from the one in `wintermute-core`.

## 1.3.0 — 2026-11-19

### Added

- Two experimental skills for GitHub Copilot app Projects. `wintermute-project` gives a Project's own coordinator wintermute's rules: units, a model and effort for every job, an independent review from another vendor and a claims check before every merge, and at most two repair cycles. The Project's Overview, Inbox, Library and Automations work as usual. `wintermute-project-worker` gives the Project's child sessions their rules for assignments, reports and publishing. The skills act only on a message that starts with `/wintermute-project`, or in a Project whose memory has the opt-in line that the command saves; anywhere else the Project works as usual. They open, publish or merge a PR only after the user's go-ahead for it, and publish or merge it only at the commit that passed its review and claims check. They are an evaluation and may be removed. The agents are unchanged.
- `npm run validate` checks both skills, and fails when the tier table or the "Never use these:" list in `wintermute-project` differs from the one in `wintermute-core`, or when either can't be read without guessing.

## 1.2.6 — 2026-11-19

### Fixed

- The dashboard canvas extension loads on Copilot CLI runtime 1.0.114 and later, which renamed the extension SDK to `@microsoft/copilot-sdk` (#134). The extension imports `@microsoft/copilot-sdk/extension` and falls back to `@github/copilot-sdk/extension` only when the new package is missing, so it still loads on earlier runtimes. Any other load error is reported as is, and when neither package resolves the error names both.

## 1.2.5 — 2026-11-18

### Fixed

- Failed tool calls count toward Spinning only after the session's last successful non-polling tool call (#131). A session that recovers from a burst of failures, such as many parallel reads of a wrong path, goes back to busy at its next successful call; a loop that keeps failing, or only polls, still flags. The threshold (5) and the 30-minute busy window are unchanged.
- The compaction reason now reads "<n> context compactions with no work between them", and `DASHBOARD.md` describes the current failure and compaction rules.

## 1.2.4 — 2026-11-18

### Fixed

- Context compactions count toward Spinning only when two consecutive compactions occur in the status window without a successful non-polling tool call between them (#129). Failed calls and polling do not count as progress.

## 1.2.3 — 2026-11-18

### Fixed

- A unit blocked on the orchestrator no longer reads "has had no reply" when the orchestrator has acted on its `needs_input` report by sending work to other sessions, such as the unit's reviewer or claims checker, without messaging the unit (#127). The reason now names those sessions and their state (working, has reported, or ended without a report) and says the orchestrator hasn't replied to the unit yet. The unit stays blocked on the orchestrator until the orchestrator replies to it, so this never hides a request. Work counts when a message or a new session's kickoff from the orchestrator, sent after the report, names the unit's label, PR or report commit. A message counts from when the orchestrator sent it, not when it arrived; a PR named with its repository must match the unit's provider, repository and number; and a started session is followed by the id its create returned, so renaming it doesn't matter.
- `wintermute-peon` reports `complete`, not `needs_input`, when its pushed commit only waits for its planned review and claims check. When an owner's `needs_input` report asks for its review or claims check, `wintermute-core` tells the owner which unit has the job when it starts it, which clears the owner's block on the dashboard. It doesn't message an owner that reported `complete` just to say this.

## 1.2.2 — 2026-11-17

### Fixed

- `wintermute-core` ends expected child archive confirmations without a reply and no longer checks the archived child. Other archives are recorded silently if the unit had ended, or reported as a lost child if work remains. Late idle or error notices stay quiet unless they bring a new result or blocker.

## 1.2.1 — 2026-11-17

### Changed

- The dashboard's swarm picker appears only on the standalone page in a browser. The canvas in the Copilot app no longer shows it, because it shows the swarm it was opened for.

## 1.2.0 — 2026-11-16

### Changed

- Simple PR jobs no longer go to the session that owns the PR. `wintermute-core` reads PR state, CI and policy results, merges after the go-ahead, retargets, re-queues builds and adds reviewers or labels itself as a quick job, or gives the job to a Low-tier one-off session when it outgrows a quick job, such as a wait for CI. Owners keep the jobs that need their knowledge of the work: fixes, review comments and replies, rebases, PR text and decisions about the PR. The go-ahead, claims check, review and final panel rules are unchanged.
- Simple PR jobs change only the PR, never the child's branch. Merges keep the source branch, because deleting it would be a write to the child's branch and other PRs may still target it.
- `wintermute-peon` expects the orchestrator or a one-off session to merge or retarget its PR, and reads the PR's state again before it acts on it after a pause. Before a merge or retarget of a PR whose owner is busy on it or may have an Agent merge running, `wintermute-core` tells the owner first, and the owner stops the Agent merge and pauses until the job is done.
- Both agents use the `az` CLI for Azure DevOps, not the app's native PR tools, `az rest` or Agent merge unless the user asks, and trim its output with `--query` or `jq`.

### Added

- The reference-only `wintermute-pr-commands` skill, with the tested `az` commands for Azure DevOps PR work and the tested `gh` reads for GitHub: reads of PR state, votes, policies, builds, threads, labels and work items, and the verified writes (thread reply, description, label, completion that keeps the source branch, retarget through the SDK bundled with `az`, work-item state). It also says how to read the results and lists the operations that have no tested command yet. Both agents load it once, by its bare name, before Azure DevOps or GitHub PR work. The skill runs nothing and grants no permission.

## 1.1.1 — 2026-11-15

### Fixed

- `wintermute-peon` and `wintermute-core` now get the PowerShell tools (`powershell`, `read_powershell`, `write_powershell`, `stop_powershell`, `list_powershell`). Before this fix, both agents had no shell on Windows, because Copilot CLI gives Windows sessions these tools in place of the bash tools.
- The dashboard's stuck detection applies the `bash` and `read_bash` time limits to `powershell` and `read_powershell`.

## 1.1.0 — 2026-11-14

### Added

- `wintermute-peon` can use Copilot Browser (`browser-use/*`) and Computer Use (`computer-use/*`), so child sessions can work with live web pages, sites behind a sign-in and desktop app UI. Approvals and sign-ins those tools ask for go to the orchestrator as `needs_input` reports.
- `wintermute-core` knows its children have these tools and routes such jobs to them.

## 1.0.0 — 2026-11-12

The first stable release. New to Wintermute? Start with the [quick start](https://github.com/ncksol/ai_tools/blob/main/ghcp/plugins/wintermute/QUICKSTART.md).

### What's in it

- `wintermute-core` (`wintermute:wintermute-core`): an orchestrator agent for the GitHub Copilot app. It plans the work, splits it into units and hands each unit to its own child session. It brings plans, questions and PR go-aheads to you, tagged with the units they concern, and before a unit merges it has the unit reviewed by a model from another vendor and its claims checked independently. It never starts sub-agents, and does only quick jobs itself.
- `wintermute-peon` (`wintermute:wintermute-peon`): the agent every child session runs as. It does one unit, reports to the orchestrator in a fixed format, and asks the orchestrator when it needs another agent; it can't start sub-agents or sessions.
- The swarm dashboard: a watch-only view of each swarm, as the `swarm-dashboard` canvas in the app, or in a browser through a local launcher (`http://127.0.0.1:7927/` by default). It shows a card per unit, what waits on you, activity, a timeline, the plan and a board, cost in dollars, stuck and stalled work, and the history of finished runs, in light and dark themes. It reads Copilot's local data read-only. The [dashboard guide](https://github.com/ncksol/ai_tools/blob/main/ghcp/plugins/wintermute/DASHBOARD.md) shows every view.
- Commands for the browser launcher, JSON snapshots, tests, plugin validation, layout checks and releases.
- From this release, versions follow semantic versioning: a new major version for incompatible changes to agent IDs, invocation behaviour, the canvas ID or the report and dashboard contracts.

### Fixed

- Installed plugins in the GitHub Copilot app now show Wintermute's banner mark as their icon, on a square tile that works in light and dark themes.
- The package validator checks the icon's reference, file type, plugin-directory boundary and the app's byte limit.
- The dashboard tab in the app is labelled Wintermute; its canvas ID stays `swarm-dashboard`.

## 0.12.0 — 2026-11-11

### Changed

- The plugin ships one orchestrator, the one that delegates only to child sessions. `hands-on-session-orchestrator` is now `wintermute-core` (`wintermute:wintermute-core`), and its worker `session-worker` is now `wintermute-peon` (`wintermute:wintermute-peon`). Their prompts change only in these names and in dropping mentions of the removed agents. Select `wintermute:wintermute-core` for new orchestrator sessions, and update any setting, memory or script that names the old IDs.
- A running session keeps the agent it started with, but each new child session loads its agent from the installed plugin. An orchestrator session started before this update can't create children, because `wintermute:session-worker` no longer exists. Finish or archive such sessions, and start new work with `wintermute-core`.

### Removed

- The `hands-on-orchestrator` agent, which handed one-off jobs to sub-agents, and its sub-agent worker `orchestrator-worker`. Use `wintermute-core` instead.
- The swarm dashboard counts only `wintermute-core` sessions as orchestrators. Past runs of the old agents that never started a child session no longer show as swarms. Runs with child sessions still show.

## 0.11.0 — 2026-11-11

### Changed

- Both orchestrators use Gemini 4 Carbon at `medium` for harder Mid implementation and light review, and at `high` for hard find-and-fix debugging when quality matters more than cost. Carbon takes the Google judge seat at `medium` on regular final panels and `high` on critical final panels and disagreement panels. Code-centred consults can use Carbon at `high`, but long-document and security consults cannot. Argon stays for routine Mid work and closed-book fact-checks.
- Argon and Carbon count as one Google vendor for author-review separation and panel selection. Neither may run at `xhigh` or `max` or do unchecked web research; Carbon at `low` is excluded.
- Security reviews of OpenAI-written code use Opus at `xhigh`, with Argon at `high` if Opus refuses, fails or times out. All other code still goes to Astra at `xhigh`.

## 0.10.0 — 2026-11-11

### Changed

- The Board follows the Cards tab and the header. Its columns are Planned (when there are planned units), In progress, In review (active units with an open or draft PR, shown once the swarm has had a PR) and Finished (the latest 10, with Show all). Archived units wait under one closed row below the columns. Cards show the state in words, the PR or a sub-agent's type, the Needs you marker, the warning mark and the cost in dollars, all with the neutral border. The Cards tab's link to archived units opens that row.

## 0.9.4 — 2026-11-10

### Fixed

- Finished reviewers, claims checks, research and one-off jobs read as "done", not "closed" or "closed, not merged" (#112). A registry `closed` unit with no PR of its own and a complete latest report gets the new outcome `done`: "done" in Finished, even when it stopped, and "Done" in Plan. History counts it apart from closed units and doesn't mark it in peach. Other closed units read "closed, not merged" with a PR of their own and "closed" without one, in Plan too.
- A unit no longer owns a PR that its status lines name when the registry records that PR for another unit, as a reviewer's do. The dashboard doesn't take that PR as the unit's own `pr`, even when its reports mention it. The new snapshot field `reviewedPr` holds it, and when the unit has no PR of its own, its card and details say "reviews PR #…" and it no longer counts as in review. A status-line PR that no other unit records is still the unit's own.
- Run summaries record the rules they were built with. Summaries saved before 0.9.4 are rebuilt when every log of the run can be read and the run has lost no cost or child sessions since; the others are kept as they are. Until you open such a run in History, its row shows "—" for busy time and merged count; opening it rebuilds the summary. Dashboards older than 0.9.4 can't read summaries that 0.9.4 saves, so don't go back to an older version after you update.

## 0.9.3 — 2026-11-10

### Fixed

- A session whose process ended while it was idle, with no `session.shutdown` event, shows as stopped instead of crashed. Quitting the Copilot app can end idle session processes without writing that event; on 2026-11-10 one quit wrote it for none of 16 sessions, and the dashboard then showed the orchestrator and its idle children as "Crashed · Process ended unexpectedly". A session still counts as crashed when its process ended with work open: a turn, tool call, question or plan, or running sub-agent, or the app marks it as running. A resume that closes that open work keeps the crash until the session does new work.

## 0.9.2 — 2026-11-10

### Fixed

- Swarms with no active units no longer show a false stall or add a false "waiting on you" item (#108). Stall detection and Cards share the same finished-unit rules; open questions and plans still require attention.

## 0.9.1 — 2026-11-09

### Fixed

- Restarting the Copilot app no longer brings finished swarms back to Live or makes normally stopped sessions look crashed and stalled (#106). Shutdown, resume, remote connection notices (`session.info` with `infoType: remote`), remote-steerable changes, main-session settings changes, session-start/end hooks and cumulative usage checkpoints do not count as work in session snapshots or the run list. Other info types, work-related hooks and sub-agent settings still count as activity. Resumes and settings still apply their model, mode and reasoning effort; new work still moves the clock and clears the previous shutdown outcome.
- Large shutdown accounting payloads use the same event classification in the run list, including lines above 64 KiB. Repeated bookkeeping shutdowns keep the first stopped time after the last work.
- History summaries whose finish time came from bookkeeping are rebuilt when complete logs show an earlier work time without a drop in cost. Missing or unreadable logs and cost lost through deleted child workspaces keep the saved summary.

## 0.9.0 — 2026-11-09

### Added

- Session snapshots now include `busySince`: the start of the current busy period, which is the open turn or turns that followed each other within 5 s, or for a sub-agent unit the open run; null when nothing is open. Unlike `since`, it stays put when a busy session stalls, so a card keeps the report it sent earlier in the same busy period.

### Changed

- The Cards tab is redesigned (#103). Every active card has three rows and the same height, 162 px. The head has a status mark (the ring with a state icon inside), the unit's label and name, its state in words with its time, and its PR with the PR's state or a sub-agent's type. A now line, up to two lines, says what the unit is doing or said last: its own question or plan, the stuck tool call, the todo in progress, the sync sub-agent it waits for, the tool call's description, or its latest report and its age. The footer has a Needs you marker when an item names the unit, running and stuck sub-agent chips, todos done, the model and reasoning effort, and the cost in dollars. When the footer runs out of space its left side folds; the marker, the model and the cost never hide. Running time, the cost bar, the Progress, Stage, Monitor, Type and Mode rows, the report badge and the tool chip move to the details view only.
- Stuck states name their cause on cards and in the header: "Stuck · tool call" and "Stuck · silent". A sub-agent's own card says "silent". The details view and the cockpit keep their words.
- Finished units leave the grid for a Finished section below it, closed by default. A unit is finished when it stopped, merged, completed, failed, crashed, was cancelled or closed without merging, or when it is idle with a complete latest report and no PR still open. A unit with an open question or plan of its own stays on the grid. Orchestrator sub-agents move there as soon as they end, instead of staying on the grid for 10 minutes. The section shows mini cards, latest first, that say "closed" for a unit that never had a PR and "closed, not merged" for one that had.
- The orchestrator header is the orchestrator's card: a status mark, the run name, its state in words, and a now line that says what it is doing, its question or plan, a stall, or what it waits for. The swarm cost shows in dollars. The count tiles follow the grid: working, stuck, waiting on you, blocked, idle and finished.
- The Needs you band is gone from the regular view. Its items show on the cards and in the header, and the Timeline, Plan, Board and Activity tabs show one line with how much waits on you and the oldest wait, which opens the Cards tab. The cockpit's Needs panel is unchanged.
- Every card on the Cards tab has the neutral border. The Board keeps its kind borders.
- A card whose data could not all be read shows a warning mark; its tooltip says what failed.
- While the page is disconnected, the cards and the Finished section dim, the marks stop moving and the clocks stop. The status says since when the data is shown.

### Upgrading

- A shared dashboard server that is already running keeps its version. Reload extensions in every session or restart the app to get this one.

## 0.8.0 — 2026-11-09

### Added

- Session snapshots now include `todo`, `toolDesc` and `dataWarning` for the Cards tab and orchestrator header redesign. The current todo uses the latest known update time, then the smallest id to break ties. Tool descriptions follow the displayed tool call without replacing its command-first summary. Data warnings identify missing or unreadable logs and incomplete usage, stay within the affected sessions and sub-agent source logs, and clear once the data can be read in full. Log warnings keep the first failure time in local 24-hour format until recovery. Sub-agent usage warnings say the cost may be incomplete because a bad line cannot always be attributed to one sub-agent.

## 0.7.1 — 2026-11-09

### Changed

- A re-check stays small. In `hands-on-orchestrator` and `hands-on-session-orchestrator`, a re-check brief now tells the reviewer to run code only to settle a possible finding, with the smallest check that settles it. The reviewer doesn't repeat the owner's test runs, full test suites or mutation checks, even when a project's test rules ask authors for them. The owner's evidence and CI cover those, and so does the claims check when one runs. Before this, a reviewer could rerun mutation checks and full suites for a 14-line follow-up.

### Upgrading

- Running sessions keep the prompts they started with.

## 0.7.0 — 2026-11-06

### Changed

- Follow-up work is sized on its own. `hands-on-orchestrator` and `hands-on-session-orchestrator` have a new "Follow-up jobs" rule in "Evidence and review". Every fix, reviewer re-check, panel re-check, claims check and rebase is sized from the diff at the pushed commit and the owner's test and CI evidence, with the same inputs as planning. It no longer inherits the unit's tier, review rows, reviewer count or critical status. An owner still does the fixes and rebases on its own work at its own model; sizing sets their review and checks. A mechanical change that tests and CI fully cover needs no reviewer re-check. A small change with real logic gets at most one reviewer. A significant change gets the unit's original reviewers, and a change that meets a critical-unit trigger gets a critical review, even in a regular unit. Lower scrutiny needs evidence the orchestrator states; if unsure, it chooses the higher level, and it records one line for each follow-up.
- A mechanical follow-up may skip its separate claims check when an earlier claims check passed for the unit, the whole change since that check is mechanical, touches no build, CI or test configuration and removes or skips no tests, and CI's test job ran and passed at the exact new head. The orchestrator reads that CI result itself and records it. A unit's first claims check and the claims check on `main` after the last merge always run.
- A new Light review row (Sol at `high`, Sonnet at `xhigh` or Argon at `high`, never from the author's vendor) is only for small follow-ups with real logic and no critical-unit trigger, never for a unit's first review.
- A claims check may go to the unit's own idle claims checker from an earlier check, which the orchestrator now keeps until the unit merges. A claims check still never goes to a reviewer, a judge or any other agent.
- "Re-checks", "Critical units", the fix PR for a panel finding and "Models and effort" point to the new rule. After the final panel, the judges re-check a change only when it can affect how units work together or the spec as a whole.

### Upgrading

- Running sessions keep the prompts they started with.

## 0.6.0 — 2026-11-02

### Changed

- Claims checks have their own route. `hands-on-orchestrator` and `hands-on-session-orchestrator` decide whether a job is a review or a claims check before they choose who does it, and split a request that asks for both. Every claims check, including a request to refresh earlier claims and the check of the orchestrator's own unit, goes to a new claims checker at the Claims check row (Sol at `medium`, or Opus at `low` if Sol isn't listed): a `wintermute:orchestrator-worker` sub-agent or a `wintermute:session-worker` one-off session. An idle reviewer's context is no longer a reason to send it a claims job, and the claims check row is no longer called a review row. The claims brief gives the exact pushed head commit and the base branch. Reviewers may still run tests to establish a finding.
- When a worker is asked to do a claims job as part of a review, it does the review, leaves the claims job undone and reports it for a separate claims checker.
- Required reviews, panels, security reviews and claims checks, and when they run, are unchanged.

### Upgrading

- Running sessions keep the prompts they started with.

## 0.5.0 — 2026-11-02

### Changed

- The agents no longer watch PRs. `hands-on-orchestrator` and `hands-on-session-orchestrator` no longer tell a child to start a PR monitor when it publishes a PR, or to stop one when it merges, and they forbid any replacement: no session automation, event subscription, polling loop, background script, heartbeat or extra agent to watch a PR. `session-worker` has the same rule and sends `complete` once its PR is open and its assigned gates are done. A reply to a later status check while a unit only waits for reviews is also `complete`, in all three agents' report rules, so the dashboard keeps counting the unit as waiting on review. One-shot PR checks for assigned work are unchanged. When a required gate needs CI that is still running, the owner may wait for it once, with one blocking command limited to about 30 minutes, then report the result or that CI is still pending. Nothing reacts to new reviewer activity on its own any more; review comments go to the PR's owner as owned work when the orchestrator learns of them.
- The swarm dashboard shows "no monitor" for an open PR with no schedule, instead of a missing-monitor warning, and no longer says a monitor starts when the PR opens. A configured schedule that is overdue still shows as missing. Live PR lookups and past monitor checks are unchanged.
- A unit that has done its part counts as waiting on review: its latest report is `complete`, its PR is open (draft or ready), and the orchestrator hasn't replied since. It no longer makes the swarm count as stalled. A swarm is stalled only when the orchestrator and every other open unit are idle. The stalled reason no longer mentions a monitor. As before, a run with no activity for 2 hours moves to History.

### Upgrading

- Running sessions keep the prompts they started with, and PR-monitor schedules they already created keep running. Stop those in the app, or archive their session, if you no longer want them.

## 0.4.0 — 2026-11-02

### Removed

- The `orchestrator` and `session-orchestrator` agents. Use `hands-on-orchestrator` or `hands-on-session-orchestrator` instead. Switch any session or setting that selects a removed agent to one of these.
- The swarm dashboard no longer counts a session as an orchestrator because its agent is one of the removed ones, so their past runs without child sessions no longer show as swarms.
- `npm run validate` now reports any agent file in `com.github.copilot/agents/` that the plugin doesn't package.

### Changed

- `orchestrator-worker` no longer says the orchestrator that starts it has no shell, file, search or web tools. Its only caller, `hands-on-orchestrator`, has them but does only quick jobs itself.

## 0.3.4 — 2026-10-29

### Changed

- `hands-on-orchestrator` now has the same instructions as `hands-on-session-orchestrator`, apart from delegating one-off jobs to sub-agents instead of one-off sessions. Before, only the session variants had "Split work for speed", which tells them the user measures wall-clock time and how to plan for it, so evals that compared the two hands-on variants also compared different planning instructions. `hands-on-orchestrator` gains that section, adapted to sub-agents, and four rules from `hands-on-session-orchestrator`:
  - confirm that a child started before you count on it;
  - give each sub-agent one job;
  - a sub-agent gets the tier or review row of its job;
  - tell each owner that you start its review and claims check.
- `orchestrator` is unchanged, so it still lacks these rules.

## 0.3.3 — 2026-10-29

### Fixed

- The dashboard now shows every session that a chat or a Copilot app Project created. Before, it showed only the first one. A chat orchestrator's swarm, or a Project, that started several sessions showed one unit, and the cost of the other sessions was missing. Sessions created by another project session still need a parent link, and detached sessions, which the app records without a creator, stay top-level sessions.

## 0.3.2 — 2026-10-29

### Fixed

- Cost warnings about missing or unreadable session logs and invalid usage lines now appear only on the swarm that contains the session, including child sessions and older aliases. Unrelated swarms no longer show those data warnings. Engine-wide diagnostics still appear on every swarm, and aggregate engine diagnostics still include all session warnings.

## 0.3.1 — 2026-10-27

Fixes child sessions that failed to start because their base branch wasn't pushed yet ([#70](https://github.com/ncksol/ai_tools/issues/70)), in `orchestrator`, `session-orchestrator`, `hands-on-orchestrator` and `hands-on-session-orchestrator`.

### Fixed

- "Choose the delegation type" says a child's `base_branch` must already be pushed to origin. For another unit's branch, the orchestrator waits until that unit reports a pushed commit. This covers review and check sessions too.
- When `create_session` reports that workspace setup failed, the orchestrator archives the broken session, notes it in `child_notes`, fixes the cause and tries once more as a new unit. It never retries several at once.
- The `hands-on-` orchestrators push their own branch before they hand their own unit to a child.
- The session variants still stack dependent units early, but only once the parent has pushed its branch.

## 0.3.0 — 2026-10-27

New model routing in `orchestrator`, `session-orchestrator`, `hands-on-orchestrator` and `hands-on-session-orchestrator`, based on a study of which models and effort levels suit which jobs.

### Changed

- Every row names only levels that Copilot offers: Argon runs at `high`, not `xhigh`, in the Mid tier and on both panels.
- Low tier: Sol at `medium`, or at `low` for a single command or lookup; Sonnet at `medium` only for read-only jobs. If Sol isn't available, Opus at `low` takes the jobs that aren't read-only. The claims check runs on Sol at `medium`, or Opus at `low`.
- Mid tier: Opus at `medium` or `high`, Sol at `high` or `xhigh`, Sonnet at `xhigh`, or Argon at `medium` or `high`. The defaults are Opus at `medium` and Sol at `high`. Astra no longer runs at Mid.
- High tier adds Sol at `max` for long autonomous coding or terminal work and for find-and-fix debugging. A unit marked critical now runs at High by default.
- Max tier: Opus at `max` for orchestration, and Opus or Astra at `max` for consults. Execution may now run at Max in two roles, Astra for incident RCA and Opus for the hardest implementation, but only when success matters more than cost and the user approves. Automatic tier-ups still stop at High.
- Critical reviews and the critical final panel run Opus at `xhigh` instead of `max`. The disagreement panel keeps Opus at `max`.
- If a model family isn't available, the fallback family runs at the level its row gives it.

### Added

- Routing for security, authentication and secrets reviews: Argon at `high` for code written by OpenAI models, with Opus at `xhigh` if Argon fails, and Astra at `xhigh` for all other code, including code with no model author. `orchestrator` and `hands-on-orchestrator` pass this route to their children for the reviews the children start themselves.
- Routing for investigation and debugging. Opus is never the only investigator of an incident: when an Opus owner investigates an incident in its own work, the orchestrator adds an independent investigator on Astra at `xhigh`, and the owner still owns the fix.
- Document draft and fact-check rows in the model table. Every load-bearing document gets a drafter and a fact-checker from different vendors. A shallow draft or fact-check is run again at the next level its row lists for that model, never at Max; at the top of its row it is treated as unverified instead.
- A list of model and level combinations never to use. Reviewers and fact-checkers never come from the author's vendor; panel judges keep their own vendor rules.
- Kickoff prompts for units that implement code at the Mid tier include acceptance tests written from the spec, which the unit implements and makes pass.
- Every code-review brief asks the reviewer to report every finding, including the briefs that children write.
- The README says the orchestrators are meant to run on Opus 5.5 at `max`.

## 0.2.2 — 2026-10-25

### Fixed

- Costs were 0 for every session started since the Copilot app moved its sessions to the native runtime (app 1.1.31), which no longer writes `~/.copilot/session-store.db` ([#71](https://github.com/ncksol/ai_tools/issues/71)). The dashboard now reads cost from each session's `events.jsonl`: one `session.usage_record` per model call (`copilotUsage.totalNanoAiu`, model, duration and time), plus the compaction calls in `session.compaction_complete` (`compactionTokensUsed`), which have no usage record. A session's total now equals its last `session.usage_checkpoint` where that checkpoint is correct.
- Resumed sessions were over-counted: the session store wrote a session's usage rows again on resume. Each model call is now counted once, by its `accounting.sourceSessionId` and `usageId`. Run summaries now record their cost source (`costSource: "events"`). A History summary written from the session store is rebuilt from the logs once every log of its run reads in full, even when the corrected cost is lower; while a log is missing it is kept as it is.
- A sub-agent's cost is attributed to its `task` call from the record's `parentToolCallId`, or from its envelope `agentId` through `subagent.started` (which is how a compaction inside a sub-agent is attributed). A nested sub-agent's cost goes to its own `task` call and rolls up to the sub-agents above it, as before.

- A run's summary is never stored from an incomplete cost read: a session log that is missing, or a usage line that can't be read. Each shows a warning on every refresh, and the last good summary stays.

### Removed

- The session-store reader, its path and its "session store was not found" warning. Sessions from CLI versions before 1.0.93 (and other runs without `session.usage_record` events) show only the cost of their compactions.

## 0.2.1 — 2026-10-23

### Changed

- Updated `orchestrator`, `session-orchestrator`, `hands-on-orchestrator` and `hands-on-session-orchestrator` to use the Copilot app's renamed `list_repositories` tool in their `tools` allowlists and child-session delegation instructions.
- Updated `QUICK_TOOLS` (`engine/model/status.mjs`) to cover `list_repositories`, `add_repository` and `await_repository_creation` under the two-minute quick-tool limit.

## 0.2.0 — 2026-10-22

The `swarm-dashboard` plugin is now `wintermute`: one plugin that ships the orchestrator agents and the swarm dashboard, released and updated together.

### Added

- Six agents, in `com.github.copilot/agents/`: `orchestrator`, `session-orchestrator`, `hands-on-orchestrator`, `hands-on-session-orchestrator`, `orchestrator-worker` and `session-worker`. Before, they were loose files in `ghcp/agents/` that you symlinked or copied into `~/.copilot/agents/`.
- When a canvas opened by a newer installed plugin is served by an older running dashboard server, both the regular view and the cockpit show an out-of-date notice naming the running and installed versions and how to update the dashboard; the cockpit also reloads once when the UI fingerprint changes after reconnect, matching the regular view. The notice appears from 0.2.0 on; an older running dashboard from before 0.2.0 is replaced by the migration's app restart or extension reload in every open session (steps 4 and 5).
- This changelog.
- Dependency-free release commands to bump the three versions together and publish a guarded `wintermute-vX.Y.Z` tag and GitHub Release, with authentication and origin-repository preflight checks, a read-only dry run and offline tests.
- `npm run validate` also checks the six agents (each exists, its frontmatter follows a strict flat YAML subset and its decoded `name` matches the file name, and it starts the workers by their `wintermute:` IDs), that `plugin.json` has no `agents` field, that no copy of them stays in `ghcp/agents/`, and that this file has an entry for the current version.

### Changed

- Plugin agents run under the ID `wintermute:<agent>`. The orchestrators now start their workers as `wintermute:orchestrator-worker` (`task` `agent_type`) and `wintermute:session-worker` (`create_session` `kickoff.agent`). To pick an orchestrator, choose it in the agent picker, or pass `wintermute:orchestrator` (or another `wintermute:` ID) where a tool or CLI flag takes an agent ID.
- The dashboard treats a top session as an orchestrator when its agent is `wintermute:orchestrator`, `wintermute:session-orchestrator`, `wintermute:hands-on-orchestrator` or `wintermute:hands-on-session-orchestrator`, and still when it is the bare name, so runs from before this release stay in History.

### Unchanged

- The canvas is still `swarm-dashboard`. The shared server still uses port 7927 and reports `"app": "swarm-dashboard"`, and run history stays in `~/.copilot/swarm-dashboard/`.

### Migration from `swarm-dashboard` and symlinked agents

Do these steps in order:

1. Remove the six agent symlinks or copies from `~/.copilot/agents/`. The plugin's agents answer only to their `wintermute:` IDs. Old copies there stay separate agents under the bare names, with the same names in the agent picker, and run the old prompts, which start bare-named workers. Once your clone pulls this release, the symlinks also point at files that no longer exist. A bare name never resolves to a plugin agent, so the orchestrators start their workers by `wintermute:` IDs. To remove the old agents:

   ```bash
   for agent in orchestrator session-orchestrator hands-on-orchestrator hands-on-session-orchestrator orchestrator-worker session-worker; do
     rm -f ~/.copilot/agents/"$agent".agent.md
   done
   ```

2. Uninstall the old plugin. Two installed plugins that both register the `swarm-dashboard` canvas would clash:

   ```bash
   copilot plugin uninstall swarm-dashboard@ai-tools
   ```

3. Install the new one:

   ```bash
   copilot plugin install wintermute@ai-tools
   ```

4. Restart the Copilot app, or reload extensions in every open session. Any session that still runs the old extension can keep hosting the 0.1.x dashboard server on port 7927, and versions before 0.2.0 show no out-of-date notice. A session keeps the agents it started with until the app restarts, so if you only reload extensions, start a new session for orchestrator work.

5. Check that the port serves the new dashboard. With a dashboard canvas open:

   ```bash
   curl -s http://127.0.0.1:7927/api/health
   ```

   The answer must include `"version":"0.2.0"`. If it shows an older version, a session still hosts the old server: restart the app.
