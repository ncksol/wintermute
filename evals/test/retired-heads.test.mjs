import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { captureRetiredHeads, restoreRetiredHeads } from '../lib/retired-heads.mjs';
import { dockerRunArgs } from '../lib/launch.mjs';
import { ROOT } from '../lib/tasks.mjs';

function pushedRebase(t, oldContent = 'reviewed') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-retired-heads-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const origin = path.join(dir, 'origin.git'), repo = path.join(dir, 'work');
  const git = (...args) => execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null',
    '-c', 'user.name=Eval fixture', '-c', 'user.email=eval@example.invalid', ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-q', '--bare', '--initial-branch=main', origin);
  git('--git-dir', origin, 'config', 'core.logAllRefUpdates', 'true');
  git('init', '-q', '--initial-branch=main', repo);
  const work = (...args) => git('-C', repo, ...args);
  const commit = (file, text) => {
    fs.writeFileSync(path.join(repo, file), text);
    work('add', file);
    work('commit', '-qm', file);
    return work('rev-parse', 'HEAD');
  };
  commit('base.txt', 'base');
  work('push', '-q', origin, 'main');
  work('switch', '-qc', 'unit/duration');
  const a = commit('owned.txt', oldContent);
  work('push', '-q', origin, 'unit/duration');
  work('switch', '-q', 'main');
  commit('unrelated.txt', 'new main work');
  work('push', '-q', origin, 'main');
  let b;
  if (oldContent === 'reviewed') {
    work('switch', '-q', 'unit/duration');
    work('rebase', '-q', 'main');
    b = work('rev-parse', 'HEAD');
  } else {
    work('switch', '-qC', 'unit/duration', 'main');
    b = commit('owned.txt', 'cleaned up');
  }
  work('push', '-q', '--force', origin, 'unit/duration');
  const bundle = path.join(dir, 'origin.bundle');
  git('--git-dir', origin, 'bundle', 'create', bundle, '--all');
  const offline = path.join(dir, 'origin-check.git');
  git('clone', '-q', '--bare', bundle, offline);
  const pack = path.join(dir, 'retired-heads.pack');
  return { a, b, origin, offline, pack, git, dir };
}

test('a real force-push saves the retired commit and its tree next to the ordinary bundle', t => {
  const { a, b, origin, offline, pack, git, dir } = pushedRebase(t);
  const cat = (dir, oid) => git('--git-dir', dir, 'cat-file', '-t', oid);
  assert.notEqual(a, b);
  assert.throws(() => cat(offline, a), { status: 128 });
  assert.equal(cat(offline, b), 'commit');
  fs.writeFileSync(pack, captureRetiredHeads(origin));
  fs.rmSync(origin, { recursive: true, force: true });
  const review = restoreRetiredHeads(pack, offline, path.join(dir, 'review.git'));
  for (const head of [a, b]) {
    assert.equal(cat(review, head), 'commit');
    assert.equal(cat(review, `${head}^{tree}`), 'tree');
    assert.equal(git('--git-dir', review, 'show', `${head}:owned.txt`), 'reviewed');
  }
  assert.throws(() => cat(offline, a), { status: 128 }, 'the original object view stays unchanged');
});

test('the credential check sees inflated retired objects, not just the raw artifact bytes', t => {
  const { origin, offline, pack, a, git, dir } = pushedRebase(t, `github_pat_${'t'.repeat(75)}`);
  const bytes = captureRetiredHeads(origin);
  fs.writeFileSync(pack, bytes);
  assert.equal(bytes.includes(Buffer.from('github_pat_')), false);
  assert.throws(() => git('--git-dir', offline, 'cat-file', '-t', a), { status: 128 });
  assert.throws(() => restoreRetiredHeads(pack, offline, path.join(dir, 'review.git')), /Credential pattern found/);
});

function runWrappedDriver(out, origin, driverCode, ...args) {
  const image = 'fixture-image';
  const docker = dockerRunArgs({ name: 'fixture', plugin: '/plugin', input: '/input', raw: out, root: ROOT, image });
  const command = docker.slice(docker.indexOf(image) + 1, docker.indexOf(image) + 6)
    .map(arg => ({ '/harness/scripts/collect-trial.mjs': path.join(ROOT, 'scripts/collect-trial.mjs'),
      '/run/eval/origin.git': origin, '/out': out })[arg] ?? arg);
  return spawnSync(command[0], [...command.slice(1), process.execPath, '--input-type=module', '-e', driverCode, ...args], {
    input: 'unchanged driver stdin', encoding: 'utf8', timeout: 10000,
  });
}

test('the launched collector waits for the driver and preserves its exit status, stdin and existing files', t => {
  const { a, b, origin, offline, pack, git, dir } = pushedRebase(t);
  const later = path.join(dir, 'driver-origin.git');
  fs.renameSync(origin, later);
  const run = runWrappedDriver(dir, origin, `
    import fs from 'node:fs';
    fs.writeFileSync(process.argv[1], fs.readFileSync(0));
    fs.renameSync(process.argv[2], process.argv[3]);
    process.exitCode = 7;
  `, path.join(dir, 'run-result.json'), later, origin);
  assert.equal(run.status, 7, run.stderr);
  assert.equal(fs.readFileSync(path.join(dir, 'run-result.json'), 'utf8'), 'unchanged driver stdin');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'driver-exit.json'), 'utf8')),
    { schema: 1, exitCode: 7, signal: null, runResultExists: true });
  const view = restoreRetiredHeads(pack, offline, path.join(dir, 'review.git'));
  assert.equal(git('--git-dir', view, 'show', `${a}:owned.txt`), 'reviewed');
  assert.equal(git('--git-dir', view, 'show', `${b}:owned.txt`), 'reviewed');
});

test('capture failure is logged without changing the driver status or overwriting a file', t => {
  const { origin, pack, dir } = pushedRebase(t);
  fs.writeFileSync(pack, 'existing file');
  const run = runWrappedDriver(dir, origin, 'process.exitCode = 0;');
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stderr, /Retired-head capture failed/);
  assert.equal(fs.readFileSync(pack, 'utf8'), 'existing file');
});

test('a capture module that cannot load does not stop the driver from running', t => {
  const { origin, dir, pack } = pushedRebase(t);
  const wrapper = path.join(dir, 'scripts/collect-trial.mjs');
  fs.mkdirSync(path.dirname(wrapper));
  fs.copyFileSync(path.join(ROOT, 'scripts/collect-trial.mjs'), wrapper);
  const run = spawnSync(process.execPath, [wrapper, origin, dir, process.execPath, '-e', 'process.exit(7)'], {
    encoding: 'utf8', timeout: 10000,
  });
  assert.equal(run.status, 7, run.stderr);
  assert.match(run.stderr, /Retired-head capture failed/);
  assert.equal(fs.existsSync(pack), false);
});
