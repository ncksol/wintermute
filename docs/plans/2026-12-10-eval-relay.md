# Scored eval runs on request: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the user, or an agent working for the user, start a scored eval run on the head of `main` or of any branch of `ncksol/wintermute` through a private relay repository, without giving the agent any access to the private holdout.

**Architecture:** The eval kit (`evals/`) gains a relay script (`scripts/relay.mjs`, logic in `lib/relay.mjs` and `lib/relay-api.mjs`) and a relay workflow template (`evals/relay.yml`) that the user installs in `alan-purring/wintermute-eval-relay`. The relay validates and limits requests and dispatches the holdout's `eval` workflow. The existing gate learns a `branch` input, branch-head commits and branch-head pins; the report carries `branch`, `request_id` and a kit comparison; the run job takes task inputs from the pin instead of the tested commit.

**Tech Stack:** Node.js 22.16+ ES modules, `node:test`, no npm dependencies, `git` and `gh` CLIs, GitHub Actions YAML.

**Spec:** `docs/specs/2026-12-10-eval-relay-design.md` (approved). Read it before starting any task.

## Global Constraints

- Work only in `evals/`, `.github/workflows/eval-run.yml`, `.github/copilot-instructions.md` and this plan. Don't touch `plugin/`; the plugin gets no version bump.
- Eval kit code runs on Node.js 22.16 or later, uses `node:test`, and adds no npm dependency.
- Validation for every task, from `evals/`: `npm test && node scripts/oracle.mjs fixture`. Both must pass before each commit.
- Commits: conventional messages (`feat(evals): ...`, `test(evals): ...`, `docs(evals): ...`), no `Co-authored-by` trailers, no AI attribution.
- Never commit hidden tests or reference solutions (`evals/tasks/*/tests/`, `evals/tasks/*/solution/`), results or transcripts.
- Holdout repository: `alan-purring/wintermute-holdout`, caller workflow `eval.yml` on branch `main`. Relay repository: `alan-purring/wintermute-eval-relay`, workflow `relay.yml`.
- `request_id`: `^[a-z0-9][a-z0-9-]{7,39}$`, validated verbatim (not trimmed; only the empty string means no request), unique for 30 days.
- `branch`: empty (meaning `main`) or `PATTERNS.branch`, `^(?!HEAD$)(?!.*\.\.)(?!.*\/\/)(?!.*[/.]$)(?!.*\/\.)(?!.*\.lock(?:\/|$))[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$`, which refuses every name `git check-ref-format refs/heads/<branch>` refuses (a test holds them together); the relay also runs `git check-ref-format`. A name the pattern refuses is `invalid_input` and never echoed. With `pr` set, any non-empty `branch` is `invalid_input`.
- Caps per UTC day: at most 20 `eval.yml` runs of any mode, and at most 10 admitted scored trials (tasks × trials of `trials`-mode runs whose gate started a `run` job). A run title that can't be parsed counts as 10 trials. Unreadable history refuses (`history_unavailable`).
- The relay script prints only fixed lines from a closed list of codes. It never prints API response bodies, error messages, stack traces or invalid input values.
- Every GitHub Action used is GitHub-authored and pinned by full SHA. Workflow inputs reach scripts through `env:`, never through `${{ }}` inside a `run:` block.
- Contracts move to `wintermute-eval/gate@2`, `wintermute-eval/rejection@2` and `wintermute-eval/run@2`. Trial, check and baseline schemas stay at `@1`.

## File map

| File | Change | Responsibility |
| --- | --- | --- |
| `evals/lib/eval-run-codes.mjs` | modify | `PATTERNS.branch`, `PATTERNS.requestId`, `KIT_STATES`, schema versions |
| `evals/lib/gate.mjs` | modify | `parseTasks`, `branch`/`request_id` inputs, branch commit rule, branch-head pin proof, `pinProven` |
| `evals/scripts/gate.mjs` | modify | `gate_error` fallback shape |
| `evals/lib/report-schema.mjs` | modify | `gate@2` context validation, `rejection@2` fields |
| `evals/lib/report-build.mjs` | modify | `run@2`: `kit`, baseline needs `main` |
| `evals/lib/report-comment.mjs` | modify | `request=` marker, Branch, Request and Kit rows |
| `evals/lib/kit-compare.mjs` | create | compare the pin's kit paths with the tested commit |
| `evals/scripts/kit-compare.mjs` | create | report-job step: writes `kit=` output |
| `evals/lib/stage.mjs` | modify | stage task inputs from the pinned kit |
| `evals/scripts/stage.mjs` | modify | drop `--source` |
| `.github/workflows/eval-run.yml` | modify | new inputs, recheck env, plugin-only checkout, stage args, kit step |
| `evals/holdout-caller.yml` | modify | new inputs, `run-name` |
| `evals/lib/relay.mjs` | create | titles, request parsing, admission, status lines, `runRelay` |
| `evals/lib/relay-api.mjs` | create | holdout REST client (runs, jobs, dispatch) |
| `evals/scripts/relay.mjs` | create | relay entry point |
| `evals/relay.yml` | create | relay workflow template |
| `evals/test/gate.test.mjs` | modify | gate tests |
| `evals/test/fixtures/report/synthetic.mjs` | modify | `gate@2` fixture |
| `evals/test/report-cli.test.mjs`, `evals/test/report-build.test.mjs` | modify | report tests |
| `evals/test/kit-compare.test.mjs` | create | kit comparison tests |
| `evals/test/stage.test.mjs` | modify | staging tests |
| `evals/test/workflows.test.mjs` | create | workflow and template wiring tests |
| `evals/test/relay.test.mjs`, `evals/test/relay-run.test.mjs` | create | relay tests |
| `evals/README.md`, `.github/copilot-instructions.md` | modify | docs |

Task order: 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9. Tasks 3, 4 and 6 depend only on Task 1 and may run in parallel after it; Task 5 needs 1, 3 and 4; Task 7 needs 6; Task 8 needs 5 and 6; Task 9 needs all.

---

### Task 1: Gate contract v2 (branch runs, branch pins, request ids)

**Files:**
- Modify: `evals/lib/eval-run-codes.mjs` (SCHEMAS, PATTERNS, new `KIT_STATES`)
- Modify: `evals/lib/gate.mjs` (`parseInputs`, new `parseTasks`, `createGit`, `provePin`, `pinProven`, `decide`)
- Modify: `evals/scripts/gate.mjs` (fallback gate record)
- Modify: `evals/lib/report-schema.mjs` (`runContext`, `rejectedContext`)
- Modify: `evals/test/gate.test.mjs`, `evals/test/fixtures/report/synthetic.mjs`, `evals/test/report-cli.test.mjs`

**Interfaces:**
- Produces:
  - `PATTERNS.branch`, `PATTERNS.requestId` (RegExp) in `eval-run-codes.mjs`; `KIT_STATES = ['same', 'differs', 'unknown']`.
  - `parseTasks(text: string): string[] | null` exported from `gate.mjs`.
  - `parseInputs(env)` returns `inputs: { sha, pr, branch, requestId, mode, tasks, trials, baseline }` (`branch` and `requestId` are `string | null`), reading `EVAL_INPUT_BRANCH` and `EVAL_INPUT_REQUEST_ID`.
  - Gate record (`gate@2`): `sha: { onMain, pr, branch }`, `pin: { sha, onMain, pr, branch }`.
  - `createGit().branchWithHead(sha): string | null` (alphabetically first branch whose head is `sha`).
  - `pinProven(gate): boolean` accepts `onMain === true`, an integer `pr`, or a string `branch`.
  - Rejection record (`rejection@2`): `{ schema, runId, runAttempt, code, inputSha, pr, branch, requestId, pinSha, comment }`.

- [ ] **Step 1: Update the test remote and the pin tests in `evals/test/gate.test.mjs`**

The local remote must have commits that are neither on `main` nor a branch head. Replace `remote()`:

```js
// A local stand-in for ncksol/wintermute: main (two commits), a `feature` branch, an `other` branch on top of it, and
// two commits no branch holds: `gone` (its branch was deleted) and `fork` (an unrelated root, as a fork's commit).
// createGit fetches only main from it, so `feature`, `other`, `gone` and `fork` commits are not on main.
function remote() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-gate-remote-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  const commit = message => { git('commit', '-q', '--allow-empty', '-m', message); return git('rev-parse', 'HEAD'); };
  git('init', '-q', '-b', 'main');
  const main1 = commit('main 1'), main2 = commit('main 2');
  git('checkout', '-q', '-b', 'feature');
  const feature = commit('feature');
  git('checkout', '-q', '-b', 'other');
  const other = commit('other');
  git('checkout', '-q', '-b', 'gone', 'main');
  const gone = commit('gone');
  git('checkout', '-q', '--orphan', 'fork');
  const fork = commit('fork');
  git('checkout', '-q', 'main');
  git('branch', '-q', '-D', 'gone', 'fork');
  return { dir, url: pathToFileURL(dir).href, main1, main2, feature, other, gone, fork };
}
```

In `test('the pin is checked first: ...')`, replace `{ EVAL_PIN_SHA: R.feature }` with `{ EVAL_PIN_SHA: R.gone }` in the overrides list.

Replace `test('a pin off main is proven only as the confirmed head of an open same-repository PR', ...)` with:

```js
test('a pin off main is proven by an open same-repository PR, else as the current head of a branch', async () => {
  const proven = await run({ EVAL_PIN_SHA: R.feature }, { stub: api({ pulls: [pull(9, R.feature)] }) });
  assert.equal(proven.gate.code, 'accepted');
  assert.deepEqual(proven.gate.pin, { sha: R.feature, onMain: false, pr: 9, branch: null });
  // A PR that doesn't prove the pin leaves the branch-head proof.
  for (const pulls of [[], [pull(9, R.feature, { repo: 'fork/wintermute' })], [pull(9, R.feature, { repo: null })],
    [pull(9, R.feature, { ref: 'other' })], [pull(9, R.feature, { state: 'closed' })]]) {
    const { gate } = await run({ EVAL_PIN_SHA: R.feature }, { stub: api({ pulls }) });
    assert.equal(gate.code, 'accepted', JSON.stringify(pulls));
    assert.deepEqual(gate.pin, { sha: R.feature, onMain: false, pr: null, branch: 'feature' });
  }
  // Not on main, no PR and no branch: a commit only a deleted branch held, or a fork's.
  for (const pin of [R.gone, R.fork]) assert.equal((await run({ EVAL_PIN_SHA: pin })).gate.code, 'pin_not_allowed');
  // A PR that only contains the pin, with a later head, doesn't prove it.
  const contains = await run({ EVAL_PIN_SHA: R.gone }, { stub: api({ associated: () => [pull(9, R.other, { ref: 'other' })] }) });
  assert.equal(contains.gate.code, 'pin_not_allowed');
  // A rejection under a branch-head pin is posted.
  const rejected = await run({ EVAL_PIN_SHA: R.feature, EVAL_INPUT_SHA: R.gone });
  assert.equal(rejected.gate.code, 'sha_not_allowed');
  assert.equal(postsRejection(rejected.gate), true);
});
```

In `test('accepted runs carry the proofs, the keys and the matrix', ...)` change the two `deepEqual`s on `onMain.gate.sha` and `onMain.gate.pin` to:

```js
  assert.deepEqual(onMain.gate.sha, { onMain: true, pr: null, branch: null });
  assert.deepEqual(onMain.gate.pin, { sha: R.main2, onMain: true, pr: null, branch: null });
```

and `fromPr.gate.sha` to `{ onMain: false, pr: 5, branch: null }`.

In `test('recheck repeats the whole decision ...')` replace the `pinGone` block with:

```js
  // A pin that was a PR head and a branch head, and is neither any more.
  const pinGone = await rechecked({ EVAL_PIN_SHA: R.gone }, { stub: api({ pulls: [pull(9, R.gone, { state: 'closed' })] }) });
  assert.deepEqual(pinGone, { ok: false, code: 'pin_not_allowed' });
```

In `test('the pin-only recheck proves only the pin, ...')` replace the final loop with:

```js
  assert.deepEqual(await rechecked({ EVAL_PIN_SHA: R.feature }, { pinOnly: true }), { ok: true, code: 'accepted' });
  for (const overrides of [{ EVAL_PIN_SHA: R.gone }, { EVAL_WORKFLOW_REPOSITORY: 'someone/wintermute' }, { EVAL_PIN_SHA: '' }]) {
    assert.deepEqual(await rechecked(overrides, { pinOnly: true }), { ok: false, code: 'pin_not_allowed' }, JSON.stringify(overrides));
  }
```

- [ ] **Step 2: Add the input and branch-rule tests to `evals/test/gate.test.mjs`**

Replace the first test, `test('parseInputs keeps each valid input ...')`, with:

```js
test('parseInputs keeps each valid input and nulls each invalid one without echoing it', () => {
  const ok = parseInputs(env({ EVAL_INPUT_PR: ' 12 ', EVAL_INPUT_TASKS: ' smoke , roman-duration ' }));
  assert.equal(ok.valid, true);
  assert.deepEqual(ok.inputs, { sha: R.main1, pr: 12, branch: null, requestId: null, mode: 'trials',
    tasks: ['smoke', 'roman-duration'], trials: 2, baseline: false });
  const named = parseInputs(env({ EVAL_INPUT_BRANCH: ' feature/x-1 ', EVAL_INPUT_REQUEST_ID: 'req-0001-abc' }));
  assert.equal(named.valid, true);
  assert.equal(named.inputs.branch, 'feature/x-1');
  assert.equal(named.inputs.requestId, 'req-0001-abc');
  const bad = {
    EVAL_INPUT_SHA: ['', R.main1.slice(0, 39), R.main1.toUpperCase(), `${R.main1}\n`],
    EVAL_INPUT_PR: ['0', '-1', '1.5', 'abc', '1234567890'],
    EVAL_INPUT_BRANCH: ['HEAD', '-x', '.x', 'a..b', 'a//b', 'a/', 'x.lock', 'a b', 'a~1', 'a:b', 'a'.repeat(81)],
    EVAL_INPUT_REQUEST_ID: ['short', 'Req-0001-abc', '-req-0001', 'a'.repeat(41), 'req 0001 abc', 'req_0001_abc'],
    EVAL_INPUT_MODE: ['', 'Check', 'scored'],
    EVAL_INPUT_TASKS: ['', 'fixture', 'smoke,smoke', 'Smoke', '../x', 'a,b,c,d,e,f,g,h,i,j,k', 'smoke,', 'a--b', 'a-', '-a',
      'a'.repeat(64), 'smoke, smoke'],
    EVAL_INPUT_TRIALS: ['0', '6', '', '1.0'],
    EVAL_INPUT_BASELINE: ['', 'TRUE', '1'],
  };
  const fieldOf = { REQUEST_ID: 'requestId' };
  for (const [name, values] of Object.entries(bad)) {
    const key = name.slice('EVAL_INPUT_'.length), field = fieldOf[key] ?? key.toLowerCase();
    for (const value of values) {
      const parsed = parseInputs(env({ [name]: value }));
      assert.equal(parsed.valid, false, `${name}=${JSON.stringify(value)}`);
      assert.equal(parsed.inputs[field], null, `${name}=${JSON.stringify(value)} is echoed`);
    }
  }
  assert.equal(parseInputs(env({ EVAL_INPUT_PR: '' })).inputs.pr, null);
  assert.equal(parseInputs(env({ EVAL_INPUT_PR: 'x' })).prValid, false);
  // A PR and a branch together are refused, even when the branch is main.
  for (const branch of ['feature', 'main']) assert.equal(parseInputs(env({ EVAL_INPUT_PR: '5', EVAL_INPUT_BRANCH: branch })).valid, false);
});
```

Add after the `rechecked` helper:

```js
test('without a PR, a branch run needs the branch\'s current head; main or no branch needs a commit on main', async () => {
  const branch = await run({ EVAL_INPUT_SHA: R.feature, EVAL_INPUT_BRANCH: 'feature', EVAL_INPUT_REQUEST_ID: 'req-0001-abc' });
  assert.equal(branch.gate.code, 'accepted');
  assert.deepEqual(branch.gate.sha, { onMain: false, pr: null, branch: 'feature' });
  assert.equal(branch.gate.inputs.requestId, 'req-0001-abc');
  assert.deepEqual(branch.gate.comment, { kind: 'issue', number: 77 });
  const main = await run({ EVAL_INPUT_BRANCH: 'main' });
  assert.equal(main.gate.code, 'accepted');
  assert.deepEqual(main.gate.sha, { onMain: true, pr: null, branch: null });
  for (const [overrides, code] of [
    [{ EVAL_INPUT_SHA: R.other, EVAL_INPUT_BRANCH: 'feature' }, 'head_mismatch'],
    [{ EVAL_INPUT_SHA: R.feature, EVAL_INPUT_BRANCH: 'nope' }, 'sha_not_allowed'],
    [{ EVAL_INPUT_SHA: R.feature, EVAL_INPUT_BRANCH: 'main' }, 'sha_not_allowed'],
    [{ EVAL_INPUT_SHA: R.feature, EVAL_INPUT_BRANCH: 'feature', EVAL_INPUT_BASELINE: 'true' }, 'baseline_not_allowed'],
    [{ EVAL_INPUT_SHA: R.feature, EVAL_INPUT_BRANCH: 'feature', EVAL_INPUT_PR: '5' }, 'invalid_input'],
  ]) {
    const { gate } = await run(overrides, { stub: api({ pulls: [pull(5, R.feature)] }) });
    assert.equal(gate.code, code, JSON.stringify(overrides));
    assert.equal(postsRejection(gate), true, JSON.stringify(overrides));
  }
  // A baseline on main may name the branch main.
  assert.equal((await run({ EVAL_INPUT_BRANCH: 'main', EVAL_INPUT_BASELINE: 'true' })).gate.code, 'accepted');
  // The branch moved on after the gate: the run job's recheck stops.
  assert.deepEqual(await rechecked({ EVAL_INPUT_SHA: R.feature, EVAL_INPUT_BRANCH: 'other' }), { ok: false, code: 'head_mismatch' });
  assert.deepEqual(await rechecked({ EVAL_INPUT_SHA: R.feature, EVAL_INPUT_BRANCH: 'feature' }), { ok: true, code: 'accepted' });
});
```

- [ ] **Step 3: Run the gate tests to see them fail**

Run: `cd evals && node --test test/gate.test.mjs`
Expected: FAIL — `inputs` has no `branch`, pins by branch head are `pin_not_allowed`, `branch.gate.sha` has no `branch`.

- [ ] **Step 4: Update `evals/lib/eval-run-codes.mjs`**

Replace the `SCHEMAS` declaration and add `KIT_STATES` after `COMMENT_CODES`:

```js
export const KIT_STATES = freeze(['same', 'differs', 'unknown']);
```

```js
export const SCHEMAS = freeze({ gate: 'wintermute-eval/gate@2', trial: 'wintermute-eval/trial@1',
  check: 'wintermute-eval/check@1', run: 'wintermute-eval/run@2', baseline: 'wintermute-eval/baseline@1',
  rejection: 'wintermute-eval/rejection@2' });
```

Add to `PATTERNS`, after `sha`:

```js
  // A branch of ncksol/wintermute the relay and the gate accept: no HEAD, no `..`, `//`, trailing `/` or `.lock`, a
  // letter or digit first, at most 80 characters. `git check-ref-format` runs on it as well before any Git call uses it.
  branch: /^(?!HEAD$)(?!.*\.\.)(?!.*\/\/)(?!.*\/$)(?!.*\.lock$)[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$/,
  // The relay's request id, chosen by the requester and unique for 30 days.
  requestId: /^[a-z0-9][a-z0-9-]{7,39}$/,
```

- [ ] **Step 5: Update `evals/lib/gate.mjs`**

Update the header comment's first sentence to: "eval-run's gate validates the dispatch inputs and proves that the commit under test and the pinned eval-run commit are each on main, the head of an open ncksol/wintermute PR, or the current head of a ncksol/wintermute branch, before the run job gets a secret or the hidden files."

Replace `parseInputs` with:

```js
export function parseTasks(text) {
  const list = String(text ?? '').split(',').map(t => t.trim());
  return list.length >= 1 && list.length <= MAX_TASKS && list.every(t => PATTERNS.task.test(t)) &&
    new Set(list).size === list.length ? list : null;
}

// Each input is validated alone; an invalid one is null in the gate record and is never echoed.
export function parseInputs(env) {
  const raw = name => env[`EVAL_INPUT_${name}`] ?? '';
  const optional = (name, pattern) => {
    const text = raw(name).trim();
    return text === '' ? null : pattern.test(text) ? text : undefined;
  };
  const sha = PATTERNS.sha.test(raw('SHA')) ? raw('SHA') : null;
  const prText = raw('PR').trim();
  const pr = prText === '' ? null : PR_NUMBER.test(prText) ? Number(prText) : undefined;
  const branch = optional('BRANCH', PATTERNS.branch), requestId = optional('REQUEST_ID', PATTERNS.requestId);
  const mode = ['check', 'trials'].includes(raw('MODE')) ? raw('MODE') : null;
  const tasks = parseTasks(raw('TASKS'));
  const trials = /^[1-5]$/.test(raw('TRIALS').trim()) ? Number(raw('TRIALS').trim()) : null;
  const baseline = raw('BASELINE') === 'true' ? true : raw('BASELINE') === 'false' ? false : null;
  const inputs = { sha, pr: pr ?? null, branch: branch ?? null, requestId: requestId ?? null, mode, tasks, trials, baseline };
  const both = Number.isInteger(pr) && typeof branch === 'string';
  const valid = sha !== null && pr !== undefined && branch !== undefined && requestId !== undefined && !both &&
    mode !== null && tasks !== null && trials !== null && baseline !== null;
  return { inputs, valid, prValid: pr !== undefined };
}
```

In `createGit`, add after `headOf`:

```js
    // The alphabetically first branch whose current head is `sha`, or null. Names that aren't valid branch inputs are
    // skipped, so the result is always safe to record.
    branchWithHead(sha) {
      if (!PATTERNS.sha.test(sha)) return null;
      const names = git(['ls-remote', '--heads', url]).stdout.split('\n').filter(Boolean).map(l => l.split('\t'))
        .filter(([head, ref]) => head === sha && ref.startsWith('refs/heads/'))
        .map(([, ref]) => ref.slice('refs/heads/'.length)).filter(name => PATTERNS.branch.test(name)).sort();
      return names[0] ?? null;
    },
```

Replace `provePin` and `pinProven` with:

```js
// The pin's proof: the workflow runs from ncksol/wintermute at a commit on main, at the confirmed head of an open PR of
// the repository, or at the current head of one of its branches. Returns { pin, proven }.
async function provePin({ env, api, git }) {
  const sha = env.EVAL_PIN_SHA ?? '';
  const pin = { sha: PATTERNS.sha.test(sha) ? sha : null, onMain: null, pr: null, branch: null };
  if (env.EVAL_WORKFLOW_REPOSITORY !== REPO || pin.sha === null) return { pin, proven: false };
  pin.onMain = git.onMain(pin.sha);
  if (!pin.onMain) pin.pr = await openPrWithHead(api, git, pin.sha);
  if (!pin.onMain && pin.pr === null) pin.branch = git.branchWithHead(pin.sha);
  return { pin, proven: pinProven({ pin }) };
}

export const pinProven = gate => gate.pin.onMain === true || Number.isInteger(gate.pin.pr) ||
  typeof gate.pin.branch === 'string';
```

In `decide`, change the initial record to `sha: { onMain: null, pr: null, branch: null }, pin: { sha: ..., onMain: null, pr: null, branch: null }`, and replace the block from `// With \`pr\`, the PR rules apply ...` up to and including the baseline check with:

```js
  // With `pr`, the PR rules apply even to a commit on main, so a result is never posted on a PR whose head it isn't.
  // Without it, a branch other than main needs `sha` to be that branch's current head; otherwise `sha` must be on main.
  gate.sha.onMain = git.onMain(inputs.sha);
  const onBranch = inputs.branch !== null && inputs.branch !== 'main';
  if (inputs.pr !== null) {
    if (!pull || pull.state !== 'open' || !sameRepoHead(pull)) return finish('sha_not_allowed');
    if (pull.head.sha !== inputs.sha || git.headOf(pull.head.ref) !== inputs.sha) return finish('head_mismatch');
    gate.sha.pr = inputs.pr;
  } else if (onBranch) {
    const head = git.headOf(inputs.branch);
    if (head === null) return finish('sha_not_allowed');
    if (head !== inputs.sha) return finish('head_mismatch');
    gate.sha.branch = inputs.branch;
  } else if (!gate.sha.onMain) return finish('sha_not_allowed');

  if (inputs.baseline && (inputs.mode !== 'trials' || inputs.pr !== null || onBranch || !gate.sha.onMain || !gate.pin.onMain)) {
    return finish('baseline_not_allowed');
  }
  return finish('accepted');
```

- [ ] **Step 6: Update the fallback record in `evals/scripts/gate.mjs`**

In the `catch` of the gate job branch, use:

```js
    result = { gate: { schema: SCHEMAS.gate, ok: false, code: 'gate_error', inputs, sha: { onMain: null, pr: null, branch: null },
      pin: { sha: null, onMain: null, pr: null, branch: null }, keys: [], comment: commentTarget(null, trackingIssue) },
    matrix: matrixFor(inputs, false) };
```

- [ ] **Step 7: Run the gate tests**

Run: `cd evals && node --test test/gate.test.mjs`
Expected: PASS.

- [ ] **Step 8: Update the report contracts in `evals/lib/report-schema.mjs`**

Add `import { pinProven } from './gate.mjs';` to the imports. In `runContext`, replace `inputs` and `proof` with:

```js
  const inputs = shape({ sha: present(sha), pr: nullable(validNumber), branch: nullable(pattern('branch')),
    requestId: nullable(pattern('requestId')), mode: present(oneOf(['check', 'trials'])), tasks: present(taskList),
    trials: present(trial), baseline: present(bool) });
  const proof = { onMain: present(bool), pr: nullable(validNumber), branch: nullable(pattern('branch')) };
```

Replace `rejectedContext` with:

```js
export function rejectedContext(env) {
  const { gate, runId, runAttempt, pinSha } = runContext(env, false);
  if (gate.keys.length || !pinProven(gate)) throw Error('Rejection requires a proven pin');
  return { schema: SCHEMAS.rejection, runId, runAttempt, code: gate.code, inputSha: gate.inputs.sha, pr: gate.inputs.pr,
    branch: gate.inputs.branch, requestId: gate.inputs.requestId, pinSha, comment: gate.comment };
}
```

- [ ] **Step 9: Update the report fixture and the rejection-record test**

In `evals/test/fixtures/report/synthetic.mjs` replace `gate(...)`:

```js
export function gate({ mode = 'trials', baseline = false, pr = null, trials = 1, selected = tasks, branch = null,
  requestId = null } = {}) {
  return { schema: 'wintermute-eval/gate@2', ok: true, code: 'accepted', inputs: { sha, pr, branch, requestId, mode,
    tasks: selected, trials, baseline }, sha: { onMain: true, pr: null, branch: null },
    pin: { sha: pinSha, onMain: true, pr: null, branch: null },
    keys: mode === 'check' ? ['check'] : selected.flatMap(t => Array.from({ length: trials }, (_, i) => `${t}_${i + 1}`)),
    comment: pr === null ? { kind: 'issue', number: 42 } : { kind: 'pr', number: pr } };
}
```

In `evals/test/report-cli.test.mjs`:
- In `rejected(...)`, set `g.sha = { onMain: null, pr: null, branch: null };`.
- In the first test, change the expected `rejection.json` to:

```js
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.out, 'rejection.json'))), {
      schema: 'wintermute-eval/rejection@2', runId, runAttempt: 2, code, inputSha: g.inputs.sha,
      pr: g.inputs.pr, branch: null, requestId: null, pinSha, comment: g.comment });
```

- In `test('missing gate, silent codes, unproven pin ...')`, add `g => { g.pin.branch = 'bad..name'; }` and `g => { g.inputs.requestId = 'BAD'; }` to the list of changes.

- [ ] **Step 10: Run the whole kit's checks**

Run: `cd evals && npm test && node scripts/oracle.mjs fixture`
Expected: PASS. (`run@2` and the new gate fields are not rendered yet; Task 2 does that.)

- [ ] **Step 11: Commit**

```bash
git add evals/lib/eval-run-codes.mjs evals/lib/gate.mjs evals/scripts/gate.mjs evals/lib/report-schema.mjs \
  evals/test/gate.test.mjs evals/test/fixtures/report/synthetic.mjs evals/test/report-cli.test.mjs
git commit -m "feat(evals): gate branch runs, branch-head pins and request ids"
```

---

### Task 2: Report v2 (Branch, Request and Kit rows; baseline only on main)

**Files:**
- Modify: `evals/lib/report-build.mjs` (`buildReport`)
- Modify: `evals/lib/report-comment.mjs` (`renderComment`, `prepareRejection`)
- Modify: `evals/test/report-build.test.mjs`, `evals/test/report-cli.test.mjs`

**Interfaces:**
- Consumes: `KIT_STATES` (Task 1), `gate@2` fixture `gate({ branch, requestId })` (Task 1).
- Produces: `run.json` (`run@2`) gains `kit: 'same' | 'differs' | 'unknown'` from `env.EVAL_KIT` (anything else is `unknown`). Comment marker `<!-- wintermute-eval run=<id> attempt=<n> request=<request_id or -> -->`.

- [ ] **Step 1: Write the failing tests**

Append to `evals/test/report-build.test.mjs`:

```js
test('the run record carries the branch, the request and the kit comparison; a branch run is never a baseline', t => {
  const f = scratch(t);
  tasks.forEach(task => f.put(record(task, 2, true)));
  const g = gate({ branch: 'feature/x', requestId: 'req-0001-abc', baseline: true });
  // Even with every main proof, a named branch other than main is not a baseline.
  g.sha = { onMain: true, pr: null, branch: 'feature/x' };
  buildReport({ ...f, env: { ...environment(g), EVAL_KIT: 'differs' }, candidateBytes: noGit });
  const run = json(f, 'run.json');
  assert.equal(run.schema, 'wintermute-eval/run@2');
  assert.equal(run.kit, 'differs');
  assert.equal(run.baseline, 'baseline_incomplete');
  assert.equal(run.gate.inputs.branch, 'feature/x');
  const text = comment(run);
  assert.match(text, new RegExp(`^<!-- wintermute-eval run=${runId} attempt=2 request=req-0001-abc -->$`, 'm'));
  assert.match(text, /\| Branch \| `feature\/x` \|/);
  assert.match(text, /\| Request \| `req-0001-abc` \|/);
  assert.match(text, /\| Kit \| `differs`: this run used the pin's eval kit and tasks, not the tested commit's \|/);
  for (const value of [undefined, '', 'bogus', 'same\n']) {
    buildReport({ ...f, env: { ...environment(gate()), EVAL_KIT: value }, candidateBytes: noGit });
    const plain = json(f, 'run.json');
    assert.equal(plain.kit, 'unknown', JSON.stringify(value));
    assert.match(comment(plain), / request=- -->/);
    assert.match(comment(plain), /\| Kit \| `unknown` \|/);
  }
});
```

Add `runId` to the import from `./fixtures/report/synthetic.mjs` if it isn't imported already.

In `evals/test/report-cli.test.mjs`, replace `rejectionText` with:

```js
function rejectionText(code, input, pr, { branch = 'n/a', request = null } = {}) {
  return `<!-- wintermute-eval run=${runId} attempt=2 request=${request ?? '-'} -->
### Wintermute eval: \`${code}\`

| Field | Value |
| --- | --- |
| Input SHA | \`${input}\` |
| PR | \`${pr}\` |
| Branch | \`${branch}\` |
| Request | \`${request ?? 'n/a'}\` |
| Pin SHA | \`${pinSha}\` |
| Run | https://github.com/alan-purring/wintermute-holdout/actions/runs/${runId}/attempts/2 |
`;
}
```

and append:

```js
test('a rejection under a branch-head pin is written with the branch and the request', t => {
  const f = scratch(t);
  const g = rejected('head_mismatch', null);
  g.inputs.branch = 'feature/x'; g.inputs.requestId = 'req-0001-abc';
  g.pin = { sha: pinSha, onMain: false, pr: null, branch: 'feature/x' };
  const r = run(['reject', '--out', f.out], environment(g));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(path.join(f.out, 'comment.md'), 'utf8'),
    rejectionText('head_mismatch', sha, 'n/a', { branch: 'feature/x', request: 'req-0001-abc' }));
  const record = JSON.parse(fs.readFileSync(path.join(f.out, 'rejection.json')));
  assert.equal(record.branch, 'feature/x');
  assert.equal(record.requestId, 'req-0001-abc');
});
```

- [ ] **Step 2: Run the tests to see them fail**

Run: `cd evals && node --test test/report-build.test.mjs test/report-cli.test.mjs`
Expected: FAIL — no `kit` in `run.json`, no `request=` marker, no Branch row.

- [ ] **Step 3: Update `evals/lib/report-build.mjs`**

Add `KIT_STATES` to the `./eval-run-codes.mjs` import. In `buildReport`, replace the `eligible` and `run` declarations with:

```js
  const eligible = inputs.baseline && inputs.mode === 'trials' && inputs.pr === null &&
    (inputs.branch === null || inputs.branch === 'main') && gate.sha.onMain && gate.pin.onMain &&
    winners.every(w => w.record?.runAttempt === runAttempt && gradedFinal(w.record.attempts.at(-1)));
  // The report job's kit comparison (scripts/kit-compare.mjs); anything but a known state is unknown.
  const kit = KIT_STATES.includes(env.EVAL_KIT) ? env.EVAL_KIT : 'unknown';
  const run = { schema: SCHEMAS.run, runId, runAttempt, outcome: runOutcome(winners, inputs.mode),
    gate: { code: gate.code, inputs, sha: gate.sha, pin: gate.pin }, pinSha, holdoutSha, hiddenDigest, image, kit,
    baseline: eligible ? 'candidate_written' : inputs.baseline ? 'baseline_incomplete' : 'not_requested',
    comparison: comparison(holdout, gate, winners, candidateBytes), comment: gate.comment, records: counts,
    trials: inputs.mode === 'trials' ? winners : [], check: inputs.mode === 'check' ? winners[0].record : null };
```

- [ ] **Step 4: Update `evals/lib/report-comment.mjs`**

Add `KIT_STATES` to the `./eval-run-codes.mjs` import, and above `renderComment`:

```js
const marker = (runId, runAttempt, requestId) =>
  `<!-- wintermute-eval run=${runId} attempt=${runAttempt} request=${requestId ?? '-'} -->`;
const KIT_DIFFERS = "`differs`: this run used the pin's eval kit and tasks, not the tested commit's";
const kitRow = kit => kit === 'differs' ? KIT_DIFFERS : code(KIT_STATES.includes(kit) ? kit : 'unknown');
```

In `renderComment`, replace the first line of `lines` with `marker(run.runId, run.runAttempt, inputs.requestId)`, and replace the rows from `field('PR', ...)` to `field('Pin SHA', ...)` with:

```js
  field('PR', code(inputs.pr));
  field('Branch', code(inputs.branch));
  field('Request', code(inputs.requestId));
  field('Pin SHA', code(run.pinSha));
  field('Kit', kitRow(run.kit));
```

In `prepareRejection`, replace `body` with:

```js
  const body = [marker(r.runId, r.runAttempt, r.requestId), `### Wintermute eval: ${code(r.code)}`,
    '', '| Field | Value |', '| --- | --- |', `| Input SHA | ${code(r.inputSha)} |`, `| PR | ${code(r.pr)} |`,
    `| Branch | ${code(r.branch)} |`, `| Request | ${code(r.requestId)} |`,
    `| Pin SHA | ${code(r.pinSha)} |`, `| Run | ${runLink(r, env)} |`, ''].join('\n');
```

- [ ] **Step 5: Run the kit's checks**

Run: `cd evals && npm test && node scripts/oracle.mjs fixture`
Expected: PASS. If an existing test matches the old marker text literally (`attempt=2 -->`), update it to the new marker; don't loosen any other assertion.

- [ ] **Step 6: Commit**

```bash
git add evals/lib/report-build.mjs evals/lib/report-comment.mjs evals/test/report-build.test.mjs evals/test/report-cli.test.mjs
git commit -m "feat(evals): report the branch, request and kit comparison"
```

---

### Task 3: Kit comparison

**Files:**
- Create: `evals/lib/kit-compare.mjs`
- Create: `evals/scripts/kit-compare.mjs`
- Test: `evals/test/kit-compare.test.mjs`

**Interfaces:**
- Consumes: `REPO_URL` (existing export of `gate.mjs`).
- Produces:
  - `kitPaths(names: string[]): string[]` — the pinned kit paths among `names`: `evals/` except `evals/test/` and `evals/README.md`, plus `.github/workflows/eval-run.yml`.
  - `compareKit({ kit, pin, sha, url?, exec? }): 'same' | 'differs' | 'unknown'`.
  - `node evals/scripts/kit-compare.mjs` with env `EVAL_KIT_DIR` (a checkout of the pin), `EVAL_PIN_SHA` and `EVAL_GATE` (the gate record; `inputs.sha` is the tested commit). It appends `kit=<state>` to `GITHUB_OUTPUT`, prints `Kit: <state>` and always exits 0.

- [ ] **Step 1: Write the failing tests**

Create `evals/test/kit-compare.test.mjs`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compareKit, kitPaths } from '../lib/kit-compare.mjs';

const script = fileURLToPath(new URL('../scripts/kit-compare.mjs', import.meta.url));

test('kitPaths keeps task and harness inputs but excludes unit tests and the eval README', () => {
  assert.deepEqual(kitPaths(['evals/lib/gate.mjs', 'evals/tasks/smoke/instruction.md', 'evals/tasks/smoke/task.toml',
    'evals/harness/instructions.md', 'evals/harness/kickoff-rules.md', '.github/workflows/eval-run.yml',
    'evals/README.md', 'evals/test/gate.test.mjs', 'plugin/plugin.json', '.github/workflows/plugin-validate.yml']),
  ['evals/lib/gate.mjs', 'evals/tasks/smoke/instruction.md', 'evals/tasks/smoke/task.toml',
    'evals/harness/instructions.md', 'evals/harness/kickoff-rules.md', '.github/workflows/eval-run.yml']);
});

// A remote with one commit per kind of change on top of `base`, and a shallow checkout of `base` as the pinned kit.
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-kit-compare-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const remote = path.join(dir, 'remote'), kit = path.join(dir, 'kit');
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
  fs.mkdirSync(remote);
  git(remote, 'init', '-q', '-b', 'main');
  git(remote, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  const change = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(remote, file)), { recursive: true });
    fs.writeFileSync(path.join(remote, file), text);
    git(remote, 'add', '-A'); git(remote, 'commit', '-q', '-m', file);
    return git(remote, 'rev-parse', 'HEAD');
  };
  const base = change('evals/lib/x.mjs', '1\n');
  const shas = { base };
  for (const [name, file] of [['docs', 'evals/README.md'], ['tests', 'evals/test/x.test.mjs'], ['plugin', 'plugin/x.md'],
    ['task', 'evals/tasks/smoke/instruction.md'], ['harness', 'evals/harness/instructions.md'], ['code', 'evals/lib/x.mjs']]) {
    git(remote, 'checkout', '-q', '-B', name, base);
    shas[name] = change(file, `${name}\n`);
  }
  git(remote, 'checkout', '-q', 'main');
  fs.mkdirSync(kit);
  git(kit, 'init', '-q');
  git(kit, 'fetch', '-q', '--depth', '1', pathToFileURL(remote).href, base);
  git(kit, 'checkout', '-q', '--detach', 'FETCH_HEAD');
  return { kit, url: pathToFileURL(remote).href, shas };
}

test('compareKit says differs only for changes to the paths a run takes from the pin', t => {
  const { kit, url, shas } = fixture(t);
  const compare = sha => compareKit({ kit, pin: shas.base, sha, url });
  assert.equal(compare(shas.base), 'same');
  for (const name of ['docs', 'tests', 'plugin']) assert.equal(compare(shas[name]), 'same', name);
  for (const name of ['task', 'harness', 'code']) assert.equal(compare(shas[name]), 'differs', name);
  assert.equal(compare('e'.repeat(40)), 'unknown');
  assert.equal(compareKit({ kit, pin: 'bad', sha: shas.code, url }), 'unknown');
});

test('kit-compare.mjs writes kit=unknown for a gate it can\'t read and never fails the step', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-kit-script-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const output = path.join(dir, 'output');
  const r = spawnSync(process.execPath, [script], { encoding: 'utf8', env: { PATH: process.env.PATH, GITHUB_OUTPUT: output,
    EVAL_KIT_DIR: dir, EVAL_PIN_SHA: 'b'.repeat(40), EVAL_GATE: '{' } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(output, 'utf8'), 'kit=unknown\n');
  assert.equal(r.stdout, 'Kit: unknown\n');
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `cd evals && node --test test/kit-compare.test.mjs`
Expected: FAIL with "Cannot find module '../lib/kit-compare.mjs'".

- [ ] **Step 3: Write `evals/lib/kit-compare.mjs`**

```js
import { spawnSync } from 'node:child_process';
import { PATTERNS } from './eval-run-codes.mjs';
import { REPO_URL } from './gate.mjs';

// The report job's kit comparison. A run takes eval-run.yml, the eval code and the task inputs from the pin, and only the
// plugin from the tested commit; when the tested commit changes those paths, the report says the run didn't use them.

// The pinned kit paths among `names`: everything under evals/ except its unit tests and README, plus the reusable
// workflow. Harness and task Markdown can be run inputs.
export function kitPaths(names) {
  return names.filter(name => name === '.github/workflows/eval-run.yml' || (name.startsWith('evals/') &&
    !name.startsWith('evals/test/') && name !== 'evals/README.md'));
}

// `kit` is a checkout of the pin. Fetches `sha` without checking it out, anonymously, and compares the two trees. Any
// failure is `unknown`: the comparison is a note on the report and never stops it.
export function compareKit({ kit, pin, sha, url = `${REPO_URL}.git`, exec = spawnSync }) {
  if (!PATTERNS.sha.test(pin) || !PATTERNS.sha.test(sha)) return 'unknown';
  if (pin === sha) return 'same';
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1' };
  delete env.GH_TOKEN;
  const git = args => exec('git', ['-C', kit, ...args], { env, encoding: 'utf8', timeout: 300000, maxBuffer: 16 * 1024 * 1024 });
  const fetched = git(['fetch', '-q', '--depth', '1', '--no-tags', '--no-write-fetch-head', url, `+${sha}:refs/eval/tested`]);
  if (fetched.error || fetched.status !== 0) return 'unknown';
  const diff = git(['diff', '--name-only', '-z', pin, 'refs/eval/tested', '--', 'evals', '.github/workflows/eval-run.yml']);
  if (diff.error || diff.status !== 0) return 'unknown';
  return kitPaths(diff.stdout.split('\0').filter(Boolean)).length ? 'differs' : 'same';
}
```

- [ ] **Step 4: Write `evals/scripts/kit-compare.mjs`**

```js
import fs from 'node:fs';
import { compareKit } from '../lib/kit-compare.mjs';

// eval-run's report job: compare the tested commit's kit with the pin (lib/kit-compare.mjs). Writes kit=<state> to
// GITHUB_OUTPUT and always exits 0, so a failed comparison never stops the report.
const env = process.env;
let kit = 'unknown';
try {
  const sha = JSON.parse(env.EVAL_GATE ?? '').inputs?.sha ?? '';
  kit = compareKit({ kit: env.EVAL_KIT_DIR ?? '', pin: env.EVAL_PIN_SHA ?? '', sha: typeof sha === 'string' ? sha : '' });
} catch { kit = 'unknown'; }
if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `kit=${kit}\n`);
console.log(`Kit: ${kit}`);
```

- [ ] **Step 5: Run the kit's checks**

Run: `cd evals && npm test && node scripts/oracle.mjs fixture`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add evals/lib/kit-compare.mjs evals/scripts/kit-compare.mjs evals/test/kit-compare.test.mjs
git commit -m "feat(evals): compare the tested commit's kit with the pin"
```

---

### Task 4: Stage task inputs from the pinned kit

**Files:**
- Modify: `evals/lib/stage.mjs` (`stageTasks`, header comment, `TRIAL_CAPS` comment; remove `SOURCE_TASKS`)
- Modify: `evals/scripts/stage.mjs` (flags `kit`, `holdout`, `facts`)
- Modify: `evals/test/stage.test.mjs`

**Interfaces:**
- Produces: `stageTasks({ kit, holdout, tasks, validate })` — no `source`. Task inputs are the kit's own `tasks/<id>/{task.toml,instruction.md,harness,environment}`; hidden `tests/` and `solution/` come from the holdout. Returns `{ tasks, hiddenDigest, files }` as before. `node scripts/stage.mjs --kit <kit> --holdout <dir> --facts <dir>`.

- [ ] **Step 1: Rewrite the staging tests**

In `evals/test/stage.test.mjs`, replace `tree(t)` with:

```js
function tree(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-stage-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const kit = path.join(dir, 'kit'), holdout = path.join(dir, 'holdout');
  for (const id of ['alpha', 'beta']) {
    const inputs = path.join(kit, 'tasks', id);
    write(path.join(inputs, 'task.toml'), `id = "${id}"\n`);
    write(path.join(inputs, 'instruction.md'), 'Do it.\n');
    write(path.join(inputs, 'harness/notes.md'), 'notes\n');
    write(path.join(inputs, 'environment/seed/index.js'), 'seed\n');
    write(path.join(holdout, 'tasks', id, 'tests/run.sh'), `test ${id}\n`, 0o755);
    write(path.join(holdout, 'tasks', id, 'solution/index.js'), `solution ${id}\n`);
  }
  // A stale hidden copy in the kit is replaced, not merged.
  write(path.join(kit, 'tasks/alpha/tests/stale.js'), 'stale\n');
  return { kit, holdout };
}
```

Rename the first test to `'staging keeps the pinned kit\'s task inputs, adds hidden files from the holdout, then deletes the holdout'`, call `stageTasks({ kit, holdout, tasks: ['alpha'], validate: ... })` (destructure `{ kit, holdout }`), and change the "only requested tasks" assertion to:

```js
  assert.equal(fs.existsSync(path.join(kit, 'tasks/beta/tests')), false, 'only requested tasks get hidden files');
  assert.equal(fs.readFileSync(path.join(kit, 'tasks/alpha/instruction.md'), 'utf8'), 'Do it.\n');
```

In the failure-cases test, replace the source-based cases with kit-based ones:

```js
    ['no instruction', ({ kit }) => fs.rmSync(path.join(kit, 'tasks/alpha/instruction.md')), /has no instruction.md/],
    ['unknown task', () => {}, /not in the pinned kit/, ['gamma']],
    ['validation', () => {}, /bad task/, ['alpha'], () => { throw new Error('bad task'); }],
    // A link anywhere in the kit's task inputs or above them is refused.
    ['linked input', ({ kit }) => fs.symlinkSync('/etc/passwd', path.join(kit, 'tasks/alpha/harness/link')), /Only regular files/],
    ['linked kit tasks', ({ kit }) => relink(path.join(kit, 'tasks')), /Only regular files/],
    ['linked kit task', ({ kit }) => relink(path.join(kit, 'tasks/alpha')), /Only regular files/],
```

and remove the three `linked source ...` cases. Keep the holdout cases.

Replace the last test with:

```js
test('stage.mjs deletes the holdout even when it refuses its arguments, and has no --source', t => {
  const { holdout } = tree(t);
  const facts = path.join(path.dirname(holdout), 'facts');
  const refused = spawnSync(process.execPath, [script, '--kit', path.dirname(holdout), '--holdout', holdout,
    '--facts', facts], { env: { ...process.env, EVAL_TASKS: 'alpha' }, encoding: 'utf8' });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /--kit must be the kit/);
  assert.equal(fs.existsSync(holdout), false);
  assert.equal(fs.existsSync(path.join(facts, 'stage.json')), false);
  const old = spawnSync(process.execPath, [script, '--kit', 'k', '--source', 's', '--holdout', 'h', '--facts', 'f'],
    { encoding: 'utf8' });
  assert.equal(old.status, 1);
  assert.match(old.stderr, /Usage: --kit <value> --holdout <value> --facts <value>/);
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `cd evals && node --test test/stage.test.mjs`
Expected: FAIL — `stageTasks` still reads `source`.

- [ ] **Step 3: Update `evals/lib/stage.mjs`**

Replace the header comment with:

```js
// eval-run's run job completes each requested task in the pinned kit: the task inputs (task.toml, instruction, harness
// notes, environment and seed) are the pinned kit's own, which the user reviewed with the pin; the hidden tests and
// reference solution come from the holdout. It then deletes the holdout checkout, so that no later step or container can
// reach it, and records the hidden-file inventory digest. Only regular files and directories are used; a link anywhere
// from the kit or holdout root down fails the stage. Refused paths are JSON-quoted, so a name can't start a line in the log.
```

Change the `TRIAL_CAPS` comment to: "The user's per-trial caps. The kit checks its own task.toml against them by type as well as by size: run-host adds a pad to timeout_seconds, and a string there would concatenate."

Delete `SOURCE_TASKS`, and replace `stageTasks` with:

```js
// Throws unless `p` and everything below it are regular files and directories.
function checkRegular(p) {
  const stat = fs.lstatSync(p);
  if (stat.isDirectory()) for (const name of fs.readdirSync(p)) checkRegular(path.join(p, name));
  else if (!stat.isFile()) throw new Error(`Only regular files and directories are staged: ${JSON.stringify(p)}`);
}

// `kit` and `holdout` are the two roots. Returns { tasks, hiddenDigest, files }; the holdout checkout is gone afterwards,
// whether or not staging worked.
export function stageTasks({ kit, holdout, tasks, validate }) {
  try {
    const files = [];
    for (const id of tasks) {
      if (!directory(kit, 'tasks', id)) throw new Error(`Task ${id} is not in the pinned kit`);
      const dest = path.join(kit, 'tasks', id);
      for (const item of TASK_INPUTS) {
        if (!fs.lstatSync(path.join(dest, item), { throwIfNoEntry: false })) throw new Error(`Task ${id} has no ${item}`);
        checkRegular(path.join(dest, item));
      }
      for (const dir of HIDDEN_DIRS) fs.rmSync(path.join(dest, dir), { recursive: true, force: true });
      for (const dir of HIDDEN_DIRS) {
        const hidden = path.join(holdout, 'tasks', id, dir);
        if (!directory(holdout, 'tasks', id, dir)) throw new Error(`The holdout has no ${dir} for task ${id}`);
        const listed = inventory(hidden, `tasks/${id}/${dir}`);
        if (!listed.length) throw new Error(`The holdout's ${dir} for task ${id} is empty`);
        copyRegular(hidden, path.join(dest, dir));
        files.push(...listed);
      }
      validate(id);
    }
    return { tasks: [...tasks], hiddenDigest: hiddenDigest(files), files: files.length };
  } finally {
    fs.rmSync(holdout, { recursive: true, force: true });
    if (fs.existsSync(holdout)) throw new Error('The holdout checkout could not be removed');
  }
}
```

- [ ] **Step 4: Update `evals/scripts/stage.mjs`**

```js
// eval-run: complete the requested tasks in this kit with the holdout's hidden files, and delete the holdout checkout
// (lib/stage.mjs). The task inputs are this kit's own.
const { kit, holdout, facts } = parseFlags(process.argv.slice(2), ['kit', 'holdout', 'facts']);
```

and call `stageTasks({ kit, holdout, tasks: requestedTasks(), validate: id => checkStagedLimits(taskConfig(id)) })`.

- [ ] **Step 5: Run the kit's checks**

Run: `cd evals && npm test && node scripts/oracle.mjs fixture`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add evals/lib/stage.mjs evals/scripts/stage.mjs evals/test/stage.test.mjs
git commit -m "feat(evals): stage task inputs from the pinned kit"
```

---

### Task 5: Wire the workflows (eval-run and the holdout caller)

**Files:**
- Modify: `.github/workflows/eval-run.yml`
- Modify: `evals/holdout-caller.yml`
- Test: `evals/test/workflows.test.mjs` (create)

**Interfaces:**
- Consumes: `EVAL_INPUT_BRANCH`, `EVAL_INPUT_REQUEST_ID` (Task 1); `stage.mjs` flags (Task 4); `kit-compare.mjs` and `EVAL_KIT` (Tasks 2, 3).
- Produces: `eval-run.yml` `workflow_call` inputs `branch` and `request_id` (strings, default `''`); caller template inputs of the same names. Task 8 adds the caller's `run-name`.

- [ ] **Step 1: Write the failing tests**

Create `evals/test/workflows.test.mjs`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = relative => fs.readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');
const EVAL_RUN = read('../../.github/workflows/eval-run.yml'), CALLER = read('../holdout-caller.yml');

// The block of `- name: <name>`, up to the next line at the same or a lower indent.
function step(text, name) {
  const lines = text.split('\n');
  const start = lines.findIndex(l => l.trim() === `- name: ${name}`);
  assert.ok(start >= 0, `no step "${name}"`);
  const indent = lines[start].indexOf('-');
  let end = start + 1;
  while (end < lines.length && !(lines[end].trim() && lines[end].search(/\S/) <= indent)) end++;
  return lines.slice(start, end).join('\n');
}

test('eval-run takes branch and request_id and gives them to the gate and to the run job\'s recheck', () => {
  for (const input of ['branch', 'request_id'])
    assert.match(EVAL_RUN, new RegExp(`\\n      ${input}:\\n        description: .+\\n        type: string\\n        required: false\\n        default: ''\\n`), input);
  for (const name of ['Validate inputs and prove the commits', "Check the gate's decision again"]) {
    const block = step(EVAL_RUN, name);
    assert.match(block, /EVAL_INPUT_BRANCH: \$\{\{ inputs\.branch \}\}/, name);
    assert.match(block, /EVAL_INPUT_REQUEST_ID: \$\{\{ inputs\.request_id \}\}/, name);
  }
});

test('the run job checks out only the plugin from the commit under test and stages tasks from the pin', () => {
  const checkout = step(EVAL_RUN, 'Check out the commit under test');
  assert.match(checkout, /^\s+sparse-checkout-cone-mode: false$/m);
  const lines = checkout.split('\n');
  const at = lines.findIndex(l => l.trim() === 'sparse-checkout: |'), indent = lines[at]?.search(/\S/);
  const paths = [];
  for (let i = at + 1; at >= 0 && i < lines.length && lines[i].search(/\S/) > indent; i++) paths.push(lines[i].trim());
  assert.deepEqual(paths, ['/plugin/']);
  const stage = step(EVAL_RUN, 'Stage the tasks and remove the holdout checkout');
  assert.match(stage, /^\s+run: node "\$KIT\/scripts\/stage\.mjs" --kit "\$KIT" --holdout holdout --facts "\$FACTS"$/m);
});

test('the report job compares the kit after the pin recheck and before it builds the report', () => {
  const name = "Compare the tested commit's kit with the pin";
  const kit = step(EVAL_RUN, name);
  assert.match(kit, /id: kit/);
  assert.match(kit, /EVAL_KIT_DIR: kit/);
  assert.match(kit, /run: node kit\/evals\/scripts\/kit-compare\.mjs/);
  assert.match(step(EVAL_RUN, 'Build the report'), /EVAL_KIT: \$\{\{ steps\.kit\.outputs\.kit \}\}/);
  const at = text => EVAL_RUN.indexOf(`- name: ${text}`);
  assert.ok(at('Check the pin again') < at(name) && at(name) < at('Build the report'));
});

test('the caller template takes branch and request_id and passes them on', () => {
  for (const input of ['branch', 'request_id']) {
    assert.match(CALLER, new RegExp(`\\n      ${input}:\\n        description: .+\\n        type: string\\n        required: false\\n        default: ''\\n`), input);
    assert.match(CALLER, new RegExp(`\\n      ${input}: \\$\\{\\{ inputs\\.${input} \\}\\}\\n`), input);
  }
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `cd evals && node --test test/workflows.test.mjs`
Expected: FAIL on every test.

- [ ] **Step 3: Edit `.github/workflows/eval-run.yml`**

1. In `on.workflow_call.inputs`, after `pr`, add:

```yaml
      branch:
        description: ncksol/wintermute branch whose current head is `sha`; empty or main for a commit on main
        type: string
        required: false
        default: ''
      request_id:
        description: The relay's request id, shown in the report; empty for a manual dispatch
        type: string
        required: false
        default: ''
```

2. In the gate job's `Validate inputs and prove the commits` step `env`, after `EVAL_INPUT_PR`, add:

```yaml
          EVAL_INPUT_BRANCH: ${{ inputs.branch }}
          EVAL_INPUT_REQUEST_ID: ${{ inputs.request_id }}
```

3. Add the same two lines after `EVAL_INPUT_PR` in the run job's `Check the gate's decision again` step `env`.

4. In `Check out the commit under test`, use non-cone sparse checkout to leave out root-level files:

```yaml
          sparse-checkout-cone-mode: false
          sparse-checkout: |
            /plugin/
```

5. Replace the stage step's `run` with:

```yaml
        run: node "$KIT/scripts/stage.mjs" --kit "$KIT" --holdout holdout --facts "$FACTS"
```

6. In the report job, between `Check the pin again` and `Check out the holdout's baselines`, add:

```yaml
      # Public reads only, without a token: which of the run's pinned paths the tested commit changes. Never fails.
      - name: Compare the tested commit's kit with the pin
        id: kit
        if: ${{ steps.recheck.outcome == 'success' }}
        env:
          EVAL_KIT_DIR: kit
        run: node kit/evals/scripts/kit-compare.mjs
```

7. In `Build the report`, add:

```yaml
        env:
          EVAL_KIT: ${{ steps.kit.outputs.kit }}
```

8. Update the file's header comment: after "The run job checks out `sha`," say "(only `plugin/`; the task inputs come from the pin)".

- [ ] **Step 4: Edit `evals/holdout-caller.yml`**

After the `pr` input add:

```yaml
      branch:
        description: ncksol/wintermute branch whose current head is the SHA (empty for a commit on main; not with pr)
        type: string
        required: false
        default: ''
      request_id:
        description: The relay's request id (leave empty when you dispatch by hand)
        type: string
        required: false
        default: ''
```

and in `with:` after `pr: ${{ inputs.pr }}`:

```yaml
      branch: ${{ inputs.branch }}
      request_id: ${{ inputs.request_id }}
```

- [ ] **Step 5: Run the kit's checks**

Run: `cd evals && npm test && node scripts/oracle.mjs fixture`
Expected: PASS, including `test/run-artifacts.test.mjs`, which reads the same workflow.

- [ ] **Step 6: Commit**

```bash
git add .github/workflows/eval-run.yml evals/holdout-caller.yml evals/test/workflows.test.mjs
git commit -m "feat(evals): pass branch and request id through eval-run and stage tasks from the pin"
```

---

### Task 6: Relay rules (titles, requests, admission, status lines)

**Files:**
- Create: `evals/lib/relay.mjs`
- Test: `evals/test/relay.test.mjs`

**Interfaces:**
- Consumes: `PATTERNS.branch`, `PATTERNS.requestId`, `parseTasks` (Task 1).
- Produces (all exported from `evals/lib/relay.mjs`):
  - `HOLDOUT = 'alan-purring/wintermute-holdout'`, `EVAL_WORKFLOW = 'eval.yml'`, `CAPS = { trialsPerDay: 10, runsPerDay: 20, historyDays: 30 }`.
  - `CALLER_RUN_NAME: string` — the exact `run-name` expression of the holdout caller (Task 8 puts it in the template).
  - `formatTitle({ requestId, mode, trials, branch, tasks }): string`.
  - `parseTitle(title): { requestId: string|null, mode, trials, ref, tasks } | null`.
  - `parseRequest(env): { valid: boolean, request: { action, requestId, branch, mode, tasks, trials } }` reading `RELAY_ACTION`, `RELAY_REQUEST_ID`, `RELAY_BRANCH`, `RELAY_MODE`, `RELAY_TASKS`, `RELAY_TRIALS`.
  - `utcDayStart(ms): number`, `historySince(ms): string` (ISO time 29 days before today's UTC midnight).
  - `admission({ request, runs, admitted, now }): null | 'busy' | 'duplicate_request' | 'cap_reached'` where `runs` are `{ id, status, conclusion, created_at, display_title }` and `admitted(id): boolean`.
  - `jobLabel(name): string | null`, `admittedFromJobs(jobs): boolean`, `statusLines(run, jobs): string[]`.

- [ ] **Step 1: Write the failing tests**

Create `evals/test/relay.test.mjs`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { CAPS, admission, admittedFromJobs, formatTitle, historySince, jobLabel, parseRequest, parseTitle, statusLines,
  utcDayStart } from '../lib/relay.mjs';

const NOW = Date.parse('2026-12-10T12:00:00Z');
const request = (o = {}) => ({ action: 'request', requestId: 'req-new-0001', branch: 'main', mode: 'trials',
  tasks: ['smoke'], trials: 1, ...o });
const run = (id, title, { status = 'completed', at = '2026-12-10T08:00:00Z' } = {}) =>
  ({ id, status, conclusion: 'success', created_at: at, display_title: title });
const title = (o = {}) => formatTitle({ requestId: 'req-old-0001', mode: 'trials', trials: 1, branch: 'main', tasks: ['smoke'], ...o });

test('titles round-trip, and anything else is unparseable', () => {
  const t = formatTitle({ requestId: 'req-0001-abc', mode: 'trials', trials: 2, branch: 'feature/x', tasks: ['smoke', 'roman-duration'] });
  assert.equal(t, 'eval|req=req-0001-abc|mode=trials|trials=2|ref=feature/x|tasks=smoke,roman-duration');
  assert.deepEqual(parseTitle(t), { requestId: 'req-0001-abc', mode: 'trials', trials: 2, ref: 'feature/x',
    tasks: ['smoke', 'roman-duration'] });
  // A manual dispatch: no request id, a PR ref, spaces around the commas.
  assert.deepEqual(parseTitle('eval|req=-|mode=check|trials=1|ref=pr:12|tasks= smoke , roman-duration'),
    { requestId: null, mode: 'check', trials: 1, ref: 'pr:12', tasks: ['smoke', 'roman-duration'] });
  for (const bad of [null, '', 'eval', 'eval / run', 'eval|req=x|mode=trials|trials=1|ref=main|tasks=smoke',
    'eval|req=-|mode=scored|trials=1|ref=-|tasks=smoke', 'eval|req=-|mode=trials|trials=6|ref=-|tasks=smoke',
    'eval|req=-|mode=trials|trials=1|ref=-|tasks=smoke,smoke', 'eval|req=-|mode=trials|trials=1|ref=-|tasks=smoke|x'])
    assert.equal(parseTitle(bad), null, JSON.stringify(bad));
});

test('requests are validated field by field; an empty branch means main; status needs only the id', () => {
  const env = (o = {}) => ({ RELAY_ACTION: 'request', RELAY_REQUEST_ID: 'req-0001-abc', RELAY_BRANCH: '', RELAY_MODE: 'trials',
    RELAY_TASKS: ' smoke , roman-duration ', RELAY_TRIALS: '2', ...o });
  assert.deepEqual(parseRequest(env()), { valid: true, request: { action: 'request', requestId: 'req-0001-abc', branch: 'main',
    mode: 'trials', tasks: ['smoke', 'roman-duration'], trials: 2 } });
  assert.equal(parseRequest(env({ RELAY_BRANCH: 'feature/x' })).request.branch, 'feature/x');
  for (const o of [{ RELAY_ACTION: 'run' }, { RELAY_REQUEST_ID: '' }, { RELAY_REQUEST_ID: 'Req-0001-abc' }, { RELAY_BRANCH: 'a..b' },
    { RELAY_BRANCH: '-x' }, { RELAY_MODE: 'scored' }, { RELAY_TASKS: 'fixture' }, { RELAY_TRIALS: '6' }]) {
    const parsed = parseRequest(env(o));
    assert.equal(parsed.valid, false, JSON.stringify(o));
  }
  assert.equal(parseRequest(env({ RELAY_BRANCH: 'a..b' })).request.branch, null, 'an invalid branch is never kept');
  assert.equal(parseRequest({ RELAY_ACTION: 'status', RELAY_REQUEST_ID: 'req-0001-abc' }).valid, true);
  assert.equal(parseRequest({ RELAY_ACTION: 'status', RELAY_REQUEST_ID: 'bad' }).valid, false);
});

test('admission refuses when busy, on a used request id, and at the daily run cap', () => {
  const all = () => true;
  assert.equal(admission({ request: request(), runs: [], admitted: all, now: NOW }), null);
  for (const status of ['queued', 'waiting', 'requested', 'pending', 'in_progress'])
    assert.equal(admission({ request: request(), runs: [run(1, title(), { status })], admitted: all, now: NOW }), 'busy', status);
  assert.equal(admission({ request: request({ requestId: 'req-old-0001' }), runs: [run(1, title(), { at: '2026-11-12T00:00:00Z' })],
    admitted: all, now: NOW }), 'duplicate_request');
  const checks = Array.from({ length: CAPS.runsPerDay }, (_, i) =>
    run(i + 1, title({ requestId: `req-chk-${String(i).padStart(4, '0')}`, mode: 'check' })));
  assert.equal(admission({ request: request({ mode: 'check' }), runs: checks, admitted: all, now: NOW }), 'cap_reached');
  assert.equal(admission({ request: request({ mode: 'check' }), runs: checks.slice(1), admitted: all, now: NOW }), null);
  const yesterday = checks.map(r => ({ ...r, created_at: '2026-12-09T23:59:59Z' }));
  assert.equal(admission({ request: request({ mode: 'check' }), runs: yesterday, admitted: all, now: NOW }), null);
});

test('the trial cap counts admitted trials today; refused runs count 0 and unreadable titles the whole cap', () => {
  const six = run(1, title({ requestId: 'req-old-0001', trials: 3, tasks: ['smoke', 'roman-duration'] }));
  const three = run(2, title({ requestId: 'req-old-0002', trials: 3 }));
  const all = () => true;
  assert.equal(admission({ request: request(), runs: [six, three], admitted: all, now: NOW }), null);
  assert.equal(admission({ request: request({ trials: 2 }), runs: [six, three], admitted: all, now: NOW }), 'cap_reached');
  assert.equal(admission({ request: request({ trials: 2 }), runs: [six, three], admitted: id => id !== 2, now: NOW }), null);
  assert.equal(admission({ request: request(), runs: [run(3, 'eval')], admitted: all, now: NOW }), 'cap_reached');
  assert.equal(admission({ request: request({ mode: 'check' }), runs: [run(3, 'eval')], admitted: all, now: NOW }), null);
  assert.equal(admission({ request: request({ trials: 5, tasks: ['smoke', 'roman-duration', 'other-task'] }), runs: [],
    admitted: all, now: NOW }), 'cap_reached');
});

test('a run counts as admitted only when a run job did not skip', () => {
  assert.equal(admittedFromJobs([{ name: 'eval / gate', conclusion: 'success' }, { name: 'eval / run', conclusion: 'skipped' }]), false);
  assert.equal(admittedFromJobs([{ name: 'eval / run (smoke_1)', conclusion: 'failure' }]), true);
  assert.equal(admittedFromJobs([{ name: 'eval / run (smoke_1)', status: 'in_progress', conclusion: null }]), true);
  assert.equal(admittedFromJobs([{ name: 'eval / report', conclusion: 'success' }, { name: 'eval / reject', conclusion: 'failure' }]), false);
});

test('status prints fixed job labels and conclusions only', () => {
  assert.equal(jobLabel('eval / run (smoke_1)'), 'run (smoke_1)');
  assert.equal(jobLabel('eval / gate'), 'gate');
  assert.equal(jobLabel('report'), 'report');
  for (const bad of ['eval / run (x; echo)', 'Set up job', 'eval / gate\n::warning::x', null]) assert.equal(jobLabel(bad), null);
  assert.deepEqual(statusLines({ id: 5, status: 'completed', conclusion: 'failure' }, [
    { name: 'eval / gate', status: 'completed', conclusion: 'success' },
    { name: 'eval / run (smoke_1)', status: 'completed', conclusion: 'success' },
    { name: 'eval / report', status: 'completed', conclusion: 'failure' },
    { name: 'injected ::error::', status: 'completed', conclusion: 'x' }]),
  ['status: completed', 'run: 5', 'conclusion: failure', 'job: gate success', 'job: run (smoke_1) success', 'job: report failure']);
  assert.deepEqual(statusLines({ id: 6, status: 'waiting', conclusion: null }, []), ['status: queued', 'run: 6']);
  assert.deepEqual(statusLines({ id: 7, status: 'completed', conclusion: 'weird' }, [{ name: 'eval / gate', status: 'in_progress', conclusion: null }]),
    ['status: completed', 'run: 7', 'conclusion: unknown', 'job: gate pending']);
});

test('history covers 30 UTC days including today', () => {
  assert.equal(new Date(utcDayStart(NOW)).toISOString(), '2026-12-10T00:00:00.000Z');
  assert.equal(historySince(NOW), '2026-11-11T00:00:00.000Z');
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `cd evals && node --test test/relay.test.mjs`
Expected: FAIL with "Cannot find module '../lib/relay.mjs'".

- [ ] **Step 3: Write `evals/lib/relay.mjs` (rules part)**

```js
import { PATTERNS } from './eval-run-codes.mjs';
import { parseTasks } from './gate.mjs';

// The relay's rules (evals/relay.yml, scripts/relay.mjs; README "Requesting a run"). The relay runs in a private
// repository with the only credential that can dispatch the holdout's eval workflow; requesters can only start it.

export const HOLDOUT = 'alan-purring/wintermute-holdout';
export const EVAL_WORKFLOW = 'eval.yml';
export const CAPS = Object.freeze({ trialsPerDay: 10, runsPerDay: 20, historyDays: 30 });

// The holdout caller's run-name (evals/holdout-caller.yml). The runs API doesn't return dispatch inputs, so the relay
// reads each run's request id, mode, trials and tasks from this title. formatTitle renders the same text for the inputs
// the relay sends; test/workflows.test.mjs holds the two together.
export const CALLER_RUN_NAME = "eval|req=${{ inputs.request_id || '-' }}|mode=${{ inputs.mode }}|trials=${{ inputs.trials }}" +
  "|ref=${{ inputs.branch || (inputs.pr && format('pr:{0}', inputs.pr)) || '-' }}|tasks=${{ inputs.tasks }}";

export function formatTitle({ requestId, mode, trials, branch, tasks }) {
  return `eval|req=${requestId}|mode=${mode}|trials=${trials}|ref=${branch}|tasks=${tasks.join(',')}`;
}

const TITLE = /^eval\|req=([^|]*)\|mode=(check|trials)\|trials=([1-5])\|ref=([^|]*)\|tasks=([^|]*)$/;
export function parseTitle(title) {
  const m = typeof title === 'string' ? TITLE.exec(title) : null;
  if (!m || !(m[1] === '-' || PATTERNS.requestId.test(m[1]))) return null;
  const tasks = parseTasks(m[5]);
  return tasks ? { requestId: m[1] === '-' ? null : m[1], mode: m[2], trials: Number(m[3]), ref: m[4], tasks } : null;
}

// The relay's inputs, each validated alone. An invalid value is null and never printed.
export function parseRequest(env) {
  const raw = name => env[`RELAY_${name}`] ?? '';
  const action = ['request', 'status'].includes(raw('ACTION')) ? raw('ACTION') : null;
  const requestId = PATTERNS.requestId.test(raw('REQUEST_ID')) ? raw('REQUEST_ID') : null;
  const branchText = raw('BRANCH').trim();
  const branch = branchText === '' ? 'main' : PATTERNS.branch.test(branchText) ? branchText : null;
  const mode = ['check', 'trials'].includes(raw('MODE')) ? raw('MODE') : null;
  const tasks = parseTasks(raw('TASKS'));
  const trials = /^[1-5]$/.test(raw('TRIALS').trim()) ? Number(raw('TRIALS').trim()) : null;
  const valid = action === 'status' ? requestId !== null : action === 'request' && requestId !== null && branch !== null &&
    mode !== null && tasks !== null && trials !== null;
  return { valid, request: { action, requestId, branch, mode, tasks, trials } };
}

const DAY = 86400000;
export const utcDayStart = ms => Math.floor(ms / DAY) * DAY;
export const historySince = ms => new Date(utcDayStart(ms) - (CAPS.historyDays - 1) * DAY).toISOString();

// Whether the holdout may take this request now. `runs` are the holdout eval runs created since historySince(now);
// `admitted(id)` says whether that run's gate let a run job start. Returns a refusal code, or null.
export function admission({ request, runs, admitted, now }) {
  if (runs.some(r => r.status !== 'completed')) return 'busy';
  const rows = runs.map(run => ({ run, title: parseTitle(run.display_title) }));
  if (rows.some(r => r.title?.requestId === request.requestId)) return 'duplicate_request';
  const today = rows.filter(r => Date.parse(r.run.created_at) >= utcDayStart(now));
  if (today.length + 1 > CAPS.runsPerDay) return 'cap_reached';
  if (request.mode === 'trials') {
    const used = today.reduce((sum, { run, title }) => sum + (title === null ? CAPS.trialsPerDay :
      title.mode === 'trials' && admitted(run.id) ? title.tasks.length * title.trials : 0), 0);
    if (used + request.tasks.length * request.trials > CAPS.trialsPerDay) return 'cap_reached';
  }
  return null;
}

// eval-run's job names, with or without the caller's `eval / ` prefix. Nothing else is ever printed.
const JOB = /^(?:eval \/ )?(gate|report|reject|run(?: \((?:check|[a-z0-9]+(?:-[a-z0-9]+)*_[1-5])\))?)$/;
export function jobLabel(name) {
  const m = typeof name === 'string' ? JOB.exec(name) : null;
  return m ? m[1] : null;
}
export const admittedFromJobs = jobs => jobs.some(job => jobLabel(job.name)?.startsWith('run') && job.conclusion !== 'skipped');

const CONCLUSIONS = ['success', 'failure', 'cancelled', 'skipped', 'timed_out', 'action_required', 'neutral', 'stale'];
const STATES = { queued: 'queued', waiting: 'queued', requested: 'queued', pending: 'queued', in_progress: 'in_progress',
  completed: 'completed' };
export function statusLines(run, jobs) {
  const state = STATES[run.status] ?? 'queued';
  const lines = [`status: ${state}`, `run: ${run.id}`];
  if (state === 'completed') lines.push(`conclusion: ${CONCLUSIONS.includes(run.conclusion) ? run.conclusion : 'unknown'}`);
  for (const job of jobs) {
    const label = jobLabel(job.name);
    if (label) lines.push(`job: ${label} ${CONCLUSIONS.includes(job.conclusion) ? job.conclusion :
      job.status === 'completed' ? 'unknown' : 'pending'}`);
  }
  return lines;
}
```

- [ ] **Step 4: Run the kit's checks**

Run: `cd evals && npm test && node scripts/oracle.mjs fixture`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add evals/lib/relay.mjs evals/test/relay.test.mjs
git commit -m "feat(evals): relay admission rules and run titles"
```

---

### Task 7: Relay client, run logic and entry point

**Files:**
- Modify: `evals/lib/relay.mjs` (add `RelayFailure`, `runRelay`)
- Create: `evals/lib/relay-api.mjs`
- Create: `evals/scripts/relay.mjs`
- Test: `evals/test/relay-run.test.mjs`

**Interfaces:**
- Consumes: everything Task 6 exports; `createGit().headOf(branch)` (existing, anonymous `ls-remote` on `ncksol/wintermute`).
- Produces:
  - `class RelayFailure extends Error { code }` in `lib/relay.mjs`.
  - `runRelay({ env, holdout, headOf, now?, sleep? }): Promise<{ code: string, lines: string[] }>`. `holdout` has `runs(sinceIso)`, `jobs(runId)`, `dispatch(inputs)`; `headOf(branch): string | null`.
  - `createHoldout({ token, fetchImpl?, repo? })` in `lib/relay-api.mjs` returning that `holdout` shape. `runs` and `jobs` throw `RelayFailure('history_unavailable')` on any incomplete read. `dispatch` returns `{ status: 'dispatched', runId }`, `{ status: 'dispatch_failed', http }` or `{ status: 'dispatch_unknown' }`.
  - Codes printed as `relay: <code>`: `dispatched`, `invalid_input`, `branch_not_found`, `busy`, `duplicate_request`, `cap_reached`, `history_unavailable`, `dispatch_failed`, `dispatch_unknown`, `relay_error`, `not_found`, `queued`, `in_progress`, `completed`.

- [ ] **Step 1: Write the failing tests**

Create `evals/test/relay-run.test.mjs`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { RelayFailure, runRelay } from '../lib/relay.mjs';
import { createHoldout } from '../lib/relay-api.mjs';

const script = fileURLToPath(new URL('../scripts/relay.mjs', import.meta.url));
const NOW = Date.parse('2026-12-10T12:00:00Z');
const heads = { main: 'a'.repeat(40), 'feature/x': 'b'.repeat(40) };
const done = (id, title, at = '2026-12-10T09:00:00Z', conclusion = 'success') =>
  ({ id, status: 'completed', conclusion, created_at: at, display_title: title });

// A stand-in holdout. After a dispatch, the new run is listed once `hiddenPolls` listings have missed it.
function holdout({ runs = [], jobs = {}, sent = { status: 'dispatched', runId: 900 }, hiddenPolls = 0, error = null } = {}) {
  const state = { polls: 0, dispatched: [] };
  return { state,
    async runs() {
      if (error) throw error;
      if (!state.dispatched.length) return runs;
      return state.polls++ < hiddenPolls ? runs :
        [{ id: sent.runId, status: 'queued', conclusion: null, created_at: '2026-12-10T12:00:01Z', display_title: 'new' }, ...runs];
    },
    async jobs(id) { return jobs[id] ?? []; },
    async dispatch(inputs) { state.dispatched.push(inputs); return sent; } };
}
const env = (o = {}) => ({ RELAY_ACTION: 'request', RELAY_REQUEST_ID: 'req-0001-abc', RELAY_BRANCH: 'feature/x',
  RELAY_MODE: 'trials', RELAY_TASKS: 'smoke', RELAY_TRIALS: '2', ...o });
const relay = (h, o = {}, sleeps = []) => runRelay({ env: env(o), holdout: h, headOf: b => heads[b] ?? null, now: () => NOW,
  sleep: async ms => { sleeps.push(ms); } });

test('a request dispatches the branch head with canonical inputs and waits until the run is listed', async () => {
  const h = holdout({ hiddenPolls: 2 }), sleeps = [];
  const result = await relay(h, { RELAY_TASKS: ' smoke ' }, sleeps);
  assert.equal(result.code, 'dispatched');
  assert.deepEqual(result.lines, ['relay: dispatched', 'action: request', 'request: req-0001-abc', `sha: ${'b'.repeat(40)}`,
    'branch: feature/x', 'run: 900']);
  assert.deepEqual(h.state.dispatched, [{ sha: 'b'.repeat(40), branch: 'feature/x', pr: '', mode: 'trials', tasks: 'smoke',
    trials: '2', baseline: 'false', request_id: 'req-0001-abc' }]);
  assert.deepEqual(sleeps, [3000, 3000]);
  const main = holdout();
  await relay(main, { RELAY_BRANCH: '' });
  assert.equal(main.state.dispatched[0].branch, 'main');
  assert.equal(main.state.dispatched[0].sha, 'a'.repeat(40));
});

test('refusals never dispatch', async () => {
  const tenTrials = 'eval|req=req-0002-abc|mode=trials|trials=5|ref=main|tasks=smoke,roman-duration';
  const cases = [
    [holdout(), { RELAY_MODE: 'scored' }, 'invalid_input'],
    [holdout(), { RELAY_BRANCH: 'gone' }, 'branch_not_found'],
    [holdout({ runs: [{ ...done(1, 'eval|req=-|mode=check|trials=1|ref=-|tasks=smoke'), status: 'in_progress' }] }), {}, 'busy'],
    [holdout({ runs: [done(1, 'eval|req=req-0001-abc|mode=check|trials=1|ref=main|tasks=smoke', '2026-12-01T09:00:00Z')] }), {},
      'duplicate_request'],
    [holdout({ runs: [done(1, tenTrials)], jobs: { 1: [{ name: 'eval / run (smoke_1)', status: 'completed', conclusion: 'success' }] } }),
      {}, 'cap_reached'],
    [holdout({ error: new RelayFailure('history_unavailable') }), {}, 'history_unavailable'],
  ];
  for (const [h, o, code] of cases) {
    const result = await relay(h, o);
    assert.equal(result.code, code, code);
    assert.equal(result.lines[0], `relay: ${code}`);
    assert.deepEqual(h.state.dispatched, [], code);
  }
  // The same 10-trial run, refused by its gate, leaves room.
  const refused = holdout({ runs: [done(1, tenTrials, undefined, 'failure')],
    jobs: { 1: [{ name: 'eval / gate', status: 'completed', conclusion: 'success' }, { name: 'eval / run', status: 'completed', conclusion: 'skipped' }] } });
  assert.equal((await relay(refused)).code, 'dispatched');
});

test('a failed or unconfirmed dispatch says so, with no response text', async () => {
  const failed = await relay(holdout({ sent: { status: 'dispatch_failed', http: 422 } }));
  assert.deepEqual([failed.lines[0], ...failed.lines.slice(3)], ['relay: dispatch_failed', 'http: 422']);
  const unknown = await relay(holdout({ sent: { status: 'dispatch_unknown' } }));
  assert.equal(unknown.code, 'dispatch_unknown');
  assert.ok(unknown.lines.includes(`sha: ${'b'.repeat(40)}`));
});

test('an unexpected error is relay_error and its text never reaches the output', async () => {
  const result = await relay(holdout({ error: new Error('WM_MARKER_7f3a token=ghp_x') }));
  assert.equal(result.code, 'relay_error');
  assert.ok(!result.lines.join('\n').includes('WM_MARKER'));
  const thrown = await runRelay({ env: env(), holdout: holdout(), headOf: () => { throw new Error('WM_MARKER git'); },
    now: () => NOW, sleep: async () => {} });
  assert.equal(thrown.code, 'relay_error');
  assert.ok(!thrown.lines.join('\n').includes('WM_MARKER'));
});

test('status finds the newest run with the request id and reports its jobs', async () => {
  const runs = [done(77, 'eval|req=req-0001-abc|mode=trials|trials=1|ref=main|tasks=smoke', undefined, 'failure')];
  const h = holdout({ runs, jobs: { 77: [{ name: 'eval / gate', status: 'completed', conclusion: 'failure' }] } });
  const result = await relay(h, { RELAY_ACTION: 'status', RELAY_BRANCH: 'a..b' });
  assert.equal(result.code, 'completed');
  assert.deepEqual(result.lines, ['relay: completed', 'action: status', 'request: req-0001-abc', 'run: 77',
    'conclusion: failure', 'job: gate failure']);
  assert.deepEqual(h.state.dispatched, []);
  assert.equal((await relay(holdout(), { RELAY_ACTION: 'status' })).code, 'not_found');
});

test('the holdout client pages the runs and refuses an incomplete history', async () => {
  const seen = [];
  const page = (n, total) => ({ total_count: total, workflow_runs: Array.from({ length: n }, (_, i) => ({ id: i + 1,
    status: 'completed', conclusion: 'success', created_at: '2026-12-10T01:00:00Z', display_title: 't', extra: 'dropped' })) });
  const responses = [page(100, 150), page(50, 150)];
  const h = createHoldout({ token: 'tok', fetchImpl: async (url, init) => {
    seen.push([url, init.method, init.headers]);
    return new Response(JSON.stringify(responses.shift()), { status: 200 });
  } });
  const runs = await h.runs('2026-11-11T00:00:00.000Z');
  assert.equal(runs.length, 150);
  assert.deepEqual(Object.keys(runs[0]).sort(), ['conclusion', 'created_at', 'display_title', 'id', 'status']);
  assert.equal(seen[0][0], 'https://api.github.com/repos/alan-purring/wintermute-holdout/actions/workflows/eval.yml/runs' +
    '?created=%3E%3D2026-11-11T00%3A00%3A00.000Z&per_page=100&page=1');
  assert.equal(seen[0][1], 'GET');
  assert.equal(seen[0][2].Authorization, 'Bearer tok');
  assert.equal(seen[0][2]['X-GitHub-Api-Version'], '2022-11-28');
  for (const bad of [() => new Response('{}', { status: 401 }), () => new Response('{', { status: 200 }),
    () => new Response(JSON.stringify({ total_count: 1001, workflow_runs: [] }), { status: 200 }),
    () => new Response(JSON.stringify({ total_count: 1, workflow_runs: [{ id: 'x' }] }), { status: 200 }),
    () => { throw new Error('network'); }]) {
    const one = createHoldout({ token: 't', fetchImpl: async () => bad() });
    await assert.rejects(one.runs('2026-11-11T00:00:00.000Z'), e => e instanceof RelayFailure && e.code === 'history_unavailable');
  }
});

test('jobs keeps only name, status and conclusion', async () => {
  const h = createHoldout({ token: 't', fetchImpl: async url => {
    assert.equal(url, 'https://api.github.com/repos/alan-purring/wintermute-holdout/actions/runs/77/jobs?per_page=100&page=1');
    return new Response(JSON.stringify({ total_count: 1, jobs: [{ name: 'eval / gate', status: 'completed', conclusion: 'success',
      steps: [{ name: 'private' }] }] }), { status: 200 });
  } });
  assert.deepEqual(await h.jobs(77), [{ name: 'eval / gate', status: 'completed', conclusion: 'success' }]);
});

test('dispatch uses the 2026-03-10 API and reads only the run id', async () => {
  let call;
  const ok = createHoldout({ token: 't', fetchImpl: async (url, init) => {
    call = [url, init];
    return new Response(JSON.stringify({ workflow_run_id: 4242, run_url: 'x', html_url: 'y' }), { status: 200 });
  } });
  assert.deepEqual(await ok.dispatch({ sha: 'a' }), { status: 'dispatched', runId: 4242 });
  assert.equal(call[0], 'https://api.github.com/repos/alan-purring/wintermute-holdout/actions/workflows/eval.yml/dispatches');
  assert.equal(call[1].method, 'POST');
  assert.equal(call[1].headers['X-GitHub-Api-Version'], '2026-03-10');
  assert.deepEqual(JSON.parse(call[1].body), { ref: 'main', inputs: { sha: 'a' } });
  const answer = async make => createHoldout({ token: 't', fetchImpl: async () => make() }).dispatch({});
  assert.deepEqual(await answer(() => new Response('{"message":"WM_MARKER"}', { status: 422 })), { status: 'dispatch_failed', http: 422 });
  assert.deepEqual(await answer(() => new Response(null, { status: 204 })), { status: 'dispatch_unknown' });
  assert.deepEqual(await answer(() => new Response('{}', { status: 200 })), { status: 'dispatch_unknown' });
  assert.deepEqual(await answer(() => { throw new Error('network'); }), { status: 'dispatch_unknown' });
});

test('scripts/relay.mjs prints only fixed lines and fails on a refusal', () => {
  const r = spawnSync(process.execPath, [script], { encoding: 'utf8',
    env: { PATH: process.env.PATH, RELAY_ACTION: 'request', RELAY_REQUEST_ID: 'bad id WM_MARKER' } });
  assert.equal(r.status, 1);
  assert.equal(r.stdout, 'relay: invalid_input\naction: request\nrequest: n/a\n');
  assert.equal(r.stderr, '');
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `cd evals && node --test test/relay-run.test.mjs`
Expected: FAIL — `RelayFailure` and `runRelay` aren't exported, `../lib/relay-api.mjs` doesn't exist.

- [ ] **Step 3: Append the run logic to `evals/lib/relay.mjs`**

```js
// A refusal code raised from deep inside a read; any other error is relay_error.
export class RelayFailure extends Error {
  constructor(code) { super(code); this.code = code; }
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

// One relay run. Returns the code and the only lines the script prints: the code, the action, the request id, and the
// fields named here. Error text never reaches them.
export async function runRelay({ env, holdout, headOf, now = () => Date.now(), sleep = pause }) {
  const { valid, request } = parseRequest(env);
  const out = (code, ...fields) => ({ code, lines: [`relay: ${code}`, `action: ${request.action ?? 'n/a'}`,
    `request: ${request.requestId ?? 'n/a'}`, ...fields] });
  if (!valid) return out('invalid_input');
  try {
    const runs = await holdout.runs(historySince(now()));
    if (request.action === 'status') {
      const found = runs.find(r => parseTitle(r.display_title)?.requestId === request.requestId);
      if (!found) return out('not_found');
      const [state, ...rest] = statusLines(found, await holdout.jobs(found.id));
      return out(state.slice('status: '.length), ...rest);
    }
    const sha = headOf(request.branch);
    if (sha === null) return out('branch_not_found');
    const today = utcDayStart(now()), admittedIds = new Set();
    for (const run of runs) {
      const title = parseTitle(run.display_title);
      if (title?.mode === 'trials' && Date.parse(run.created_at) >= today && admittedFromJobs(await holdout.jobs(run.id)))
        admittedIds.add(run.id);
    }
    const refused = admission({ request, runs, admitted: id => admittedIds.has(id), now: now() });
    if (refused) return out(refused);
    const sent = await holdout.dispatch({ sha, branch: request.branch, pr: '', mode: request.mode,
      tasks: request.tasks.join(','), trials: String(request.trials), baseline: 'false', request_id: request.requestId });
    if (sent.status === 'dispatch_failed') return out('dispatch_failed', `http: ${sent.http}`);
    if (sent.status !== 'dispatched') return out('dispatch_unknown', `sha: ${sha}`);
    // Wait (about 30 seconds at most) until the new run is listed, so the next queued request sees it as busy.
    const since = new Date(today).toISOString();
    for (let i = 0; i < 10 && !(await holdout.runs(since)).some(r => r.id === sent.runId); i++) await sleep(3000);
    return out('dispatched', `sha: ${sha}`, `branch: ${request.branch}`, `run: ${sent.runId}`);
  } catch (error) {
    return out(error instanceof RelayFailure ? error.code : 'relay_error');
  }
}
```

- [ ] **Step 4: Write `evals/lib/relay-api.mjs`**

```js
import { EVAL_WORKFLOW, HOLDOUT, RelayFailure } from './relay.mjs';

// The relay's REST client for the holdout, with HOLDOUT_DISPATCH_PAT (Actions: read and write on the holdout only).
// It returns only the fields the relay uses; response bodies and error text go nowhere else.
const API = 'https://api.github.com', MAX_PAGES = 10;
const pickRun = r => ({ id: r?.id, status: r?.status, conclusion: r?.conclusion ?? null, created_at: r?.created_at,
  display_title: r?.display_title });
const validRun = r => Number.isSafeInteger(r.id) && r.id > 0 && typeof r.status === 'string' &&
  typeof r.created_at === 'string' && !Number.isNaN(Date.parse(r.created_at));

export function createHoldout({ token, fetchImpl = fetch, repo = HOLDOUT }) {
  const call = (method, route, { body, version = '2022-11-28' } = {}) => fetchImpl(`${API}/repos/${repo}${route}`, {
    method, headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': version, Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });

  // Every page of a list, or history_unavailable: an incomplete history must refuse, never under-count.
  async function list(route, key) {
    const items = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      let body;
      try {
        const response = await call('GET', `${route}${route.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
        if (response.status !== 200) throw new RelayFailure('history_unavailable');
        body = await response.json();
      } catch (error) { throw error instanceof RelayFailure ? error : new RelayFailure('history_unavailable'); }
      if (!Number.isSafeInteger(body?.total_count) || body.total_count > MAX_PAGES * 100 || !Array.isArray(body[key]))
        throw new RelayFailure('history_unavailable');
      items.push(...body[key]);
      if (items.length >= body.total_count || body[key].length < 100) return items;
    }
    throw new RelayFailure('history_unavailable');
  }

  return {
    async runs(since) {
      const runs = (await list(`/actions/workflows/${EVAL_WORKFLOW}/runs?created=${encodeURIComponent(`>=${since}`)}`,
        'workflow_runs')).map(pickRun);
      if (!runs.every(validRun)) throw new RelayFailure('history_unavailable');
      return runs;
    },
    async jobs(runId) {
      return (await list(`/actions/runs/${runId}/jobs`, 'jobs'))
        .map(j => ({ name: j?.name, status: j?.status, conclusion: j?.conclusion ?? null }));
    },
    // API version 2026-03-10 answers a dispatch with the new run's id; only that id is read.
    async dispatch(inputs) {
      let response;
      try {
        response = await call('POST', `/actions/workflows/${EVAL_WORKFLOW}/dispatches`,
          { body: { ref: 'main', inputs }, version: '2026-03-10' });
      } catch { return { status: 'dispatch_unknown' }; }
      if (response.status === 204) return { status: 'dispatch_unknown' };
      if (response.status !== 200) return { status: 'dispatch_failed', http: response.status };
      try {
        const id = (await response.json())?.workflow_run_id;
        if (Number.isSafeInteger(id) && id > 0) return { status: 'dispatched', runId: id };
      } catch { /* an unreadable answer is treated as unknown */ }
      return { status: 'dispatch_unknown' };
    },
  };
}
```

- [ ] **Step 5: Write `evals/scripts/relay.mjs`**

```js
import fs from 'node:fs';
import { createGit } from '../lib/gate.mjs';
import { createHoldout } from '../lib/relay-api.mjs';
import { runRelay } from '../lib/relay.mjs';

// The relay workflow's step (evals/relay.yml): inputs in RELAY_*, the holdout credential in HOLDOUT_DISPATCH_PAT. Prints
// only lib/relay.mjs's fixed lines, and exits 0 for a dispatch or a status found, 1 otherwise.
const env = process.env;
const git = createGit();
let result;
try {
  result = await runRelay({ env, holdout: createHoldout({ token: env.HOLDOUT_DISPATCH_PAT ?? '' }),
    headOf: branch => git.headOf(branch) });
} catch {
  result = { code: 'relay_error', lines: ['relay: relay_error'] };
} finally { git.cleanup(); }
const text = `${result.lines.join('\n')}\n`;
process.stdout.write(text);
if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `\`\`\`\n${text}\`\`\`\n`);
if (!['dispatched', 'queued', 'in_progress', 'completed'].includes(result.code)) process.exitCode = 1;
```

- [ ] **Step 6: Run the kit's checks**

Run: `cd evals && npm test && node scripts/oracle.mjs fixture`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add evals/lib/relay.mjs evals/lib/relay-api.mjs evals/scripts/relay.mjs evals/test/relay-run.test.mjs
git commit -m "feat(evals): relay script that admits and dispatches eval requests"
```

---

### Task 8: Relay workflow template and the caller's run-name

**Files:**
- Create: `evals/relay.yml`
- Modify: `evals/holdout-caller.yml` (add `run-name`)
- Modify: `evals/test/workflows.test.mjs`

**Interfaces:**
- Consumes: `CALLER_RUN_NAME`, `formatTitle`, `parseTitle` (Task 6); `scripts/relay.mjs` and its `RELAY_*`/`HOLDOUT_DISPATCH_PAT` env (Task 7).
- Produces: the template the user copies to `alan-purring/wintermute-eval-relay/.github/workflows/relay.yml`, with inputs `action`, `request_id`, `branch`, `mode`, `tasks`, `trials`, the repository variable `RELAY_PIN` and the secret `HOLDOUT_DISPATCH_PAT`.

- [ ] **Step 1: Write the failing tests**

In `evals/test/workflows.test.mjs`, add to the imports:

```js
import { CALLER_RUN_NAME, formatTitle, parseTitle } from '../lib/relay.mjs';
```

add `const RELAY = read('../relay.yml');` after `CALLER`, and append:

```js
// Every line of every `run:` value, inline or block.
function runLines(text) {
  const lines = text.split('\n'), out = [];
  lines.forEach((line, i) => {
    const m = /^(\s*)(?:- )?run: ?(.*)$/.exec(line);
    if (!m) return;
    out.push(m[2]);
    if (!/^[|>][-+]?$/.test(m[2])) return;
    for (let j = i + 1; j < lines.length && (!lines[j].trim() || lines[j].search(/\S/) > m[1].length); j++) out.push(lines[j]);
  });
  return out;
}

test('the caller\'s run-name is the title the relay parses', () => {
  assert.ok(CALLER.includes(`\nrun-name: "${CALLER_RUN_NAME}"\n`), 'holdout-caller.yml sets run-name to CALLER_RUN_NAME');
  const rendered = CALLER_RUN_NAME
    .replace("${{ inputs.request_id || '-' }}", 'req-0001-abc')
    .replace('${{ inputs.mode }}', 'trials')
    .replace('${{ inputs.trials }}', '2')
    .replace("${{ inputs.branch || (inputs.pr && format('pr:{0}', inputs.pr)) || '-' }}", 'feature/x')
    .replace('${{ inputs.tasks }}', 'smoke,roman-duration');
  assert.equal(rendered, formatTitle({ requestId: 'req-0001-abc', mode: 'trials', trials: 2, branch: 'feature/x',
    tasks: ['smoke', 'roman-duration'] }));
  assert.equal(parseTitle(rendered).requestId, 'req-0001-abc');
});

test('the relay template passes inputs through env only, holds one secret and checks RELAY_PIN first', () => {
  const runs = runLines(RELAY);
  assert.ok(runs.length >= 3);
  for (const line of runs) assert.doesNotMatch(line, /\$\{\{/, line);
  assert.equal(RELAY.match(/secrets\./g).length, 1);
  const relayStep = step(RELAY, 'Relay');
  assert.match(relayStep, /HOLDOUT_DISPATCH_PAT: \$\{\{ secrets\.HOLDOUT_DISPATCH_PAT \}\}/);
  for (const name of ['ACTION', 'REQUEST_ID', 'BRANCH', 'MODE', 'TASKS', 'TRIALS'])
    assert.match(relayStep, new RegExp(`RELAY_${name}: \\$\\{\\{ inputs\\.${name.toLowerCase()} \\}\\}`), name);
  assert.match(relayStep, /run: node kit\/evals\/scripts\/relay\.mjs$/m);
  assert.match(RELAY, /\npermissions: \{\}\n/);
  assert.match(RELAY, /\n    permissions: \{\}\n/);
  assert.match(RELAY, /\n  cancel-in-progress: false\n  queue: max\n/);
  assert.match(RELAY, /\n      RELAY_PIN_SHA: PIN_SHA\n/);
  assert.equal(RELAY.indexOf('      - name: '), RELAY.indexOf('      - name: Check the pin is the current one'));
  assert.match(step(RELAY, 'Check the pin is the current one'), /CURRENT: \$\{\{ vars\.RELAY_PIN \}\}/);
  const setupNode = text => text.match(/uses: actions\/setup-node@([0-9a-f]{40})/)?.[1];
  assert.ok(setupNode(RELAY));
  assert.equal(setupNode(RELAY), setupNode(EVAL_RUN), 'the same pinned setup-node as eval-run');
  assert.doesNotMatch(RELAY, /uses: (?!actions\/)/, 'GitHub-authored actions only');
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `cd evals && node --test test/workflows.test.mjs`
Expected: FAIL — `../relay.yml` doesn't exist and the caller has no `run-name`.

- [ ] **Step 3: Add the run-name to `evals/holdout-caller.yml`**

After `name: eval`, add (one line, exactly this text):

```yaml
run-name: "eval|req=${{ inputs.request_id || '-' }}|mode=${{ inputs.mode }}|trials=${{ inputs.trials }}|ref=${{ inputs.branch || (inputs.pr && format('pr:{0}', inputs.pr)) || '-' }}|tasks=${{ inputs.tasks }}"
```

Add to the template's header comment: "Keep `run-name` as it is: the relay reads each run's request id, mode, trials and tasks from it (`CALLER_RUN_NAME` in lib/relay.mjs)."

- [ ] **Step 4: Create `evals/relay.yml`**

```yaml
# Template of the relay workflow. Copy it to .github/workflows/relay.yml in the private relay repository
# alan-purring/wintermute-eval-relay, replace PIN_SHA with the full ncksol/wintermute commit you have reviewed, and set
# the repository variable RELAY_PIN to the same SHA (evals/README.md, "Requesting a run").
#
# It only wires inputs to evals/scripts/relay.mjs at the pin. Inputs reach the script through env, never through an
# expression in a run block. The secret HOLDOUT_DISPATCH_PAT may dispatch the holdout's eval workflow; requesters hold a
# PAT that can only start this workflow and read its runs.

name: relay
run-name: relay ${{ inputs.action }} ${{ inputs.request_id }}

on:
  workflow_dispatch:
    inputs:
      action:
        description: request starts an eval on the holdout; status reports on one
        type: choice
        options: [request, status]
        default: request
      request_id:
        description: Your id for this request, 8-40 characters of a-z, 0-9 and hyphens, unique for 30 days
        type: string
        required: true
      branch:
        description: ncksol/wintermute branch to evaluate at its current head (empty for main)
        type: string
        required: false
        default: ''
      mode:
        description: check runs the infrastructure tests without the model; trials runs scored trials
        type: choice
        options: [check, trials]
        default: check
      tasks:
        description: Comma-separated task ids
        type: string
        required: false
        default: smoke
      trials:
        description: Trials per task
        type: choice
        options: ['1', '2', '3', '4', '5']
        default: '1'

# Requests run one at a time and queue; a status run has its own group, so it never waits for or displaces a request.
concurrency:
  group: ${{ inputs.action == 'request' && 'wintermute-eval-relay' || format('wintermute-eval-relay-status-{0}', github.run_id) }}
  cancel-in-progress: false
  queue: max

permissions: {}

jobs:
  relay:
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    permissions: {}
    env:
      RELAY_PIN_SHA: PIN_SHA
    steps:
      # A rerun keeps its old workflow file but reads vars now: an old pin fails here.
      - name: Check the pin is the current one
        env:
          CURRENT: ${{ vars.RELAY_PIN }}
        run: |
          [[ "$RELAY_PIN_SHA" =~ ^[0-9a-f]{40}$ && "$RELAY_PIN_SHA" == "$CURRENT" ]] || { echo '::error::This run is not at RELAY_PIN'; exit 1; }
      - name: Fetch the pinned kit without a token
        run: |
          git init -q kit
          git -C kit fetch -q --depth 1 --no-tags https://github.com/ncksol/wintermute.git "$RELAY_PIN_SHA"
          git -C kit checkout -q --detach FETCH_HEAD
          [[ "$(git -C kit rev-parse HEAD)" == "$RELAY_PIN_SHA" ]]
      - uses: actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38 # v6.5.0
        with:
          node-version: 22.23.5
          token: ''
      - name: Relay
        env:
          RELAY_ACTION: ${{ inputs.action }}
          RELAY_REQUEST_ID: ${{ inputs.request_id }}
          RELAY_BRANCH: ${{ inputs.branch }}
          RELAY_MODE: ${{ inputs.mode }}
          RELAY_TASKS: ${{ inputs.tasks }}
          RELAY_TRIALS: ${{ inputs.trials }}
          HOLDOUT_DISPATCH_PAT: ${{ secrets.HOLDOUT_DISPATCH_PAT }}
        run: node kit/evals/scripts/relay.mjs
```

Check the `setup-node` SHA against `.github/workflows/eval-run.yml` and use exactly the one there; the test enforces it.

- [ ] **Step 5: Run the kit's checks**

Run: `cd evals && npm test && node scripts/oracle.mjs fixture`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add evals/relay.yml evals/holdout-caller.yml evals/test/workflows.test.mjs
git commit -m "feat(evals): relay workflow template and parseable holdout run titles"
```

---

### Task 9: Documentation

**Files:**
- Modify: `evals/README.md`
- Modify: `.github/copilot-instructions.md`

**Interfaces:**
- Consumes: the behaviour built in Tasks 1–8. Every command, code and file name below must match the code; check each against it.

- [ ] **Step 1: Update `evals/README.md` — layout and eval-run**

Make these edits, keeping the README's plain style (short sentences, no marketing words):

1. "Layout": add `relay.yml` (the relay workflow template; see "Requesting a run") next to `holdout-caller.yml`, and name `lib/relay.mjs`, `lib/relay-api.mjs`, `scripts/relay.mjs` and `lib/kit-compare.mjs` in the scripts bullet.
2. "eval-run", first paragraph: replace "The plugin and the task inputs come from the input `sha`." with "The plugin comes from the input `sha`. The task inputs, like the workflow and the kit, come from the pin, so a task changed on a branch is used only once the user pins it."
3. "Caller setup": add `branch` (a branch of `ncksol/wintermute` whose current head is `sha`; empty for a commit on `main`; not with `pr`) and `request_id` (set by the relay; empty by hand) to the input list. Add: "Keep the template's `run-name`: the relay reads each run's request id, mode, trials and tasks from it." Add: "Keep the holdout's Actions run retention at 30 days or more: the relay reads 30 days of runs."
4. "Jobs and endings", gate bullet: replace the rule "Each commit must be on `main` or be the current head of an open PR whose head repository is `ncksol/wintermute`. For `sha`, that PR is the one in `pr`; with `pr` set, the PR rules apply even to a commit on `main`." with: "The pin must be on `main`, the current head of an open PR whose head repository is `ncksol/wintermute`, or the current head of a branch of `ncksol/wintermute`. `sha` must be the head of the PR in `pr` when `pr` is set (even for a commit on `main`); otherwise the current head of `branch` when `branch` names a branch other than `main`; otherwise on `main`. `pr` and `branch` together are `invalid_input`." Add that `baseline` also needs `branch` empty or `main`, and that a branch-head pin lets the user test eval-kit changes before they merge.
5. "Jobs and endings", after the recheck paragraph: "With `branch`, each run job's recheck repeats the branch-head check, so a push to the branch before a trial job starts fails that job (`host_error`). A push during the last job isn't caught; the report still names the SHA it measured."
6. "The run job": replace "check out the input `sha` (only `plugin/` and `evals/tasks/`)" with "check out the input `sha` (only `plugin/`)", and in step 1 replace "The task inputs come from `sha`, the hidden tests and solution from the holdout." with "The task inputs are the pinned kit's own; the hidden tests and solution come from the holdout."
7. "Reports and baseline promotion": add that the comment starts with `<!-- wintermute-eval run=<id> attempt=<n> request=<request_id or -> -->`, has `Branch`, `Request` and `Kit` rows, and that `Kit` is `differs` when the tested commit changes `evals/` (except `evals/test/` and Markdown outside `evals/tasks/`) or `eval-run.yml`: the run used the pin's kit and tasks, not the commit's. `unknown` means the comparison couldn't fetch the commit; it never stops the report.

- [ ] **Step 2: Add the "Requesting a run" section to `evals/README.md`**

Insert before "## Result storage and retention":

````markdown
## Requesting a run

The user, and agents working for the user, start scored runs through a relay,
never through the holdout. The private repository
`alan-purring/wintermute-eval-relay` holds the only credential that can
dispatch the holdout's `eval` workflow (`HOLDOUT_DISPATCH_PAT`). A requester
holds a PAT that can only start the relay's workflow and read its runs. Design:
`docs/specs/2026-12-10-eval-relay-design.md`.

### Request

```bash
GH_TOKEN=$(security find-generic-password -s wintermute-eval-relay -w) \
  gh workflow run relay.yml -R alan-purring/wintermute-eval-relay \
  -f action=request -f request_id=<id> -f branch=<branch, or empty for main> \
  -f mode=trials -f tasks=smoke -f trials=1
```

- `request_id`: 8 to 40 characters of `a-z`, `0-9` and `-`, starting with a
  letter or digit, unique for 30 days. Choose it yourself.
- `branch`: a branch of `ncksol/wintermute`. The relay evaluates its head at
  the moment of the request. Don't push to, rebase or delete the branch until
  the report appears: each trial job checks the head again.
- `gh workflow run` prints the relay run's URL. Read its log with
  `gh run view <run id> --log -R alan-purring/wintermute-eval-relay` (same
  `GH_TOKEN`).

The log holds fixed lines only: `relay: <code>`, `action`, `request`, and
for a dispatch `sha`, `branch` and `run`, the holdout run id. Only the user
can open that run.

| Code | Meaning |
| --- | --- |
| `dispatched` | The holdout run started. |
| `invalid_input` | An input broke the rules above. |
| `branch_not_found` | No such branch in `ncksol/wintermute`. |
| `busy` | A holdout eval is queued or running. Try later. |
| `duplicate_request` | The `request_id` was used in the last 30 days. |
| `cap_reached` | Today's UTC caps: 20 runs, or 10 admitted scored trials. |
| `history_unavailable` | The holdout's run history couldn't be read in full, often because `HOLDOUT_DISPATCH_PAT` expired. Tell the user. |
| `dispatch_failed` | GitHub refused the dispatch; `http` gives the status. Tell the user. |
| `dispatch_unknown` | The dispatch's answer was lost. Use `status`; don't retry with a new id. |
| `relay_error` | Anything else. Tell the user. |

A `gh` 401 means the requester's relay PAT expired. Tell the user.

### Result

The report lands on the locked tracking issue (`trackingIssue` in
`eval-run.json`):

```bash
gh api "repos/ncksol/wintermute/issues/<N>/comments?since=<request time, ISO 8601>&per_page=100" --paginate \
  --jq '.[] | select(.body | contains("request=<id> -->")) | .body'
```

Check that the comment's `Run` link ends in the run id the relay printed. A
trial can take 45 minutes. The comment is a convenience: anything that can
post as `ncksol` can post a look-alike. The holdout's `results` branch, which
only the user can read, is the record.

### Status

If no comment appears in reasonable time:

```bash
GH_TOKEN=$(security find-generic-password -s wintermute-eval-relay -w) \
  gh workflow run relay.yml -R alan-purring/wintermute-eval-relay -f action=status -f request_id=<id>
```

Its log says `relay: not_found`, `queued`, `in_progress` or `completed`,
then `run`, the run's `conclusion`, and a `job: <name> <conclusion>` line per
holdout job. A run's Actions conclusion is not the eval's result. Ask at most
every 5 minutes: each status run is a billed job.

| Jobs | No comment because |
| --- | --- |
| `gate` failed, nothing else ran | the pin wasn't proven or the gate errored; only the user can look |
| `reject` failed | its pin recheck failed, or the comment PAT failed |
| `report` failed | its pin recheck failed (a pinned branch moved), the report build failed, or the comment PAT failed |
| `report` succeeded | `trackingIssue` is `null` at the pin |

### Relay setup

The user does this as `alan-purring`. Order matters: the gate reads
`trackingIssue` from the pinned kit.

1. Create an issue in `ncksol/wintermute` for eval reports and lock it. Merge
   its number into `eval-run.json` (`trackingIssue`) with, or before, the
   commit you are about to pin.
2. Review that commit. Update the holdout's `.github/workflows/eval.yml` from
   `holdout-caller.yml` with `PIN_SHA` at it. Set the holdout's Actions
   retention to 30 days or more.
3. Create the private repository `alan-purring/wintermute-eval-relay`. Add
   `.github/workflows/relay.yml` from `relay.yml` with the same `PIN_SHA`, set
   the repository variable `RELAY_PIN` to that SHA, and allow only
   GitHub-authored actions.
4. Create `HOLDOUT_DISPATCH_PAT`: fine-grained, owner `alan-purring`,
   repository `wintermute-holdout` only, Actions: read and write, nothing
   else. Store it as a relay repository secret.
5. Create the requesters' PAT: fine-grained, owner `alan-purring`, repository
   `wintermute-eval-relay` only, Actions: read and write, nothing else. On the
   user's machine, store it where `/usr/bin/security` reads it without a
   prompt:
   `security add-generic-password -s wintermute-eval-relay -a relay -T /usr/bin/security -w`.
   Never sign in to `gh` as `alan-purring` on that machine.
6. Give both PATs an expiry and a rotation reminder.
7. Request one `check` run and confirm that its comment lands on the tracking
   issue before agents use the relay.

To move the relay's pin, review the diff, then change `PIN_SHA` in `relay.yml`
and `RELAY_PIN` together. A rerun of a relay run made at an older pin fails its
first step.
````

- [ ] **Step 2b: Check the README against the code**

Run: `cd evals && grep -n "request=\|relay_error\|history_unavailable\|RELAY_PIN\|queue: max" README.md lib/relay.mjs lib/report-comment.mjs relay.yml`
Expected: every code and name in the README appears in the code with the same spelling.

- [ ] **Step 3: Update `.github/copilot-instructions.md`**

In "The eval kit", after the paragraph that ends "only the fixture task has its own `tests/` and `solution/`.", add:

```markdown
Scored runs are requested through a private relay repository (`evals/relay.yml`, `scripts/relay.mjs`), never through the holdout: agents hold a PAT that can only start the relay. Commands, codes and setup: `evals/README.md`, "Requesting a run". A run takes only `plugin/` from the tested commit; the eval kit, `eval-run.yml` and the task inputs come from the pin the user reviewed.
```

- [ ] **Step 4: Run the kit's checks**

Run: `cd evals && npm test && node scripts/oracle.mjs fixture`
Expected: PASS (the README isn't tested, but nothing else should have moved).

- [ ] **Step 5: Commit**

```bash
git add evals/README.md .github/copilot-instructions.md
git commit -m "docs(evals): document requesting scored runs through the relay"
```

---

## Done when

- `cd evals && npm test && node scripts/oracle.mjs fixture` passes on the branch.
- `git diff --stat main -- plugin` is empty.
- No file under `evals/tasks/*/tests/` or `evals/tasks/*/solution/` (other than `fixture`) is tracked.

## After the build: the user's one-off setup

Not part of this plan's tasks; only the user can do it, as `alan-purring`, after the work merges to `main`. Follow `evals/README.md`, "Relay setup", steps 1–7. Until then the holdout keeps running the old pin, and manual dispatches keep working with today's inputs.
