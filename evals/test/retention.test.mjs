import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { retainTrial, assertOutsideCheckout } from '../lib/retention.mjs';

test('runner retention keeps recent runs and pinned baselines without touching unmanaged data', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-retain-'));
  const root = path.join(tmp, 'results'), source = path.join(tmp, 'source');
  fs.mkdirSync(source); fs.writeFileSync(path.join(source, 'results.json'), '{"passed":true}');
  try {
    retainTrial(root, '100-1', 'candidate-smoke-1', source, { keepRuns: 2 });
    fs.writeFileSync(path.join(root, '100-1', '.keep'), 'baseline');
    retainTrial(root, '200-1', 'candidate-smoke-1', source, { keepRuns: 2 });
    fs.mkdirSync(path.join(root, '999-1')); fs.writeFileSync(path.join(root, '999-1', 'unrelated'), 'keep');
    const saved = retainTrial(root, '300-1', 'candidate-smoke-1', source, { keepRuns: 2 });
    assert.ok(fs.existsSync(path.join(saved.path, 'results.json')));
    retainTrial(root, '400-1', 'candidate-smoke-1', source, { keepRuns: 2 });
    assert.ok(fs.existsSync(path.join(root, '100-1', 'candidate-smoke-1', 'results.json')));
    assert.equal(fs.existsSync(path.join(root, '200-1')), false);
    assert.ok(fs.existsSync(path.join(root, '300-1')));
    assert.ok(fs.existsSync(path.join(root, '400-1')));
    assert.ok(fs.existsSync(path.join(root, '999-1', 'unrelated')));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('retention rejects traversal, links, duplicate trials and credential-bearing output', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-retain-'));
  const root = path.join(tmp, 'results'), source = path.join(tmp, 'source');
  fs.mkdirSync(source); fs.writeFileSync(path.join(source, 'results.json'), '{}');
  try {
    assert.throws(() => retainTrial(root, '../elsewhere', 'smoke-1', source), /identity/i);
    retainTrial(root, '100-1', 'smoke-1', source);
    assert.throws(() => retainTrial(root, '100-1', 'smoke-1', source), /existing/i);
    fs.writeFileSync(path.join(source, 'secret.log'), 'github_pat_' + 'x'.repeat(75));
    assert.throws(() => retainTrial(root, '200-1', 'smoke-1', source), /credential/i);
    assert.equal(fs.existsSync(path.join(root, '200-1', 'smoke-1')), false);
    fs.unlinkSync(path.join(source, 'secret.log'));
    fs.symlinkSync(source, path.join(root, '300-1'));
    assert.throws(() => retainTrial(root, '300-1', 'smoke-1', source), /link/i);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('results roots at or under a checkout are refused by real path; outside ones, siblings included, are allowed', () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'eval-retain-')));
  const checkout = path.join(tmp, 'ai_tools'), kit = path.join(checkout, 'evals/wintermute');
  fs.mkdirSync(kit, { recursive: true });
  fs.symlinkSync(checkout, path.join(tmp, 'link'));
  fs.symlinkSync(path.join(tmp, 'gone'), path.join(tmp, 'dangling'));
  try {
    for (const root of [checkout, `${checkout}/`, kit, `${kit}/`, path.join(kit, 'results'), path.join(checkout, 'results/a/b'),
      path.join(tmp, 'link/results'), path.join(tmp, 'link'), path.join(kit, '../../results')]) {
      assert.throws(() => assertOutsideCheckout(root, checkout), /outside the public checkout/, root);
    }
    for (const root of [path.join(tmp, 'ai_tools-results'), path.join(tmp, 'results/new'), tmp]) {
      assert.equal(assertOutsideCheckout(root, checkout, kit), root);
    }
    assert.throws(() => assertOutsideCheckout(path.join(tmp, 'dangling/results'), checkout), /could not be resolved/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('retention makes a new results root private and leaves an existing root\'s mode alone', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-retain-'));
  const source = path.join(tmp, 'source'), existing = path.join(tmp, 'existing'), fresh = path.join(tmp, 'fresh');
  fs.mkdirSync(source); fs.writeFileSync(path.join(source, 'results.json'), '{}');
  fs.mkdirSync(existing); fs.chmodSync(existing, 0o755);
  try {
    retainTrial(existing, '100-1', 'smoke-1', source);
    retainTrial(fresh, '100-1', 'smoke-1', source);
    assert.equal(fs.statSync(existing).mode & 0o777, 0o755);
    assert.equal(fs.statSync(fresh).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.join(existing, '100-1')).mode & 0o777, 0o700);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
