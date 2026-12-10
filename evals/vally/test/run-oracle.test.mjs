import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { discoverSpecs, runOracleForSpecs } from '../scripts/run-oracle.mjs';

it('discovers sorted cases/*/eval.yaml files only', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vally-specs-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of ['z', 'a', 'empty', 'not-a-spec/eval.yaml']) {
    fs.mkdirSync(path.join(root, 'cases', dir), { recursive: true });
  }
  for (const suite of ['z', 'a']) fs.writeFileSync(path.join(root, 'cases', suite, 'eval.yaml'), '');
  assert.deepEqual(discoverSpecs(root), [path.join('cases', 'a', 'eval.yaml'), path.join('cases', 'z', 'eval.yaml')]);
});

it('rejects an empty selection rather than reporting success', () => {
  assert.throws(() => runOracleForSpecs('.', [], assert.fail), /No eval\.yaml specs found/);
});

it('runs the positive and negative oracle for every spec', () => {
  const calls = [];
  runOracleForSpecs('.', ['cases/a/eval.yaml', 'cases/b/eval.yaml'], args => {
    calls.push(args);
    return 0;
  });
  assert.deepEqual(calls, [
    ['oracle', '--eval-spec', 'cases/a/eval.yaml'],
    ['oracle', '--eval-spec', 'cases/a/eval.yaml', '--no-golden-input'],
    ['oracle', '--eval-spec', 'cases/b/eval.yaml'],
    ['oracle', '--eval-spec', 'cases/b/eval.yaml', '--no-golden-input'],
  ]);
});

it('stops at the failing spec and identifies which control failed', () => {
  for (const [failAt, message] of [[1, /positive.*a\/eval.yaml.*exit 2/i], [2, /baseline.*a\/eval.yaml.*exit 2/i]]) {
    let calls = 0;
    assert.throws(() => runOracleForSpecs('.', ['cases/a/eval.yaml', 'cases/b/eval.yaml'],
      () => ++calls === failAt ? 2 : 0), message);
    assert.equal(calls, failAt);
  }
});
