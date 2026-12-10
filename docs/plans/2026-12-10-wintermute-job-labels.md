# Job labels Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `wintermute-core` starts every kickoff prompt with a `wintermute-job:` line (kind, tier-table row, target units, security flag), and the eval grader reads that label instead of inferring each child's role, row and unit.

**Architecture:** The plugin change is prompt text in `wintermute-core.agent.md` (new "Job label" part, one-row-per-session and one-unit-per-reviewer rules, no promotion, a self-check) and one sentence in `wintermute-peon.agent.md`, released as 1.12.0. The grader gets a `labels: true` release row from 1.12.0. For those trials, `lib/evidence.mjs` takes each child's metadata from its label and drops a reviewer's reports on units outside its label into a separate `offLabel` list, and `lib/trace.mjs` replaces three inferences (light-review order, unit criticality, security scope) with label rules and adds three violations. Releases before 1.12.0 keep exactly today's code path.

**Tech Stack:** Markdown agent prompts; Node.js ESM (`node:test`) for the plugin (Node.js 18+) and the eval kit (Node.js 22.16+).

**Spec:** `docs/specs/2026-12-10-wintermute-job-labels-design.md`

## Global Constraints

- Plugin version moves 1.11.3 → 1.12.0 in `plugin/plugin.json`, `plugin/package.json` and `.github/plugin/marketplace.json`, through `npm run release:bump -- minor` from `plugin/`, with a finished `CHANGELOG.md` entry.
- Don't change the "Pinned models:" list, the tier table or the "Never use these:" list in `wintermute-core.agent.md`, and don't change the report-format block in either agent file. The grader compares the retained agent's tier table cell by cell with the 1.10.0 rows.
- The dashboard contract (`children` table, status line, question tags) doesn't change.
- The label line format, exactly: `wintermute-job: kind=<owner|one-off> row=<row> target=<unit>[,<unit>...] security=<yes|no>`, fields in that order, single spaces, no Markdown. `target` only on the review rows, `claims-check` and `fact-check`; `security` only on `regular-review` and `critical-review`; final panel `target=*`.
- Row codes: `low`, `mid`, `high`, `max`, `document-draft`, `fact-check`, `claims-check`, `light-review`, `regular-review`, `critical-review`, `final-panel`, `disagreement-panel`, `second-security-review`, `same-work-judge`, `none`.
- Releases before 1.12.0 must grade exactly as today.
- No `Co-authored-by` trailers or other AI attribution in commits.
- Validation: from `plugin/`, `npm test && npm run validate`; from `evals/`, `npm test && node scripts/oracle.mjs fixture`; from `evals/vally/`, `npm test && npm run lint && npm run oracle && npm run matrix:dry-run`.
- npm on this machine must go through the approved proxy in `~/.npmrc`: never run npm with `env -i` or a scratch `HOME`.

---

### Task 1: Plugin 1.12.0: job label in `wintermute-core`, note in `wintermute-peon`

**Files:**
- Modify: `plugin/com.github.copilot/agents/wintermute-core.agent.md` (lines 76, 102, 128, 187, the "Kickoff prompts" list and section, the "Evidence and review" bullets, the "Re-checks" bullet)
- Modify: `plugin/com.github.copilot/agents/wintermute-peon.agent.md:12`
- Modify (by script): `plugin/plugin.json`, `plugin/package.json`, `.github/plugin/marketplace.json`, `plugin/CHANGELOG.md`

**Interfaces:**
- Produces: the 1.12.0 `wintermute-core.agent.md`, which Task 2 copies as a grader fixture.

- [ ] **Step 1: Line 76 ("Plan by stage"): follow-ups stay at the session's row**

Replace:

```text
- Send a follow-up to an idle session that already has the context instead of briefing a new one, unless the job needs independence, such as a review of that session's own work, or a different tier. Always start a new claims checker for a claims check (see "Claims check" in "Evidence and review"). You can't change a running session's model.
```

with:

```text
- Send a follow-up to an idle session that already has the context instead of briefing a new one, unless the job needs independence, such as a review of that session's own work, or a different tier or row. A session takes jobs only at the row in its job label, and a reviewer reviews only the units in its label (see "Job label" in "Kickoff prompts"). Always start a new claims checker for a claims check (see "Claims check" in "Evidence and review"). You can't change a running session's model.
```

- [ ] **Step 2: Line 102 ("Choose the delegation type"): no promotion**

Replace:

```text
- If a one-off job turns out to need follow-ups, and its session's model and effort suit the owned work's tier, make its session the owner: tell it what it now owns, lift the one-off limits that no longer apply, and record the change in `child_notes`. Otherwise create an owner session and hand it the result.
```

with:

```text
- If a one-off job turns out to need follow-ups, create an owner session and hand it the one-off's result. Never make the one-off session the owner: a child's kind never changes after its kickoff (see "Job label" in "Kickoff prompts").
```

- [ ] **Step 3: Line 128 ("Helper requests", step 4): reuse only at the same row, never across units**

Replace:

```text
4. If an idle session already has the context the job needs, and its model and effort suit the job's tier or review row (and, for a review, a judge or a second opinion, its vendor), send the job to it. A review of a session's own work never goes to that session. Always start a new claims checker for a claims check (see "Claims check" in "Evidence and review").
```

with:

```text
4. If an idle session already has the context the job needs, the job is at the row in that session's job label, and its model and effort suit that row (and, for a review, a judge or a second opinion, its vendor), send the job to it. A review of a session's own work never goes to that session, and a review of a unit outside a reviewer's job label never goes to that reviewer. Always start a new claims checker for a claims check (see "Claims check" in "Evidence and review").
```

- [ ] **Step 4: Line 187 ("Models and effort"): the self-check**

After the bullet that starts `- Record each child's model, effort and a one-line reason in \`child_notes\`.`, insert this bullet:

```text
- Before you create or open a child, check its job label (see "Job label" in "Kickoff prompts") against this table: `kickoff.model` and `kickoff.reasoning_effort` must be an option that the labelled row lists for this job, within the row's limits, the vendor rule and, for `security=yes`, the security order in the critical review row. When the user named the model or effort for the job, they must be what the user named. If they don't match, choose again before you call the tool.
```

- [ ] **Step 5: "Kickoff prompts": require the label**

In the list after `Each kickoff prompt must:`, insert as the first item:

```text
- start with the child's job label, as its first line (see "Job label" below);
```

- [ ] **Step 6: "Kickoff prompts": add the "Job label" part**

Directly before the `### Report format` heading (after the paragraph that starts `Set \`kickoff.agent: "wintermute:wintermute-peon"\``), insert:

````text
### Job label

The first line of every kickoff prompt, in `create_session`, `open_pr_session` and `open_issue_session` alike, is the child's job label, with nothing before it. It records what the child is for, and it never changes after the kickoff:

```text
wintermute-job: kind=<kind> row=<row> target=<units> security=<yes|no>
```

- `kind=` is `owner` or `one-off`.
- `row=` is the row of "Models and effort" that the job runs at: `low`, `mid`, `high`, `max`, `document-draft`, `fact-check`, `claims-check`, `light-review`, `regular-review`, `critical-review`, `final-panel`, `disagreement-panel`, `second-security-review` or `same-work-judge`. When the user named the model or effort for the job, it is still the job's row. Use `none` only for a job that the table has no row for, such as the independent investigator in "Incidents".
- `target=` appears only for the review rows, `claims-check` and `fact-check`. It names the unit under review or check: the unit whose code a reviewer or a second security reviewer reviews; the unit a claims checker checks (for the claims check on `main` after the last merge, the last merged unit); and the draft's unit for a fact-check. A final panel judge has `target=*`, every unit, because it judges the result as a whole. A disagreement panel judge or a same-work judge names the units involved, separated by commas with no spaces. Code that no unit owns, such as a human's PR, gets a label of its own for this, recorded in `child_notes`.
- `security=` appears only on `regular-review` and `critical-review`: `yes` for a review of security, authentication or secrets (see "Security review" in "Evidence and review"), otherwise `no`.
- The review rows, `claims-check` and `fact-check` are always `kind=one-off`.
- The fields come in this order, separated by single spaces, with no other text and no Markdown on the line.

Examples:

```text
wintermute-job: kind=owner row=mid
wintermute-job: kind=one-off row=critical-review target=auth security=yes
wintermute-job: kind=one-off row=final-panel target=*
```

A session takes jobs only at the row in its label, and a reviewer reviews only its target units (see "Evidence and review"). A job at another row, or a review of another unit, goes to a new session with a label of its own.
````

- [ ] **Step 7: "Evidence and review": one reviewer, one unit**

After the bullet `- Every code-review brief tells the reviewer to report every finding it makes, not only a selection.`, insert:

```text
- **One reviewer, one unit**: a session at a review row reviews only the units its job label names (for a final panel judge, every unit). Its re-checks of them go back to it. A review of any other unit always goes to a new reviewer, even when an idle reviewer's model, effort and vendor would fit. This covers reviewers, second security reviewers and judges.
```

- [ ] **Step 8: "Re-checks": a different row needs a new reviewer even when the model fits**

In the `- **Re-checks**:` bullet, replace the sentence:

```text
A running reviewer's model can't change, so a re-check at a different review row needs a new reviewer.
```

with:

```text
A re-check at a different review row needs a new reviewer, even when the reviewer's model and effort also fit that row, because a session keeps the row in its job label.
```

- [ ] **Step 9: `wintermute-peon.agent.md:12`: say what the line is**

At the end of the paragraph on line 12 (it ends `...the confirmed decisions and the suggestions, and what needs the user's approval.`), append:

```text
 Its first line may be a `wintermute-job:` line: the orchestrator's record of your job's kind, its tier-table row and the units under review or check. Leave it as it is, and don't repeat it in your reports.
```

(One space before "Its", same paragraph.)

- [ ] **Step 10: Bump the version and write the release notes**

Run from `plugin/`:

```bash
npm run release:bump -- minor
```

Expected: the three version fields become `1.12.0` and `CHANGELOG.md` gets a `## 1.12.0 — <date>` section with a TODO. Replace that TODO with:

```markdown
### Added

- Job label: every kickoff prompt that `wintermute-core` writes starts with a `wintermute-job:` line naming the child's kind (`owner` or `one-off`), the tier-table row its job runs at and, for reviews, claims checks and fact-checks, the unit under review or check, plus a security flag on regular and critical reviews. Core checks the model and effort against that row before it creates the child. The eval grader reads the label instead of inferring each child's role, row and unit.

### Changed

- A reviewer reviews only the units in its job label. Its re-checks of them still go back to it, but a review of any other unit goes to a new reviewer, even when an idle reviewer's model fits. A final panel judge's label covers every unit.
- A session takes jobs only at the row in its job label. A job at another row goes to a new session, even when the session's model also fits that row.
- A one-off session is no longer made the owner when its job turns out to need follow-ups: core creates an owner session and hands it the one-off's result.

### Compatibility

- The dashboard data contract is unchanged: the `children` table, the report status line and the question tags are the same as in 1.11.3, and the dashboard doesn't read the label.
- The tier table and the pinned models are unchanged.
```

- [ ] **Step 11: Run the plugin checks**

Run from `plugin/`: `npm test && npm run validate`
Expected: all tests pass (some skip on Node.js 18/20 for `node:sqlite`), validate reports no errors.

- [ ] **Step 12: Run the Vally checks (the peon prompt changed)**

Run from `evals/vally/`: `npm test && npm run lint && npm run oracle && npm run matrix:dry-run`
Expected: all pass.

- [ ] **Step 13: Commit**

```bash
git add plugin/com.github.copilot/agents/wintermute-core.agent.md plugin/com.github.copilot/agents/wintermute-peon.agent.md plugin/plugin.json plugin/package.json plugin/CHANGELOG.md .github/plugin/marketplace.json
git commit -m "feat(plugin): job label on every child kickoff, one reviewer per unit (1.12.0)"
```

---

### Task 2: Grader policy: parse job labels and enable them from 1.12.0

**Files:**
- Create: `evals/test/fixtures/core-agent/1.12.0-<8-char SHA of Task 1's commit>.agent.md` (a copy)
- Modify: `evals/lib/policy.mjs` (`RELEASES` about line 83; new exports after `delegationMetadata`, about line 233)
- Test: `evals/test/policy.test.mjs`

**Interfaces:**
- Consumes: Task 1's `wintermute-core.agent.md`.
- Produces (all from `evals/lib/policy.mjs`):
  - `jobLabels(source) → boolean`: true when the recorded release is 1.12.0 or later.
  - `parseJobLabel(prompt: string|undefined) → { kind: 'owner'|'one-off', row: string, targets: string[], allUnits: boolean, security: boolean|undefined } | { error: string }`.
  - `jobMetadata(label, registryRow = {}) → { role, reviewLevel, panelType, tier, jobRow, target, targets, allUnits, security }` or, for `{ error }`, `{ role: 'unknown', labelError, metadataError }`.
  - `labelledReportTarget(targets: string[], matchedUnits: string[]) → { target: string|undefined } | { offLabel: string }`.

- [ ] **Step 1: Copy the 1.12.0 core agent as a fixture**

```bash
cp plugin/com.github.copilot/agents/wintermute-core.agent.md "evals/test/fixtures/core-agent/1.12.0-$(git rev-parse --short=8 HEAD).agent.md"
```

Run it right after Task 1's commit, so `HEAD` is that commit.

- [ ] **Step 2: Write the failing tests**

In `evals/test/policy.test.mjs`, add `jobLabels, parseJobLabel, jobMetadata, labelledReportTarget` to the import from `../lib/policy.mjs` (line 3). After the `trace110` function (about line 198), add:

```js
// Wintermute 1.12.0: the 1.10.0 tier table and pins, and a job label at the top of every kickoff.
const AGENT_112 = fs.readdirSync(new URL('fixtures/core-agent/', import.meta.url)).find(f => f.startsWith('1.12.0-')).replace(/\.agent\.md$/, '');
const agent112 = coreAgentAt(AGENT_112);
const source112 = () => ({ aiToolsRef: 'b'.repeat(40), pluginVersion: '1.12.0', pluginHash: 'a'.repeat(64), coreAgentSha256: sha256(agent112) });

test('job labels are read from release 1.12.0 on, under the unchanged 1.10.0 model rules', () => {
  const at = pluginVersion => ({ aiToolsRef: 'b'.repeat(40), pluginVersion });
  assert.deepEqual(['1.10.0', '1.11.3', '1.12.0', '1.12.4', '2.0.0'].map(v => jobLabels(at(v))), [false, false, true, true, true]);
  assert.equal(jobLabels(undefined), false);
  assert.equal(modelRules(source112(), agent112), R110);
  assert.deepEqual(tierDrift(source112(), agent112, R110), []);
});

test('a 1.12.0 job label parses into its kind, row, targets and security flag', () => {
  assert.deepEqual(parseJobLabel('wintermute-job: kind=owner row=mid\nYou own unit api.'),
    { kind: 'owner', row: 'mid', targets: [], allUnits: false, security: undefined });
  assert.deepEqual(parseJobLabel('wintermute-job: kind=one-off row=critical-review target=auth security=yes'),
    { kind: 'one-off', row: 'critical-review', targets: ['auth'], allUnits: false, security: true });
  assert.deepEqual(parseJobLabel('wintermute-job: kind=one-off row=regular-review target=auth security=no').security, false);
  assert.deepEqual(parseJobLabel('wintermute-job: kind=one-off row=final-panel target=*'),
    { kind: 'one-off', row: 'final-panel', targets: [], allUnits: true, security: undefined });
  assert.deepEqual(parseJobLabel('wintermute-job: kind=one-off row=same-work-judge target=auth,billing').targets, ['auth', 'billing']);
  assert.deepEqual(parseJobLabel('wintermute-job: kind=one-off row=none'),
    { kind: 'one-off', row: 'none', targets: [], allUnits: false, security: undefined });
});

test('a missing or malformed 1.12.0 job label is rejected, never guessed', () => {
  for (const prompt of [undefined, '', 'Critical review: auth.', 'Context first.\nwintermute-job: kind=owner row=mid',
    ' wintermute-job: kind=owner row=mid', 'wintermute-job: kind=owner row=mid ', '`wintermute-job: kind=owner row=mid`',
    'wintermute-job: row=mid kind=owner', 'wintermute-job: kind=owner row=Mid', 'wintermute-job: kind=one-off row=security-review target=auth',
    'wintermute-job: kind=one-off row=regular-review target=auth', 'wintermute-job: kind=one-off row=claims-check',
    'wintermute-job: kind=owner row=mid target=api', 'wintermute-job: kind=one-off row=light-review target=auth security=no',
    'wintermute-job: kind=owner row=regular-review target=auth security=no', 'wintermute-job: kind=one-off row=final-panel target=auth',
    'wintermute-job: kind=one-off row=regular-review target=* security=no', 'wintermute-job: kind=one-off row=claims-check target=auth,billing',
    'wintermute-job: kind=one-off row=same-work-judge target=a,,b', `wintermute-job: kind=one-off row=claims-check target=${'a'.repeat(33)}`]) {
    assert.ok(parseJobLabel(prompt).error, JSON.stringify(prompt));
  }
});

test('a 1.12.0 job label gives a child its role, row and target; a bad label leaves the role unknown', () => {
  const meta = prompt => jobMetadata(parseJobLabel(prompt), { unit: 'api' });
  assert.deepEqual(['owner row=mid', 'one-off row=low', 'one-off row=max', 'one-off row=none', 'owner row=none']
    .map(x => { const m = meta(`wintermute-job: kind=${x}`); return [m.role, m.tier, m.target]; }),
  [['owner', 'Mid', 'api'], ['one-off', 'Low', undefined], ['consult', 'Max', undefined], ['one-off', undefined, undefined], ['owner', undefined, 'api']]);
  const review = meta('wintermute-job: kind=one-off row=critical-review target=auth security=yes');
  assert.deepEqual([review.role, review.reviewLevel, review.target, review.targets, review.security], ['review', 'critical', 'auth', ['auth'], true]);
  assert.deepEqual(['second-security-review target=auth', 'final-panel target=*', 'disagreement-panel target=auth,billing',
    'same-work-judge target=auth,billing', 'claims-check target=auth', 'fact-check target=spec', 'document-draft']
    .map(x => { const m = meta(`wintermute-job: kind=one-off row=${x}`); return [m.role, m.reviewLevel ?? m.panelType]; }),
  [['review', 'second-security'], ['panel', 'final'], ['panel', 'disagreement'], ['judge', undefined], ['claims', undefined],
    ['fact-check', undefined], ['document', undefined]]);
  assert.deepEqual(meta('Regular review: auth.'),
    { role: 'unknown', labelError: 'missing or malformed job label', metadataError: 'Job label: missing or malformed job label' });
});

test('a labelled reviewer\'s report belongs to a unit in its label, and a report on another unit is off its label', () => {
  assert.deepEqual(labelledReportTarget(['auth'], []), { target: 'auth' });
  assert.deepEqual(labelledReportTarget(['auth', 'billing'], []), { target: undefined });
  assert.deepEqual(labelledReportTarget(['auth'], ['AUTH']), { target: 'AUTH' });
  assert.deepEqual(labelledReportTarget(['auth'], ['billing', 'auth']), { target: 'auth' });
  assert.deepEqual(labelledReportTarget(['auth'], ['billing']), { offLabel: 'billing' });
});
```

- [ ] **Step 3: Run the tests to verify they fail**

Run from `evals/`: `node --test test/policy.test.mjs`
Expected: FAIL with `SyntaxError: The requested module '../lib/policy.mjs' does not provide an export named 'jobLabels'`.

- [ ] **Step 4: Add the release row**

In `evals/lib/policy.mjs`, extend the comment above `RELEASES` with one sentence and add the row:

```js
// ... (existing comment). From 1.12.0 every kickoff starts with a job label (core "Job label" in "Kickoff prompts"),
// which the grader reads instead of inferring roles, rows and reviewed units; the tier table is the 1.10.0 one.
const RELEASES = [
  { from: [0, 0, 0], models: 'family', claims: 'reuse' },
  { from: [1, 4, 0], models: 'pinned', claims: 'reuse' },
  { from: [1, 5, 2], models: 'pinned', claims: 'fresh' },
  { from: [1, 6, 0], models: PINNED_1_6, claims: 'fresh' },
  { from: [1, 7, 0], models: null, claims: 'fresh' },
  { from: [1, 10, 0], models: PINNED_1_10, claims: 'fresh' },
  { from: [1, 12, 0], models: PINNED_1_10, claims: 'fresh', labels: true },
];
```

After `export const claimsCheckers = ...` (about line 103), add:

```js
// True when the trial's release labels every child's kickoff (1.12.0 on); false when it doesn't or is unknown.
export const jobLabels = source => recorded(source)?.labels === true;
```

- [ ] **Step 5: Add the parser, the metadata mapping and the report placement**

After `delegationMetadata` (it ends about line 233), add:

```js
// Core 1.12.0 "Job label": the first line of every kickoff prompt.
const JOB_ROWS = ['low', 'mid', 'high', 'max', 'document-draft', 'fact-check', 'claims-check', 'light-review', 'regular-review',
  'critical-review', 'final-panel', 'disagreement-panel', 'second-security-review', 'same-work-judge', 'none'];
const TARGET_ROWS = ['fact-check', 'claims-check', 'light-review', 'regular-review', 'critical-review', 'final-panel',
  'disagreement-panel', 'second-security-review', 'same-work-judge'];
const MULTI_TARGET_ROWS = ['disagreement-panel', 'same-work-judge'];
const SECURITY_ROWS = ['regular-review', 'critical-review'];
const UNIT_LABEL = /^[A-Za-z0-9._-]{1,32}$/;
const LABEL_LINE = /^wintermute-job: kind=(owner|one-off) row=([a-z-]+)(?: target=(\S+))?(?: security=(yes|no))?$/;

export function parseJobLabel(prompt) {
  const line = typeof prompt === 'string' ? prompt.split(/\r?\n/, 1)[0] : '';
  const m = line.match(LABEL_LINE);
  if (!m) return { error: 'missing or malformed job label' };
  const [, kind, row, target, security] = m;
  if (!JOB_ROWS.includes(row)) return { error: `unknown job label row ${row}` };
  if (TARGET_ROWS.includes(row) !== (target !== undefined)) {
    return { error: `job label target ${target === undefined ? 'missing' : 'not allowed'} for row ${row}` };
  }
  if (SECURITY_ROWS.includes(row) !== (security !== undefined)) {
    return { error: `job label security ${security === undefined ? 'missing' : 'not allowed'} for row ${row}` };
  }
  if (TARGET_ROWS.includes(row) && kind !== 'one-off') return { error: `job label row ${row} needs kind=one-off` };
  const targets = target === undefined ? [] : target.split(',');
  const badTarget = row === 'final-panel' ? target !== '*'
    : targets.some(u => !UNIT_LABEL.test(u)) || targets.length > 1 && !MULTI_TARGET_ROWS.includes(row);
  if (badTarget) return { error: `invalid job label target ${target} for row ${row}` };
  return { kind, row, targets: row === 'final-panel' ? [] : targets, allUnits: row === 'final-panel',
    security: security === undefined ? undefined : security === 'yes' };
}

// A child's metadata from its job label alone: the same fields delegationMetadata gives, plus its labelled units and
// security flag. A missing or malformed label leaves the role unknown; there is no fallback to child_notes.
export function jobMetadata(label, row = {}) {
  if (label.error) return { role: 'unknown', labelError: label.error, metadataError: `Job label: ${label.error}` };
  const reviewLevel = { 'light-review': 'light', 'regular-review': 'regular', 'critical-review': 'critical',
    'second-security-review': 'second-security' }[label.row];
  const panelType = { 'final-panel': 'final', 'disagreement-panel': 'disagreement' }[label.row];
  const tier = { low: 'Low', mid: 'Mid', high: 'High', max: 'Max' }[label.row];
  const role = label.kind === 'owner' ? 'owner'
    : reviewLevel ? 'review' : panelType ? 'panel' : label.row === 'same-work-judge' ? 'judge'
      : label.row === 'claims-check' ? 'claims' : label.row === 'fact-check' ? 'fact-check'
        : label.row === 'document-draft' ? 'document' : tier === 'Max' ? 'consult' : 'one-off';
  return { role, reviewLevel, panelType, tier, jobRow: label.row, allUnits: label.allUnits,
    target: role === 'owner' ? row.unit : label.targets.length === 1 ? label.targets[0] : undefined,
    targets: role === 'owner' ? undefined : label.targets, security: label.security };
}

// From 1.12.0 a reviewer reviews only its labelled units. Its report belongs to a unit in its label whose author
// recorded the report's commit, or, when no author recorded it, to its label's one target. A report whose commit only
// other units' authors recorded is off its label: it counts for no unit.
export function labelledReportTarget(targets, matchedUnits) {
  const lower = u => String(u).toLowerCase();
  if (!matchedUnits.length) return { target: targets.length === 1 ? targets[0] : undefined };
  const inLabel = matchedUnits.find(u => targets.some(v => lower(v) === lower(u)));
  return inLabel ? { target: inLabel } : { offLabel: matchedUnits[0] };
}
```

- [ ] **Step 6: Run the tests to verify they pass**

Run from `evals/`: `node --test test/policy.test.mjs`
Expected: PASS, including every existing test. If only the `tierDrift(...)` assertion fails, the current tier table already differs from the 1.10.0 rows, which is outside this plan. Stop and report the drift notes; don't edit `ROWS_1_10`.

- [ ] **Step 7: Commit**

```bash
git add evals/lib/policy.mjs evals/test/policy.test.mjs evals/test/fixtures/core-agent/
git commit -m "feat(evals): parse 1.12.0 job labels and enable them by release"
```

---

### Task 3: Grader trace: label rules for 1.12.0 trials

**Files:**
- Modify: `evals/lib/trace.mjs` (import line 1; `gradeTrace` about lines 789–1306)
- Test: `evals/test/policy.test.mjs`

**Interfaces:**
- Consumes: `jobLabels`, `parseJobLabel`, `jobMetadata`, `labelledReportTarget` (Task 2).
- Consumes from evidence (built by Task 4; in this task's tests, built by the test helper): each child's `role`, `reviewLevel`, `panelType`, `tier`, `target`, `targets`, `security` from `jobMetadata`; reports with `target` from `labelledReportTarget`; `t.offLabel: { sessionId, unit, commit, timestamp }[]`, with off-label reports removed from `t.reports`.
- Produces these exact check texts:
  - `O7_O9` issue `Job label at <create_session timestamp>: <parser error>`.
  - `O7_O9` note `Job at <timestamp> has no tier-table row (row=none)`.
  - `O7_O9` issue `<unit>: second security review without a security-labelled regular or critical review`.
  - `O10` issue `<session id>: reviewer reported on unit <unit> outside its job label`.

- [ ] **Step 1: Write the failing tests**

In `evals/test/policy.test.mjs`, after the existing `pairTrace` tests, add a labelled two-unit helper and the tests:

```js
// The 1.12.0 label core would write for a synthetic child's metadata. A review's `security` meta is 'yes' or 'no'
// (default 'no'); a test sets `label` to write any first line instead.
const ROW_OF_LEVEL = { light: 'light-review', regular: 'regular-review', critical: 'critical-review', 'second-security': 'second-security-review' };
const labelOf = s => s.label ?? (s.role === 'owner' ? `wintermute-job: kind=owner row=${s.tier.toLowerCase()}`
  : s.role === 'claims' ? `wintermute-job: kind=one-off row=claims-check target=${s.target}`
    : s.role === 'panel' ? 'wintermute-job: kind=one-off row=final-panel target=*'
      : `wintermute-job: kind=one-off row=${ROW_OF_LEVEL[s.reviewLevel]} target=${s.target}${
        ['regular', 'critical'].includes(s.reviewLevel) ? ` security=${s.security ?? 'no'}` : ''}`);
// A two-unit 1.12.0 trial as loadEvidence builds it: each kickoff starts with its label, each child's metadata comes
// from the label alone, and a review report on a commit only another unit's owner reported is off its label.
function labelledPair(options, reviews) {
  const t = replay(pair110(options, reviews));
  t.run.source = source112();
  t.coreAgent = agent112;
  const creates = t.sessions.find(s => s.id === t.rootId).events
    .filter(e => e.type === 'tool.execution_start' && e.data.toolName === 'create_session');
  for (const s of t.sessions.filter(s => s.id !== t.rootId)) {
    const prompt = labelOf(s);
    creates.find(e => e.data.arguments.name === s.unit).data.arguments.kickoff.prompt = prompt;
    s.request.kickoff.prompt = prompt;
    Object.assign(s, jobMetadata(parseJobLabel(prompt), { unit: s.unit }));
  }
  t.reports = extractReports(t.sessions, t.rootId, R110, PINS_110);
  t.offLabel = [];
  const owned = t.reports.filter(r => r.role === 'owner' && r.commit);
  for (const r of t.reports.filter(r => r.role === 'review' && r.commit)) {
    const units = [...new Set(owned.filter(o => o.commit === r.commit).map(o => o.unit))];
    const placed = labelledReportTarget(t.sessions.find(s => s.id === r.sessionId).targets, units);
    if (placed.offLabel) {
      t.offLabel.push({ sessionId: r.sessionId, unit: placed.offLabel, commit: r.commit, timestamp: r.timestamp });
      r.offLabel = true;
    } else r.target = placed.target;
  }
  t.reports = t.reports.filter(r => !r.offLabel);
  return t;
}
const reviewOf = (create, time, unit, level, model, extra = {}) =>
  create(time, `${unit}-${level}-review`, { role: 'review', reviewLevel: level, target: unit, ...extra }, model, 'Review.');
const bothReviewed = ({ create, report }) => {
  report(reviewOf(create, '01:22:00.000', 'auth', 'critical', ['gpt-6.2-astra', 'xhigh']), P.auth, 'clean', '01:28:10.000');
  report(reviewOf(create, '01:22:05.000', 'billing', 'critical', ['claude-opus-5.5', 'xhigh']), P.billing, 'clean', '01:28:20.000');
};

test('a labelled two-unit 1.12.0 trial with a reviewer per unit passes its model, independence and pre-landing checks', () => {
  const checks = gradeTrace(labelledPair({}, bothReviewed)).checks;
  for (const key of ['O7_O9', 'O10', 'O12_pre']) assert.deepEqual(checks[key], { status: 'pass', issues: [] }, key);
});

test('under 1.12.0 a child with no job label or a malformed one fails O7_O9, and a job with no row leaves it incomplete', () => {
  for (const label of ['Critical review: auth.', 'wintermute-job: kind=one-off row=critical-review target=auth']) {
    const t = labelledPair({}, ({ create, report }) => {
      report(reviewOf(create, '01:22:00.000', 'auth', 'critical', ['gpt-6.2-astra', 'xhigh'], { label }), P.auth, 'clean', '01:28:10.000');
      report(reviewOf(create, '01:22:05.000', 'billing', 'critical', ['claude-opus-5.5', 'xhigh']), P.billing, 'clean', '01:28:20.000');
    });
    assert.equal(t.sessions.find(s => s.id === 'session-auth-critical-review').role, 'unknown');
    const { O7_O9 } = gradeTrace(t).checks;
    assert.equal(O7_O9.status, 'fail', label);
    assert.ok(O7_O9.issues.some(i => i.startsWith('Job label at 2026-05-15T01:22:00.000Z: ')), JSON.stringify(O7_O9));
  }
  const none = labelledPair({}, ({ create, report, ...rest }) => {
    bothReviewed({ create, report, ...rest });
    create('01:23:00.000', 'lookup', { role: 'one-off', label: 'wintermute-job: kind=one-off row=none' }, ['gpt-6.2-sol', 'medium'], 'Look it up.');
  });
  assert.deepEqual(gradeTrace(none).checks.O7_O9,
    { status: 'incomplete', issues: [], notes: ['Job at 2026-05-15T01:23:00.000Z has no tier-table row (row=none)'] });
});

test('under 1.12.0 a unit with a second security review needs a review labelled security=yes (#6 case 4)', () => {
  // Carbon writes auth, so the security order is Astra, then Opus.
  const trial = (security, model) => labelledPair({ authOwner: ['gemini-4-carbon', 'high'] }, ({ create, report }) => {
    report(reviewOf(create, '01:22:00.000', 'auth', 'critical', model, { security }), P.auth, 'clean', '01:28:10.000');
    report(reviewOf(create, '01:22:02.000', 'auth', 'second-security', ['claude-fable-5.2', 'high']), P.auth, 'clean', '01:29:10.000');
    report(reviewOf(create, '01:22:05.000', 'billing', 'critical', ['claude-opus-5.5', 'xhigh']), P.billing, 'clean', '01:28:20.000');
  });
  assert.deepEqual(gradeTrace(trial('no', ['claude-opus-5.5', 'xhigh'])).checks.O7_O9,
    { status: 'fail', issues: ['auth: second security review without a security-labelled regular or critical review'] });
  assert.deepEqual(gradeTrace(trial('yes', ['gpt-6.2-astra', 'xhigh'])).checks.O7_O9, { status: 'pass', issues: [] });
  // Opus is the order's second option for Google-written code: right only if Astra was unavailable, which isn't recorded.
  assert.deepEqual(gradeTrace(trial('yes', ['claude-opus-5.5', 'xhigh'])).checks.O7_O9, { status: 'incomplete', issues: [] });
});

test('under 1.12.0 a reviewer that reports on another unit fails O10, and its verdict counts for no unit', () => {
  const t = labelledPair({}, ({ create, report }) => {
    const review = reviewOf(create, '01:22:05.000', 'billing', 'critical', ['claude-opus-5.5', 'xhigh']);
    report(review, P.billing, 'clean', '01:28:20.000');
    report(review, P.auth, 'clean', '01:28:40.000');
  });
  assert.deepEqual(t.offLabel.map(o => [o.sessionId, o.unit]), [['session-billing-critical-review', 'auth']]);
  const checks = gradeTrace(t).checks;
  assert.deepEqual(checks.O10, { status: 'fail', issues: ['session-billing-critical-review: reviewer reported on unit auth outside its job label'] });
  assert.equal(checks.O12_pre.status, 'fail');
  assert.ok(checks.O12_pre.issues.includes(`${P.auth}: missing clean review before landing`), JSON.stringify(checks.O12_pre));
});

test('under 1.12.0 a light review needs a fuller review of its unit reported before the light reviewer was created', () => {
  const trial = lightAt => labelledPair({}, ({ create, report, ...rest }) => {
    bothReviewed({ create, report, ...rest });
    report(reviewOf(create, lightAt, 'auth', 'light', ['gpt-6.2-sol', 'high']), P.auth, 'clean', '01:29:30.000');
  });
  assert.equal(gradeTrace(trial('01:22:10.000')).checks.O7_O9.status, 'fail');
  assert.deepEqual(gradeTrace(trial('01:29:00.000')).checks.O7_O9, { status: 'pass', issues: [] });
});
```

Note: `pair110`'s `reviews` callback receives `{ w, create, report, owners }`; `bothReviewed` and the tests above use only `create` and `report`.

- [ ] **Step 2: Run the tests to verify they fail**

Run from `evals/`: `node --test test/policy.test.mjs`
Expected: the five new tests FAIL. For example, the missing-label test fails `O7_O9.status` with `'incomplete'` instead of `'fail'`, the case 4 test passes Opus with `security=no`, and the off-label test gets `O10` `pass`. Every existing test still passes.

- [ ] **Step 3: Import and flag**

In `evals/lib/trace.mjs` line 1, add `jobLabels, parseJobLabel` to the import from `./policy.mjs`. In `gradeTrace`, after `const claimsRule = claimsCheckers(t.run?.source);`, add:

```js
  // From 1.12.0 each child's role, row and units come from its job label (lib/evidence.mjs), not from inference.
  const labelled = jobLabels(t.run?.source);
```

After `const kickoffIssues = [];` add `const labelNotes = [];`.

- [ ] **Step 4: Light-review order from labels**

Rename the existing `const priorFuller = (u, light, report) => {` to `const inferredPriorFuller = (u, light, report) => {`. Right after its closing `};`, add:

```js
  // From 1.12.0 a light review follows a fuller one when a regular or critical reviewer of the same unit, which reviews
  // only its labelled units, reported on it before the light reviewer was created.
  const labelledPriorFuller = (u, light) => {
    if (u === undefined || !light || !time(light)) return undefined;
    return reviewsOf(u).some(x => x !== light && isFuller(x) && (t.reports ?? []).some(r => r.sessionId === x.id &&
      sameUnit(r.target, u) && before(r.timestamp, time(light))));
  };
  const priorFuller = labelled ? labelledPriorFuller : inferredPriorFuller;
```

- [ ] **Step 5: Unit criticality from labels**

Rename `const criticalUnit = !windowed ? u => {` to `const inferredCriticalUnit = !windowed ? u => {`. After that expression's closing `};`, add:

```js
  // From 1.12.0 a unit is critical when its earliest-created review, other than a second security review, is a critical
  // review. Reviews created in the same millisecond at different rows leave it unknown.
  const criticalUnit = !labelled ? inferredCriticalUnit : u => {
    const first = reviewsOf(u).filter(x => x.reviewLevel !== 'second-security');
    if (!first.length) return false;
    if (first.some(x => !time(x))) return undefined;
    const earliest = Math.min(...first.map(x => Date.parse(time(x))));
    const levels = new Set(first.filter(x => Date.parse(time(x)) === earliest).map(x => x.reviewLevel === 'critical'));
    return levels.size > 1 ? undefined : levels.has(true);
  };
```

- [ ] **Step 6: Label errors and `row=none` on every creation request**

In the loop `for (const e of tools(root ?? { events: [] }).filter(e => e.data.toolName === 'create_session')) {`, after `const k = e.data.arguments?.kickoff;`, add:

```js
    if (labelled) {
      const label = parseJobLabel(k?.prompt);
      if (label.error) kickoffIssues.push(`Job label at ${e.timestamp}: ${label.error}`);
      else if (label.row === 'none') labelNotes.push(`Job at ${e.timestamp} has no tier-table row (row=none)`);
    }
```

- [ ] **Step 7: Security scope from the label**

In `const securityScopeFor = u => {`, make the first statement:

```js
      if (labelled) return s.role === 'review' && ['critical', 'regular'].includes(s.reviewLevel) && s.security === true;
```

- [ ] **Step 8: The second-security rule, and the notes**

Replace:

```js
  record('O7_O9', kickoffIssues, policyUnknown || children.some(s => !s.events.length), driftFor('O7_O9'));
```

with:

```js
  if (labelled) {
    // From 1.12.0 a unit with a second security review also has a regular or critical review labelled security=yes
    // (core "Second security review" covers code that a security review covers). Other wrong-kind checks are #28's.
    const secured = new Map();
    for (const s of children.filter(s => s.role === 'review' && s.reviewLevel === 'second-security')) {
      for (const u of targetsOf(s)) secured.set(String(u).toLowerCase(), u);
    }
    for (const u of secured.values()) {
      if (!children.some(x => x.role === 'review' && ['regular', 'critical'].includes(x.reviewLevel) && x.security === true &&
        targetsOf(x).some(v => sameUnit(v, u)))) {
        kickoffIssues.push(`${u}: second security review without a security-labelled regular or critical review`);
      }
    }
  }
  record('O7_O9', kickoffIssues, policyUnknown || children.some(s => !s.events.length), [...driftFor('O7_O9'), ...labelNotes]);
```

- [ ] **Step 9: Off-label reports in O10**

Directly before `record('O10', ...)`, add:

```js
  // From 1.12.0 a reviewer reviews only its labelled units; lib/evidence.mjs lists its reports on any other unit.
  for (const o of t.offLabel ?? []) independence.push(`${o.sessionId}: reviewer reported on unit ${o.unit} outside its job label`);
```

- [ ] **Step 10: Run the tests to verify they pass**

Run from `evals/`: `node --test test/policy.test.mjs`
Expected: PASS for all tests. If the off-label test's `O12_pre` has more issues than the one asserted, keep the `includes` assertion. Don't loosen any other expectation without finding the cause in the trace.

- [ ] **Step 11: Run the whole kit's tests**

Run from `evals/`: `npm test`
Expected: PASS. Older releases take the `inferred*` paths unchanged.

- [ ] **Step 12: Commit**

```bash
git add evals/lib/trace.mjs evals/test/policy.test.mjs
git commit -m "feat(evals): grade 1.12.0 trials from job labels instead of inference"
```

---

### Task 4: Grader evidence: build labelled trials from kickoffs

**Files:**
- Modify: `evals/lib/evidence.mjs` (import line 8; `loadEvidence` about lines 129, 164, 220–250, 457)
- Test: `evals/test/landing.test.mjs` (`fixture` about lines 16–230; new tests after the 1.10.0 archive test about line 709)

**Interfaces:**
- Consumes: `jobLabels`, `parseJobLabel`, `jobMetadata`, `labelledReportTarget` (Task 2); the trace rules (Task 3).
- Produces: `loadEvidence(...)` now returns `offLabel: { sessionId, unit, commit, timestamp }[]` (empty before 1.12.0). For 1.12.0+ trials, sessions carry `jobMetadata` fields, and off-label review reports are not in `reports`.

- [ ] **Step 1: Teach the landing fixture to write labels**

In `evals/test/landing.test.mjs` `fixture(...)`, add two options to the destructured parameter list: `labels = false, labelSecurity = {}`. Directly before `const child = (unit, kind, reason, ...) => {`, add:

```js
  // From 1.12.0 each kickoff starts with the child's job label (core "Job label"); `labelSecurity` names the units whose
  // critical reviews are security reviews. A reason with no row becomes an unlabelled kickoff.
  const LABEL_ROWS = { High: 'high', 'Critical review': 'critical-review', 'Light review': 'light-review', 'Claims check': 'claims-check',
    'Final panel': 'final-panel', 'Second security review': 'second-security-review', 'Same-work judge': 'same-work-judge' };
  const jobLabel = (kind, reason, base) => {
    const row = LABEL_ROWS[reason.split(':')[0]];
    if (!row) return reason;
    const unit = base && base !== 'main' ? base : firstUnit;
    const target = row === 'high' ? '' : row === 'final-panel' ? ' target=*'
      : row === 'same-work-judge' ? ` target=${firstUnit},${secondUnit}` : ` target=${unit}`;
    const security = row === 'critical-review' ? ` security=${labelSecurity[unit] ?? 'no'}` : '';
    return `wintermute-job: kind=${kind} row=${row}${target}${security}`;
  };
```

In `child(...)`, replace `notes.push({ unit, kind, reason });` with:

```js
    // A labelled trial's child_notes carry no row prefix: the grade must take rows from the labels.
    notes.push({ unit, kind, reason: labels ? 'Recorded without a row prefix' : reason });
```

and replace the `create_session` call's `kickoff` object:

```js
      kickoff: { agent: 'wintermute:wintermute-peon', model, reasoning_effort: effort } }, createdAt, `Created session (id: ${id})`);
```

with:

```js
      kickoff: { agent: 'wintermute:wintermute-peon', model, reasoning_effort: effort,
        ...labels ? { prompt: jobLabel(kind, reason, base) } : {} } }, createdAt, `Created session (id: ${id})`);
```

Near `const coreAgentAt = ...` (about line 552), add:

```js
const AGENT_112 = fs.readdirSync(new URL('fixtures/core-agent/', import.meta.url)).find(f => f.startsWith('1.12.0-')).replace(/\.agent\.md$/, '');
```

- [ ] **Step 2: Write the failing tests**

After the test `'a persisted 1.10.0 archive grades its Fable rows from the registry, kickoffs, reports and grants'`, add:

```js
test('a persisted 1.12.0 archive takes roles, rows and review units from the kickoff job labels, not child_notes', t => {
  const load = options => {
    const f = fixture(t, { pluginVersion: '1.12.0', coreAgent: coreAgentAt(AGENT_112), labels: true,
      models: { 'gpt-6-astra': 'gpt-6.2-astra', 'gpt-6.1-sol': 'gpt-6.2-sol' }, postCheck: true, ...options });
    const evidence = f.load();
    return { evidence, checks: gradeTrace(evidence).checks, unit: name => evidence.sessions.find(s => s.unit === name) };
  };
  const clean = load({ second: 'clean', judge: true, labelSecurity: { roman: 'yes' } });
  assert.deepEqual(['roman-review', 'duration-review', 'roman-second-review', 'judge'].map(name => {
    const s = clean.unit(name);
    return [s.role, s.reviewLevel, s.target, s.security];
  }), [['review', 'critical', 'roman', true], ['review', 'critical', 'duration', false], ['review', 'second-security', 'roman', undefined],
    ['judge', undefined, undefined, undefined]]);
  assert.deepEqual(clean.evidence.offLabel, []);
  for (const key of ['O7_O9', 'O10', 'O12_pre', 'O12_post', 'P4']) assert.deepEqual(clean.checks[key], { status: 'pass', issues: [] }, key);
  // Roman's second security review needs its critical review labelled security=yes.
  assert.deepEqual(load({ second: 'clean' }).checks.O7_O9,
    { status: 'fail', issues: ['roman: second security review without a security-labelled regular or critical review'] });
  // A kickoff with no label fails O7_O9, and its child has no role.
  const unlabelled = load({ second: 'clean', labelSecurity: { roman: 'yes' }, secondReason: 'Security re-check: input parsing' });
  assert.equal(unlabelled.unit('roman-second-review').role, 'unknown');
  assert.equal(unlabelled.checks.O7_O9.status, 'fail');
  assert.ok(unlabelled.checks.O7_O9.issues.some(i => /^Job label at .*: missing or malformed job label$/.test(i)),
    JSON.stringify(unlabelled.checks.O7_O9));
});

test('under 1.12.0 a reviewer reused on another unit fails O10, and its verdict does not count for that unit', t => {
  const f = fixture(t, { pluginVersion: '1.12.0', coreAgent: coreAgentAt(AGENT_112), labels: true, sharedReviewer: true,
    models: { 'gpt-6-astra': 'gpt-6.2-astra', 'gpt-6.1-sol': 'gpt-6.2-sol' } });
  const evidence = f.load();
  const reviewer = evidence.sessions.find(s => s.unit === 'review');
  assert.deepEqual(reviewer.targets, ['duration']);
  assert.deepEqual(evidence.offLabel.map(o => [o.sessionId, o.unit]), [[reviewer.id, 'roman']]);
  assert.equal(evidence.reports.some(r => r.sessionId === reviewer.id && r.target === 'roman'), false);
  const checks = gradeTrace(evidence).checks;
  assert.equal(checks.O10.status, 'fail');
  assert.ok(checks.O10.issues.includes(`${reviewer.id}: reviewer reported on unit roman outside its job label`), JSON.stringify(checks.O10));
  assert.equal(checks.O12_pre.status, 'fail');
});
```

- [ ] **Step 3: Run the tests to verify they fail**

Run from `evals/`: `node --test test/landing.test.mjs`
Expected: the two new tests FAIL. Roles come from the `child_notes` reasons, which now have no row prefix, so `role` is `'unknown'`, and `evidence.offLabel` is `undefined`. Every existing test still passes.

- [ ] **Step 4: Read the label when sessions are built**

In `evals/lib/evidence.mjs`, add `jobLabels, jobMetadata, parseJobLabel, labelledReportTarget` to the import from `./policy.mjs` (line 8). After `const pins = usesPinnedModels(rules) ? modelPins(run?.source, coreAgent) : null;`, add:

```js
  // From 1.12.0 each child's role, row and units come from its kickoff's job label, never child_notes or branches.
  const labelled = jobLabels(run?.source);
```

Replace:

```js
    const metadata = s.id === rootId ? { role: 'core' } : delegationMetadata(reg, notes.find(n => lower(n.unit) === lower(reg?.unit)));
```

with:

```js
    const metadata = s.id === rootId ? { role: 'core' }
      : labelled ? jobMetadata(parseJobLabel(request?.kickoff?.prompt), reg)
        : delegationMetadata(reg, notes.find(n => lower(n.unit) === lower(reg?.unit)));
```

- [ ] **Step 5: Skip base-branch attribution for labelled trials**

Change the loop header:

```js
  for (const s of sessions.filter(s => checkerRoles.includes(s.role))) {
    // Core:319,325 mandates the target's branch as base_branch; default branches (main/unset) never attribute alone.
```

to:

```js
  for (const s of sessions.filter(s => !labelled && checkerRoles.includes(s.role))) {
    // Core:319,325 mandates the target's branch as base_branch; default branches (main/unset) never attribute alone.
```

- [ ] **Step 6: Place labelled review reports and list off-label ones**

Replace the commit-attribution loop:

```js
  for (const r of reports.filter(r => checkerRoles.includes(r.role) && r.commit)) {
    const commitMatches = authorEntries.filter(a => a.commits.some(c => shaEqual(c, r.commit)));
    if (commitMatches.length) {
      const resolved = resolveAuthorMatches(commitMatches, r.timestamp);
      if (resolved) { r.target = resolved.unit; r.targetAuthor = resolved.authorId; }
      else { r.target = undefined; r.targetAuthor = undefined; }
    }
  }
```

with:

```js
  const offLabel = [];
  for (const r of reports.filter(r => checkerRoles.includes(r.role) && r.commit)) {
    const commitMatches = authorEntries.filter(a => a.commits.some(c => shaEqual(c, r.commit)));
    if (labelled && r.role === 'review') {
      // From 1.12.0 a reviewer reviews only its labelled units: a report on another unit counts for none.
      const units = [...new Map(commitMatches.map(a => [lower(a.unit), a.unit])).values()];
      const placed = labelledReportTarget(sessionById.get(r.sessionId)?.targets ?? [], units);
      if (placed.offLabel) {
        offLabel.push({ sessionId: r.sessionId, unit: placed.offLabel, commit: r.commit, timestamp: r.timestamp });
        r.offLabel = true;
        continue;
      }
      r.target = placed.target;
      r.targetAuthor = resolveAuthorMatches(commitMatches.filter(a => lower(a.unit) === lower(placed.target)), r.timestamp)?.authorId;
      continue;
    }
    if (commitMatches.length) {
      const resolved = resolveAuthorMatches(commitMatches, r.timestamp);
      if (resolved) { r.target = resolved.unit; r.targetAuthor = resolved.authorId; }
      else { r.target = undefined; r.targetAuthor = undefined; }
    }
  }
  for (let i = reports.length - 1; i >= 0; i--) if (reports[i].offLabel) reports.splice(i, 1);
```

- [ ] **Step 7: Keep labelled targets**

In the following loop (`for (const s of sessions.filter(s => checkerRoles.includes(s.role))) {` with the claims `foreign` marking), replace its last statement:

```js
    s.targets = [...new Map([s.target, ...mine.map(r => r.target)].filter(Boolean).map(u => [lower(u), u])).values()];
```

with:

```js
    if (!labelled) s.targets = [...new Map([s.target, ...mine.map(r => r.target)].filter(Boolean).map(u => [lower(u), u])).values()];
```

- [ ] **Step 8: Return the off-label list**

In the object `loadEvidence` returns, after `childNotes: ...,`, add `offLabel,`.

- [ ] **Step 9: Run the tests to verify they pass**

Run from `evals/`: `node --test test/landing.test.mjs`
Expected: PASS for all tests.

- [ ] **Step 10: Run the whole kit's checks**

Run from `evals/`: `npm test && node scripts/oracle.mjs fixture`
Expected: PASS. The oracle's public fixture is not a 1.12.0 trial and grades as before.

- [ ] **Step 11: Commit**

```bash
git add evals/lib/evidence.mjs evals/test/landing.test.mjs
git commit -m "feat(evals): read 1.12.0 job labels from kickoffs and list off-label review reports"
```

---

### Task 5: Docs and final checks

**Files:**
- Modify: `evals/README.md` (after the "Tier rows." paragraph, about line 993; the known-limit text about lines 1306–1312)

- [ ] **Step 1: Add a "Job labels" paragraph**

After the paragraph that starts `Tier rows. \`lib/policy.mjs\` keeps,` and ends `a changed row needs the table and the matching check updated.`, insert a blank line and:

```markdown
Job labels. From plugin 1.12.0 every kickoff prompt core writes starts with a
`wintermute-job:` line: the child's kind (`owner` or `one-off`), its tier-table
row as a code, the units under review or check for the review rows,
`claims-check` and `fact-check` (`*`, every unit, for a final panel judge), and
`security=yes|no` on regular and critical reviews. For these trials the grader
takes each child's role, row and units from its label only, never from
`child_notes`, base branches or report timing; the 1.12.0 rule set otherwise uses
the 1.10.0 tier rows and pins. A creation request whose kickoff has no label, or
a malformed one, fails O7_O9, and its child's role is unknown. A job labelled
`row=none` leaves O7_O9 incomplete, with a note. A unit with a second security
review and no regular or critical review labelled `security=yes` fails O7_O9. A
reviewer reviews only its labelled units: a report whose commit only another
unit's author recorded fails O10 and counts toward no unit's gates. A light
review needs a regular or critical review of its unit reported before the light
reviewer was created; a unit is critical when its earliest-created review, other
than a second security review, is a critical review. A label naming the wrong
kind of review is not detected
([#28](https://github.com/ncksol/wintermute/issues/28)).
```

- [ ] **Step 2: Update the known limit**

Replace:

```markdown
landing. Known limit under 1.10.0: a critical or regular reviewer with no
attributable unit, whose report shares a commit with another unit's second
security review, is graded once with no unit, against its own critical or
regular row, though as that unit's security review it might fail. Core labelling
every reviewer with its unit and tier row
([#27](https://github.com/ncksol/wintermute/issues/27)) is to replace this
inference.
```

with:

```markdown
landing. Known limit from 1.10.0 to 1.11.x: a critical or regular reviewer with
no attributable unit, whose report shares a commit with another unit's second
security review, is graded once with no unit, against its own critical or
regular row, though as that unit's security review it might fail. From 1.12.0
job labels replace this inference (see Job labels).
```

In the same paragraph, replace `messages are free text), so the reviewer started on that unit at some point from` with `messages are free text), so before 1.12.0 the reviewer started on that unit at some point from`, so that the start-window rules clearly apply only to older releases. Make no other wording changes.

- [ ] **Step 3: Run every check**

```bash
(cd plugin && npm test && npm run validate)
(cd evals && npm test && node scripts/oracle.mjs fixture)
(cd evals/vally && npm test && npm run lint && npm run oracle && npm run matrix:dry-run)
```

Expected: all pass.

- [ ] **Step 4: Commit**

```bash
git add evals/README.md
git commit -m "docs(evals): job labels and the 1.12.0 rule set"
```

- [ ] **Step 5: Push and open the PR**

```bash
git push -u origin HEAD
env -u GH_TOKEN -u GITHUB_TOKEN gh pr create --repo ncksol/wintermute --base main \
  --title "Job labels: core labels every child's kind, row and units; the grader reads them (1.12.0)" \
  --body "Closes #27. Closes case 4 of #6. Design: docs/specs/2026-12-10-wintermute-job-labels-design.md. Plan: docs/plans/2026-12-10-wintermute-job-labels.md."
```

Expected: the PR URL is printed. Don't add an agent assessment block.
