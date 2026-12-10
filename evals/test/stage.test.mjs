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
  const kit = path.join(dir, 'kit'), holdout = path.join(dir, 'holdout');
  for (const id of ['alpha', 'beta']) {
    const inputs = path.join(kit, 'tasks', id);
    write(path.join(inputs, 'task.toml'), `id = "${id}"\n`);
    write(path.join(inputs, 'instruction.md'), 'Do it.\n');
    write(path.join(inputs, 'harness/notes.md'), 'notes\n');
    write(path.join(inputs, 'environment/seed/index.js'), 'seed\n');
    write(path.join(holdout, 'tasks', id, 'tests/run.sh'), `test ${id}\n`, 0o755);
    write(path.join(holdout, 'tasks', id, 'solution/index.js'), `solution ${id}\n`);
  }
  // A stale hidden copy in the kit is replaced, not merged.
  write(path.join(kit, 'tasks/alpha/tests/stale.js'), 'stale\n');
  return { kit, holdout };
}

test('staging keeps the pinned kit\'s task inputs, adds hidden files from the holdout, then deletes the holdout', t => {
  const { kit, holdout } = tree(t);
  const validated = [];
  const staged = stageTasks({ kit, holdout, tasks: ['alpha'], validate: id => validated.push(id) });
  assert.deepEqual(validated, ['alpha']);
  assert.equal(fs.existsSync(holdout), false);
  assert.equal(fs.readFileSync(path.join(kit, 'tasks/alpha/tests/run.sh'), 'utf8'), 'test alpha\n');
  assert.equal(fs.statSync(path.join(kit, 'tasks/alpha/tests/run.sh')).mode & 0o777, 0o755);
  assert.equal(fs.existsSync(path.join(kit, 'tasks/alpha/tests/stale.js')), false);
  assert.equal(fs.readFileSync(path.join(kit, 'tasks/alpha/environment/seed/index.js'), 'utf8'), 'seed\n');
  assert.equal(fs.existsSync(path.join(kit, 'tasks/beta/tests')), false, 'only requested tasks get hidden files');
  assert.equal(fs.readFileSync(path.join(kit, 'tasks/alpha/instruction.md'), 'utf8'), 'Do it.\n');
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
    ['no instruction', ({ kit }) => fs.rmSync(path.join(kit, 'tasks/alpha/instruction.md')), /has no instruction.md/],
    ['unknown task', () => {}, /not in the pinned kit/, ['gamma']],
    ['validation', () => {}, /bad task/, ['alpha'], () => { throw new Error('bad task'); }],
    ['linked input', ({ kit }) => fs.symlinkSync('/etc/passwd', path.join(kit, 'tasks/alpha/harness/link')), /Only regular files/],
    ['linked kit root', ({ kit }) => relink(kit), /Only regular files/],
    ['linked kit tasks', ({ kit }) => relink(path.join(kit, 'tasks')), /Only regular files/],
    ['linked kit task', ({ kit }) => relink(path.join(kit, 'tasks/alpha')), /Only regular files/],
    ['linked holdout root', ({ holdout }) => relink(holdout), /Only regular files/],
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

test('stage.mjs deletes the holdout even when it refuses its arguments, and has no --source', t => {
  const { holdout } = tree(t);
  const facts = path.join(path.dirname(holdout), 'facts');
  const refused = spawnSync(process.execPath, [script, '--kit', path.dirname(holdout), '--holdout', holdout,
    '--facts', facts], { env: { ...process.env, EVAL_TASKS: 'alpha' }, encoding: 'utf8' });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /--kit must be the kit/);
  assert.equal(fs.existsSync(holdout), false);
  assert.equal(fs.existsSync(path.join(facts, 'stage.json')), false);
  const old = spawnSync(process.execPath, [script, '--kit', 'k', '--source', 's', '--holdout', 'h', '--facts', 'f'],
    { encoding: 'utf8' });
  assert.equal(old.status, 1);
  assert.match(old.stderr, /Usage: --kit <value> --holdout <value> --facts <value>/);
});
