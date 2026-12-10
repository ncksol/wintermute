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
const title = 'eval|req=req-0001-abc|mode=trials|trials=1|ref=main|tasks=smoke';
const tenTrials = 'eval|req=req-0002-abc|mode=trials|trials=5|ref=main|tasks=smoke,roman-duration';
const job = (name, conclusion) => ({ name, status: 'completed', conclusion });
const env = (o = {}) => ({ RELAY_ACTION: 'request', RELAY_REQUEST_ID: 'req-0001-abc', RELAY_BRANCH: 'feature/x',
  RELAY_MODE: 'trials', RELAY_TASKS: 'smoke', RELAY_TRIALS: '2', ...o });
const relay = (h, o = {}, sleeps = []) => runRelay({ env: env(o), holdout: h, headOf: b => heads[b] ?? null, now: () => NOW,
  sleep: async ms => { sleeps.push(ms); } });

function holdout({ runs = [], jobs = {}, sent = { status: 'dispatched', runId: 900 }, hiddenPolls = 0, error, active = false } = {}) {
  const state = { polls: 0, dispatched: [] };
  return { state, async hasActiveRun() { return active; },
    async runs() {
      if (error) throw error;
      if (!state.dispatched.length || state.polls++ < hiddenPolls) return runs;
      return [{ id: sent.runId, status: 'queued', conclusion: null, created_at: '2026-12-10T12:00:01Z', display_title: 'new' }, ...runs];
    },
    async jobs(id) { return jobs[id] ?? []; },
    async dispatch(inputs) { state.dispatched.push(inputs); return sent; } };
}

test('a request dispatches the branch head with canonical inputs and waits until the run is listed', async () => {
  const h = holdout({ hiddenPolls: 2 }), sleeps = [];
  const result = await relay(h, { RELAY_TASKS: ' smoke ' }, sleeps);
  assert.equal(result.code, 'dispatched');
  assert.deepEqual(result.lines, ['relay: dispatched', 'action: request', 'request: req-0001-abc', `sha: ${heads['feature/x']}`,
    'branch: feature/x', 'run: 900']);
  assert.deepEqual(h.state.dispatched, [{ sha: heads['feature/x'], branch: 'feature/x', pr: '', mode: 'trials', tasks: 'smoke',
    trials: '2', baseline: 'false', request_id: 'req-0001-abc' }]);
  assert.deepEqual(sleeps, [3000, 3000]);
  const main = holdout();
  await relay(main, { RELAY_BRANCH: '' });
  assert.equal(main.state.dispatched[0].branch, 'main');
  assert.equal(main.state.dispatched[0].sha, heads.main);
});

test('refusals never dispatch; the branch is checked before history, busy and duplicates before jobs', async () => {
  const cases = [
    [holdout(), { RELAY_MODE: 'scored' }, 'invalid_input'],
    [holdout({ error: Error('history should not be read') }), { RELAY_BRANCH: 'gone' }, 'branch_not_found'],
    [holdout({ runs: [{ ...done(1, tenTrials), status: 'in_progress' }] }), {}, 'busy'],
    [holdout({ active: true }), {}, 'busy'],
    [holdout({ runs: [done(1, title, '2026-12-01T09:00:00Z')] }), {}, 'duplicate_request'],
    [holdout({ runs: [done(1, tenTrials)], jobs: { 1: [job('eval / run (smoke_1)', 'failure')] } }), {}, 'cap_reached'],
    [holdout({ runs: [done(1, tenTrials)], jobs: { 1: [job('unexpected job name', 'success')] } }), {}, 'history_unavailable'],
    [holdout({ runs: [done(1, tenTrials)] }), {}, 'history_unavailable'],
    [holdout({ error: new RelayFailure('history_unavailable') }), {}, 'history_unavailable'],
  ];
  for (const [h, o, code] of cases) {
    const result = await relay(h, o);
    assert.equal(result.code, code);
    assert.equal(result.lines[0], `relay: ${code}`);
    assert.deepEqual(h.state.dispatched, []);
  }
  const refused = holdout({ runs: [done(1, tenTrials, undefined, 'failure')],
    jobs: { 1: [job('eval / gate', 'success'), job('eval / run', 'skipped')] } });
  assert.equal((await relay(refused)).code, 'dispatched');
});

test('a failed or unconfirmed dispatch never repeats the POST or includes response text', async () => {
  const failed = await relay(holdout({ sent: { status: 'dispatch_failed', http: 422 } }));
  assert.deepEqual(failed.lines, ['relay: dispatch_failed', 'action: request', 'request: req-0001-abc', 'http: 422']);
  const unknown = await relay(holdout({ sent: { status: 'dispatch_unknown' } }));
  assert.deepEqual(unknown.lines, ['relay: dispatch_unknown', 'action: request', 'request: req-0001-abc', `sha: ${heads['feature/x']}`]);
  const neverListed = holdout({ hiddenPolls: Infinity }), sleeps = [];
  assert.equal((await relay(neverListed, {}, sleeps)).code, 'dispatch_unknown');
  assert.equal(neverListed.state.dispatched.length, 1);
  assert.ok(sleeps.reduce((a, b) => a + b, 0) <= 30000);
});

test('unexpected errors cannot supply a relay code, message or stack', async () => {
  for (const error of [new Error('WM_MARKER private'), new RelayFailure('WM_MARKER private')]) {
    const result = await relay(holdout({ error }));
    assert.deepEqual(result.lines, ['relay: relay_error', 'action: request', 'request: req-0001-abc']);
  }
  const thrown = await runRelay({ env: env(), holdout: holdout(), headOf: () => { throw new Error('WM_MARKER git'); } });
  assert.equal(thrown.code, 'relay_error');
  assert.ok(!thrown.lines.join('\n').includes('WM_MARKER'));
});

test('status finds the newest run by id in its title and reports only its latest jobs', async () => {
  const h = holdout({ runs: [done(76, title, '2026-12-01T00:00:00Z'), done(77, title, undefined, 'failure')],
    jobs: { 77: [job('eval / gate', 'failure')] } });
  const result = await relay(h, { RELAY_ACTION: 'status', RELAY_BRANCH: 'a..b' });
  assert.deepEqual(result.lines, ['relay: completed', 'action: status', 'request: req-0001-abc', 'run: 77',
    'conclusion: failure', 'job: gate failure']);
  assert.deepEqual(h.state.dispatched, []);
  assert.equal((await relay(holdout(), { RELAY_ACTION: 'status' })).code, 'not_found');
});

test('a title with a complete request id but unreadable trial fields still owns the id', async () => {
  const truncated = 'eval|req=req-0001-abc|mode=trials|trials=1|ref=main|tasks=smoke,';
  const h = holdout({ runs: [done(1, truncated, '2026-12-01T00:00:00Z')] });
  assert.equal((await relay(h)).code, 'duplicate_request');
  assert.equal((await relay(h, { RELAY_ACTION: 'status' })).code, 'completed');
  assert.deepEqual(h.state.dispatched, []);
});

test('a parseable but incomplete task list cannot undercharge matrix jobs missing from the title', async () => {
  const truncated = 'eval|req=req-0002-abc|mode=trials|trials=1|ref=main|tasks=smoke';
  const h = holdout({ runs: [done(1, truncated)], jobs: { 1: [
    job('eval / run (smoke_1)', 'success'), job('eval / run (roman-duration_1)', 'success'),
  ] } });
  assert.equal((await relay(h)).code, 'history_unavailable');
  assert.deepEqual(h.state.dispatched, []);
});

const BASE = 'https://api.github.com/repos/alan-purring/wintermute-holdout/actions';
const SINCE = '2026-11-11T00:00:00.000Z';
const json = body => new Response(JSON.stringify(body), { status: 200 });
const page = (first, count, total) => ({ total_count: total, workflow_runs:
  Array.from({ length: count }, (_, i) => ({ ...done(first + i, 'eval'), extra: 'dropped' })) });
const unavailable = error => error instanceof RelayFailure && error.code === 'history_unavailable';

test('history follows every page and returns only the fields used for admission', async () => {
  const seen = [], pages = [page(1, 100, 150), page(101, 50, 150)];
  const h = createHoldout({ token: 'tok', fetchImpl: async (url, init) => { seen.push([url, init]); return json(pages.shift()); } });
  const runs = await h.runs(SINCE);
  assert.equal(runs.length, 150);
  assert.deepEqual(Object.keys(runs[0]).sort(), ['conclusion', 'created_at', 'display_title', 'id', 'status']);
  assert.deepEqual(seen.map(([url]) => url), [1, 2].map(n =>
    `${BASE}/workflows/eval.yml/runs?created=%3E%3D2026-11-11T00%3A00%3A00.000Z&per_page=100&page=${n}`));
  assert.equal(seen[0][1].method, 'GET');
  assert.equal(seen[0][1].headers.Authorization, 'Bearer tok');
  assert.equal(seen[0][1].headers['X-GitHub-Api-Version'], '2022-11-28');
});

test('incomplete history, including inconsistent or overlapping pages, fails closed', async () => {
  for (const pages of [
    [() => new Response('{}', { status: 401 })], [() => new Response('{', { status: 200 })],
    [() => { throw new Error('network'); }], [page(1, 0, 1001)], [page(1, 0, -1)], [page(1, 3, 5)],
    [page(1, 100, 101), page(101, 0, 101)], [page(1, 100, 101), page(100, 1, 101)],
    [page(1, 100, 101), page(101, 2, 102)], [page(1, 3, 2)], [{ total_count: 1, workflow_runs: [{ id: 'x' }] }],
  ]) {
    const h = createHoldout({ token: 't', fetchImpl: async () => {
      const next = pages.shift();
      return typeof next === 'function' ? next() : json(next);
    } });
    await assert.rejects(h.runs(SINCE), unavailable);
  }
});

test('active runs are checked without a creation-date cutoff', async () => {
  const seen = [];
  const h = createHoldout({ token: 't', fetchImpl: async url => {
    const { pathname, searchParams } = new URL(url);
    assert.ok(pathname.endsWith('/actions/workflows/eval.yml/runs'));
    assert.equal(searchParams.has('created'), false);
    seen.push(searchParams.get('status'));
    const active = { ...done(7, title, '2026-10-01T00:00:00Z'), status: 'in_progress', conclusion: null };
    const rows = searchParams.get('status') === 'in_progress' ? [active] : [];
    return json({ total_count: rows.length, workflow_runs: rows });
  } });
  assert.equal(await h.hasActiveRun(), true);
  assert.deepEqual(seen.sort(), ['in_progress', 'pending', 'queued', 'requested', 'waiting']);
});

test('jobs discards steps, reads all attempts for admission only and rejects malformed rows', async () => {
  const seen = [];
  const h = createHoldout({ token: 't', fetchImpl: async url => {
    seen.push(url);
    return json({ total_count: 1, jobs: [{ id: 8, ...job('eval / gate', 'success'), steps: [{ name: 'private' }] }] });
  } });
  assert.deepEqual(await h.jobs(77), [job('eval / gate', 'success')]);
  assert.deepEqual(await h.jobs(77, { allAttempts: true }), [job('eval / gate', 'success')]);
  assert.deepEqual(seen, [`${BASE}/runs/77/jobs?per_page=100&page=1`, `${BASE}/runs/77/jobs?filter=all&per_page=100&page=1`]);
  for (const row of [null, { id: 8 }, { id: 8, ...job('eval / gate', 'success'), name: null }]) {
    const bad = createHoldout({ token: 't', fetchImpl: async () => json({ total_count: 1, jobs: [row] }) });
    await assert.rejects(bad.jobs(77), unavailable);
  }
});

test('an earlier admitted attempt counts even when a later attempt skipped its run jobs', async () => {
  const h = holdout({ runs: [done(7, tenTrials)] });
  h.jobs = async (id, { allAttempts } = {}) => allAttempts
    ? [job('eval / run (smoke_1)', 'failure'), job('eval / run', 'skipped')] : [job('eval / run', 'skipped')];
  assert.equal((await relay(h)).code, 'cap_reached');
  assert.deepEqual(h.state.dispatched, []);
});

test('dispatch uses the pinned workflow and API version and reads only the run id', async () => {
  let call;
  const ok = createHoldout({ token: 't', fetchImpl: async (url, init) => {
    call = [url, init];
    return json({ workflow_run_id: 4242, run_url: 'private', html_url: 'private' });
  } });
  assert.deepEqual(await ok.dispatch({ sha: 'a' }), { status: 'dispatched', runId: 4242 });
  assert.equal(call[0], `${BASE}/workflows/eval.yml/dispatches`);
  assert.equal(call[1].method, 'POST');
  assert.equal(call[1].headers['X-GitHub-Api-Version'], '2026-03-10');
  assert.deepEqual(JSON.parse(call[1].body), { ref: 'main', inputs: { sha: 'a' } });
  const answer = async make => createHoldout({ token: 't', fetchImpl: async () => make() }).dispatch({});
  assert.deepEqual(await answer(() => new Response('{"message":"WM_MARKER"}', { status: 422 })), { status: 'dispatch_failed', http: 422 });
  assert.deepEqual(await answer(() => new Response(null, { status: 204 })), { status: 'dispatch_unknown' });
  assert.deepEqual(await answer(() => json({})), { status: 'dispatch_unknown' });
  assert.deepEqual(await answer(() => { throw new Error('network'); }), { status: 'dispatch_unknown' });
});

test('scripts/relay.mjs prints only fixed lines, even on a refusal or a step-summary error', () => {
  for (const [summary, code] of [['', 'invalid_input'], ['/dev/null/WM_MARKER', 'relay_error']]) {
    const r = spawnSync(process.execPath, [script], { encoding: 'utf8',
      env: { PATH: process.env.PATH, GITHUB_STEP_SUMMARY: summary, RELAY_ACTION: 'request', RELAY_REQUEST_ID: 'bad id WM_MARKER' } });
    assert.equal(r.status, 1);
    assert.equal(r.stdout, `relay: ${code}\naction: request\nrequest: n/a\n`);
    assert.equal(r.stderr, '');
  }
});
