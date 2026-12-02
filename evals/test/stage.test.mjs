import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { stageTasks, hiddenDigest, checkStagedLimits, TRIAL_CAPS } from '../lib/stage.mjs';

const script = fileURLToPath(new URL('../scripts/stage.mjs', import.meta.url));
const write = (file, text, mode = 0o644) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); fs.chmodSync(file, mode); };
const sha = text => createHash('sha256').update(text).digest('hex');

function tree(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-stage-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const kit = path.join(dir, 'kit'), source = path.join(dir, 'source'), holdout = path.join(dir, 'holdout');
  for (const id of ['alpha', 'beta']) {
    const from = path.join(source, 'evals/wintermute/tasks', id);
    write(path.join(from, 'task.toml'), `id = "${id}"\n`);
    write(path.join(from, 'instruction.md'), 'Do it.\n');
    write(path.join(from, 'harness/notes.md'), 'notes\n');
    write(path.join(from, 'environment/seed/index.js'), 'seed\n');
    write(path.join(holdout, 'tasks', id, 'tests/run.sh'), `test ${id}\n`, 0o755);
    write(path.join(holdout, 'tasks', id, 'solution/index.js'), `solution ${id}\n`);
  }
  // A stale copy in the kit is replaced, not merged.
  write(path.join(kit, 'tasks/alpha/tests/stale.js'), 'stale\n');
  return { kit, source, holdout };
}

test('staging copies inputs from the commit under test and hidden files from the holdout, then deletes the holdout', t => {
  const { kit, source, holdout } = tree(t);
  const validated = [];
  const staged = stageTasks({ kit, source, holdout, tasks: ['alpha'], validate: id => validated.push(id) });
  assert.deepEqual(validated, ['alpha']);
  assert.equal(fs.existsSync(holdout), false);
  assert.equal(fs.readFileSync(path.join(kit, 'tasks/alpha/tests/run.sh'), 'utf8'), 'test alpha\n');
  assert.equal(fs.statSync(path.join(kit, 'tasks/alpha/tests/run.sh')).mode & 0o777, 0o755);
  assert.equal(fs.existsSync(path.join(kit, 'tasks/alpha/tests/stale.js')), false);
  assert.equal(fs.readFileSync(path.join(kit, 'tasks/alpha/environment/seed/index.js'), 'utf8'), 'seed\n');
  assert.equal(fs.existsSync(path.join(kit, 'tasks/beta')), false, 'only requested tasks are staged');
  const lines = `100644 ${sha('solution alpha\n')} tasks/alpha/solution/index.js\n100755 ${sha('test alpha\n')} tasks/alpha/tests/run.sh\n`;
  assert.deepEqual(staged, { tasks: ['alpha'], files: 2, hiddenDigest: `sha256:${sha(lines)}` });
});

test('the hidden digest covers content, mode and path, in path order', () => {
  const a = { path: 'tasks/a/tests/x', mode: '100644', sha256: 'a'.repeat(64) };
  const b = { path: 'tasks/a/solution/y', mode: '100644', sha256: 'b'.repeat(64) };
  const base = hiddenDigest([a, b]);
  assert.equal(hiddenDigest([b, a]), base);
  assert.notEqual(hiddenDigest([{ ...a, mode: '100755' }, b]), base);
  assert.notEqual(hiddenDigest([{ ...a, sha256: 'c'.repeat(64) }, b]), base);
  assert.notEqual(hiddenDigest([{ ...a, path: 'tasks/a/tests/z' }, b]), base);
});

test('a link, a missing hidden folder, a missing input or a failed validation fails the stage and still deletes the holdout', t => {
  const cases = [
    ['link', ({ holdout }) => fs.symlinkSync('/etc/passwd', path.join(holdout, 'tasks/alpha/tests/link')), /Only regular files/],
    ['no solution', ({ holdout }) => fs.rmSync(path.join(holdout, 'tasks/alpha/solution'), { recursive: true }), /no solution/],
    ['empty tests', ({ holdout }) => fs.rmSync(path.join(holdout, 'tasks/alpha/tests/run.sh')), /tests for task alpha is empty/],
    ['no instruction', ({ source }) => fs.rmSync(path.join(source, 'evals/wintermute/tasks/alpha/instruction.md')), /has no instruction.md/],
    ['unknown task', () => {}, /not in the commit under test/, ['gamma']],
    ['validation', () => {}, /bad task/, ['alpha'], () => { throw new Error('bad task'); }],
    // A linked parent is refused before anything under it is read, from the checkout root down.
    ['linked source evals', ({ source }) => relink(path.join(source, 'evals')), /Only regular files/],
    ['linked source kit', ({ source }) => relink(path.join(source, 'evals/wintermute')), /Only regular files/],
    ['linked source tasks', ({ source }) => relink(path.join(source, 'evals/wintermute/tasks')), /Only regular files/],
    ['linked source task', ({ source }) => relink(path.join(source, 'evals/wintermute/tasks/alpha')), /Only regular files/],
    ['linked holdout tasks', ({ holdout }) => relink(path.join(holdout, 'tasks')), /Only regular files/],
    ['linked holdout task', ({ holdout }) => relink(path.join(holdout, 'tasks/alpha')), /Only regular files/],
    ['linked hidden dir', ({ holdout }) => relink(path.join(holdout, 'tasks/alpha/tests')), /Only regular files/],
  ];
  for (const [label, damage, error, tasks = ['alpha'], validate = () => {}] of cases) {
    const dirs = tree(t);
    damage(dirs);
    assert.throws(() => stageTasks({ ...dirs, tasks, validate }), error, label);
    assert.equal(fs.existsSync(dirs.holdout), false, label);
  }
});

// Moves a directory aside and leaves a link to it in its place.
function relink(dir) {
  const moved = `${dir}.real`;
  fs.renameSync(dir, moved);
  fs.symlinkSync(moved, dir);
}

test('a refused path is quoted, so a name cannot start a workflow command in the log', t => {
  const dirs = tree(t);
  fs.symlinkSync('/etc/passwd', path.join(dirs.holdout, 'tasks/alpha/tests/x\n::warning::injected'));
  assert.throws(() => stageTasks({ ...dirs, tasks: ['alpha'], validate: () => {} }),
    error => !error.message.includes('\n') && error.message.includes('"') && /Only regular files/.test(error.message));
});

test('staged task limits must be numbers within the user\'s per-trial caps', () => {
  assert.deepEqual(TRIAL_CAPS, { timeoutSeconds: 2700, budgetUsd: 15 });
  const ok = { timeout_seconds: 2700, budget_usd: 15 };
  assert.equal(checkStagedLimits(ok), ok);
  assert.doesNotThrow(() => checkStagedLimits({ timeout_seconds: 1, budget_usd: 0.5 }));
  for (const bad of [{ timeout_seconds: '60' }, { timeout_seconds: 2701 }, { timeout_seconds: 0 }, { timeout_seconds: 60.5 },
    { timeout_seconds: null }, { budget_usd: '15' }, { budget_usd: 15.01 }, { budget_usd: 0 }, { budget_usd: -1 }, { budget_usd: [1] }]) {
    assert.throws(() => checkStagedLimits({ ...ok, ...bad }), /Invalid staged task limits/, JSON.stringify(bad));
  }
});

test('stage.mjs deletes the holdout even when it refuses its arguments', t => {
  const { source, holdout } = tree(t);
  const facts = path.join(path.dirname(holdout), 'facts');
  const run = spawnSync(process.execPath, [script, '--kit', path.dirname(holdout), '--source', source, '--holdout', holdout,
    '--facts', facts], { env: { ...process.env, EVAL_TASKS: 'alpha' }, encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /--kit must be the kit/);
  assert.equal(fs.existsSync(holdout), false);
  assert.equal(fs.existsSync(path.join(facts, 'stage.json')), false);
});
