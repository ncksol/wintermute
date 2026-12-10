import test from 'node:test';
import assert from 'node:assert/strict';
import { admission, admittedFromJobs, formatTitle, historySince, jobLabel, parseRequest, parseTitle, statusLines,
  utcDayStart } from '../lib/relay.mjs';

const NOW = Date.parse('2026-12-10T12:00:00Z');
const request = (o = {}) => ({ action: 'request', requestId: 'req-new-0001', branch: 'main', mode: 'trials',
  tasks: ['smoke'], trials: 1, ...o });
const run = (id, title, { status = 'completed', at = '2026-12-10T08:00:00Z' } = {}) =>
  ({ id, status, conclusion: 'success', created_at: at, display_title: title });
const title = (o = {}) => formatTitle({ requestId: 'req-old-0001', mode: 'trials', trials: 1, branch: 'main',
  tasks: ['smoke'], ...o });

test('titles round-trip, and anything outside the caller format is unparseable', () => {
  const t = formatTitle({ requestId: 'req-0001-abc', mode: 'trials', trials: 2, branch: 'feature/x',
    tasks: ['smoke', 'roman-duration'] });
  assert.equal(t, 'eval|req=req-0001-abc|mode=trials|trials=2|ref=feature/x|tasks=smoke,roman-duration');
  assert.deepEqual(parseTitle(t), { requestId: 'req-0001-abc', mode: 'trials', trials: 2, ref: 'feature/x',
    tasks: ['smoke', 'roman-duration'] });
  assert.deepEqual(parseTitle('eval|req=-|mode=check|trials=1|ref=pr:12|tasks= smoke , roman-duration'),
    { requestId: null, mode: 'check', trials: 1, ref: 'pr:12', tasks: ['smoke', 'roman-duration'] });
  for (const bad of [null, '', 'eval', 'eval / run', 'eval|req=x|mode=trials|trials=1|ref=main|tasks=smoke',
    'eval|req=-|mode=scored|trials=1|ref=-|tasks=smoke', 'eval|req=-|mode=trials|trials=6|ref=-|tasks=smoke',
    'eval|req=-|mode=trials|trials=1|ref=-|tasks=smoke,smoke', 'eval|req=-|mode=check|trials=1|ref=|tasks=smoke',
    'eval|req=-|mode=check|trials=1|ref=a..b|tasks=smoke', 'eval|req=-|mode=trials|trials=1|ref=-|tasks=smoke|x'])
    assert.equal(parseTitle(bad), null, JSON.stringify(bad));
});

test('manual checks with padded branch or PR inputs do not consume the scored trial cap', () => {
  const manual = (ref, id = '-') => `eval|req=${id}|mode=check|trials=1|ref=${ref}|tasks=smoke`;
  const refs = [' main ', ' feature/x ', 'pr: 12 ', ' ', 'pr: '];
  const runs = refs.map((ref, i) => run(i + 1, manual(ref)));
  assert.equal(admission({ request: request(), runs, admitted: () => true, now: NOW }), null);
  assert.deepEqual(refs.map(ref => parseTitle(manual(ref))?.ref), ['main', 'feature/x', 'pr:12', '-', '-']);
  for (const bad of [manual('pr:'), manual('pr: 01 '), manual('pr: 1 2 '), manual('pr: 1234567890 '), manual(' a..b '),
    manual(' main ', ' req-old-0001 ')]) assert.equal(parseTitle(bad), null);
});

test('requests validate each field; an empty branch means main; status needs only the id', () => {
  const env = (o = {}) => ({ RELAY_ACTION: 'request', RELAY_REQUEST_ID: 'req-0001-abc', RELAY_BRANCH: '', RELAY_MODE: 'trials',
    RELAY_TASKS: ' smoke , roman-duration ', RELAY_TRIALS: '2', ...o });
  assert.deepEqual(parseRequest(env()), { valid: true, request: { action: 'request', requestId: 'req-0001-abc', branch: 'main',
    mode: 'trials', tasks: ['smoke', 'roman-duration'], trials: 2 } });
  assert.equal(parseRequest(env({ RELAY_BRANCH: 'feature/x' })).request.branch, 'feature/x');
  for (const [field, value] of [['action', 'run'], ['requestId', ''], ['requestId', 'Req-0001-abc'], ['requestId', 'req-0001-abc\n'],
    ['branch', 'a..b'], ['branch', '-x'], ['branch', 'foo/.hidden'], ['branch', 'foo.lock/bar'], ['branch', 'main.'],
    ['mode', 'scored'], ['tasks', 'fixture'], ['trials', '6']]) {
    const key = field === 'requestId' ? 'REQUEST_ID' : field.toUpperCase();
    const parsed = parseRequest(env({ [`RELAY_${key}`]: value }));
    assert.equal(parsed.valid, false, field);
    assert.equal(parsed.request[field], null, field);
  }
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
  const checks = Array.from({ length: 20 }, (_, i) =>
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

test('a run counts as admitted only when an expanded matrix job did not skip', () => {
  assert.equal(admittedFromJobs([{ name: 'eval / gate', conclusion: 'success' }, { name: 'eval / run', conclusion: 'skipped' }]), false);
  assert.equal(admittedFromJobs([{ name: 'eval / run (smoke_1, smoke, 1)', conclusion: 'failure' }]), true);
  assert.equal(admittedFromJobs([{ name: 'eval / run (smoke_1)', status: 'in_progress', conclusion: null }]), true);
  assert.equal(admittedFromJobs([{ name: 'eval / report', conclusion: 'success' }, { name: 'eval / reject', conclusion: 'failure' }]), false);
});

test('status prints fixed job labels and conclusions only', () => {
  assert.equal(jobLabel('eval / run (smoke_1)'), 'run (smoke_1)');
  assert.equal(jobLabel('run (roman-duration_5, roman-duration, 5)'), 'run (roman-duration_5)');
  assert.equal(jobLabel('eval / run (check, , 0)'), 'run (check)');
  assert.equal(jobLabel('eval / gate'), 'gate');
  assert.equal(jobLabel('report'), 'report');
  for (const bad of ['Set up job', 'eval / gate\n::warning::x', null, 'eval / run (x; echo)', 'run (fixture_1)',
    'run (smoke_1, other, 1)', 'run (smoke_1, smoke, 2)', 'run (check, smoke, 0)',
    `run (${'x'.repeat(64)}_1)`]) assert.equal(jobLabel(bad), null);
  for (const unexpanded of ['run', 'eval / run (matrix.key)', 'run (${{ matrix.key }})'])
    assert.equal(jobLabel(unexpanded), 'run');
  assert.equal(jobLabel('eval / run (other format)', 'skipped'), 'run');
  assert.deepEqual(statusLines({ id: 5, status: 'completed', conclusion: 'failure' }, [
    { name: 'eval / gate', status: 'completed', conclusion: 'success' },
    { name: 'eval / run (smoke_1, smoke, 1)', status: 'completed', conclusion: 'success' },
    { name: 'eval / run (${{ matrix.key }})', status: 'completed', conclusion: 'skipped' },
    { name: 'eval / run (matrix.key)', status: 'completed', conclusion: 'cancelled' },
    { name: 'eval / report', status: 'completed', conclusion: 'failure' },
    { name: 'injected ::error::', status: 'completed', conclusion: 'x' }]),
  ['status: completed', 'run: 5', 'conclusion: failure', 'job: gate success', 'job: run (smoke_1) success',
    'job: run skipped', 'job: run cancelled', 'job: report failure']);
  for (const status of ['waiting', 'constructor', 'unknown'])
    assert.deepEqual(statusLines({ id: 6, status, conclusion: null }, []), ['status: queued', 'run: 6']);
  assert.deepEqual(statusLines({ id: 7, status: 'completed', conclusion: 'weird' }, [{ name: 'eval / gate', status: 'in_progress', conclusion: null }]),
    ['status: completed', 'run: 7', 'conclusion: unknown', 'job: gate pending']);
});

test('history covers 30 UTC days including today', () => {
  assert.equal(new Date(utcDayStart(NOW)).toISOString(), '2026-12-10T00:00:00.000Z');
  assert.equal(historySince(NOW), '2026-11-11T00:00:00.000Z');
});
