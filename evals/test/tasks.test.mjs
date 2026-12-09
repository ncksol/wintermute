import test from 'node:test';
import assert from 'node:assert/strict';
import { oracle, taskConfig, verifyTree } from '../lib/tasks.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
