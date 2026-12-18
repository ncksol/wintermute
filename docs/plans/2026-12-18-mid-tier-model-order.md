# Mid Tier Model Order Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the Mid row of the tier table a clear order, so that `wintermute-core` picks Sol, Opus or Neon by the kind of job, and release the change as 1.15.0.

**Architecture:** One table cell changes: the Mid row's "Use it for" cell in `wintermute-core.agent.md`, and its word-for-word copy in the `wintermute-project` skill. No "Model and effort" cell changes, so the eval grader needs no change.

**Tech Stack:** Markdown agent prompt and skill; `node:test` and the validator in `plugin/` (Node.js 18+); Vally in `evals/vally/` (Node.js 22.15+).

**Spec:** none. The decision and its evidence are in "Why" below.

## Why

The Mid row lists four models. Its "Use it for" cell says "Start with Opus at `medium` or Sol at `high`", and names Neon only "for a Google model". It says how to choose only between Sol and Opus. Public evidence supports an order by kind of job:

- At the same effort, Neon scores above Opus: 6.65 Artificial Analysis Intelligence Index points higher at `medium` and 8.04 at `high`, at 0.78x and 1.08x Opus's cost per task ([AA Neon](https://artificialanalysis.ai/models/gemini-4-neon), [AA Opus](https://artificialanalysis.ai/models/claude-opus-5-5)). On [CursorBench](https://cursor.com/cursorbench), it is 7.7 and 9.2 points higher.
- Sol costs much less: Neon costs 4.7x as much as Sol at `medium` and 6.6x at `high` ([AA Sol](https://artificialanalysis.ai/models/gpt-6-2-sol)). So Sol stays first when a test or another runnable check confirms the result.
- Opus leads on refactoring and on long reimplementation ([Scale SWE Atlas](https://labs.scale.com/leaderboard/swe-atlas), [Epoch MirrorCode](https://epoch.ai/benchmarks/mirrorcode)). So Opus keeps large codebases that tests cover poorly.

## Global Constraints

- The version moves from 1.14.0 to 1.15.0 in `plugin/plugin.json`, `plugin/package.json` and `.github/plugin/marketplace.json`, through `npm run release:bump -- minor` from `plugin/`, with a finished `CHANGELOG.md` entry.
- Only the Mid row's "Use it for" cell changes. The "Model and effort" cells, the pinned models, the "Never use these:" list, the debugging guidance under "Plan by stage" and `evals/lib/policy.mjs` stay as they are.
- The tier table in `plugin/skills/wintermute-project/SKILL.md` stays a word-for-word copy of the one in core.
- No `Co-authored-by` trailers or other AI attribution in commits.
- npm uses the proxy in `~/.npmrc`: never run npm with `env -i` or a scratch `HOME`.
- `gh` runs as `ncksol`: `env -u GH_TOKEN -u GITHUB_TOKEN gh ...`.

---

### Task 1: Change the Mid cell and prepare 1.15.0

**Files:**
- Modify: `plugin/com.github.copilot/agents/wintermute-core.agent.md:188` (the Mid row's third cell)
- Modify: `plugin/skills/wintermute-project/SKILL.md:158` (the Mid row's third cell)
- Modify: `plugin/plugin.json`, `plugin/package.json`, `.github/plugin/marketplace.json`, `plugin/CHANGELOG.md`
- Create: `docs/plans/2026-12-18-mid-tier-model-order.md` (this plan)

- [ ] **Step 1: Replace the Mid "Use it for" cell in both files**

Old:

```text
The default for implementation, including well-scoped briefs. Start with Opus at `medium` or Sol at `high`, and use Opus at `high` or Sol at `xhigh` for harder Mid jobs. Prefer Sol when tests, a reproducer or another runnable check confirm the result, and Opus when the job depends on reading a large existing codebase that tests cover poorly. For a Google model, use Neon at `medium` for routine jobs and at `high` for harder ones. Also routine debugging.
```

New:

```text
The default for implementation, including well-scoped briefs. Start with Sol at `high`, Opus at `medium` or Neon at `medium`, and use Sol at `xhigh`, Opus at `high` or Neon at `high` for harder Mid jobs. Prefer Sol when tests, a reproducer or another runnable check confirm the result; Opus when the job depends on reading or refactoring a large existing codebase that tests cover poorly; and Neon for other implementation jobs. Also routine debugging.
```

- [ ] **Step 2: Check the text**

From the repository root:

```bash
grep -cF 'and Neon for other implementation jobs. Also routine debugging. |' plugin/com.github.copilot/agents/wintermute-core.agent.md plugin/skills/wintermute-project/SKILL.md
grep -rnF 'For a Google model' plugin/
```

Expected: a count of 1 for each file, and no output from the second command.

- [ ] **Step 3: Bump the version**

From `plugin/`: `npm run release:bump -- minor`

Expected: 1.15.0 in the three version files, and a new `## 1.15.0 — 2026-12-18` section in `plugin/CHANGELOG.md` with a TODO.

- [ ] **Step 4: Replace the TODO with these notes**

```markdown
### Changed

- The Mid row of the tier table now says which model to pick for an implementation job: Sol when tests, a reproducer or another runnable check confirm the result; Opus when the job depends on reading or refactoring a large existing codebase that tests cover poorly; and Neon for other implementation jobs. Neon, still at `medium` and at `high` for harder jobs, is now one of the starting choices beside Sol and Opus, instead of being named only "for a Google model". Before, the row said how to choose only between Sol and Opus. The change is in `wintermute-core` and in its word-for-word copy in the `wintermute-project` skill. At the same effort, Neon scores above Opus on the Artificial Analysis Intelligence Index and on CursorBench. On the Intelligence Index it costs 0.78x to 1.08x as much as Opus per task, and Sol costs far less than both.

### Compatibility

- Only the Mid row's "Use it for" cell changed. The "Model and effort" cells, the pinned models and the "Never use these:" list are unchanged, so the eval grader needs no new rule set: `evals/lib/policy.mjs` doesn't read that cell. The dashboard and report contracts are unchanged.
```

- [ ] **Step 5: Run the checks**

```bash
cd plugin && npm test && npm run validate
cd ../evals/vally && npm ci && npm test && npm run lint && npm run oracle && npm run matrix:dry-run
```

Expected: every command passes, and each test run reports more than zero tests.

- [ ] **Step 6: Commit and push**

```bash
git add plugin .github/plugin/marketplace.json docs/plans/2026-12-18-mid-tier-model-order.md
git commit -m "wintermute 1.15.0: order the Mid tier's models by kind of job"
git push -u origin HEAD
```

### Task 2: Review, merge and release

- [ ] **Step 1:** Open a draft PR from the Task 1 branch.
- [ ] **Step 2:** At the pushed head commit, run the regular review (Opus at `xhigh`, because Sol wrote the change), the claims check (Sol at `medium`) and the final panel (Opus at `xhigh` and Carbon at `medium`, from the two vendors that wrote no unit).
- [ ] **Step 3:** The owner fixes must-fix and should-fix findings. Each fix gets the re-checks that "Follow-up jobs" in core sizes for it.
- [ ] **Step 4:** When the review, the claims check and the panel are clean at the same commit, mark the PR ready and squash-merge it, keeping the branch: `env -u GH_TOKEN -u GITHUB_TOKEN gh pr merge <number> -R ncksol/wintermute --squash --match-head-commit <sha>`.
- [ ] **Step 5:** Claims check on `main`: the tests at the new head, with counts, and CI green.
- [ ] **Step 6:** From a fresh clone of `main`, in `plugin/`: `env -u GH_TOKEN -u GITHUB_TOKEN npm run release:publish -- --dry-run`, then `env -u GH_TOKEN -u GITHUB_TOKEN npm run release:publish`. Check that the `wintermute-v1.15.0` tag and its GitHub Release exist.
