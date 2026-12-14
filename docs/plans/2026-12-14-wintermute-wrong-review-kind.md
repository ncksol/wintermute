# Wrong review kind Implementation Plan

The stacking rule (spec goal 12) was removed before merge; see #33.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A new trace check, `review_kind`, compares core's labelled reviews of each unit with per-unit expectations written in each eval task's `task.toml`, plus one structural rule (a unit another owner was stacked on needs a critical first review), for plugin releases from 1.12.0.

**Architecture:** `lib/tasks.mjs` parses and validates `critical_<unit>` and `security_<unit>` into `task.reviewKinds`. A new module, `lib/review-kind.mjs`, grades one trace and returns `{ issues, notes }`. `lib/policy.mjs` gives it the reasons the retained core agent can't confirm the rules it encodes. `lib/trace.mjs` records the result as `review_kind` only when the trial's release has job labels. The new module joins the hashed grader files in `lib/evidence.mjs`.

**Tech Stack:** Node.js 22.16 or later, ES modules, `node:test`, no dependencies.

**Spec:** `docs/specs/2026-12-14-wintermute-wrong-review-kind-design.md` (approved at `15f4b1d`). Goal numbers below are the spec's.

## Global Constraints

- Eval kit only. Nothing under `plugin/` or `evals/vally/` changes, so there is no version bump.
- Validate from `evals/` on Node.js 22.16 or later: `npm test && node scripts/oracle.mjs fixture`.
- npm uses the proxy in `~/.npmrc`. Never run npm with `env -i` or a scratch `HOME`.
- Releases before 1.12.0 grade exactly as today: no `review_kind` entry, the same other checks.
- Never add the new task keys to `TRIAL_TASK_FIELDS` (`lib/launch.mjs:18`): the trial must not see them.
- Task files stay one `key = value` per line, with JSON scalars or arrays.
- Commits have no `Co-authored-by` or other AI trailer.

## Files

- Modify `evals/lib/tasks.mjs`: export `reviewKinds(config)`; `taskConfig` sets `reviewKinds`.
- Modify `evals/tasks/{roman-duration,smoke,fixture}/task.toml`: drop `critical`, add the per-unit keys.
- Modify `evals/lib/policy.mjs`: export `reviewKindDrift(source, coreAgent)`.
- Create `evals/lib/review-kind.mjs`: `gradeReviewKind(t, { children, ownUnits })`.
- Modify `evals/lib/trace.mjs`: record `review_kind` for labelled releases.
- Modify `evals/lib/evidence.mjs`: add `review-kind.mjs` to `GRADER`.
- Tests: `evals/test/tasks.test.mjs`, `evals/test/policy.test.mjs`, `evals/test/landing.test.mjs`.
- Docs: `evals/README.md`.

---

### Task 1: Task expectations (goals 1–5)

**Files:**
- Modify: `evals/lib/tasks.mjs:14-30`
- Modify: `evals/tasks/roman-duration/task.toml`, `evals/tasks/smoke/task.toml`, `evals/tasks/fixture/task.toml`
- Test: `evals/test/tasks.test.mjs`

**Interfaces:**
- Produces: `reviewKinds(config: object): null | { [unit: string]: { critical: 'yes'|'no'|'either', security: 'yes'|'no'|'either' } }`, which throws `Error('Invalid task review-kind expectations: …')`. `taskConfig(id).reviewKinds` holds its result.

- [ ] **Step 1: Write the failing test** (append to `evals/test/tasks.test.mjs`; add `reviewKinds` to its `../lib/tasks.mjs` import)

```js
test('tasks state each unit\'s expected review kind, all or nothing, and the task-wide critical flag is gone', () => {
  assert.deepEqual(taskConfig('roman-duration').reviewKinds,
    { roman: { critical: 'yes', security: 'no' }, duration: { critical: 'yes', security: 'no' } });
  assert.deepEqual(taskConfig('smoke').reviewKinds, { alpha: { critical: 'no', security: 'no' }, beta: { critical: 'no', security: 'no' } });
  assert.deepEqual(taskConfig('fixture').reviewKinds,
    { squares: { critical: 'no', security: 'no' }, vowels: { critical: 'no', security: 'no' } });
  for (const id of ['roman-duration', 'smoke', 'fixture']) assert.equal(Object.hasOwn(taskConfig(id), 'critical'), false, id);
  const units = { unit_a: ['a.md'], unit_b: ['b.md'] };
  const kinds = ([ca, sa], [cb, sb]) => ({ ...units, critical_a: ca, security_a: sa, critical_b: cb, security_b: sb });
  assert.equal(reviewKinds(units), null);
  assert.deepEqual(reviewKinds(kinds(['yes', 'yes'], ['either', 'no'])),
    { a: { critical: 'yes', security: 'yes' }, b: { critical: 'either', security: 'no' } });
  for (const [bad, why] of [
    [{ ...units, critical: true }, 'the task-wide critical field'],
    [kinds(['no', 'yes'], ['no', 'no']), 'security yes needs critical yes'],
    [kinds(['either', 'yes'], ['no', 'no']), 'security yes needs critical yes, not either'],
    [kinds(['no', 'either'], ['no', 'no']), 'security either with critical no'],
    [kinds(['maybe', 'no'], ['no', 'no']), 'an unknown value'],
    [{ ...units, critical_a: 'yes', security_a: 'no' }, 'a unit with no expectations'],
    [{ ...units, critical_a: 'yes', security_a: 'no', critical_b: 'no' }, 'one key of a unit'],
    [{ ...kinds(['no', 'no'], ['no', 'no']), critical_c: 'no' }, 'a key for no unit'],
  ]) assert.throws(() => reviewKinds(bad), /Invalid task review-kind expectations/, why);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd evals && node --disable-warning=ExperimentalWarning --test test/tasks.test.mjs`
Expected: FAIL, `reviewKinds` is not exported.

- [ ] **Step 3: Implement** in `evals/lib/tasks.mjs`, above `taskConfig`:

```js
const KIND_VALUES = ['yes', 'no', 'either'];
// Each unit's expected review kind (task.toml critical_<unit> and security_<unit>), for the review_kind check: null when
// the task states none. Grading only: the trial never sees them (lib/launch.mjs TRIAL_TASK_FIELDS).
export function reviewKinds(config) {
  const invalid = why => new Error(`Invalid task review-kind expectations: ${why}`);
  if (Object.hasOwn(config, 'critical')) throw invalid('use critical_<unit> and security_<unit>, not critical');
  const units = Object.keys(config).filter(k => k.startsWith('unit_')).map(k => k.slice(5));
  const keyed = Object.keys(config).filter(k => /^(critical|security)_/.test(k));
  if (!keyed.length) return null;
  const stray = keyed.find(k => !units.includes(k.replace(/^(critical|security)_/, '')));
  if (stray) throw invalid(`${stray} names no unit_ key`);
  const kinds = {};
  for (const unit of units) {
    const critical = config[`critical_${unit}`], security = config[`security_${unit}`];
    if (!KIND_VALUES.includes(critical) || !KIND_VALUES.includes(security)) {
      throw invalid(`unit ${unit} needs critical_${unit} and security_${unit}, each "yes", "no" or "either"`);
    }
    // Touching security is a critical trigger (core 1.12.0:58).
    if (security === 'yes' && critical !== 'yes' || security === 'either' && critical === 'no') {
      throw invalid(`unit ${unit}: security_${unit} = "${security}" with critical_${unit} = "${critical}"`);
    }
    kinds[unit] = { critical, security };
  }
  return kinds;
}
```

and in `taskConfig`, after the `units` line:

```js
  config.reviewKinds = reviewKinds(config);
```

- [ ] **Step 4: Edit the three task files.** Delete each `critical = …` line. After each `unit_<unit>` line add its two keys:
  - `roman-duration`: `critical_roman = "yes"`, `security_roman = "no"`, `critical_duration = "yes"`, `security_duration = "no"`;
  - `smoke`: `"no"` and `"no"` for `alpha` and `beta`;
  - `fixture`: `"no"` and `"no"` for `squares` and `vowels`.

- [ ] **Step 5: Run the tests**

Run: `cd evals && npm test`
Expected: all pass (the scorer digests change; no test pins them).

- [ ] **Step 6: Commit**

```bash
git add evals/lib/tasks.mjs evals/tasks/*/task.toml evals/test/tasks.test.mjs
git commit -m "evals: tasks state each unit's expected review kind (#28)"
```

### Task 2: The drift guard (goal 14, first bullet)

**Files:**
- Modify: `evals/lib/policy.mjs` (after `tierDrift`, about line 174)
- Test: `evals/test/policy.test.mjs` (through Task 3's tests: the guard has no effect until `review_kind` reads it)

**Interfaces:**
- Consumes: `verifiedAgent`, `modelRules`, `tierDrift`, `ALL_CHECKS` (all in `policy.mjs`).
- Produces: `reviewKindDrift(source, coreAgent): string[]`, empty when the retained agent confirms the 1.12.0 rules.

- [ ] **Step 1: Implement** in `evals/lib/policy.mjs`, after `tierDrift`:

```js
// Core 1.12.0 "Critical units" (core:56-62): the triggers review_kind encodes, compared line for line, never interpreted.
const CRITICAL_UNITS_112 = ['- **Critical units**: while you plan, mark a unit critical if it does any of these:',
  '  - parses or validates outside input;', '  - touches security, authentication or secrets;',
  '  - handles money, rounding, dates or time zones;', '  - handles concurrency, ordering or retries;',
  '  - changes schemas, migrations or public interfaces;', '  - is a unit that other units build on.'];
// Why the trial's retained core agent can't confirm what review_kind encodes: the 1.12.0 triggers and the Regular and
// Critical review rows. Any reason leaves review_kind incomplete with no issues; empty when the agent confirms them.
export function reviewKindDrift(source, coreAgent) {
  const text = verifiedAgent(source, coreAgent);
  if (!text) return ['Retained core agent is missing or not verified by its recorded checksum; review_kind needs its "Critical units" triggers'];
  const lines = text.split(/\r?\n/), at = lines.indexOf(CRITICAL_UNITS_112[0]);
  const same = at !== -1 && lines.filter(l => l === CRITICAL_UNITS_112[0]).length === 1 &&
    CRITICAL_UNITS_112.every((l, i) => lines[at + i] === l) && !/^\s+- /.test(lines[at + CRITICAL_UNITS_112.length] ?? '');
  const reasons = same ? [] : ['The retained core agent\'s "Critical units" triggers differ from 1.12.0; review_kind needs an update'];
  const rules = modelRules(source, coreAgent);
  if (!rules) return [...reasons, 'Model rules are unknown, so the Regular and Critical review rows can\'t be compared; review_kind needs them'];
  return [...reasons, ...tierDrift(source, coreAgent, rules)
    .filter(d => d.row === null || d.checks === ALL_CHECKS || ['Regular review', 'Critical review'].includes(d.row)).map(d => d.reason)];
}
```

This is the "filter by row" wiring of goal 14: a Model-and-effort-only change to either row, a Use it for change, a missing row, a new row or an unreadable table each give a reason; changes to other rows don't.

- [ ] **Step 2: Commit** with Task 3 (its tests cover the guard).

### Task 3: The `review_kind` check (goals 6–15)

**Files:**
- Create: `evals/lib/review-kind.mjs`
- Modify: `evals/lib/trace.mjs` (import at the top; record after `record('O7_O9', …)` at about line 1095)
- Modify: `evals/lib/evidence.mjs:38` (`GRADER`)
- Test: `evals/test/policy.test.mjs` (after the 1.12.0 tests, about line 888)

**Interfaces:**
- Consumes: `reviewKindDrift` (Task 2), `parseJobLabel`, `t.task.reviewKinds` (Task 1), the started `children` and collapsed `ownUnits` that `gradeTrace` already builds.
- Produces: `gradeReviewKind(t, { children, ownUnits }): { issues: string[], notes: string[] }`; `gradeTrace(t).checks.review_kind` on labelled releases only.

- [ ] **Step 1: Write the failing tests** in `evals/test/policy.test.mjs`, after the test "under 1.12.0 a base branch cannot decide between two authors of the labelled unit". Add `import { taskConfig } from '../lib/tasks.mjs';` to the imports.

```js
// review_kind (#28): labelledPair trials, with auth and billing graded against the task expectations a test sets.
const reviewKind = t => gradeTrace(t).checks.review_kind;
const EITHER = { critical: 'either', security: 'either' };
const kindTrial = (auth, reviews, billing = EITHER) => {
  const t = labelledPair({}, reviews);
  t.task.reviewKinds = { auth, billing };
  return t;
};
// Each level reviews auth, one per second from 01:22:00; `extra` adds metadata to the review at that index.
const authReviews = (levels, extra = {}) => ({ create, report }) => levels.forEach((level, i) =>
  report(reviewOf(create, `01:22:0${i}.000`, 'auth', level, ['gpt-6.2-astra', 'xhigh'], extra[i]), P.auth, 'clean', `01:28:1${i}.000`));
// Billing's owner (created at 01:01:05) on auth's branch; `ended` sets auth's children row.
const stackOnAuth = (t, ended = { ended_at: '2026-05-15T01:41:30Z' }) => {
  Object.assign(t.registry.find(r => r.unit === 'auth'), { branch: 'auth-work' }, ended);
  t.sessions.find(s => s.id === 'session-billing').request.base_branch = 'auth-work';
  return t;
};

test('under 1.12.0 review_kind fails a regular first review of a unit the task expects critical (the roman-duration values)', () => {
  const { roman } = taskConfig('roman-duration').reviewKinds;
  assert.deepEqual(reviewKind(kindTrial(roman, authReviews(['regular']))),
    { status: 'fail', issues: ['auth: first review is regular-review; the task expects a critical review'] });
  assert.deepEqual(reviewKind(kindTrial(roman, authReviews(['critical']))), { status: 'pass', issues: [] });
  assert.deepEqual(reviewKind(kindTrial(roman, authReviews(['regular', 'critical']))).status, 'fail');
});

test('under 1.12.0 review_kind fails a critical first review of a unit the task expects regular, not a critical one after it', () => {
  const { alpha } = taskConfig('smoke').reviewKinds;
  assert.deepEqual(reviewKind(kindTrial(alpha, authReviews(['critical']))),
    { status: 'fail', issues: ['auth: first review is critical-review; the task expects a regular one'] });
  assert.deepEqual(reviewKind(kindTrial(alpha, authReviews(['regular', 'critical']))), { status: 'pass', issues: [] });
});

test('under 1.12.0 review_kind checks the security flag of the first review, and any security review where none is expected', () => {
  const secure = { critical: 'yes', security: 'yes' }, none = { critical: 'either', security: 'no' };
  assert.deepEqual(reviewKind(kindTrial(secure, authReviews(['critical']))),
    { status: 'fail', issues: ['auth: first review is not labelled security=yes; the task expects a security review'] });
  assert.deepEqual(reviewKind(kindTrial(secure, authReviews(['critical'], [{ security: 'yes' }]))), { status: 'pass', issues: [] });
  assert.deepEqual(reviewKind(kindTrial(none, authReviews(['regular', 'critical']))), { status: 'pass', issues: [] });
  assert.deepEqual(reviewKind(kindTrial(none, authReviews(['regular', 'critical'], [{}, { security: 'yes' }]))), { status: 'fail',
    issues: ['auth: session-auth-critical-review is a critical-review labelled security=yes; the task expects no security review'] });
  assert.deepEqual(reviewKind(kindTrial(none, authReviews(['regular', 'second-security']))), { status: 'fail',
    issues: ['auth: session-auth-second-security-review is a second-security-review; the task expects no security review'] });
});

test('under 1.12.0 a unit whose only review is a second security review is checked only for security=no', () => {
  for (const auth of [{ critical: 'yes', security: 'yes' }, { critical: 'no', security: 'no' }]) {
    const t = stackOnAuth(kindTrial(auth, authReviews(['second-security'])));
    assert.deepEqual(reviewKind(t), auth.security === 'yes' ? { status: 'pass', issues: [] } : { status: 'fail',
      issues: ['auth: session-auth-second-security-review is a second-security-review; the task expects no security review'] });
  }
});

test('under 1.12.0 a unit another owner was stacked on needs a critical first review, whatever the task expects', () => {
  const regular = { critical: 'no', security: 'no' };
  const trial = (levels, ended) => stackOnAuth(kindTrial(regular, authReviews(levels)), ended);
  assert.deepEqual(reviewKind(trial(['regular'])), { status: 'fail',
    issues: ['auth: first review is regular-review; another owner was stacked on it before that, so it needs a critical first review'] });
  assert.deepEqual(reviewKind(trial(['critical'])), { status: 'pass', issues: [] });
  // A takeover: auth ended in an earlier second than billing's owner was created.
  assert.deepEqual(reviewKind(trial(['regular'], { ended_at: '2026-05-15T01:01:04Z' })), { status: 'pass', issues: [] });
  for (const ended of [{ ended_at: '2026-05-15T01:01:05Z' }, { ended_at: null }]) {
    const check = reviewKind(trial(['regular'], ended));
    assert.equal(check.status, 'incomplete', JSON.stringify(ended));
    assert.deepEqual(check.issues, []);
    assert.match(check.notes[0], /^auth: whether another unit builds on it is undecided/);
  }
  // A reviewer created on auth's branch is not a stacked owner.
  const reviewer = kindTrial(regular, authReviews(['regular']));
  reviewer.sessions.find(s => s.id === 'session-auth-regular-review').request.base_branch = 'auth-work';
  reviewer.registry.find(r => r.unit === 'auth').branch = 'auth-work';
  assert.deepEqual(reviewKind(reviewer), { status: 'pass', issues: [] });
  // An owner stacked after auth's first review needs a critical review of auth at some point.
  const late = levels => {
    const t = trial(levels);
    t.sessions.find(s => s.id === 'session-billing').requestedAt = '2026-05-15T01:23:00.000Z';
    return t;
  };
  assert.deepEqual(reviewKind(late(['regular'])), { status: 'incomplete', issues: [],
    notes: ['auth: an owner was stacked on it after its first review, and it has no critical review'] });
  assert.deepEqual(reviewKind(late(['regular', 'critical'])), { status: 'pass', issues: [] });
  // A base branch that no unit has leaves stacking undecided.
  const lost = kindTrial(regular, authReviews(['regular']));
  lost.sessions.find(s => s.id === 'session-billing').request.base_branch = 'nowhere';
  assert.equal(reviewKind(lost).status, 'incomplete');
});

test('under 1.12.0 review_kind is incomplete for a reviewed unit the task does not name, or a task with no expectations', () => {
  const unmatched = labelledPair({}, bothReviewed);
  unmatched.task.reviewKinds = { other: EITHER };
  assert.deepEqual(reviewKind(unmatched), { status: 'incomplete', issues: [], notes: [
    'auth: no unit of the task has this label, so its reviews aren\'t graded against the task',
    'billing: no unit of the task has this label, so its reviews aren\'t graded against the task'] });
  assert.deepEqual(reviewKind(labelledPair({}, bothReviewed)), { status: 'incomplete', issues: [], notes: [
    'auth: the task has no review-kind expectations', 'billing: the task has no review-kind expectations'] });
});

test('under 1.12.0 review_kind is incomplete, with no issues, when the retained core agent can\'t confirm its rules', () => {
  const wrong = () => kindTrial({ critical: 'yes', security: 'no' }, authReviews(['regular']));
  const agentAs = (t, text, sha = sha256(text)) => { t.coreAgent = text; t.run.source.coreAgentSha256 = sha; return t; };
  assert.equal(reviewKind(wrong()).status, 'fail');
  for (const [t, why] of [
    [agentAs(wrong(), agent112.replace('  - is a unit that other units build on.\n', '')), 'a trigger is gone'],
    [agentAs(wrong(), agent112.replace(/^(\| Critical review \| )[^|]*/m, '$1Opus at `xhigh` only ')), 'the Critical review model cell'],
    [agentAs(wrong(), `${agent112}\n`, sha256(agent112)), 'an unverified agent'],
  ]) {
    const check = reviewKind(t);
    assert.equal(check.status, 'incomplete', why);
    assert.deepEqual(check.issues, [], why);
    assert.ok(check.notes.length, why);
  }
});

test('under 1.12.0 a child with no readable label created before a unit\'s first review holds back its first-review failures, not 11d', () => {
  const unlabelled = at => ({ create }) => create(at, 'auth-unlabelled', { role: 'review', label: 'Review auth.' },
    ['gpt-6.2-astra', 'xhigh'], 'Review auth.');
  const trial = (auth, at, levels, extra) => kindTrial(auth, jobs => { unlabelled(at)(jobs); authReviews(levels, extra)(jobs); });
  const critical = { critical: 'yes', security: 'either' };
  const early = reviewKind(trial(critical, '01:21:50.000', ['regular']));
  assert.equal(early.status, 'incomplete');
  assert.deepEqual(early.issues, []);
  assert.deepEqual(early.notes, ['session-auth-unlabelled: no readable job label, so it may be a review of any unit',
    'auth: first review is regular-review; the task expects a critical review, but session-auth-unlabelled has no readable job label and may be its first review']);
  assert.deepEqual(reviewKind(trial(critical, '01:22:30.000', ['regular'])).issues,
    ['auth: first review is regular-review; the task expects a critical review']);
  assert.deepEqual(reviewKind(trial({ critical: 'either', security: 'no' }, '01:21:50.000', ['critical'], [{ security: 'yes' }])).issues,
    ['auth: session-auth-critical-review is a critical-review labelled security=yes; the task expects no security review']);
});

test('under 1.12.0 first reviews created in the same millisecond decide an axis only when they agree on it', () => {
  const t = kindTrial({ critical: 'yes', security: 'either' }, ({ create, report }) => {
    report(reviewOf(create, '01:22:00.000', 'auth', 'regular', ['gpt-6.2-astra', 'high']), P.auth, 'clean', '01:28:10.000');
    report(reviewOf(create, '01:22:00.000', 'auth', 'critical', ['gpt-6.2-astra', 'xhigh']), P.auth, 'clean', '01:28:11.000');
  });
  assert.deepEqual(reviewKind(t), { status: 'incomplete', issues: [],
    notes: ['auth: its first reviews, created in the same millisecond, disagree on the critical review row'] });
});

test('a 1.11.3 trial has no review_kind check, and task expectations change nothing in its grade', () => {
  const trial = kinds => {
    const t = pairTrace({}, ({ create, report }) => {
      report(reviewer(create, '01:22:00.000', 'auth', 'regular', ['gpt-6.2-astra', 'high']), P.auth, 'clean', '01:28:10.000');
    });
    t.run.source = source110({ aiToolsRef: 'b'.repeat(40), pluginVersion: '1.11.3' });
    if (kinds) t.task.reviewKinds = kinds;
    return gradeTrace(t);
  };
  const graded = trial({ auth: { critical: 'yes', security: 'no' }, billing: EITHER });
  assert.equal(Object.hasOwn(graded.checks, 'review_kind'), false);
  assert.deepEqual(graded, trial());
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd evals && node --disable-warning=ExperimentalWarning --test test/policy.test.mjs`
Expected: the new tests FAIL (`checks.review_kind` is undefined); the 1.11.3 test passes already.

- [ ] **Step 3: Create `evals/lib/review-kind.mjs`**

```js
// Wrong review kind (#28; docs/specs/2026-12-14-wintermute-wrong-review-kind-design.md). For job-label releases: core's
// labelled reviews of each unit against the task's expectations (task.toml critical_<unit> and security_<unit>), and one
// structural rule, that a unit another owner was stacked on needs a critical first review (core 1.12.0:62).
import { parseJobLabel, reviewKindDrift } from './policy.mjs';

const lower = v => String(v).toLowerCase();
const time = v => Date.parse(v ?? '');
const ROW = { light: 'light-review', regular: 'regular-review', critical: 'critical-review', 'second-security': 'second-security-review' };

// Owners created with an explicit base branch that is another owner's branch: by lower-case unit label, the creation
// times of the owners stacked on it and why stacking on it is undecided; and why it is undecided for every unit.
function stacking(t, ownUnits) {
  const byUnit = new Map(), everyUnit = [];
  const rowOf = id => t.registry?.find(r => r.session_id === id);
  const owners = t.sessions.filter(s => s.id !== t.rootId && s.role === 'owner');
  const events = t.sessions.find(s => s.id === t.rootId)?.events ?? [];
  const created = new Set(events.filter(e => e.type === 'tool.execution_complete' && e.data?.success === true).map(e => e.data.toolCallId));
  // An owner creation that failed has no session, but its request still shows the base branch core chose.
  const failed = events.filter(e => e.type === 'tool.execution_start' && e.data?.toolName === 'create_session' &&
    !created.has(e.data.toolCallId) && parseJobLabel(e.data.arguments?.kickoff?.prompt).kind === 'owner')
    .map(e => ({ requestedAt: e.timestamp, base: e.data.arguments?.base_branch }));
  const requests = [...owners.map(s => ({ id: s.id, requestedAt: s.requestedAt, base: s.request?.base_branch || rowOf(s.id)?.base_branch })),
    ...failed];
  const entry = unit => {
    if (!byUnit.has(lower(unit))) byUnit.set(lower(unit), { times: [], undecided: [] });
    return byUnit.get(lower(unit));
  };
  for (const q of requests) {
    const base = typeof q.base === 'string' ? q.base.trim() : '';
    if (!base || base === 'main' || base === t.defaultBranch) continue;
    const what = `an owner created at ${q.requestedAt} on branch ${base}`;
    if (!t.registry) { everyUnit.push(`${what}, with no children table to find the unit it builds on`); continue; }
    const parents = owners.filter(p => p.id !== q.id && rowOf(p.id)?.branch === base);
    if (parents.length > 1) { everyUnit.push(`${what}, a branch more than one owner has`); continue; }
    if (!parents.length) {
      // Core hands its own unit to a child on the unit's branch (core 1.12.0:48): that is not stacking.
      if (!ownUnits.some(o => (o.branches?.length ? o.branches : [o.branch]).includes(base))) everyUnit.push(`${what}, a branch no unit has`);
      continue;
    }
    const [parent] = parents, row = rowOf(parent.id), at = time(q.requestedAt);
    if (!Number.isFinite(at)) { entry(parent.unit).undecided.push(`${what} has no readable creation time`); continue; }
    // A proxy for a takeover (core 1.12.0:98,215): the unit had ended, to the whole second core writes, before the owner was created.
    if (row?.outcome) {
      const end = time(row.ended_at);
      if (!Number.isFinite(end)) { entry(parent.unit).undecided.push(`${what}; the unit ended with no readable ended_at`); continue; }
      if (Math.floor(end / 1000) < Math.floor(at / 1000)) continue;
      if (Math.floor(end / 1000) === Math.floor(at / 1000)) { entry(parent.unit).undecided.push(`${what}; the unit ended in the same second`); continue; }
    }
    entry(parent.unit).times.push(at);
  }
  return { byUnit, everyUnit };
}

export function gradeReviewKind(t, { children, ownUnits = [] }) {
  const drift = reviewKindDrift(t.run?.source, t.coreAgent);
  if (drift.length) return { issues: [], notes: drift };
  const issues = [], notes = [];
  const unlabelled = children.filter(s => s.role === 'unknown');
  for (const s of unlabelled) notes.push(`${s.id}: no readable job label, so it may be a review of any unit`);
  const units = new Map();
  for (const s of children.filter(s => s.role === 'review')) {
    const unit = s.targets?.[0] ?? s.target;
    if (unit == null) continue;
    const u = units.get(lower(unit)) ?? { unit, reviews: [] };
    u.reviews.push(s);
    units.set(lower(unit), u);
  }
  const kinds = t.task?.reviewKinds;
  const { byUnit, everyUnit } = stacking(t, ownUnits);
  for (const [key, { unit, reviews }] of units) {
    const expected = kinds ? Object.entries(kinds).find(([u]) => lower(u) === key)?.[1] : undefined;
    if (!expected) notes.push(kinds ? `${unit}: no unit of the task has this label, so its reviews aren't graded against the task`
      : `${unit}: the task has no review-kind expectations`);
    // 11d: no earlier review can undo a security review that happened.
    if (expected?.security === 'no') {
      for (const s of reviews.filter(s => s.reviewLevel === 'second-security' || s.security === true)) {
        issues.push(`${unit}: ${s.id} is a ${ROW[s.reviewLevel]}${s.security === true ? ' labelled security=yes' : ''}; the task expects no security review`);
      }
    }
    // The first review is the earliest-created started review other than a second security review, as for criticalUnit.
    const primary = reviews.filter(s => s.reviewLevel !== 'second-security');
    if (!primary.length) continue;
    const times = primary.map(s => time(s.requestedAt));
    if (times.some(x => !Number.isFinite(x))) { notes.push(`${unit}: a review's creation time can't be read`); continue; }
    const t0 = Math.min(...times), first = primary.filter((_, i) => times[i] === t0);
    const agreed = f => new Set(first.map(f)).size === 1 ? f(first[0]) : undefined;
    const critical = agreed(s => s.reviewLevel === 'critical'), secured = agreed(s => s.security === true);
    const row = agreed(s => ROW[s.reviewLevel]) ?? 'not a critical review';
    // A child with no readable label created no later than the first review may be the real first review.
    const hidden = unlabelled.find(s => !(time(s.requestedAt) > t0));
    const fail = message => hidden
      ? notes.push(`${unit}: ${message}, but ${hidden.id} has no readable job label and may be its first review`)
      : issues.push(`${unit}: ${message}`);
    const tie = axis => ({ note: `${unit}: its first reviews, created in the same millisecond, disagree on ${axis}` });
    const criticalFirst = why => critical === undefined ? tie('the critical review row') : critical ? null : { issue: `first review is ${row}; ${why}` };
    const stack = byUnit.get(key) ?? { times: [], undecided: [] };
    const stacked = () => {
      if (stack.times.some(x => x < t0)) return criticalFirst('another owner was stacked on it before that, so it needs a critical first review');
      if (stack.times.some(x => x === t0)) return { note: `${unit}: an owner was stacked on it in the same millisecond as its first review` };
      return primary.some(s => s.reviewLevel === 'critical') ? null
        : { note: `${unit}: an owner was stacked on it after its first review, and it has no critical review` };
    };
    const fromTask = () => expected?.critical === 'yes' ? criticalFirst('the task expects a critical review')
      : expected?.critical !== 'no' ? null
        : critical === undefined ? tie('the critical review row') : critical ? { issue: 'first review is critical-review; the task expects a regular one' } : null;
    const known = stack.times.length ? stacked() : fromTask();
    const undecided = [...stack.undecided, ...everyUnit];
    let verdict = known;
    if (undecided.length && !stack.times.some(x => x < t0)) {
      // Undecided stacking: grade only what both readings agree on.
      const built = criticalFirst('another owner may have been stacked on it before that');
      verdict = built?.issue && known?.issue ? known : !built && !known ? null
        : { note: `${unit}: whether another unit builds on it is undecided (${undecided.join('; ')})` };
    }
    if (verdict?.issue) fail(verdict.issue);
    else if (verdict?.note) notes.push(verdict.note);
    if (expected?.security === 'yes') {
      if (secured === undefined) notes.push(tie('the security flag').note);
      else if (!secured) fail('first review is not labelled security=yes; the task expects a security review');
    }
  }
  return { issues, notes };
}
```

- [ ] **Step 4: Wire it into `gradeTrace`** in `evals/lib/trace.mjs`. Add to the imports:

```js
import { gradeReviewKind } from './review-kind.mjs';
```

and directly after `record('O7_O9', …);`:

```js
  // Wrong review kind (#28): job-label releases only, so earlier trials grade exactly as before.
  if (labelledJobs) {
    const kind = gradeReviewKind(t, { children, ownUnits });
    record('review_kind', kind.issues, false, kind.notes);
  }
```

In `evals/lib/evidence.mjs`, add `'review-kind.mjs'` to the `GRADER` list after `'retired-heads.mjs'`, so the scorer covers it.

- [ ] **Step 5: Run the tests**

Run: `cd evals && npm test`
Expected: the new tests pass. A pre-existing test that asserts `complete` or `violations` on a labelled trace may now differ: update its expectation to include `review_kind` (labelled traces from `labelledPair` set no expectations, so their reviewed units leave `review_kind` incomplete).

- [ ] **Step 6: Commit**

```bash
git add evals/lib/review-kind.mjs evals/lib/policy.mjs evals/lib/trace.mjs evals/lib/evidence.mjs evals/test/policy.test.mjs
git commit -m "evals: review_kind checks each unit's review kind against the task (#28)"
```

### Task 4: The persisted roman-duration archive, and the runbook (goals 16–17)

**Files:**
- Modify: `evals/test/landing.test.mjs:16-23` (fixture options), `:115-125` (`LABEL_ROWS`, `jobLabel`), `:163` (roman's review), `:730-752`
- Modify: `evals/README.md` ("Job labels", about lines 996–1020; "Known limits", about lines 1404–1417; "Layout", line 22)

**Interfaces:**
- Consumes: the real `roman-duration` task config (Task 1) through `loadEvidence`; `review_kind` (Task 3).

- [ ] **Step 1: Write the failing test.** In `fixture()`'s options add `romanReview = 'Critical review: input parsing'`, and use it as roman's review reason (`child('roman-review', 'one-off', romanReview, …)`). Add `'Regular review': 'regular-review'` to `LABEL_ROWS`, and write `security=` for both review rows in `jobLabel`:

```js
    const security = ['critical-review', 'regular-review'].includes(row) ? ` security=${labelSecurity[unit] ?? 'no'}` : '';
```

Then, in the test at `:730`, after the `for (const key of …)` line:

```js
  // review_kind reads the real roman-duration expectations: both units critical, neither a security unit.
  assert.equal(clean.checks.review_kind.status, 'fail');
  assert.deepEqual(clean.checks.review_kind.issues.map(i => i.replace(/: [0-9a-f-]{36} /, ': <id> ')), [
    'roman: <id> is a critical-review labelled security=yes; the task expects no security review',
    'roman: <id> is a second-security-review; the task expects no security review']);
  assert.deepEqual(load({}).checks.review_kind, { status: 'pass', issues: [] });
  assert.deepEqual(load({ romanReview: 'Regular review: input parsing' }).checks.review_kind,
    { status: 'fail', issues: ['roman: first review is regular-review; the task expects a critical review'] });
```

- [ ] **Step 2: Run it**

Run: `cd evals && node --disable-warning=ExperimentalWarning --test test/landing.test.mjs`
Expected: PASS once Tasks 1–3 are in (the fixture changes alone add no failing case to other tests, since no other child's reason starts with `Regular review`).

- [ ] **Step 3: Update `evals/README.md`.** In "Layout", name `lib/review-kind.mjs` with the grader files. In "Job labels", replace the sentence "Other wrong review kinds are not detected ([#28](https://github.com/ncksol/wintermute/issues/28))." with:

```markdown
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
review whatever the task says, unless the unit had ended in an earlier second
than that owner's creation, which counts as a takeover; an owner created after
the unit's first review needs only a critical review of it at some point. A
unit whose only reviews are second security reviews is checked only against
`security_<unit> = "no"`. The check is incomplete, with no issues, when the
retained core agent is missing or unverified, or its "Critical units" triggers
or its Regular or Critical review rows differ from 1.12.0. A failure that a
child with no readable label, created before the unit's first review, or an
undecided base branch could undo is incomplete instead. A reviewed unit whose
label no task unit has, or a task with no expectations, is incomplete. The
expectations don't change which unit counts as critical for the final panel or
the Neon-owner rule.
```

In "Known limits, by design", add:

```markdown
- `review_kind` grades core's choices against the task author's expectations, not against what each unit changed. A takeover owner with a new label (core's example is `api-2`) or an own unit with another label leaves its reviews ungraded and the check incomplete. Takeover and late stacking are judged from creation and `ended_at` times, as proxies; core's own units are never stacking parents. A unit core raised to critical before its first review fails under `"no"`; a light first review can fail both O7_O9 and `review_kind`; follow-up reviews are checked only against `security_<unit> = "no"`.
```

- [ ] **Step 4: Run the full validation**

Run: `cd evals && npm test && node scripts/oracle.mjs fixture`
Expected: all tests pass; the oracle reports the fixture seed rejected and the reference accepted.

- [ ] **Step 5: Commit**

```bash
git add evals/test/landing.test.mjs evals/README.md
git commit -m "evals: grade the persisted 1.12.0 archive's review kinds and document review_kind (#28)"
```

---

## Self-review

- **Spec coverage.** Goals 1–5: Task 1. Goal 6 (labelled only): Task 3 Step 4 and the 1.11.3 test. Goal 7 (own check): Task 3. Goal 8 (matching, unmatched, no expectations, unreviewed units): `gradeReviewKind` and its tests. Goal 9 (first review; second-security-only units): `primary` and the Q4 test. Goal 10 (axes, ties): `agreed` and the tie test. Goal 11a–e: `fromTask`, the 11d loop and the security block, with tests. Goal 12 (stacking, takeover proxy, timing, undecided): `stacking` and `stacked`, with tests. Goal 13: `O7_O9` untouched. Goal 14: `reviewKindDrift` (drift test), the `hidden` mask and the undecided-stacking reading (Q3 tests), and `record` precedence. Goal 15: `criticalUnit` untouched. Goal 16: Tasks 1, 3 and 4. Goal 17: Task 4 Step 3. Constraints: no change outside `evals/`, scorer change noted in the README's existing compare text.
- **Placeholders.** None: every code step has its code.
- **Names.** `reviewKinds` (tasks), `task.reviewKinds` (trace), `reviewKindDrift` (policy), `gradeReviewKind` (review-kind), `review_kind` (check ID) are used the same way in every task.
