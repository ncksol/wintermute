# Review hand-offs: nits and open review questions

Issue: #35 (replaces the E2 half of #7). Evidence and current line references are in #35.

## Intent

A reviewer's results should reach the right person without extra review rounds and without losing anything:

- A nit (an Optional finding) never costs a review round on its own.
- A review question that could change a Must fix or Should fix action holds the merge until someone settles it, and never gets lost in a child's report.

Today, "Nits never block" is the only rule on nits. No rule routes a "Check before merge" question. The status rules lead a finished reviewer to report `complete` with `Blockers: none`, so the question can end up only in the report body. In the Projects skills it can end up only in the linked result file.

## Goals

- Nits alone never start a fix round.
- An open question that could change a Must fix or Should fix action blocks the merge until settled.
- The reviewer reports it so the orchestrator can't miss it. The orchestrator routes it: a factual question goes to the owner, a product decision goes to the user.
- The same in a session swarm (`wintermute-core` and `wintermute-peon`) and in a Copilot app Project (`wintermute-project` and `wintermute-project-worker`).

## Non-goals

- Changes to `strict-code-review`. It already states the question and the answer that changes the action. Whether a reviewer asks the question at all is left to the skill.
- Re-check sizing, which "Follow-up jobs" already covers.
- Reviews of external PRs (E5 of #7, dropped).

## Anti-goals

- A question turned into a fix that implements a guessed policy.
- Any change to the dashboard data contract: the status line, the three labels, the `children` table and the question tags stay as they are.
- New review rounds: answering a question adds only a small re-check by the reviewer that raised it.

## Decisions (user, 14 December 2026)

1. A reviewer whose review leaves such a question open reports `needs_input`, with the question under `Blockers:`, not `complete`.
2. The change also applies to `wintermute-project` and `wintermute-project-worker`.
3. When the owner answers a factual question, the reviewer that raised it confirms the answer as a small re-check.
4. An owner may fold Optional items into a fix it is making for a blocking finding.

## Approaches

- **Chosen: prompt rules plus one Vally case.** Rules in core, peon and both Projects skills. A Vally peon-rules case tests the reviewer's status rule. Core's routing is checked by reading the prompts.
- **Rejected: a separate `Questions:` report field, so a reviewer can still report `complete`.** This changes the dashboard data contract (a major release), and decision 1 settles the status.
- **Rejected: core checks every review result for open questions itself.** This adds a read after every review, and it still fails in Projects unless the worker's two-line hand-off changes anyway.
- **Rejected: a grader check in the eval kit for question routing.** This needs a new hidden task with a planted question in the private holdout, which costs too much for this change.

## Design

- **Findings** (core "Evidence and review", and its copy in `wintermute-project`): Optional items alone never start a fix round. An owner may fold them into a blocking fix. A "Check before merge" item that could change a Must fix or Should fix action is open until settled, and the merge waits. A question is never an instruction to implement a guessed policy.
- **Review brief** (core, and `wintermute-project`): every code-review brief tells the reviewer to put each such item under `Blockers:` and to report `needs_input`.
- **Status rules:** one new bullet in "Which status to use" in the shared report block, identical in core and peon, word for word. A matching rule in `wintermute-project-worker`, whose `complete` hand-off has no `Blockers:` field.
- **Routing** (core "Helper requests", and `wintermute-project`): a `needs_input` report may carry a review question, not a request for a helper. A factual question that code or CI can answer goes to the owner, who answers with evidence. The reviewer that raised it then confirms the answer. A product decision goes to the user with the usual tagged question. Record the answer in `child_notes` with the commit SHA. The Projects skills use their own equivalents.
- **Test:** a Vally case in `evals/vally/cases/peon-rules/`, in which a reviewer with an open policy question must report `needs_input` with the question under `Blockers:`.
- **Release:** a minor version bump with a CHANGELOG entry. The required checks in `plugin/` and `evals/vally/` pass.

## Left to the builder

- The exact wording of each rule, and where in each section it goes.
- How the Projects skills say the routing in their own terms (the coordinator's records and hand-off table).
- The Vally case's fixture and grader assertions, following `reviewer-refuses-bundled-claims-check`.
- Whether `.github/copilot-instructions.md` needs a line.
