import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { ROOT } from '../lib/tasks.mjs';
import { attemptSpend, retryDecision, trialCaps } from '../lib/retry.mjs';
import { compare } from '../lib/statistics.mjs';
import { readImagePin, pinnedIds } from '../lib/image.mjs';
import { HOST_TIMEOUT_PAD_SECONDS } from '../lib/launch.mjs';
import { pathToFileURL } from 'node:url';

// An id of the pinned image (image-pin.json), as `docker image inspect` reports it: run-host runs no other image.
const PINNED_ID = pinnedIds(readImagePin(ROOT)).at(-1);

const caps = { budgetUsd: 15, timeoutSeconds: 2700 };
const infra = (extra = {}) => ({ status: 'infra_error', termination: 'infra_error', infraClass: null, violations: 0, ...extra });
const known = usd => ({ status: 'known', usd });

test('an infrastructure stop is retried once inside what is left of the shared caps', () => {
  assert.deepEqual(trialCaps({ budget_usd: 15, timeout_seconds: 2700 }), caps);
  const d = retryDecision(infra(), known(2.5), caps, 600);
  assert.equal(d.retry, true);
  assert.deepEqual(d.caps, { budgetUsd: 12.5, timeoutSeconds: 2100 });
  assert.equal(d.spentUsd, 2.5);
  assert.equal(d.usedSeconds, 600);
  assert.equal(retryDecision(infra({ termination: 'budget_unknown' }), known(1), caps, 60).retry, true,
    'a live spend stop whose usage reconciles afterwards');
});

test('unknown spend, agent failures, timeouts, violations, account gates and pin failures are never retried', () => {
  const cases = [
    [infra(), { status: 'unknown', usd: null, reason: 'session 1a2b3c4d usage is incomplete' }, 60, /spend is unknown/],
    [infra({ termination: 'agent_error' }), known(1), 60, /agent agent_error/],
    [infra({ termination: 'timeout' }), known(1), 2700, /agent timeout/],
    [{ status: 'complete', termination: 'timeout', violations: 0 }, known(1), 2700, /not an infrastructure error/],
    [infra({ violations: 1 }), known(1), 60, /violation/],
    [infra({ infraClass: 'account_gate' }), known(0), 5, /account-gate/],
    [infra({ driver: { failFast: 'app_pin' } }), known(0), 5, /app_pin failures fail fast/],
    [infra({ termination: 'done' }), known(1), 60, /no infrastructure stop/],
    [infra(), known(15), 60, /no shared budget left/],
    [infra(), known(1), 2700, /no shared budget left/],
    [infra(), known(1), 2699.5, /no shared budget left/],
  ];
  for (const [result, spend, seconds, reason] of cases) {
    const d = retryDecision(result, spend, caps, seconds);
    assert.equal(d.retry, false, String(reason));
    assert.match(d.reason, reason);
  }
});

function exportDir(sessions) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-spend-'));
  const db = new DatabaseSync(path.join(dir, 'data.db'));
  db.exec('CREATE TABLE sessions (id TEXT, agent TEXT, model TEXT, reasoning_effort TEXT, total_nano_aiu INTEGER); ' +
    'CREATE TABLE workspaces (session_id TEXT, project_id TEXT, creator_session_id TEXT); CREATE TABLE projects (id TEXT, default_branch TEXT)');
  for (const { id, total, events } of sessions) {
    if (total !== undefined) db.prepare('INSERT INTO sessions (id, total_nano_aiu) VALUES (?, ?)').run(id, total);
    if (events) {
      fs.mkdirSync(path.join(dir, 'session-state', id), { recursive: true });
      fs.writeFileSync(path.join(dir, 'session-state', id, 'events.jsonl'), events.map(e => JSON.stringify(e)).join('\n') + '\n');
    }
  }
  db.close();
  return dir;
}
const charge = (id, nano) => ({ id, type: 'session.usage_record', data: { usage: { apiCallId: id, copilotUsage: { totalNanoAiu: nano } } } });

test('attempt spend counts every recorded session and is unknown when any usage is missing', () => {
  const dirs = [];
  try {
    const ok = exportDir([{ id: 'a', total: 2e11, events: [charge('c1', 1.5e11), charge('c2', 0.5e11)] },
      { id: 'idle', total: 0, events: [{ type: 'session.start', data: {} }] }]);
    dirs.push(ok);
    assert.deepEqual(attemptSpend(ok), { status: 'known', usd: 2, sessions: 2 });
    const empty = exportDir([]);
    dirs.push(empty);
    assert.deepEqual(attemptSpend(empty), { status: 'known', usd: 0, sessions: 0 });
    for (const sessions of [[{ id: 'a', total: 5e9 }], [{ id: 'a', total: 1e11, events: [charge('c1', 2e11)] }],
      [{ id: 'no-log', total: 0 }],
      [{ id: 'a', total: 0, events: [{ id: 'u', type: 'session.usage_record', data: { usage: { apiCallId: 'u' } } }] }],
      [{ id: 'orphan', events: [charge('c1', 1e11)] }]]) {
      const dir = exportDir(sessions);
      dirs.push(dir);
      assert.equal(attemptSpend(dir).status, 'unknown', JSON.stringify(sessions));
    }
    const none = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-spend-'));
    dirs.push(none);
    assert.equal(attemptSpend(none).reason, 'no session database');
  } finally { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); }
});

test('review IR2: a model call without a receipt, or a named session missing from the accounting, is unknown spend', () => {
  const dirs = [];
  try {
    const unpaid = exportDir([{ id: 'a', total: 0, events: [{ type: 'assistant.turn_start' },
      { type: 'assistant.message', data: { model: 'gpt-6.2-sol' } }] }]);
    dirs.push(unpaid);
    assert.deepEqual(attemptSpend(unpaid), { status: 'unknown', usd: null, reason: 'session a has a model call without a charge' });
    const fromRun = exportDir([]);
    dirs.push(fromRun);
    fs.writeFileSync(path.join(fromRun, 'run-result.json'), JSON.stringify({ rootId: 'root-1234', sessions: ['root-1234'] }));
    assert.equal(attemptSpend(fromRun).reason, 'session root-123 was created but has no usage record');
    const fromWs = exportDir([]);
    dirs.push(fromWs);
    fs.writeFileSync(path.join(fromWs, 'ws.jsonl'), JSON.stringify({ in: { type: 'session_created', session_id: 'child-99' } }) + '\n');
    assert.equal(attemptSpend(fromWs).status, 'unknown');
    for (const dir of [unpaid, fromRun, fromWs]) {
      assert.equal(retryDecision(infra({ termination: 'budget_unknown' }), attemptSpend(dir), caps, 60).retry, false);
    }
    const garbled = exportDir([{ id: 'orphan', events: [] }]);
    dirs.push(garbled);
    fs.writeFileSync(path.join(garbled, 'session-state/orphan/events.jsonl'), '{"type":"session.start"\n');
    assert.match(attemptSpend(garbled).reason, /^accounting evidence unreadable/, 'never throws');
  } finally { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); }
});

test('the first attempt\'s time is the host clock\'s, a started second counted whole; without it there is no retry', () => {
  const d = retryDecision(infra(), known(2), caps, 600.2);
  assert.deepEqual([d.usedSeconds, d.caps], [601, { budgetUsd: 13, timeoutSeconds: 2099 }]);
  // The trial's run-result.json is not a clock: a claimed prompt and sampling window carries no time.
  assert.match(retryDecision(infra(), known(2), caps, { promptAt: '2026-01-01T00:00:00Z', samplingEndedAt: '2026-01-01T00:00:01Z' }).reason,
    /attempt's time is unknown/);
  for (const seconds of [undefined, null, -1, NaN, Infinity]) {
    assert.match(retryDecision(infra(), known(2), caps, seconds).reason, /attempt's time is unknown/, String(seconds));
  }
});

test('statistics use only the final attempt of a retried trial', () => {
  const identity = { app: 'pin' };
  const row = (task, extra = {}) => ({ task, trial: 1, identity, status: 'complete', split: 'regression', passed: true,
    violations: 0, wallSeconds: 100, costUsd: 1, scorer: '0123456789abcdef:fedcba9876543210', ...extra });
  const b = ['a', 'b', 'c', 'd', 'e', 'f'].map(t => row(t));
  const c = [...b.slice(1), row('a', { status: 'infra_error', attempt: { number: 1, final: false } }),
    row('a', { wallSeconds: 150, attempt: { number: 2, final: true, retryOf: 'x' } })];
  const out = compare(b, c, { samples: 1000 });
  assert.deepEqual(out.superseded, { baseline: 0, candidate: 1 });
  assert.equal(out.pairs, 6);
  assert.equal(out.infra.candidate, 0);
  assert.ok(out.time.ratio > 1);
});

function withHost(check) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-retry-'));
  const oracle = path.join(ROOT, 'oracle-results/smoke.json');
  const ownOracle = !fs.existsSync(oracle), ownDir = !fs.existsSync(path.dirname(oracle));
  try {
    if (ownOracle) {
      fs.mkdirSync(path.dirname(oracle), { recursive: true });
      fs.writeFileSync(oracle, JSON.stringify({ task: 'smoke', seed: { passed: false, network: 'none' }, reference: { passed: true, network: 'none' } }));
    }
    // Fake docker: each attempt exports an infra stop. FAKE_MODE=spent records $2 and claims 600 s of agent time, which
    // the host ignores: it times the attempt itself;
    // FAKE_MODE=unknown records a database charge with no usage events.
    fs.writeFileSync(path.join(tmp, 'docker'), `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path');
const args = process.argv.slice(2);
if (args[0] === 'image') console.log('${PINNED_ID}');
if (args[0] !== 'run') process.exit(0);
fs.readFileSync(0);
const mount = suffix => args.find(a => a.endsWith(suffix)).slice(0, -suffix.length);
const out = mount(':/out:rw'), config = JSON.parse(fs.readFileSync(path.join(mount(':/input:ro'), 'config.json'), 'utf8'));
const mode = process.env.FAKE_MODE;
if (mode === 'docker-start-error') process.exit(125);
if (mode === 'unknown-exit-record') {
  console.error('Trial wrapper starting driver.');
  fs.writeFileSync(path.join(out, 'driver-exit.json'), JSON.stringify({schema: 1, exitCode: 137, signal: null, runResultExists: false}));
  process.exit(137);
}
if (mode === 'unknown-exit') process.exit(137);
if (['SIGKILL', 'SIGTERM', 'signal-no-record', 'normal-137', 'exit-no-export'].includes(mode)) {
  if (mode === 'signal-no-record') fs.writeFileSync(path.join(out, 'driver-exit.json'), 'existing evidence');
  if (mode === 'SIGTERM') {
    fs.writeFileSync(path.join(out, 'db-extract.json'), JSON.stringify({ sessions: [{ id: 'root', agent: 'wintermute:wintermute-core' }] }));
    fs.mkdirSync(path.join(out, 'session-state/root'), { recursive: true });
    fs.writeFileSync(path.join(out, 'session-state/root/events.jsonl'), JSON.stringify({
      type: 'subagent.selected', data: { agentName: 'wintermute:wintermute-peon', tools: ['bash'] },
    }) + '\\n');
  }
  const code = mode === 'exit-no-export' ? 'process.exit(1)' : mode === 'normal-137' || mode === 'SIGTERM'
    ? 'require("fs").writeFileSync(process.argv[1], JSON.stringify({reason:"credential_missing"})); ' +
      (mode === 'SIGTERM' ? 'process.kill(process.pid, "SIGTERM")' : 'process.exit(137)')
    : 'process.kill(process.pid, "SIGKILL")';
  const run = require('node:child_process').spawnSync(process.execPath, [mount(':/harness/scripts/collect-trial.mjs:ro'),
    path.join(out, 'no-origin'), out, process.execPath, '-e', code, path.join(out, 'run-result.json')], { stdio: 'inherit' });
  process.exit(run.status ?? 125);
}
fs.writeFileSync(path.join(out, 'caps-seen.json'), JSON.stringify({ attempt: config.attempt, caps: config.caps }));
// The oracle result must not be in /out while the trial runs. Leave a forged one, then a link, for the host to replace.
fs.writeFileSync(path.join(out, 'oracle-at-launch.json'), JSON.stringify(Boolean(fs.lstatSync(path.join(out, 'oracle.json'), { throwIfNoEntry: false }))));
if (mode === 'spent' && config.attempt === 1) fs.writeFileSync(path.join(out, 'oracle.json'), 'forged');
if (mode === 'spent' && config.attempt === 2) fs.symlinkSync(process.env.FAKE_VICTIM, path.join(out, 'oracle.json'));
const db = new (require('node:sqlite').DatabaseSync)(path.join(out, 'data.db'));
db.exec('CREATE TABLE sessions (id TEXT, agent TEXT, model TEXT, reasoning_effort TEXT, total_nano_aiu INTEGER); ' +
  'CREATE TABLE workspaces (session_id TEXT, project_id TEXT, creator_session_id TEXT); CREATE TABLE projects (id TEXT, default_branch TEXT)');
if (process.env.FAKE_MODE === 'violation' || process.env.FAKE_MODE === 'garbled') {
  // A graded run plus an orphan session log that is not valid JSON.
  fs.mkdirSync(path.join(out, 'session-state/orphan'), { recursive: true });
  fs.writeFileSync(path.join(out, 'session-state/orphan/events.jsonl'), '{"type":"session.start"\\n');
}
if (process.env.FAKE_MODE === 'violation') {
  db.prepare('INSERT INTO sessions (id, agent, total_nano_aiu) VALUES (?, ?, ?)').run('root', 'wintermute:wintermute-core', 0);
  fs.mkdirSync(path.join(out, 'session-state/root'), { recursive: true });
  fs.writeFileSync(path.join(out, 'session-state/root/events.jsonl'), [
    { type: 'subagent.selected', data: { agentName: 'wintermute:wintermute-peon', tools: ['bash'] } },
    { type: 'user.message', timestamp: '2026-01-01T00:00:00.000Z', data: {} }].map(e => JSON.stringify(e)).join('\\n') + '\\n');
} else if (process.env.FAKE_MODE === 'spent') {
  db.prepare('INSERT INTO sessions (id, total_nano_aiu) VALUES (?, ?)').run('s1', 2e11);
  fs.mkdirSync(path.join(out, 'session-state/s1'), { recursive: true });
  fs.writeFileSync(path.join(out, 'session-state/s1/events.jsonl'), JSON.stringify({ id: 'u1', type: 'session.usage_record',
    data: { usage: { apiCallId: 'c1', copilotUsage: { totalNanoAiu: 2e11 } } } }) + '\\n');
} else if (process.env.FAKE_MODE === 'unknown') db.prepare('INSERT INTO sessions (id, total_nano_aiu) VALUES (?, ?)').run('s1', 5e9);
db.close();
const violation = process.env.FAKE_MODE === 'violation';
fs.writeFileSync(path.join(out, 'run-result.json'), JSON.stringify({ reason: violation ? 'agent_error' : 'infra_error',
  error: violation ? undefined : 'App/protocol/setup failure', rootId: violation ? 'root' : null, sessions: violation ? ['root'] : [],
  promptAt: '2026-01-01T00:00:00.000Z', samplingEndedAt: '2026-01-01T00:10:00.000Z', caps: config.caps }));
`, { mode: 0o700 });
    const src = path.join(tmp, 'src'), agents = path.join(src, 'plugin/com.github.copilot/agents');
    fs.mkdirSync(agents, { recursive: true });
    fs.writeFileSync(path.join(src, 'plugin/plugin.json'), '{"version":"0.0.0"}');
    for (const role of ['core', 'peon']) fs.writeFileSync(path.join(agents, `wintermute-${role}.agent.md`), '---\ntools: ["bash"]\n---\n');
    const git = (...a) => execFileSync('git', ['-C', src, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid',
      '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();
    execFileSync('git', ['init', '-q', src]);
    git('add', '-A'); git('commit', '-qm', 'plugin');
    const root = path.join(tmp, 'results');
    // Records the options of each trial's docker run, as run-host passes them to spawnSync.
    const spy = path.join(tmp, 'spawn-spy.mjs');
    fs.writeFileSync(spy, `import fs from 'node:fs';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
const spawnSync = cp.spawnSync;
cp.spawnSync = (command, args, options) => {
  if (command === 'docker' && args?.[0] === 'run' && args.some(a => a.endsWith(':/out:rw'))) {
    fs.appendFileSync(process.env.SPAWN_SPY, JSON.stringify({ timeout: options?.timeout }) + '\\n');
  }
  return spawnSync(command, args, options);
};
syncBuiltinESMExports();
`);
    const spawns = runId => fs.readFileSync(path.join(tmp, `spawns-${runId}.jsonl`), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const host = (mode, runId) => spawnSync(process.execPath, ['--no-warnings', '--import', pathToFileURL(spy).href,
      path.join(ROOT, 'scripts/run-host.mjs')], {
      encoding: 'utf8', env: { ...process.env, PATH: `${tmp}:${process.env.PATH}`, FAKE_MODE: mode,
        COPILOT_EVAL_PAT: 'github_pat_' + 'a'.repeat(75), EVAL_INPUT_SHA: git('rev-parse', 'HEAD'), PLUGIN_SOURCE: src,
        EVAL_RESULTS_ROOT: root, GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: '1', GITHUB_OUTPUT: '', GITHUB_STEP_SUMMARY: '',
        EVAL_TASK: 'smoke', EVAL_TRIAL: '1', EVAL_ARM: 'test', EVAL_PREFLIGHT: '', FAKE_VICTIM: path.join(tmp, 'victim'),
        SPAWN_SPY: path.join(tmp, `spawns-${runId}.jsonl`) } });
    fs.writeFileSync(path.join(tmp, 'victim'), 'untouched');
    const read = (runId, trial, file) => JSON.parse(fs.readFileSync(path.join(root, `${runId}-1`, trial, file), 'utf8'));

    check({ host, read, root, plugin: path.join(src, 'plugin'), tmp, oracle, spawns });
  } finally {
    if (ownOracle) fs.rmSync(oracle, { force: true });
    // Other test files run in parallel and may have their own oracle results in the folder: remove it only if empty.
    if (ownDir) {
      try { fs.rmdirSync(path.dirname(oracle)); }
      catch (error) { if (!['ENOTEMPTY', 'EEXIST', 'ENOENT'].includes(error.code)) throw error; }
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test('the host retries an infra stop once with the shared caps and keeps both attempts; unknown spend is not retried', () => withHost(({ host, read, root, tmp, oracle, spawns }) => {
    const run = host('spent', '30001');
    assert.equal(run.status, 1, run.stderr);
    const first = read('30001', 'test-smoke-1', 'results.json'), second = read('30001', 'test-smoke-1-retry', 'results.json');
    for (const trial of ['test-smoke-1', 'test-smoke-1-retry']) {
      assert.equal(read('30001', trial, 'oracle-at-launch.json'), false, `${trial}: oracle.json was visible in /out at launch`);
      assert.equal(fs.readFileSync(path.join(root, '30001-1', trial, 'oracle.json'), 'utf8'), fs.readFileSync(oracle, 'utf8'));
    }
    assert.equal(fs.readFileSync(path.join(tmp, 'victim'), 'utf8'), 'untouched', 'the host wrote through a container link');
    assert.deepEqual(read('30001', 'test-smoke-1', 'caps-seen.json'), { attempt: 1, caps: { budgetUsd: 15, timeoutSeconds: 2700 } });
    // The host's clock: the fake Docker run takes about a second, not the 600 s its run-result claims.
    const { caps: retryCaps } = read('30001', 'test-smoke-1-retry', 'caps-seen.json');
    const used = 2700 - retryCaps.timeoutSeconds;
    assert.ok(used >= 1 && used <= 60, `the retry's time cap left ${retryCaps.timeoutSeconds} s`);
    assert.deepEqual(read('30001', 'test-smoke-1-retry', 'caps-seen.json'), { attempt: 2, caps: { budgetUsd: 13, timeoutSeconds: 2700 - used } });
    // Each attempt's Docker run is stopped at its own caps' time plus the pad: the retry's are the reduced ones.
    assert.deepEqual(spawns('30001').map(s => s.timeout), [(2700 + HOST_TIMEOUT_PAD_SECONDS) * 1000,
      (2700 - used + HOST_TIMEOUT_PAD_SECONDS) * 1000]);
    assert.deepEqual([first.attempt.number, first.attempt.final, first.attempt.retry, first.attempt.countedUsd], [1, false, 'test-smoke-1-retry', 2]);
    assert.deepEqual([second.attempt.number, second.attempt.final, second.attempt.retryOf], [2, true, 'test-smoke-1']);
    assert.deepEqual(second.attempt.previous, { trial: 'test-smoke-1', status: 'infra_error', termination: 'infra_error',
      infraErrors: first.infraErrors, countedUsd: 2, hostSeconds: used });
    assert.equal(second.identity.retryPolicy, 'infra-once-shared-caps-v3');
    assert.equal(fs.readdirSync(path.join(root, '30001-1')).filter(d => d.startsWith('test-')).length, 2, 'never a third attempt');
    assert.match(run.stdout, new RegExp(`### smoke, trial 1, test, attempt 1 \\(retried\\)[\\s\\S]*\\*\\*Attempt 1, retried:\\*\\* infra_error after \\$2 and ${used} s`));
    assert.match(run.stdout, new RegExp(`### smoke, trial 1, test, attempt 2 \\(retry\\)[\\s\\S]*shared caps left: \\$13\\.0000 and ${2700 - used} s, ` +
      `after attempt 1 \\(infra_error\\) counted \\$2\\.0000 and used ${used} s of attempt time`));

    const unknown = host('unknown', '30002');
    assert.equal(unknown.status, 1, unknown.stderr);
    const only = read('30002', 'test-smoke-1', 'results.json');
    assert.deepEqual([only.attempt.final, only.attempt.retry], [true, null]);
    assert.match(only.attempt.retryDecision, /spend is unknown \(session s1 usage is without an event log\)/);
    assert.equal(fs.existsSync(path.join(root, '30002-1', 'test-smoke-1-retry')), false);
    assert.match(unknown.stdout, /\*\*Not retried:\*\* the first attempt's spend is unknown/);
}));

test('review IR1: a graded result is kept when retry accounting cannot read the evidence', () => withHost(({ host, read, root }) => {
    // Review IR1: unreadable accounting evidence never replaces a graded result.
    const graded = host('violation', '30003');
    assert.equal(graded.status, 1, graded.stderr);
    const kept = read('30003', 'test-smoke-1', 'results.json');
    assert.equal(kept.termination, 'agent_error');
    assert.equal(kept.violations, 1);
    assert.equal(kept.trace.checks.selection.status, 'fail');
    assert.match(kept.attempt.retryDecision, /agent agent_error is a graded failure/);
    assert.equal(fs.existsSync(path.join(root, '30003-1', 'test-smoke-1', 'host-error.log')), false);
    const infraKept = host('garbled', '30004');
    const noRetry = read('30004', 'test-smoke-1', 'results.json');
    assert.equal(noRetry.termination, 'infra_error');
    assert.ok(Object.keys(noRetry.trace.checks).length > 0, 'the graded trace is kept');
    assert.match(noRetry.attempt.retryDecision, /spend is unknown \(accounting evidence unreadable/);
    assert.equal(fs.existsSync(path.join(root, '30004-1', 'test-smoke-1-retry')), false, infraKept.stderr);
}));

test('a signaled driver remains a failed paired trial, including after offline regrading', () => withHost(({ host, read, root, plugin, tmp }) => {
  for (const [i, signal] of ['SIGKILL', 'SIGTERM'].entries()) {
    const runId = `3010${i}`, run = host(signal, runId);
    const dir = path.join(root, `${runId}-1`, 'test-smoke-1');
    assert.equal(run.status, 1, run.stderr);
    const result = read(runId, 'test-smoke-1', 'results.json');
    assert.equal(result.status, 'failed');
    assert.equal(result.termination, 'driver_interrupted');
    assert.equal(result.passed, false);
    assert.equal(result.attempt.final, true);
    assert.equal(result.violations, signal === 'SIGTERM' ? 1 : 0, 'keep validated violations when a trace was exported');
    assert.match(result.driverFailure.reason, new RegExp(signal));
    assert.match(run.stdout, new RegExp(`Trial failed[^\\n]+${signal}`));
    assert.deepEqual(read(runId, 'test-smoke-1', 'driver-exit.json'),
      { schema: 1, exitCode: null, signal, runResultExists: signal === 'SIGTERM' });
    assert.match(fs.readFileSync(path.join(dir, 'container.log'), 'utf8'), /^Trial driver ended by a signal\.$/m);
    assert.match(fs.readFileSync(path.join(dir, 'MANIFEST.sha256'), 'utf8'), /^[0-9a-f]{64}  driver-exit\.json$/m);
    const baseline = { task: result.task, trial: result.trial, scorer: result.scorer, identity: result.identity,
      status: 'complete', passed: true, violations: 0, wallSeconds: 100, costUsd: 1, split: result.split,
      observed: { rootModels: ['observed model'], rootEfforts: ['medium'], runtimeVersions: ['2'] } };
    const comparison = compare([baseline], [result]);
    assert.equal(comparison.pairs, 1);
    assert.equal(comparison.infra.candidate, 0);
    assert.equal(comparison.decision, 'absolute_gate_failed');
    assert.deepEqual(comparison.taskGates, [{ task: 'smoke', k: 1, pass: 0, passK: false, passed: false }]);
    assert.match(comparison.driverFailures.candidate[0].reason, new RegExp(signal));
    assert.equal(compare([result], [baseline]).pairs, 1, 'a baseline failure is not dropped either');

    const output = path.join(tmp, `regraded-${signal}`);
    const grade = spawnSync(process.execPath, ['--no-warnings', path.join(ROOT, 'scripts/grade.mjs'),
      dir, 'smoke', plugin, output], { encoding: 'utf8' });
    assert.equal(grade.status, 0, grade.stderr);
    const regraded = JSON.parse(fs.readFileSync(path.join(output, 'results.json'), 'utf8'));
    assert.deepEqual(regraded, result);
  }
}));

test('unverified driver exits fail closed, but a Docker launch error and a known ordinary exit do not', () => withHost(({ host, read, root }) => {
  const cases = [
    ['unknown-exit', 'failed', /could not verify.*137/i],
    ['unknown-exit-record', 'failed', /could not verify.*137/i],
    ['signal-no-record', 'failed', /ended by a signal/],
    ['docker-start-error', 'infra_error'],
    ['exit-no-export', 'infra_error'],
    ['normal-137', 'credential_missing'],
  ];
  for (const [i, [mode, status, reason]] of cases.entries()) {
    const runId = `3020${i}`, run = host(mode, runId);
    assert.equal(run.status, 1, run.stderr);
    const result = read(runId, 'test-smoke-1', 'results.json');
    assert.equal(result.status, status, mode);
    if (reason) assert.match(result.driverFailure.reason, reason);
    else assert.equal(result.driverFailure, undefined, mode);
    if (mode === 'signal-no-record') assert.equal(fs.readFileSync(path.join(root, `${runId}-1/test-smoke-1/driver-exit.json`), 'utf8'), 'existing evidence');
  }
}));
