import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { attemptRow, buildRecord, checkedRecord, secretState, setupOutcome, trialRows } from '../lib/run-record.mjs';
import { validateRecord } from '../lib/report-schema.mjs';
import { requestedTasks, writeFact } from '../lib/run-facts.mjs';
import { parseInputs } from '../lib/gate.mjs';
import { MIN_FREE_BYTES } from '../lib/run-checks.mjs';
import { checkNames, environment, gate, holdoutSha, marker, pinSha, record, runId, scratch, sha } from './fixtures/report/synthetic.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const digest = `sha256:${'d'.repeat(64)}`;
const ATTEMPT = '2';

function trialEnv(overrides = {}) {
  return { EVAL_KEY: 'smoke_1', EVAL_MODE: 'trials', EVAL_TASKS: 'smoke', EVAL_RUN_ID: runId, EVAL_RUN_ATTEMPT: ATTEMPT,
    EVAL_INPUT_SHA: sha, EVAL_PIN_SHA: pinSha, EVAL_HOLDOUT_SHA: holdoutSha, EVAL_BASELINE: 'false', ...overrides };
}
const checkEnv = () => trialEnv({ EVAL_KEY: 'check', EVAL_MODE: 'check', EVAL_TASKS: 'smoke,roman-duration' });
const contextOf = env => ({ gate: { inputs: { sha, mode: env.EVAL_MODE, tasks: env.EVAL_TASKS.split(','),
  baseline: env.EVAL_BASELINE === 'true' }, keys: [env.EVAL_KEY] }, runId, runAttempt: Number(ATTEMPT), pinSha, holdoutSha });

// A run-host results.json for the synthetic row, with free text (which may hold hidden or model output) in the fields
// that a record must never copy.
function hostResult({ number = 1, final = true, ...overrides } = {}) {
  const row = record().attempts[0];
  return { schema: 1, ...row, identity: { ...row.identity, note: marker },
    trace: { ...row.trace, checks: { example: { status: 'pass', detail: marker } }, notes: [marker] },
    hidden: { ...row.hidden, output: marker }, infraErrors: [marker], evidenceNotes: [marker],
    driver: { reason: 'done', error: marker }, app: { version: marker }, credential: 'present',
    attempt: { number, final, policy: 'retry-v1', retryDecision: marker }, ...overrides };
}
function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-run-record-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const facts = path.join(dir, 'facts'), results = path.join(dir, 'results');
  const put = (name, value) => {
    const file = path.join(results, `${runId}-${ATTEMPT}`, name, 'results.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  };
  writeFact(facts, 'stage', { hiddenDigest: digest });
  writeFact(facts, 'image', { failure: null, digest, config: digest, afterPullBytes: 9e9, mismatchRefused: true });
  writeFact(facts, 'disk', { freeBytes: 8e9 });
  return { dir, facts, results, put };
}
const ran = { stage: 'success', image: 'success', network: 'success', oracle: 'success', trial: 'success', disk: 'success',
  evidence: 'success' };

test('the run job builds a record the report job accepts, and no free text reaches the comment', t => {
  const w = workspace(t);
  w.put('candidate-smoke-1', hostResult());
  const out = path.join(w.dir, 'out'), summary = path.join(w.dir, 'summary.md');
  const build = spawnSync(process.execPath, [path.join(ROOT, 'scripts/run-record.mjs'), 'build', '--facts', w.facts,
    '--results', w.results, '--out', out], { env: { ...process.env, ...trialEnv(), EVAL_STEP_OUTCOMES: JSON.stringify(ran),
    GITHUB_STEP_SUMMARY: summary }, encoding: 'utf8' });
  assert.equal(build.status, 0, build.stderr);
  const bytes = fs.readFileSync(path.join(out, 'record.json'), 'utf8');
  const built = JSON.parse(bytes);
  assert.ok(validateRecord(built, contextOf(trialEnv())));
  assert.deepEqual({ ...built, attempts: undefined }, { ...record('smoke', Number(ATTEMPT)), attempts: undefined,
    disk: { afterPullBytes: 9e9, afterTrialBytes: 8e9 } });
  assert.deepEqual(built.attempts, record().attempts);
  assert.ok(!bytes.includes('WM_MARKER') && !fs.readFileSync(summary, 'utf8').includes('WM_MARKER'));

  const f = scratch(t), g = gate({ selected: ['smoke'] });
  f.put(built);
  const report = spawnSync(process.execPath, [path.join(ROOT, 'scripts/report.mjs'), 'build', '--records', f.records,
    '--holdout', f.holdout, '--out', f.out], { env: { ...process.env, ...environment(g), GITHUB_STEP_SUMMARY: '' }, encoding: 'utf8' });
  assert.equal(report.status, 0, report.stderr);
  const run = JSON.parse(fs.readFileSync(path.join(f.out, 'run.json'), 'utf8'));
  assert.deepEqual([run.outcome, run.trials[0].outcome], ['complete', 'complete']);
  for (const name of fs.readdirSync(f.out)) assert.ok(!fs.readFileSync(path.join(f.out, name), 'utf8').includes('WM_MARKER'), name);
});

test('a check record takes each check from its step outcome and its fact', t => {
  const w = workspace(t), env = checkEnv();
  writeFact(w.facts, 'network', { host: 'pass', container: 'pass', ipv6: 'pass' });
  writeFact(w.facts, 'memory', { passed: true, oomKilled: true, hostOom: false, maxLagMs: 140 });
  writeFact(w.facts, 'markers', { passed: true });
  writeFact(w.facts, 'oracle', { tasks: { smoke: 'pass', 'roman-duration': 'pass' }, passed: true });
  writeFact(w.facts, 'secret', { state: 'valid' });
  writeFact(w.facts, 'plumbing', { passed: true });
  const all = { ...ran, memory: 'success', markers: 'success', plumbing: 'success' };
  const passed = checkedRecord(buildRecord({ env, facts: w.facts, outcomes: all, resultsRoot: w.results, runner: 'arm64/4/16' }), env);
  assert.equal(passed.outcome, 'check_passed');
  assert.deepEqual(Object.keys(passed.checks), checkNames);
  assert.deepEqual([passed.secret, passed.runner, passed.memory.maxLagMs], ['valid', 'arm64/4/16', 140]);

  // A failed network step can still have passed some of its checks; skipped steps are not_run; a passing step without
  // a passing fact fails; a missing secret fact is absent; a check record never carries free text from a fact.
  writeFact(w.facts, 'network', { host: 'pass', container: 'fail', ipv6: marker });
  writeFact(w.facts, 'markers', { passed: 'yes' });
  fs.rmSync(path.join(w.facts, 'secret.json'));
  writeFact(w.facts, 'oracle', { tasks: { smoke: 'pass', 'roman-duration': marker }, passed: false });
  const failed = checkedRecord(buildRecord({ env, facts: w.facts, resultsRoot: w.results, runner: 'arm64/4/16',
    outcomes: { ...all, network: 'failure', oracle: 'failure', memory: 'skipped', plumbing: 'cancelled' } }), env);
  assert.deepEqual([failed.checks.network_host, failed.checks.network_container, failed.checks.network_ipv6], ['pass', 'fail', 'fail']);
  assert.deepEqual([failed.checks.memory, failed.checks.credential_plumbing, failed.checks.markers], ['not_run', 'not_run', 'fail']);
  assert.deepEqual([failed.secret, failed.oracle['roman-duration'], failed.outcome], ['absent', 'fail', 'check_failed']);
  assert.ok(!JSON.stringify(failed).includes('WM_MARKER'));

  writeFact(w.facts, 'image', { failure: 'image_mismatch', digest, config: null, afterPullBytes: 9e9, mismatchRefused: true });
  writeFact(w.facts, 'disk', { freeBytes: MIN_FREE_BYTES - 1 });
  const image = checkedRecord(buildRecord({ env, facts: w.facts, resultsRoot: w.results, runner: 'arm64/4/16',
    outcomes: { ...all, image: 'failure' } }), env);
  assert.deepEqual([image.checks.image_pull, image.checks.image_config, image.checks.image_mismatch_refused, image.checks.disk],
    ['pass', 'fail', 'pass', 'fail']);
  assert.deepEqual(image.image, { digest, config: null });
});

test('a trial without valid rows ends on its first failed setup step', t => {
  assert.equal(setupOutcome({ stage: 'failure', image: 'failure' }, { failure: 'image_mismatch' }), 'stage_failed');
  assert.equal(setupOutcome({ stage: 'success', image: 'failure', network: 'failure' }, { failure: 'image_mismatch' }), 'image_mismatch');
  assert.equal(setupOutcome({ stage: 'success', image: 'failure' }, null), 'image_unavailable');
  assert.equal(setupOutcome({ stage: 'success', image: 'success', network: 'failure', oracle: 'failure' }, null), 'network_check_failed');
  assert.equal(setupOutcome({ stage: 'success', image: 'success', network: 'success', oracle: 'failure' }, null), 'oracle_failed');
  assert.equal(setupOutcome({ stage: 'success', image: 'success', network: 'success', oracle: 'success', trial: 'failure' }, null), 'host_error');

  const w = workspace(t), env = trialEnv();
  const skipped = checkedRecord(buildRecord({ env, facts: w.facts, resultsRoot: w.results,
    outcomes: { ...ran, network: 'failure', oracle: 'skipped', trial: 'skipped' } }), env);
  assert.deepEqual([skipped.outcome, skipped.network, skipped.attempts], ['network_check_failed', 'fail', []]);

  // A failed recheck skips every protected step: the trial is incomplete (host_error), and a check job runs no check
  // but disk.
  const none = { recheck: 'failure', stage: 'skipped', image: 'skipped', network: 'skipped', oracle: 'skipped', trial: 'skipped',
    disk: 'success', evidence: 'success' };
  const refused = checkedRecord(buildRecord({ env, facts: w.facts, resultsRoot: w.results, outcomes: none }), env);
  assert.deepEqual([refused.outcome, refused.network, refused.attempts], ['host_error', 'not_run', []]);
  const cenv = checkEnv(), check = checkedRecord(buildRecord({ env: cenv, facts: w.facts, resultsRoot: w.results, runner: 'arm64/4/16',
    outcomes: { ...none, memory: 'skipped', markers: 'skipped', plumbing: 'skipped' } }), cenv);
  assert.equal(check.outcome, 'check_failed');
  assert.deepEqual(Object.entries(check.checks).filter(([, v]) => v !== 'not_run').map(([k]) => k), ['disk']);
});

test('the gate, staging, the oracle and the record share one task grammar and the gate\'s canonical list', t => {
  const w = workspace(t);
  for (const input of ['smoke, roman-duration', ' smoke ', 'a--b', 'a-', '-a', 'a'.repeat(63), 'a'.repeat(64), 'smoke,smoke', 'x1-y2,z']) {
    const { tasks } = parseInputs({ EVAL_INPUT_TASKS: input }).inputs;
    if (tasks === null) { assert.throws(() => requestedTasks(input), /Invalid EVAL_TASKS/, input); continue; }
    // The run job gets the gate's list, comma-joined; every consumer reads the same ids from it.
    assert.deepEqual(requestedTasks(tasks.join(',')), tasks, input);
    const env = { ...checkEnv(), EVAL_TASKS: tasks.join(',') };
    const built = checkedRecord(buildRecord({ env, facts: w.facts, resultsRoot: w.results, outcomes: ran, runner: 'arm64/4/16' }), env);
    assert.deepEqual(Object.keys(built.oracle), tasks, input);
  }
  // Consumers don't trim: anything but the canonical list is refused before the record is built.
  for (const raw of ['smoke, roman-duration', ' smoke', 'smoke,']) {
    assert.throws(() => requestedTasks(raw), /Invalid EVAL_TASKS/, raw);
    assert.throws(() => buildRecord({ env: { ...checkEnv(), EVAL_TASKS: raw }, facts: w.facts, resultsRoot: w.results, outcomes: ran }),
      /Invalid EVAL_TASKS/, raw);
  }
});

test('a check job saves its record, then fails when the outcome is check_failed', t => {
  const w = workspace(t), out = path.join(w.dir, 'out');
  writeFact(w.facts, 'disk', { freeBytes: MIN_FREE_BYTES - 1 });
  const build = spawnSync(process.execPath, [path.join(ROOT, 'scripts/run-record.mjs'), 'build', '--facts', w.facts,
    '--results', w.results, '--out', out], { env: { ...process.env, ...checkEnv(), EVAL_STEP_OUTCOMES: JSON.stringify(ran),
    GITHUB_STEP_SUMMARY: '' }, encoding: 'utf8' });
  assert.equal(build.status, 1, build.stderr);
  const saved = JSON.parse(fs.readFileSync(path.join(out, 'record.json'), 'utf8'));
  assert.deepEqual([saved.outcome, saved.checks.disk], ['check_failed', 'fail']);
});

test('the secret step gives the trial step only a state, never the value', t => {
  const w = workspace(t);
  for (const [value, state] of [[`github_pat_${'a'.repeat(75)}`, 'valid'], ['ghp_malformed_value', 'invalid'], ['', 'absent']]) {
    const output = path.join(w.dir, `output-${state}`);
    const run = spawnSync(process.execPath, [path.join(ROOT, 'scripts/run-record.mjs'), 'secret', '--facts', w.facts],
      { env: { ...process.env, COPILOT_EVAL_PAT: value, GITHUB_OUTPUT: output }, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(fs.readFileSync(output, 'utf8'), `state=${state}\n`);
    const printed = run.stdout + run.stderr;
    if (value) assert.ok(!printed.includes(value), state);
    assert.equal(/^::warning::/m.test(printed), state === 'invalid', state);
  }
});

test('attempt rows must form the retry sequence run-host writes', t => {
  const w = workspace(t), key = { runId, runAttempt: ATTEMPT, task: 'smoke', trial: 1 };
  w.put('candidate-smoke-1', hostResult({ final: false, status: 'infra_error', termination: 'driver_failed', infraClass: 'runtime' }));
  assert.equal(trialRows(w.results, key), null, 'a non-final attempt needs its retry');
  w.put('candidate-smoke-1-retry', hostResult({ number: 2 }));
  assert.deepEqual(trialRows(w.results, key).map(r => [r.attempt.number, r.attempt.final, r.status]),
    [[1, false, 'infra_error'], [2, true, 'complete']]);
  w.put('candidate-smoke-1', hostResult());
  assert.equal(trialRows(w.results, key), null, 'a final attempt has no retry');
  w.put('candidate-smoke-1', hostResult({ final: false }));
  w.put('candidate-smoke-1-retry', '{not json');
  assert.equal(trialRows(w.results, key), null);
  for (const bad of [{ task: 'roman-duration' }, { trial: 2 }, { status: marker }, { identity: { identityVersion: 3 } }])
    assert.equal(attemptRow(hostResult(bad), { task: 'smoke', trial: 1 }), null, JSON.stringify(bad));

  const env = trialEnv();
  w.put('candidate-smoke-1', hostResult({ final: false }));
  const broken = checkedRecord(buildRecord({ env, facts: w.facts, resultsRoot: w.results, outcomes: { ...ran, trial: 'failure' } }), env);
  assert.deepEqual([broken.outcome, broken.attempts], ['host_error', []]);
});

test('credential_missing, an interrupted driver and a host error each make a valid row', t => {
  const w = workspace(t), env = trialEnv(), build = () => checkedRecord(buildRecord({ env, facts: w.facts, resultsRoot: w.results,
    outcomes: { ...ran, trial: 'failure' } }), env);
  const identity = { ...record().attempts[0].identity, credentialType: 'absent' };
  w.put('candidate-smoke-1', { schema: 1, task: 'smoke', trial: 1, identity, status: 'credential_missing', passed: false,
    credential: 'absent', app: { error: marker }, costUsd: null });
  const missing = build();
  assert.deepEqual([missing.outcome, missing.attempts[0].termination, missing.attempts[0].attempt], ['credential_missing',
    'credential_missing', { number: 1, final: true }]);
  assert.equal(attemptRow({ schema: 1, task: 'smoke', trial: 1, identity, status: 'credential_missing', attempt: { number: 2, final: true } },
    { task: 'smoke', trial: 1 }), null);

  w.put('candidate-smoke-1', hostResult({ status: 'failed', termination: 'driver_interrupted', passed: false,
    driverFailure: { reason: marker, stack: marker } }));
  assert.deepEqual(build().attempts[0].driverFailure, { reason: 'driver_interrupted' });

  w.put('candidate-smoke-1', { schema: 1, task: 'smoke', trial: 1, identity: record().attempts[0].identity, status: 'infra_error',
    passed: false, infraErrors: [marker], costUsd: null, wallSeconds: null, violations: null, trace: { complete: false, checks: {} },
    attempt: { number: 1, final: true, retryDecision: marker } });
  const host = build();
  assert.deepEqual([host.outcome, host.attempts[0].trace, host.attempts[0].violations], ['infra_error', null, null]);
  assert.ok(!JSON.stringify([missing, host]).includes('WM_MARKER'));
});

test('a record over the size limit falls back to its setup code with no rows', t => {
  const w = workspace(t), env = trialEnv();
  w.put('candidate-smoke-1', hostResult({ observed: { rootModels: Array(20000).fill('claude-opus-5.5'), rootEfforts: ['medium'],
    runtimeVersions: ['1.0.115'] } }));
  const record = buildRecord({ env, facts: w.facts, resultsRoot: w.results, outcomes: ran });
  assert.equal(record.attempts.length, 1);
  const checked = checkedRecord(record, env);
  assert.deepEqual([checked.outcome, checked.attempts], ['host_error', []]);
  assert.throws(() => checkedRecord({ ...checked, inputSha: pinSha }, env), /The run record is invalid/);
});

test('the secret state never returns the value', () => {
  const value = `github_pat_${'a'.repeat(75)}`;
  assert.equal(secretState(value), 'valid');
  assert.equal(secretState(undefined), 'absent');
  assert.equal(secretState('  '), 'absent');
  assert.equal(secretState('ghp_classic'), 'invalid');
});
