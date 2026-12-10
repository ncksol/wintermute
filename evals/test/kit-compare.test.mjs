import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compareKit, kitPaths } from '../lib/kit-compare.mjs';

const script = fileURLToPath(new URL('../scripts/kit-compare.mjs', import.meta.url));

test('kitPaths keeps task and harness inputs but excludes unit tests, the eval README, and Vally', () => {
  assert.deepEqual(kitPaths(['evals/lib/gate.mjs', 'evals/tasks/smoke/instruction.md', 'evals/tasks/smoke/task.toml',
    'evals/harness/instructions.md', 'evals/harness/kickoff-rules.md', '.github/workflows/eval-run.yml',
    'evals/README.md', 'evals/test/gate.test.mjs', 'evals/vally/README.md', 'evals/vally/suites/check.yml',
    'evals/vally-helper.mjs', 'plugin/plugin.json', '.github/workflows/plugin-validate.yml']),
  ['evals/lib/gate.mjs', 'evals/tasks/smoke/instruction.md', 'evals/tasks/smoke/task.toml',
    'evals/harness/instructions.md', 'evals/harness/kickoff-rules.md', '.github/workflows/eval-run.yml', 'evals/vally-helper.mjs']);
});

// One commit per kind of change on top of base, and a shallow checkout of base as the pinned kit.
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-kit-compare-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const remote = path.join(dir, 'remote'), kit = path.join(dir, 'kit');
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
  fs.mkdirSync(remote);
  git(remote, 'init', '-q', '-b', 'main');
  git(remote, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  const commit = message => {
    git(remote, 'add', '-A');
    git(remote, 'commit', '-q', '-m', message);
    return git(remote, 'rev-parse', 'HEAD');
  };
  const change = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(remote, file)), { recursive: true });
    fs.writeFileSync(path.join(remote, file), text);
    return commit(file);
  };
  const base = change('evals/lib/x.mjs', '1\n');
  const shas = { base };
  for (const [name, file] of [['docs', 'evals/README.md'], ['tests', 'evals/test/x.test.mjs'], ['plugin', 'plugin/x.md'],
    ['vally', 'evals/vally/suites/check.yml'], ['task', 'evals/tasks/smoke/instruction.md'], ['harness', 'evals/harness/instructions.md'],
    ['code', 'evals/lib/x.mjs'], ['workflow', '.github/workflows/eval-run.yml']]) {
    git(remote, 'checkout', '-q', '-B', name, base);
    shas[name] = change(file, `${name}\n`);
  }
  git(remote, 'checkout', '-q', '-B', 'rename', base);
  git(remote, 'mv', 'evals/lib/x.mjs', 'evals/README.md');
  shas.rename = commit('move kit code outside the kit paths');
  git(remote, 'checkout', '-q', 'main');
  fs.mkdirSync(kit);
  git(kit, 'init', '-q');
  git(kit, 'fetch', '-q', '--depth', '1', pathToFileURL(remote).href, base);
  git(kit, 'checkout', '-q', '--detach', 'FETCH_HEAD');
  return { kit, url: pathToFileURL(remote).href, shas };
}

test('compareKit detects changes to pinned paths without checking out the tested commit', t => {
  const { kit, url, shas } = fixture(t);
  const compare = sha => compareKit({ kit, pin: shas.base, sha, url });
  assert.equal(compare(shas.base), 'same');
  for (const name of ['docs', 'tests', 'plugin', 'vally']) assert.equal(compare(shas[name]), 'same', name);
  for (const name of ['task', 'harness', 'code', 'workflow', 'rename']) assert.equal(compare(shas[name]), 'differs', name);
  assert.equal(compare('e'.repeat(40)), 'unknown');
  assert.equal(compareKit({ kit, pin: 'bad', sha: shas.code, url }), 'unknown');
  assert.equal(execFileSync('git', ['-C', kit, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), shas.base);
});

test('kit-compare.mjs writes kit=unknown for a gate it can\'t read and never fails the step', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-kit-script-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const output = path.join(dir, 'output');
  const r = spawnSync(process.execPath, [script], { encoding: 'utf8', env: { PATH: process.env.PATH, GITHUB_OUTPUT: output,
    EVAL_KIT_DIR: dir, EVAL_PIN_SHA: 'b'.repeat(40), EVAL_GATE: '{' } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(output, 'utf8'), 'kit=unknown\n');
  assert.equal(r.stdout, 'Kit: unknown\n');
});

test('kit-compare.mjs does not fail the report when the GitHub output file cannot be written', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-kit-script-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sha = 'b'.repeat(40);
  const r = spawnSync(process.execPath, [script], { encoding: 'utf8', env: { PATH: process.env.PATH, GITHUB_OUTPUT: dir,
    EVAL_KIT_DIR: dir, EVAL_PIN_SHA: sha, EVAL_GATE: JSON.stringify({ inputs: { sha } }) } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'Kit: unknown\n');
});
