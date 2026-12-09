import test from 'node:test';
import assert from 'node:assert/strict';
import { compare } from '../lib/statistics.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { ROOT, taskConfig } from '../lib/tasks.mjs';
import { scorer } from '../lib/evidence.mjs';
import { retainTrial } from '../lib/retention.mjs';

const identity = { identityVersion: 3, app: 'pin', container: 'sha256:config', inputs: 'hash', runner: 'D4ps_v5', caps: '15/2700' };
const scorerId = '0123456789abcdef:fedcba9876543210';
const result = (task, trial, seconds, extra = {}) => ({ task, trial, identity, status: 'complete',
  split: 'regression', passed: true, violations: 0, wallSeconds: seconds, costUsd: 1, scorer: scorerId, ...extra });

test('paired clustered ratios and declared margins decide the comparison', () => {
  const b = ['a', 'b', 'c', 'd', 'e', 'f'].flatMap(t => [result(t, 1, 100), result(t, 2, 200)]);
  const c = ['a', 'b', 'c', 'd', 'e', 'f'].flatMap(t => [result(t, 1, 120), result(t, 2, 240)]);
  const out = compare(b, c, { samples: 1000, margin: 0.15 });
  assert.ok(Math.abs(out.time.ratio - 1.2) < 1e-10);
  assert.equal(out.decision, 'unacceptably_slower');
  assert.equal(compare(b, b, { samples: 1000 }).decision, 'non_inferior');
});

test('invalid pairing and incomparable runtime identities are rejected', () => {
  const b = [result('a', 1, 100), result('b', 1, 100)];
  assert.throws(() => compare(b, [b[0]]), /pair/i);
  assert.throws(() => compare(b, [b[0], { ...b[1], identity: { ...identity, app: 'different' } }]), /identity/i);
});

test('invariant and task pass gates take precedence; infra errors are excluded, not failures', () => {
  const b = ['a', 'b'].flatMap(t => [1, 2, 3].map(i => result(t, i, 100)));
  const c = b.map(r => ({ ...r, wallSeconds: 50 }));
  c[0].violations = 1;
  assert.equal(compare(b, c).decision, 'absolute_gate_failed');
  c[0].violations = 0; c[0].passed = false; c[1].passed = false;
  assert.equal(compare(b, c).decision, 'absolute_gate_failed');
  c[0] = { ...b[0], status: 'infra_error' }; c[1].passed = true;
  const out = compare(b, c);
  assert.equal(out.infra.candidate, 1);
  assert.equal(out.pairs, 5);
});

test('comparison CLI reads complete baseline and candidate runs directly from runner retention', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-compare-'));
  try {
    const root = path.join(tmp, 'results'), source = path.join(tmp, 'source');
    fs.mkdirSync(source);
    for (const runId of ['100-1', '200-1']) for (const task of ['a', 'b']) {
      const costUsd = runId === '200-1' && task === 'b' ? null : 1;
      fs.writeFileSync(path.join(source, 'results.json'), JSON.stringify(result(task, 1, 100, { costUsd })));
      retainTrial(root, runId, `candidate-${task}-1`, source);
    }
    const settings = path.join(tmp, 'experiment.json');
    fs.writeFileSync(settings, '{"samples":1000}');
    const run = spawnSync(process.execPath, [path.join(ROOT, 'scripts/compare.mjs'),
      path.join(root, '100-1'), path.join(root, '200-1'), settings], { encoding: 'utf8' });
    const output = JSON.parse(run.stdout);
    assert.equal(output.decision, 'inconclusive');
    assert.equal(output.pairs, 2);
    assert.equal(output.costExcludedPairs, 1);
    assert.match(run.stderr, /Cost comparison excluded 1 of 2 pair\(s\) with incomplete cost; correctness and time include them\./);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('validated failures cannot disappear through an infra label', () => {
  const b = ['a', 'b', 'c', 'd', 'e', 'f'].map(t => result(t, 1, 100));
  const c = b.map(r => ({ ...r }));
  c[0] = { ...c[0], status: 'infra_error', violations: 3 };
  assert.equal(compare(b, c).decision, 'absolute_gate_failed');
  c[0].violations = 0;
  c[0].trace = { checks: { root_model: { status: 'fail' } } };
  assert.equal(compare(b, c).decision, 'absolute_gate_failed');
});

test('the absolute invariant gate is candidate-only, while baseline violations remain reported', () => {
  const c = ['a', 'b', 'c', 'd', 'e', 'f'].map(t => result(t, 1, 100));
  const b = c.map(r => ({ ...r, violations: 3, trace: { complete: false } }));
  const out = compare(b, c);
  assert.equal(out.decision, 'non_inferior');
  assert.equal(out.violationCounts.baseline, 18);
  assert.equal(out.violationCounts.candidate, 0);
});

test('infra pairs are excluded before identity checks, and only experimental fields define identity', () => {
  const b = Array.from({ length: 8 }, (_, i) => result(`t${i}`, 1, 100));
  const c = b.map(r => ({ ...r, identity: { ...identity, annotation: 'not an experimental setting' } }));
  c[0] = { task: 't0', trial: 1, status: 'infra_error', identity: { app: 'boot never finished' } };
  assert.equal(compare(b, c).decision, 'non_inferior');
  b[0] = { ...b[0], status: 'infra_error', identity: undefined };
  assert.doesNotThrow(() => compare(b, c));
  c[1] = { ...c[1], observed: { runtimeVersions: ['drift'] } };
  assert.throws(() => compare(b, c), /identity mismatch/i);
});

test('a failed driver with missing observations stays paired without weakening observed or configured identity checks', () => {
  const b = ['a', 'b', 'c', 'd', 'e', 'f'].flatMap(task => [1, 2].map(trial => result(task, trial, 100,
    { observed: { rootModels: ['model'], rootEfforts: ['medium'], runtimeVersions: ['1'] } })));
  const c = b.slice();
  c[0] = { ...c[0], status: 'failed', termination: 'driver_interrupted', driverFailure: { reason: 'Driver was interrupted' },
    passed: false, wallSeconds: null, costUsd: null, trace: { complete: false, checks: {} },
    observed: { rootModels: ['model'], rootEfforts: [], runtimeVersions: [] } };
  const comparison = compare(b, c);
  assert.equal(comparison.pairs, 12);
  assert.equal(comparison.costPairs, 11);
  assert.equal(comparison.decision, 'inconclusive');
  assert.equal(comparison.reason, 'incomplete_metrics');
  assert.equal(comparison.taskGates[0].pass, 1);
  c[0].observed.rootModels = ['different model'];
  assert.throws(() => compare(b, c), /identity mismatch/i);
  c[0].observed.rootModels = [];
  c[0].identity = { ...identity, launch: 'different launch' };
  assert.throws(() => compare(b, c), /identity mismatch/i);
});

test('two task clusters cannot produce a decision interval', () => {
  const b = ['a', 'b'].map(t => result(t, 1, 100));
  const out = compare(b, b);
  assert.equal(out.decision, 'inconclusive');
  assert.equal(out.reason, 'insufficient_task_clusters');
  assert.equal(out.time.ci, null);
  assert.equal(out.cost.ci, null);
  assert.throws(() => compare(b, b, { minTasks: 2 }), /minimum|settings/i);
});

test('cost, infrastructure imbalance and overlapping time intervals have distinct outcomes', () => {
  const b = Array.from({ length: 8 }, (_, i) => result(`t${i}`, 1, 100));
  assert.equal(compare(b, b.map(r => ({ ...r, costUsd: 2 }))).decision, 'cost_guardrail_failed');
  assert.equal(compare(b, b.map((r, i) => i < 3 ? { ...r, status: 'infra_error' } : r)).decision, 'invalid_infra_imbalance');
  assert.equal(compare(b, b.map((r, i) => ({ ...r, wallSeconds: i < 4 ? 90 : 150 }))).decision, 'inconclusive');
});

test('a timed-out row with unknown cost stays in k and time, leaves only the cost comparison, and cannot pass', () => {
  const b = ['a', 'b', 'c', 'd', 'e', 'f'].flatMap(t => [1, 2, 3].map(i => result(t, i, 100)));
  const c = b.map(r => ({ ...r }));
  c[0] = { ...c[0], passed: false, wallSeconds: 2700, costUsd: null };
  const out = compare(b, c);
  assert.equal(out.decision, 'inconclusive');
  assert.equal(out.reason, 'overlapping_interval');
  assert.equal(out.pairs, 18);
  assert.equal(out.costPairs, 17);
  assert.equal(out.costExcludedPairs, 1);
  assert.ok(out.time.ratio > 1.2);
  assert.equal(out.taskGates[0].k, 3);
  assert.equal(out.taskGates[0].pass, 2);
});

test('a trial with a shutdown-cancelled compaction counts for correctness and time but not cost', () => {
  const b = ['a', 'b', 'c', 'd', 'e', 'f'].flatMap(t => [result(t, 1, 100), result(t, 2, 100)]);
  const c = b.map(r => ({ ...r }));
  c[0] = { ...c[0], wallSeconds: 300, costUsd: null, costStatus: 'incomplete_shutdown_cancel', costLowerBoundUsd: 0.9 };
  const out = compare(b, c, { samples: 1000 });
  assert.equal(out.costExcludedPairs, 1);
  assert.equal(out.costTasks, 6);
  assert.ok(out.time.ratio > 1, 'its slower time still counts');
  assert.equal(out.cost.ratio, 1);
  assert.equal(out.taskGates[0].k, 2);
  c[1] = { ...c[1], costUsd: null };
  const thin = compare(b, c, { samples: 1000 });
  assert.equal(thin.costTasks, 5);
  assert.equal(thin.decision, 'inconclusive');
  assert.equal(thin.reason, 'insufficient_cost_clusters');
});

test('every graded row must name the same scoring rules, infra rows included', () => {
  const b = ['a', 'b'].map(t => result(t, 1, 100));
  const otherRules = '0123456789abcdef:1111111111111111';
  assert.throws(() => compare(b, b.map(r => ({ ...r, scorer: otherRules }))), /scoring rules/i);
  assert.throws(() => compare(b.map(({ scorer, ...r }) => r), b.map(({ scorer, ...r }) => r)), /scoring rules/i, 'both unrecorded');
  assert.throws(() => compare(b, [b[0], { ...b[1], status: 'infra_error', violations: 1, scorer: otherRules }]), /scoring rules/i);
  const task = taskConfig('roman-duration');
  assert.notEqual(scorer(task), scorer({ ...task, unit_roman: ['src/roman.js'], units: { ...task.units, roman: ['src/roman.js'] } }),
    'the task configuration the grade read is part of the rules');
});

test('matching malformed scorer IDs on graded rows are rejected as unrecorded', () => {
  for (const malformed of [
    'abc', 'abc:def', '0123456789abcdef0:fedcba9876543210', '0123456789abcdef:fedcba987654321',
    '0123456789abcdeg:fedcba9876543210', scorerId.toUpperCase(), `${scorerId}:0`,
    ` ${scorerId}`, `${scorerId} `, `${scorerId}\n`, [scorerId],
  ]) {
    const rows = [result('a', 1, 100, { scorer: malformed })];
    assert.throws(() => compare(rows, rows), /scoring rules.*unrecorded/i, JSON.stringify(malformed));
  }
});

test('a malformed scorer ID is rejected with trace checks in only one arm', () => {
  const ungraded = { task: 'a', trial: 1, status: 'infra_error', violations: null, trace: { complete: false, checks: {} } };
  const graded = { ...ungraded, scorer: 'abc:def', trace: { complete: false, checks: { root_model: { status: 'pass' } } } };
  assert.throws(() => compare([graded], [ungraded]), /scoring rules.*unrecorded/i);
  assert.throws(() => compare([ungraded], [graded]), /scoring rules.*unrecorded/i);
});

test('missing and malformed scorer IDs on ungraded rows do not block comparison', () => {
  const baseline = ['a', 'b', 'c'].map(task => result(task, 1, 100));
  const ungraded = { trial: 1, status: 'infra_error', violations: null, trace: { complete: false, checks: {} } };
  const candidate = [baseline[0], { ...ungraded, task: 'b' }, { ...ungraded, task: 'c', scorer: 'abc:def' }];
  assert.equal(compare(baseline, candidate).pairs, 1);
});

test('each task keeps its own scorer, so a real two-task comparison pairs', () => {
  const rules = Object.fromEntries(['smoke', 'roman-duration'].map(id => [id, scorer(taskConfig(id))]));
  assert.notEqual(rules.smoke, rules['roman-duration']);
  const rows = ['smoke', 'roman-duration'].flatMap(task => [1, 2, 3].map(trial => result(task, trial, 100, { scorer: rules[task] })));
  assert.doesNotThrow(() => compare(rows, rows));
  assert.throws(() => compare(rows, rows.map((r, i) => i ? r : { ...r, scorer: rules['roman-duration'] })), /scoring rules/i,
    'one task graded under two rule sets');
  for (const blank of ['', '  ']) {
    const unrecorded = rows.map(r => ({ ...r, scorer: blank }));
    assert.throws(() => compare(unrecorded, unrecorded), /scoring rules/i, `a blank scorer ${JSON.stringify(blank)}`);
  }
  const otherCode = rows.map(r => r.task === 'smoke' ? { ...r, scorer: `0000000000000000:${r.scorer.split(':')[1]}` } : r);
  assert.throws(() => compare(otherCode, otherCode), /scoring rules/i, 'two tasks graded by different grader code');
});

test('the hidden tests a regrade runs are part of the scoring rules', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-scorer-'));
  try {
    const task = taskConfig('fixture');
    fs.cpSync(path.join(task.dir, 'tests'), path.join(dir, 'tests'), { recursive: true });
    const before = scorer({ ...task, dir });
    const file = fs.readdirSync(path.join(dir, 'tests'))[0];
    fs.appendFileSync(path.join(dir, 'tests', file), '\n// changed assertion\n');
    assert.notEqual(scorer({ ...task, dir }), before);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the public fixture task is never a scored sample', () => {
  const rows = ['a', 'b', 'c', 'd', 'e', 'f'].map(t => result(t, 1, 100));
  const fixture = result('fixture', 1, 100, { split: 'fixture' });
  assert.throws(() => compare([...rows, fixture], [...rows, fixture]), /fixture task is not scored/);
  assert.throws(() => compare(rows, [...rows.slice(1), { ...rows[0], split: 'fixture' }]), /fixture task is not scored/);
});
