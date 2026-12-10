import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createApi, createGit, decide, gateOutputs, matrixFor, parseInputs, postsRejection, readTrackingIssue, recheck }
  from '../lib/gate.mjs';
import { GATE_CODES, PATTERNS, REJECTION_CODES, SILENT_CODES } from '../lib/eval-run-codes.mjs';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = 'ncksol/wintermute';

// A local stand-in for ncksol/wintermute: main (two commits), a `stable` branch at main's first commit, a `feature`
// branch, an `other` branch on top of it, a `pr+only` branch whose name isn't a valid branch input (so only its PR can
// prove its head), and two commits no branch holds: `gone` (its branch was deleted) and `fork` (an unrelated root, as a
// fork's commit). createGit fetches only main from it, so `feature`, `other`, `prOnly`, `gone` and `fork` commits are
// not on main.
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
  git('checkout', '-q', '-b', 'pr+only', 'main');
  const prOnly = commit('pr only');
  git('checkout', '-q', '-b', 'gone', 'main');
  const gone = commit('gone');
  git('checkout', '-q', '--orphan', 'fork');
  const fork = commit('fork');
  git('checkout', '-q', 'main');
  git('branch', '-q', '-D', 'gone', 'fork');
  git('branch', '-q', 'stable', main1);
  return { dir, url: pathToFileURL(dir).href, main1, main2, feature, other, prOnly, gone, fork };
}

const R = remote();
test.after(() => fs.rmSync(R.dir, { recursive: true, force: true }));

const pull = (number, sha, { ref = 'feature', state = 'open', repo = REPO } = {}) =>
  ({ number, state, head: { sha, ref, repo: repo === null ? null : { full_name: repo } } });
const prOnly = (number, options = {}) => pull(number, R.prOnly, { ref: 'pr+only', ...options });

// A stub of the REST reads the gate makes: GET /repos/ncksol/wintermute/pulls/<n>, and the PRs associated with a commit
// (GET /repos/ncksol/wintermute/commits/<sha>/pulls), which for a commit off main lists its open and merged PRs.
// `associated` overrides that list; a commit it has no entry for gets `unknown` (422, as for a SHA GitHub doesn't know).
function api({ pulls = [], associated = null, unknown = [], fail = null } = {}) {
  const calls = [];
  const fn = async route => {
    calls.push(route);
    if (fail && route.includes(fail)) throw new Error('boom');
    const one = route.match(/^\/repos\/ncksol\/wintermute\/pulls\/(\d+)$/);
    if (one) {
      const found = pulls.find(p => p.number === Number(one[1]));
      return found ? { status: 200, body: found } : { status: 404, body: null };
    }
    const list = route.match(/^\/repos\/ncksol\/wintermute\/commits\/([0-9a-f]{40})\/pulls\?per_page=100&page=(\d+)$/);
    if (list) {
      if (unknown.includes(list[1])) return { status: 422, body: null };
      const all = associated ? associated(list[1]) : pulls.filter(p => p.head.sha === list[1]);
      return { status: 200, body: all.slice((Number(list[2]) - 1) * 100, Number(list[2]) * 100) };
    }
    throw new Error(`unexpected route ${route}`);
  };
  fn.calls = calls;
  return fn;
}

const env = (overrides = {}) => ({ EVAL_INPUT_SHA: R.main1, EVAL_INPUT_PR: '', EVAL_INPUT_MODE: 'trials',
  EVAL_INPUT_TASKS: 'smoke,roman-duration', EVAL_INPUT_TRIALS: '2', EVAL_INPUT_BASELINE: 'false', EVAL_PIN_SHA: R.main2,
  EVAL_WORKFLOW_REPOSITORY: REPO, ...overrides });

async function run(overrides, { stub = api(), trackingIssue = 77 } = {}) {
  const git = createGit({ url: R.url });
  try {
    const result = await decide({ env: env(overrides), api: stub, git, trackingIssue });
    return { ...result, stub };
  } finally { git.cleanup(); }
}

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
    EVAL_INPUT_BRANCH: ['HEAD', '-x', '.x', 'a..b', 'a//b', 'a/', 'x.lock', 'a b', 'a~1', 'a:b', 'a'.repeat(81), 'a/.b',
      'a.lock/b', 'a.', 'n/a'],
    EVAL_INPUT_REQUEST_ID: ['short', 'Req-0001-abc', '-req-0001', 'a'.repeat(41), 'req 0001 abc', 'req_0001_abc',
      ' req-0001-abc ', 'req-0001-abc\n', ' '],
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

test('PATTERNS.branch refuses every name git check-ref-format refuses', () => {
  const git = name => spawnSync('git', ['check-ref-format', `refs/heads/${name}`]).status === 0;
  const accepted = ['main', 'feature/x-1', 'a/b/c', 'v1.2', 'a.b/c_d', 'x/-y', 'a/_b', 'a./b', 'a/b.locks', 'a.lock.b',
    'lock.a', 'a'.repeat(80)];
  // A component starting with a dot or ending in .lock, `..`, `//`, a trailing slash or dot.
  const refused = ['a/.b', 'a/b/.c', '.a', 'a/..b', 'a..b', 'a/b..c', 'a.lock', 'a.lock/b', 'a/b.lock', 'a/.lock', 'a//b',
    'a/', 'a.', 'a/b.'];
  for (const name of accepted) {
    assert.equal(git(name), true, `git refuses ${name}`);
    assert.equal(PATTERNS.branch.test(name), true, name);
  }
  for (const name of refused) {
    assert.equal(git(name), false, `git accepts ${name}`);
    assert.equal(PATTERNS.branch.test(name), false, name);
  }
  // Stricter than Git: HEAD, `n/a` (the report's word for no branch), a first character that isn't a letter or digit,
  // and more than 80 characters.
  for (const name of ['HEAD', 'n/a', '-x', '_x', 'a'.repeat(81)]) assert.equal(PATTERNS.branch.test(name), false, name);
  for (const name of ['n/ab', 'n/a/b', 'xn/a']) assert.equal(PATTERNS.branch.test(name), true, name);
});

test('matrixFor gives one check job, or one job per task and trial in order, and nothing when rejected', () => {
  assert.deepEqual(matrixFor({ mode: 'check', tasks: ['smoke'], trials: 3 }, true),
    { include: [{ key: 'check', task: '', trial: 0 }] });
  assert.deepEqual(matrixFor({ mode: 'trials', tasks: ['smoke', 'roman-duration'], trials: 2 }, true).include
    .map(e => e.key), ['smoke_1', 'smoke_2', 'roman-duration_1', 'roman-duration_2']);
  assert.deepEqual(matrixFor({ mode: 'trials', tasks: ['smoke'], trials: 2 }, false), { include: [] });
});

test('the pin is checked first: a rejected pin is silent and never reaches the PR lookup', async () => {
  for (const overrides of [{ EVAL_WORKFLOW_REPOSITORY: 'someone/wintermute' }, { EVAL_PIN_SHA: R.gone },
    { EVAL_PIN_SHA: R.fork }, { EVAL_PIN_SHA: 'f'.repeat(40) }, { EVAL_PIN_SHA: '' }]) {
    // Invalid inputs and a PR number don't change the code: the pin isn't trusted to decide anything else.
    const { gate, matrix, stub } = await run({ ...overrides, EVAL_INPUT_MODE: 'bogus', EVAL_INPUT_PR: '5' },
      { stub: api({ pulls: [pull(5, R.main1)], unknown: ['f'.repeat(40)] }) });
    assert.equal(gate.code, 'pin_not_allowed', JSON.stringify(overrides));
    assert.equal(postsRejection(gate), false);
    assert.deepEqual(matrix, { include: [] });
    assert.ok(!stub.calls.some(c => /pulls\/5$/.test(c)));
  }
});

test('a pin off main is proven as the current head of a branch, else by an open same-repository PR', async () => {
  // A branch head proves the pin from Git alone: the PR API isn't read, so its refusal can't void the pin.
  for (const stub of [api({ pulls: [pull(9, R.feature)] }), api({ fail: '/commits/' })]) {
    const { gate } = await run({ EVAL_PIN_SHA: R.feature }, { stub });
    assert.equal(gate.code, 'accepted');
    assert.deepEqual(gate.pin, { sha: R.feature, onMain: false, pr: null, branch: 'feature' });
    assert.ok(!stub.calls.some(c => c.includes('/commits/')));
  }
  // A head branch whose name isn't a valid branch input is proven by its open PR.
  const proven = await run({ EVAL_PIN_SHA: R.prOnly }, { stub: api({ pulls: [prOnly(9)] }) });
  assert.equal(proven.gate.code, 'accepted');
  assert.deepEqual(proven.gate.pin, { sha: R.prOnly, onMain: false, pr: 9, branch: null });
  for (const pulls of [[], [prOnly(9, { repo: 'fork/wintermute' })], [prOnly(9, { repo: null })],
    [prOnly(9, { ref: 'other' })], [prOnly(9, { state: 'closed' })]]) {
    const { gate } = await run({ EVAL_PIN_SHA: R.prOnly }, { stub: api({ pulls }) });
    assert.equal(gate.code, 'pin_not_allowed', JSON.stringify(pulls));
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

test('the pin lookup reads the PRs of the pin commit itself, through every page, with no cap on open PRs', async () => {
  const many = Array.from({ length: 250 }, (_, i) => prOnly(1000 + i, { state: i === 249 ? 'open' : 'closed' }));
  const { gate, stub } = await run({ EVAL_PIN_SHA: R.prOnly }, { stub: api({ associated: () => many }) });
  assert.equal(gate.code, 'accepted');
  assert.equal(gate.pin.pr, 1249);
  assert.deepEqual(stub.calls.filter(c => c.includes('/commits/')), [1, 2, 3].map(page =>
    `/repos/ncksol/wintermute/commits/${R.prOnly}/pulls?per_page=100&page=${page}`));
  assert.ok(!stub.calls.some(c => c.includes('state=open')), 'the repository-wide open PR list is not read');
});

test('inputs rejected by a proven pin are posted, to the PR when it exists, else the tracking issue', async () => {
  const invalid = await run({ EVAL_INPUT_MODE: 'bogus', EVAL_INPUT_PR: '5' }, { stub: api({ pulls: [pull(5, R.main1)] }) });
  assert.equal(invalid.gate.code, 'invalid_input');
  assert.equal(invalid.gate.inputs.mode, null);
  assert.equal(invalid.gate.sha.onMain, null);
  assert.deepEqual(invalid.gate.comment, { kind: 'pr', number: 5 });
  assert.equal(postsRejection(invalid.gate), true);

  const cases = [
    [{ EVAL_INPUT_SHA: R.feature }, [], 'sha_not_allowed', { kind: 'issue', number: 77 }],
    [{ EVAL_INPUT_SHA: R.fork }, [], 'sha_not_allowed', { kind: 'issue', number: 77 }],
    [{ EVAL_INPUT_SHA: 'e'.repeat(40) }, [], 'sha_not_allowed', { kind: 'issue', number: 77 }],
    [{ EVAL_INPUT_SHA: R.feature, EVAL_INPUT_PR: '5' }, [], 'sha_not_allowed', { kind: 'issue', number: 77 }],
    [{ EVAL_INPUT_SHA: R.feature, EVAL_INPUT_PR: '5' }, [pull(5, R.feature, { state: 'closed' })], 'sha_not_allowed',
      { kind: 'pr', number: 5 }],
    [{ EVAL_INPUT_SHA: R.feature, EVAL_INPUT_PR: '5' }, [pull(5, R.feature, { repo: 'fork/wintermute' })],
      'sha_not_allowed', { kind: 'pr', number: 5 }],
    [{ EVAL_INPUT_SHA: R.feature, EVAL_INPUT_PR: '5' }, [pull(5, R.other)], 'head_mismatch', { kind: 'pr', number: 5 }],
    // The API says the head is `sha`, but the branch has moved on: the branch's current head wins.
    [{ EVAL_INPUT_SHA: R.feature, EVAL_INPUT_PR: '5' }, [pull(5, R.feature, { ref: 'other' })], 'head_mismatch',
      { kind: 'pr', number: 5 }],
    // With `pr`, the PR rules apply even to a commit on main.
    [{ EVAL_INPUT_SHA: R.main1, EVAL_INPUT_PR: '5' }, [pull(5, R.feature)], 'head_mismatch', { kind: 'pr', number: 5 }],
    [{ EVAL_INPUT_MODE: 'check', EVAL_INPUT_BASELINE: 'true' }, [], 'baseline_not_allowed', { kind: 'issue', number: 77 }],
    [{ EVAL_INPUT_SHA: R.feature, EVAL_INPUT_PR: '5', EVAL_INPUT_BASELINE: 'true' }, [pull(5, R.feature)],
      'baseline_not_allowed', { kind: 'pr', number: 5 }],
  ];
  for (const [overrides, pulls, code, comment] of cases) {
    const { gate, matrix } = await run(overrides, { stub: api({ pulls }) });
    assert.equal(gate.code, code, JSON.stringify(overrides));
    assert.deepEqual(gate.comment, comment, JSON.stringify(overrides));
    assert.equal(gate.ok, false);
    assert.deepEqual(gate.keys, []);
    assert.deepEqual(matrix, { include: [] });
    assert.equal(postsRejection(gate), true);
  }
  // A baseline from a pin off main, a PR head or a branch head, is refused too.
  for (const [pin, pulls] of [[R.prOnly, [prOnly(9)]], [R.feature, []]]) {
    const offMain = await run({ EVAL_PIN_SHA: pin, EVAL_INPUT_BASELINE: 'true' }, { stub: api({ pulls }) });
    assert.equal(offMain.gate.code, 'baseline_not_allowed', pin);
  }
});

test('accepted runs carry the proofs, the keys and the matrix', async () => {
  const onMain = await run({ EVAL_INPUT_BASELINE: 'true' }, { trackingIssue: null });
  assert.equal(onMain.gate.code, 'accepted');
  assert.equal(onMain.gate.ok, true);
  assert.deepEqual(onMain.gate.sha, { onMain: true, pr: null, branch: null });
  assert.deepEqual(onMain.gate.pin, { sha: R.main2, onMain: true, pr: null, branch: null });
  assert.deepEqual(onMain.gate.keys, ['smoke_1', 'smoke_2', 'roman-duration_1', 'roman-duration_2']);
  assert.deepEqual(onMain.gate.comment, { kind: 'none', number: null });
  assert.equal(postsRejection(onMain.gate), false);

  const fromPr = await run({ EVAL_INPUT_SHA: R.feature, EVAL_INPUT_PR: '5', EVAL_INPUT_MODE: 'check' },
    { stub: api({ pulls: [pull(5, R.feature)] }) });
  assert.equal(fromPr.gate.code, 'accepted');
  assert.deepEqual(fromPr.gate.sha, { onMain: false, pr: 5, branch: null });
  assert.deepEqual(fromPr.matrix, { include: [{ key: 'check', task: '', trial: 0 }] });
  assert.deepEqual(fromPr.gate.comment, { kind: 'pr', number: 5 });
});

test('an API failure propagates so that the script reports gate_error', async () => {
  await assert.rejects(run({ EVAL_INPUT_PR: '5' }, { stub: api({ fail: 'pulls/5' }) }));
  await assert.rejects(run({ EVAL_PIN_SHA: R.prOnly }, { stub: api({ fail: '/commits/' }) }));
  const responses = [new Response('{}', { status: 500 }), new Response('', { status: 404 }), new Response('', { status: 422 }),
    new Response('{"number":1}', { status: 200 })];
  const real = createApi({ token: 't', fetchImpl: async () => responses.shift() });
  await assert.rejects(real('/x'));
  assert.deepEqual(await real('/x'), { status: 404, body: null });
  assert.deepEqual(await real('/x'), { status: 422, body: null });
  assert.deepEqual(await real('/x'), { status: 200, body: { number: 1 } });
});

test('a token the API refuses is dropped once, and the read is repeated anonymously', async () => {
  for (const refused of [401, 403]) {
    const seen = [];
    const responses = [new Response('', { status: refused }), new Response('{"number":2}', { status: 200 }),
      new Response('{"number":3}', { status: 200 })];
    const real = createApi({ token: 't', fetchImpl: async (url, { headers }) => { seen.push(headers.Authorization ?? null); return responses.shift(); } });
    assert.deepEqual(await real('/a'), { status: 200, body: { number: 2 } });
    assert.deepEqual(await real('/b'), { status: 200, body: { number: 3 } });
    assert.deepEqual(seen, ['Bearer t', null, null], `${refused}: the anonymous retry, then no token`);
  }
  const anonymous = createApi({ token: '', fetchImpl: async () => new Response('', { status: 403 }) });
  await assert.rejects(anonymous('/x'), /403/);
});

async function rechecked(overrides, { stub = api(), key = 'smoke_1', pinOnly = false } = {}) {
  const git = createGit({ url: R.url });
  try { return await recheck({ env: env(overrides), api: stub, git, key, pinOnly }); } finally { git.cleanup(); }
}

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
  // A branch other than main is never a baseline, even when its head is a commit on main.
  const stable = await run({ EVAL_INPUT_SHA: R.main1, EVAL_INPUT_BRANCH: 'stable' });
  assert.equal(stable.gate.code, 'accepted');
  assert.deepEqual(stable.gate.sha, { onMain: true, pr: null, branch: 'stable' });
  const stableBaseline = await run({ EVAL_INPUT_SHA: R.main1, EVAL_INPUT_BRANCH: 'stable', EVAL_INPUT_BASELINE: 'true' });
  assert.equal(stableBaseline.gate.code, 'baseline_not_allowed');
  assert.deepEqual(stableBaseline.matrix, { include: [] });
  assert.deepEqual(stableBaseline.gate.keys, []);
  // A name git check-ref-format refuses is invalid input and is not echoed; a well-formed missing branch is not allowed.
  const malformed = await run({ EVAL_INPUT_SHA: R.feature, EVAL_INPUT_BRANCH: 'a/.b' });
  assert.equal(malformed.gate.code, 'invalid_input');
  assert.equal(malformed.gate.inputs.branch, null);
  assert.ok(!JSON.stringify(malformed).includes('a/.b'));
  assert.equal(postsRejection(malformed.gate), true);
  // The branch moved on after the gate: the run job's recheck stops.
  assert.deepEqual(await rechecked({ EVAL_INPUT_SHA: R.feature, EVAL_INPUT_BRANCH: 'other' }), { ok: false, code: 'head_mismatch' });
  assert.deepEqual(await rechecked({ EVAL_INPUT_SHA: R.feature, EVAL_INPUT_BRANCH: 'feature' }), { ok: true, code: 'accepted' });
});

test('recheck repeats the whole decision before a run job uses the holdout or a secret', async () => {
  assert.deepEqual(await rechecked({}), { ok: true, code: 'accepted' });
  assert.deepEqual(await rechecked({}, { key: 'roman-duration_2' }), { ok: true, code: 'accepted' });
  // A key the decision doesn't hold, such as one from an older matrix, is refused.
  assert.deepEqual(await rechecked({}, { key: 'smoke_3' }), { ok: false, code: 'accepted' });
  assert.deepEqual(await rechecked({ EVAL_INPUT_MODE: 'check' }, { key: 'check' }), { ok: true, code: 'accepted' });
  // The PR moved on or closed since the gate ran: the queued or rerun job stops.
  const moved = await rechecked({ EVAL_INPUT_SHA: R.feature, EVAL_INPUT_PR: '5' }, { stub: api({ pulls: [pull(5, R.other, { ref: 'other' })] }) });
  assert.deepEqual(moved, { ok: false, code: 'head_mismatch' });
  const closed = await rechecked({ EVAL_INPUT_SHA: R.feature, EVAL_INPUT_PR: '5' },
    { stub: api({ pulls: [pull(5, R.feature, { state: 'closed' })] }) });
  assert.deepEqual(closed, { ok: false, code: 'sha_not_allowed' });
  // A pin that was a PR head and a branch head, and is neither any more.
  const pinGone = await rechecked({ EVAL_PIN_SHA: R.gone }, { stub: api({ pulls: [pull(9, R.gone, { state: 'closed' })] }) });
  assert.deepEqual(pinGone, { ok: false, code: 'pin_not_allowed' });
});

test('the pin-only recheck proves only the pin, for the report job', async () => {
  // The input's PR has moved on, but the report never runs `sha`: only the pin decides.
  const moved = await rechecked({ EVAL_INPUT_SHA: R.feature, EVAL_INPUT_PR: '5' },
    { stub: api({ pulls: [pull(5, R.other, { ref: 'other' })] }), pinOnly: true });
  assert.deepEqual(moved, { ok: true, code: 'accepted' });
  const prPin = await rechecked({ EVAL_PIN_SHA: R.prOnly }, { stub: api({ pulls: [prOnly(9)] }), pinOnly: true });
  assert.deepEqual(prPin, { ok: true, code: 'accepted' });
  // A branch-head pin needs no API read, so a refused API (a rate limit, say) doesn't void it.
  assert.deepEqual(await rechecked({ EVAL_PIN_SHA: R.feature }, { stub: api({ fail: '/commits/' }), pinOnly: true }),
    { ok: true, code: 'accepted' });
  assert.deepEqual(await rechecked({ EVAL_PIN_SHA: R.feature }, { pinOnly: true }), { ok: true, code: 'accepted' });
  for (const overrides of [{ EVAL_PIN_SHA: R.gone }, { EVAL_WORKFLOW_REPOSITORY: 'someone/wintermute' }, { EVAL_PIN_SHA: '' }]) {
    assert.deepEqual(await rechecked(overrides, { pinOnly: true }), { ok: false, code: 'pin_not_allowed' }, JSON.stringify(overrides));
  }
});

test('codes: every gate code is accepted, posted or silent, and no code is both', () => {
  assert.deepEqual([...GATE_CODES].sort(), ['accepted', ...REJECTION_CODES, ...SILENT_CODES].sort());
  assert.equal(REJECTION_CODES.filter(c => SILENT_CODES.includes(c)).length, 0);
});

test('readTrackingIssue accepts only a positive integer', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-gate-config-'));
  try {
    for (const [value, expected] of [[12, 12], [null, null], [0, null], ['12', null], [1.5, null]]) {
      fs.writeFileSync(path.join(dir, 'eval-run.json'), JSON.stringify({ trackingIssue: value }));
      assert.equal(readTrackingIssue(dir), expected);
    }
    fs.writeFileSync(path.join(dir, 'eval-run.json'), '{');
    assert.equal(readTrackingIssue(dir), null);
    assert.equal(readTrackingIssue(KIT), JSON.parse(fs.readFileSync(path.join(KIT, 'eval-run.json'), 'utf8')).trackingIssue);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('scripts/gate.mjs writes the outputs and fails the job on a silent code', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-gate-script-'));
  try {
    const output = path.join(dir, 'output'), summary = path.join(dir, 'summary');
    // A foreign workflow repository is refused before any network call.
    const result = spawnSync(process.execPath, [path.join(KIT, 'scripts', 'gate.mjs')], { encoding: 'utf8',
      env: { ...process.env, ...env({ EVAL_WORKFLOW_REPOSITORY: 'someone/wintermute' }), GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary, GH_TOKEN: '' } });
    assert.equal(result.status, 1, result.stderr);
    const lines = Object.fromEntries(fs.readFileSync(output, 'utf8').trim().split('\n').map(l => {
      const at = l.indexOf('='); return [l.slice(0, at), l.slice(at + 1)];
    }));
    assert.deepEqual(Object.keys(lines), ['ok', 'code', 'reject', 'tasks', 'matrix', 'gate']);
    assert.equal(lines.tasks, '');
    assert.equal(lines.ok, 'false');
    assert.equal(lines.code, 'pin_not_allowed');
    assert.equal(lines.reject, 'false');
    assert.deepEqual(JSON.parse(lines.matrix), { include: [] });
    assert.equal(JSON.parse(lines.gate).code, 'pin_not_allowed');
    assert.match(fs.readFileSync(summary, 'utf8'), /pin_not_allowed/);
    for (const args of [['recheck'], ['recheck', '--pin-only']]) {
      const again = spawnSync(process.execPath, [path.join(KIT, 'scripts', 'gate.mjs'), ...args], { encoding: 'utf8',
        env: { ...process.env, ...env({ EVAL_WORKFLOW_REPOSITORY: 'someone/wintermute' }), EVAL_KEY: 'smoke_1',
          GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, GH_TOKEN: '' } });
      assert.equal(again.status, 1, args.join(' '));
      assert.match(again.stdout, /^Recheck( \(pin\))?: pin_not_allowed, refused$/m);
    }
    assert.equal(spawnSync(process.execPath, [path.join(KIT, 'scripts', 'gate.mjs'), 'bogus'], { encoding: 'utf8' }).status, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the gate outputs the canonical task list the run job uses, and none when it refuses', async () => {
  const accepted = await run({ EVAL_INPUT_TASKS: ' smoke ,roman-duration', EVAL_INPUT_MODE: 'check' });
  assert.equal(accepted.gate.code, 'accepted');
  const out = Object.fromEntries(gateOutputs(accepted).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  assert.equal(out.tasks, 'smoke,roman-duration');
  assert.equal(out.ok, 'true');
  const refused = await run({ EVAL_INPUT_SHA: R.feature });
  assert.equal(gateOutputs(refused).find(l => l.startsWith('tasks=')), 'tasks=');
});
