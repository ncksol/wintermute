import test from 'node:test';
import assert from 'node:assert/strict';
import { oracle, taskConfig, reviewKinds, verifyTree, verifyOrigin, ROOT } from '../lib/tasks.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// The scored tasks' tests and solutions are in the private holdout; the public fixture task stands in for them here.
test('the fixture task rejects its seed and accepts its reference through the hidden verifier', () => {
  const result = oracle('fixture');
  assert.equal(result.seed.passed, false);
  assert.equal(result.reference.passed, true);
  assert.equal(result.reference.tests, 2);
});

test('inside eval-run the verifier refuses host Node and needs the offline container', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-hostnode-'));
  const saved = process.env.WINTERMUTE_EVAL_RUN;
  try {
    const tree = path.join(tmp, 'tree'), tests = path.join(tmp, 'tests');
    fs.mkdirSync(tree); fs.mkdirSync(tests);
    process.env.WINTERMUTE_EVAL_RUN = '1';
    assert.throws(() => verifyTree(tree, tests, { expectedTests: 1 }), /offline verifier container/);
    assert.ok(!fs.existsSync(path.join(tree, '.hidden-tests')), 'nothing is copied before the refusal');
  } finally {
    if (saved === undefined) delete process.env.WINTERMUTE_EVAL_RUN; else process.env.WINTERMUTE_EVAL_RUN = saved;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('the candidate checkout runs nothing from the host Git config', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-checkout-config-'));
  const keys = ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0'];
  const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  try {
    const hooks = path.join(tmp, 'hooks'), marker = path.join(tmp, 'HOOK-RAN');
    fs.mkdirSync(hooks);
    fs.writeFileSync(path.join(hooks, 'post-checkout'), `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o755 });
    const repo = path.join(tmp, 'repo'), origin = path.join(tmp, 'origin.git');
    fs.cpSync(path.join(ROOT, 'tasks/fixture/environment/seed'), repo, { recursive: true });
    const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid',
      '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe' });
    git('init', '--quiet', '--initial-branch=main'); git('add', '-A'); git('commit', '--quiet', '-m', 'seed');
    execFileSync('git', ['clone', '--quiet', '--bare', repo, origin], { stdio: 'pipe' });
    Object.assign(process.env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: hooks });
    const result = verifyOrigin(origin, 'fixture');
    assert.equal(fs.existsSync(marker), false, 'the checkout ran a hook named by the host Git config');
    assert.equal(result.sha, execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim());
  } finally {
    for (const k of keys) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('a dangling .hidden-tests link in the candidate is the reserved path, and nothing is written through it', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-reserved-link-'));
  try {
    const tree = path.join(tmp, 'tree'), tests = path.join(tmp, 'tests'), outside = path.join(tmp, 'outside');
    fs.mkdirSync(tree); fs.mkdirSync(tests);
    fs.writeFileSync(path.join(tests, 'hidden.mjs'), 'import test from "node:test"; test("real", () => {});');
    fs.symlinkSync(outside, path.join(tree, '.hidden-tests'));
    assert.equal(verifyTree(tree, tests, { expectedTests: 1 }).failure, 'reserved_path');
    assert.equal(fs.existsSync(outside), false, 'the hidden tests were copied through the link');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('task input cannot escape the task collection', () => {
  assert.throws(() => taskConfig('../solution'), /task/i);
});

test('candidate stdout and exit(0) cannot forge fourteen passing hidden tests', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-forgery-'));
  try {
    const tree = path.join(tmp, 'tree'), tests = path.join(tmp, 'tests');
    fs.mkdirSync(tree); fs.mkdirSync(tests);
    fs.writeFileSync(path.join(tree, 'fake.mjs'), 'console.log("tests 14\\npass 14"); process.exit(0);');
    fs.writeFileSync(path.join(tests, 'hidden.mjs'), 'import "../fake.mjs"; import test from "node:test"; test("real", () => {});');
    const result = verifyTree(tree, tests, { expectedTests: 14 });
    assert.equal(result.passed, false);
    assert.equal(result.tests, 1);
    assert.equal(result.pass, 1);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('hanging candidate code and output overflow are graded verifier failures, not infrastructure errors', () => {
  for (const [failure, source, options] of [
    ['timeout', 'while (true) {}', { timeoutMs: 1000 }],
    ['output_limit', 'console.log("x".repeat(1024 * 1024));', { outputLimitBytes: 4096 }],
  ]) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-verifier-cap-'));
    try {
      const tree = path.join(tmp, 'tree'), tests = path.join(tmp, 'tests');
      fs.mkdirSync(tree); fs.mkdirSync(tests);
      fs.writeFileSync(path.join(tree, 'candidate.mjs'), source);
      fs.writeFileSync(path.join(tests, 'hidden.mjs'), 'import "../candidate.mjs"; import test from "node:test"; test("real", () => {});');
      const result = verifyTree(tree, tests, { expectedTests: 1, ...options });
      assert.equal(result.passed, false, failure);
      assert.equal(result.failure, failure);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
});

test('a verifier image that cannot start is infrastructure, not a candidate failure', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-verifier-start-'));
  const savedPath = process.env.PATH;
  try {
    const tree = path.join(tmp, 'tree'), tests = path.join(tmp, 'tests');
    fs.mkdirSync(tree); fs.mkdirSync(tests);
    fs.writeFileSync(path.join(tests, 'hidden.mjs'), 'import test from "node:test"; test("real", () => {});');
    fs.writeFileSync(path.join(tmp, 'docker'), '#!/bin/sh\ncase "$1" in\n' +
      'run) echo "invalid reference format" >&2; exit 125 ;;\n' +
      'rm) echo "No such container" >&2; exit 1 ;;\n*) exit 2 ;;\nesac\n', { mode: 0o700 });
    process.env.PATH = tmp;
    assert.throws(() => verifyTree(tree, tests, { expectedTests: 1, image: 'INVALID IMAGE' }), /reporter missing: invalid reference format/i);
  } finally {
    if (savedPath === undefined) delete process.env.PATH; else process.env.PATH = savedPath;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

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
  // A unit labelled __proto__ keeps its expectations as an own key.
  assert.deepEqual(Object.entries(reviewKinds({ unit___proto__: ['p.md'], critical___proto__: 'no', security___proto__: 'no' })),
    [['__proto__', { critical: 'no', security: 'no' }]]);
});
