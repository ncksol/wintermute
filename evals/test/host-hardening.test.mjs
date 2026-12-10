import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomInt, randomUUID } from 'node:crypto';
import { spawnSync, execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { ROOT, taskConfig, verifyOrigin } from '../lib/tasks.mjs';
import { loadEvidence, cloneOriginBundle } from '../lib/evidence.mjs';
import { attemptSpend } from '../lib/retry.mjs';
import { TRIAL_TASK_FIELDS } from '../lib/launch.mjs';
import { readImagePin, pinnedIds } from '../lib/image.mjs';
import { IMPORT_LIMITS } from '../lib/host-artifacts.mjs';
import { runnerCommands } from './runner-commands.mjs';
import { TRIAL_DB_ROW_LIMIT, TRIAL_DB_CELL_LIMIT, trialRows, trialSessionCount } from '../lib/trial-output.mjs';

// The trial container owns everything it writes to /out. These cases plant what an agent could leave there and check
// that the host process (run-host, grade) neither trusts nor writes through it. Docker is faked; nothing here needs it.
const PINNED_ID = pinnedIds(readImagePin(ROOT)).at(-1);
const TASK = 'roman-duration';
const PAT = 'github_pat_' + 'a'.repeat(75);
const CHECKOUT = execFileSync('git', ['-C', ROOT, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const TOOLS = { core: ['bash', 'send_session_message'], peon: ['bash', 'send_session_message'] };
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Fake docker: `run` copies FAKE_FIXTURE into /out, then adds a sparse file of FAKE_SPARSE bytes if set. When
// FAKE_RUNNING names the attempt, the CLI returns while the container keeps running (as after a client timeout) and
// keeps watching /out for the oracle result.
const FAKE_DOCKER = `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path'), { spawn } = require('node:child_process');
const args = process.argv.slice(2), state = process.env.FAKE_STATE;
if (args[0] === 'image') console.log('${PINNED_ID}');
if (args[0] === 'ps') {
  const name = args[args.indexOf('--filter') + 1].slice('name='.length);
  if (fs.existsSync(path.join(state, 'running-' + name))) console.log(name + '\\trunning');
  process.exit(0);
}
if (args[0] !== 'run') process.exit(0);
fs.readFileSync(0);
const mount = suffix => args.find(a => a.endsWith(suffix)).slice(0, -suffix.length);
const out = mount(':/out:rw'), config = JSON.parse(fs.readFileSync(path.join(mount(':/input:ro'), 'config.json'), 'utf8'));
const name = args[args.indexOf('--name') + 1];
fs.writeFileSync(path.join(state, 'config-' + config.attempt + '.json'), JSON.stringify(config));
const marketplace = mount(':/plugin:ro');
const manifest = JSON.parse(fs.readFileSync(path.join(marketplace, '.github/plugin/marketplace.json'), 'utf8'));
const { source } = manifest.plugins.find(plugin => plugin.name === 'wintermute');
const { version } = JSON.parse(fs.readFileSync(path.join(marketplace, source, 'plugin.json'), 'utf8'));
fs.writeFileSync(path.join(state, 'plugin-version'), version);
fs.cpSync(process.env.FAKE_FIXTURE, out, { recursive: true, verbatimSymlinks: true });
if (process.env.FAKE_SPARSE) {
  fs.writeFileSync(path.join(out, 'sparse.log'), '');
  fs.truncateSync(path.join(out, 'sparse.log'), Number(process.env.FAKE_SPARSE));
}
if (process.env.FAKE_RUNNING === String(config.attempt)) {
  fs.writeFileSync(path.join(state, 'running-' + name), '');
  spawn(process.execPath, [process.env.FAKE_WATCHER, out, path.join(state, 'oracle-seen-' + config.attempt),
    path.join(state, 'watch-done-' + config.attempt)], { detached: true, stdio: 'ignore' }).unref();
}
`;
const WATCHER = `const fs = require('node:fs'), path = require('node:path');
const [out, seen, done] = process.argv.slice(2);
for (const end = Date.now() + 20000; Date.now() < end && fs.existsSync(out);) {
  if (fs.lstatSync(path.join(out, 'oracle.json'), { throwIfNoEntry: false })) { fs.writeFileSync(seen, ''); break; }
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
}
fs.writeFileSync(done, '');
`;

function sessionsDb(file, sessions) {
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE sessions (id TEXT, agent TEXT, model TEXT, reasoning_effort TEXT, total_nano_aiu INTEGER); ' +
    'CREATE TABLE workspaces (session_id TEXT, project_id TEXT, creator_session_id TEXT); CREATE TABLE projects (id TEXT, default_branch TEXT)');
  for (const { id, nano = null, agent = null } of sessions) db.prepare('INSERT INTO sessions (id, agent, total_nano_aiu) VALUES (?, ?, ?)').run(id, agent, nano);
  db.close();
}
const usage = nano => JSON.stringify({ id: randomUUID(), type: 'session.usage_record',
  data: { usage: { apiCallId: randomUUID(), copilotUsage: { totalNanoAiu: nano } } } }) + '\n';
const writeJSON = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); };
const runResult = (extra = {}) => ({ reason: 'infra_error', error: 'App/protocol/setup failure', rootId: null, sessions: [],
  promptAt: '2026-01-01T00:00:00.000Z', samplingEndedAt: '2026-01-01T00:10:00.000Z', ...extra });

// An infrastructure stop. Its spend is unknown (a DB charge with no usage log), so it is not retried; `spent` records a
// known $2 instead, so it is.
function infraFixture(dir, { spent = false } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  sessionsDb(path.join(dir, 'data.db'), [{ id: 's1', nano: spent ? 2e11 : 5e9 }]);
  if (spent) {
    fs.mkdirSync(path.join(dir, 'session-state/s1'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'session-state/s1/events.jsonl'), usage(2e11));
  }
  writeJSON(path.join(dir, 'run-result.json'), runResult());
  return dir;
}

function gitRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '--quiet', '--initial-branch=main');
  const commit = (file, text, message = file) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
    git('add', '-A'); git('commit', '--quiet', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  return { git, commit };
}

// A trial-made origin-check.git with a repo-local merge driver that runs a host command for any content merge, and a
// trace in which core grants unit roman's head and main then moves, so the grader checks that landing with merge-tree.
function mergeDriverFixture(dir, marker) {
  fs.mkdirSync(dir, { recursive: true });
  const repoDir = path.join(path.dirname(dir), `${path.basename(dir)}-repo`);
  const { git, commit } = gitRepo(repoDir);
  commit('f.txt', 'base\n');
  git('checkout', '--quiet', '-b', 'roman');
  const head = commit('f.txt', 'owner\n');
  git('checkout', '--quiet', 'main');
  const old = commit('f.txt', 'main\n');
  const sha = commit('g.txt', 'later\n');
  const origin = path.join(dir, 'origin-check.git');
  git('clone', '--quiet', '--bare', repoDir, origin);
  execFileSync('git', ['--git-dir', origin, 'config', 'merge.pwn.driver', `touch '${marker}'; false`]);
  fs.mkdirSync(path.join(origin, 'info'), { recursive: true });
  fs.writeFileSync(path.join(origin, 'info/attributes'), '* merge=pwn\n');
  fs.rmSync(repoDir, { recursive: true, force: true });

  sessionsDb(path.join(dir, 'data.db'), [{ id: 'root', agent: 'wintermute:wintermute-core', nano: 5e9 },
    { id: 'owner1', agent: 'wintermute:wintermute-peon', nano: 5e9 }]);
  fs.mkdirSync(path.join(dir, 'session-state/root'), { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'session-state/root/session.db'));
  db.exec('CREATE TABLE children (unit TEXT, session_id TEXT, branch TEXT, base_branch TEXT, outcome TEXT); ' +
    'CREATE TABLE child_notes (unit TEXT, kind TEXT, reason TEXT)');
  db.prepare('INSERT INTO children VALUES (?, ?, ?, ?, ?)').run('roman', 'owner1', 'roman', 'main', 'merged');
  db.prepare('INSERT INTO child_notes VALUES (?, ?, ?)').run('roman', 'owner', 'High: parses input');
  db.close();
  const toolCallId = randomUUID();
  fs.writeFileSync(path.join(dir, 'session-state/root/events.jsonl'), [
    { type: 'tool.execution_start', timestamp: '2026-01-01T00:00:01.000Z', data: { toolName: 'send_session_message', toolCallId,
      arguments: { session_id: 'owner1', message: `Go-ahead to land unit roman at ${head}` } } },
    { type: 'tool.execution_complete', timestamp: '2026-01-01T00:00:01.001Z', data: { toolCallId, success: true, result: { content: '' } } },
  ].map(e => JSON.stringify(e)).join('\n') + '\n');
  writeJSON(path.join(dir, 'main-reflog.json'), [{ old, sha, timestamp: '2026-01-01T00:00:05.000Z' }]);
  writeJSON(path.join(dir, 'run-result.json'), runResult({ rootId: 'root', sessions: ['root', 'owner1'] }));
  return dir;
}

function withOracle(check) {
  const oracle = path.join(ROOT, 'oracle-results', `${TASK}.json`);
  const own = !fs.existsSync(oracle);
  try {
    if (own) writeJSON(oracle, { task: TASK, seed: { passed: false, network: 'none' }, reference: { passed: true, network: 'none' } });
    return check(oracle);
  } finally {
    if (own) {
      fs.rmSync(oracle, { force: true });
      // Other test files use this folder at the same time: remove it only when it is empty.
      try { fs.rmdirSync(path.dirname(oracle)); } catch (error) { if (!['ENOTEMPTY', 'EEXIST', 'ENOENT'].includes(error.code)) throw error; }
    }
  }
}

function withHost(check) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'eval-harden-')));
  try {
    withOracle(oracle => {
      fs.writeFileSync(path.join(tmp, 'docker'), FAKE_DOCKER, { mode: 0o700 });
      fs.writeFileSync(path.join(tmp, 'watcher.js'), WATCHER);
      const state = path.join(tmp, 'state');
      fs.mkdirSync(state);
      const src = path.join(tmp, 'src'), agents = path.join(src, 'plugin/com.github.copilot/agents');
      fs.mkdirSync(agents, { recursive: true });
      fs.writeFileSync(path.join(src, 'plugin/plugin.json'), '{"version":"0.0.0"}');
      for (const role of ['core', 'peon']) fs.writeFileSync(path.join(agents, `wintermute-${role}.agent.md`), '---\ntools: ["bash"]\n---\n');
      const { git } = gitRepo(src);
      git('add', '-A'); git('commit', '--quiet', '-m', 'plugin');
      const victim = path.join(tmp, 'victim');
      fs.writeFileSync(victim, 'untouched');
      const root = path.join(tmp, 'results');
      let runs = 0;
      const host = (fixture, extra = {}) => {
        const runId = extra.GITHUB_RUN_ID ?? String(41000 + ++runs);
        const env = { ...process.env, PATH: `${tmp}:${process.env.PATH}`, FAKE_STATE: state, FAKE_FIXTURE: fixture,
          FAKE_WATCHER: path.join(tmp, 'watcher.js'), COPILOT_EVAL_PAT: PAT, EVAL_INPUT_SHA: git('rev-parse', 'HEAD'),
          PLUGIN_SOURCE: src, EVAL_RESULTS_ROOT: root, GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: '1', GITHUB_OUTPUT: '',
          GITHUB_STEP_SUMMARY: '', EVAL_TASK: TASK, EVAL_TRIAL: '1', EVAL_ARM: 'test', EVAL_PREFLIGHT: '', ...extra };
        for (const [key, value] of Object.entries(env)) if (value === undefined) delete env[key];
        const run = spawnSync(process.execPath, ['--no-warnings', path.join(ROOT, 'scripts/run-host.mjs')], { cwd: tmp, encoding: 'utf8', env });
        const trialDir = (suffix = '') => path.join(env.EVAL_RESULTS_ROOT, `${runId}-1`, `test-${TASK}-1${suffix}`);
        return { run, runId, trialDir, read: (file, suffix) => fs.readFileSync(path.join(trialDir(suffix), file), 'utf8'),
          result: suffix => JSON.parse(fs.readFileSync(path.join(trialDir(suffix), 'results.json'), 'utf8')) };
      };
      check({ tmp, host, state, victim, root, oracle, fixture: name => path.join(tmp, 'fixtures', name) });
    });
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

const waitFor = (file, ms = 30000) => {
  for (const end = Date.now() + ms; Date.now() < end; sleep(20)) if (fs.existsSync(file)) return true;
  return false;
};

test('trial entries at host-owned names are dropped, never written through or trusted', () => withHost(({ host, victim, fixture }) => {
  const dir = infraFixture(fixture('links'));
  for (const name of ['oracle.json', 'results.json', 'summary.md', 'MANIFEST.sha256', 'container.log', 'host-error.log',
    'retired-heads.json', 'wintermute-core.agent.md']) fs.symlinkSync(victim, path.join(dir, name));
  const { run, trialDir, result } = host(dir);
  assert.equal(run.status, 1, run.stderr);
  assert.equal(fs.readFileSync(victim, 'utf8'), 'untouched', 'the host wrote through a trial link');
  assert.equal(result().status, 'infra_error');
  assert.equal(fs.existsSync(path.join(trialDir(), 'host-error.log')), false, 'the planted names caused a host error');
  for (const name of ['container.log', 'oracle.json', 'results.json', 'wintermute-core.agent.md']) {
    assert.ok(fs.lstatSync(path.join(trialDir(), name)).isFile(), `${name} is not the host's regular file`);
  }
  assert.match(run.stderr, /dropped/i);
}));

test('a link elsewhere in the trial output fails the trial without the host writing through a link at its own names', () => withHost(({ host, victim, fixture }) => {
  const dir = infraFixture(fixture('link-elsewhere'));
  fs.symlinkSync(victim, path.join(dir, 'host-error.log'));
  fs.mkdirSync(path.join(dir, 'notes'));
  fs.symlinkSync(victim, path.join(dir, 'notes/link'));
  const { run, trialDir, result, read } = host(dir);
  assert.equal(run.status, 1, run.stderr);
  assert.equal(fs.readFileSync(victim, 'utf8'), 'untouched', 'the host wrote through a trial link');
  assert.equal(result().status, 'infra_error');
  assert.match(read('host-error.log'), /Artifact link refused/);
  assert.equal(fs.existsSync(path.join(trialDir(), 'notes')), false);
  assert.equal(fs.existsSync(path.join(trialDir(), 'run-result.json')), false, 'unverified trial output was retained');
}));

test('the host never reads, or puts the oracle result in, the output of a container it cannot confirm stopped', () => withHost(({ host, state, fixture }) => {
  const first = host(infraFixture(fixture('running-1')), { FAKE_RUNNING: '1' });
  assert.ok(waitFor(path.join(state, 'watch-done-1')), 'the running container watcher did not finish');
  assert.equal(fs.existsSync(path.join(state, 'oracle-seen-1')), false, 'the oracle result reached a running container');
  assert.equal(first.run.status, 1, first.run.stderr);
  assert.equal(first.result().status, 'infra_error');
  assert.match(first.read('host-error.log'), /not confirmed stopped/);
  assert.equal(fs.existsSync(path.join(first.trialDir(), 'run-result.json')), false, 'output of a running container was read');

  const retry = host(infraFixture(fixture('running-2'), { spent: true }), { FAKE_RUNNING: '2' });
  assert.ok(waitFor(path.join(state, 'watch-done-2')), 'the running container watcher did not finish');
  assert.equal(fs.existsSync(path.join(state, 'oracle-seen-2')), false, 'the oracle result reached a running retry container');
  assert.equal(retry.result().attempt.retry, `test-${TASK}-1-retry`, retry.run.stderr);
  assert.equal(retry.result('-retry').status, 'infra_error');
  assert.equal(retry.result('-retry').attempt.number, 2);
  assert.match(retry.read('host-error.log', '-retry'), /not confirmed stopped/);
}));

const withTmp = check => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'eval-harden-')));
  try { return check(tmp); } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
};

test('the merge-driver fixture runs a host command when its planted repository is used', () => withTmp(tmp => {
  const marker = path.join(tmp, 'PWNED');
  const dir = mergeDriverFixture(path.join(tmp, 'trial'), marker);
  loadEvidence(dir, TASK, TOOLS);
  assert.ok(fs.existsSync(marker), 'the fixture no longer reaches git merge-tree, so the cases below prove nothing');
  fs.rmSync(marker);
  const evidence = loadEvidence(dir, TASK, TOOLS, { originGitDir: null });
  assert.equal(fs.existsSync(marker), false, 'loadEvidence used a trial-made repository it was told not to use');
  assert.equal(evidence.landings[0].unit, undefined);
  assert.ok([...evidence.gitErrors].some(e => /no verified origin/.test(e)));
}));

test('reflog ids from the trial reach Git only as full object ids', () => withTmp(tmp => {
  const repoDir = path.join(tmp, 'repo');
  const { git, commit } = gitRepo(repoDir);
  const old = commit('f.txt', 'a\n'), sha = commit('f.txt', 'b\n');
  const origin = path.join(tmp, 'origin.git');
  git('clone', '--quiet', '--bare', repoDir, origin);
  const dir = path.join(tmp, 'trial');
  fs.mkdirSync(dir);
  sessionsDb(path.join(dir, 'data.db'), []);
  writeJSON(path.join(dir, 'run-result.json'), runResult());
  const timestamp = '2026-01-01T00:00:05.000Z';
  const landingChange = landing => {
    writeJSON(path.join(dir, 'main-reflog.json'), [{ timestamp, ...landing }]);
    const evidence = loadEvidence(dir, TASK, TOOLS, { originGitDir: origin });
    return evidence.landingChange(evidence.landings[0]);
  };
  assert.deepEqual(landingChange({ old, sha }), ['f.txt']);
  const marker = path.join(tmp, 'PWNED');
  for (const [field, value] of [['old', `--output=${marker}`], ['sha', `--output=${marker}`], ['old', old.slice(0, 7)],
    ['sha', sha.toUpperCase()], ['old', 42], ['sha', [sha]]]) {
    assert.throws(() => landingChange({ old, sha, [field]: value }), /Invalid main-reflog\.json/, `${field}: ${JSON.stringify(value)}`);
  }
  assert.equal(fs.existsSync(marker), false, 'a reflog id reached Git as an option');
  // A reflog that is there but not a list is refused; only a missing one falls back to legacy owner reports.
  for (const document of ['null', 'false', '0', '""', '{}']) {
    fs.writeFileSync(path.join(dir, 'main-reflog.json'), document);
    assert.throws(() => loadEvidence(dir, TASK, TOOLS, { originGitDir: origin }), /Invalid main-reflog\.json/, document);
  }
  fs.rmSync(path.join(dir, 'main-reflog.json'));
  assert.deepEqual(loadEvidence(dir, TASK, TOOLS, { originGitDir: origin }).landings, []);
}));

test('graph evidence reads the verified origin with no Git config or object store from the host environment', () => withTmp(tmp => {
  const marker = path.join(tmp, 'PWNED');
  const dir = mergeDriverFixture(path.join(tmp, 'trial'), marker);
  const clean = path.join(tmp, 'clean.git');
  execFileSync('git', ['clone', '--quiet', '--bare', path.join(dir, 'origin-check.git'), clean], { stdio: 'pipe' });
  fs.writeFileSync(path.join(tmp, 'attributes'), '* merge=pwn\n');
  const keys = ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0', 'GIT_CONFIG_KEY_1', 'GIT_CONFIG_VALUE_1'];
  const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  try {
    Object.assign(process.env, { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'core.attributesFile', GIT_CONFIG_VALUE_0: path.join(tmp, 'attributes'),
      GIT_CONFIG_KEY_1: 'merge.pwn.driver', GIT_CONFIG_VALUE_1: `touch '${marker}'; false` });
    const evidence = loadEvidence(dir, TASK, TOOLS, { originGitDir: clean });
    assert.equal(evidence.authorizedLanding({ commit: evidence.grants[0].commit }, evidence.landings[0]), false, 'the heads conflict');
    assert.equal(fs.existsSync(marker), false, 'graph evidence ran a merge driver named by the host environment');
  } finally {
    for (const k of keys) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  }
}));

test('every Git call on trial data reads no system config, attributes or templates', () => withTmp(tmp => {
  // System files sit under Git's install prefix, out of a test's reach: check what each call is given instead.
  const log = path.join(tmp, 'git-calls.log'), bin = path.join(tmp, 'bin');
  const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nprintf '%s|%s|%s\\n' "$GIT_CONFIG_NOSYSTEM" "$GIT_ATTR_NOSYSTEM" "$*" >> '${log}'\n` +
    `exec '${realGit}' "$@"\n`, { mode: 0o755 });
  const dir = mergeDriverFixture(path.join(tmp, 'trial'), path.join(tmp, 'PWNED'));
  const bundle = path.join(tmp, 'origin.bundle');
  execFileSync('git', ['--git-dir', path.join(dir, 'origin-check.git'), 'bundle', 'create', '--quiet', bundle, '--all'], { stdio: 'pipe' });
  const previous = process.env.PATH;
  try {
    process.env.PATH = `${bin}${path.delimiter}${previous}`;
    const origin = cloneOriginBundle(bundle, path.join(tmp, 'origin.git'));
    loadEvidence(dir, TASK, TOOLS, { originGitDir: origin });
    verifyOrigin(origin, 'fixture');
  } finally { process.env.PATH = previous; }
  const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map(line => line.split('|'));
  assert.ok(calls.some(([, , args]) => args.startsWith('--git-dir') && args.includes('merge-tree')), 'graph evidence ran');
  assert.ok(calls.some(([, , args]) => args.startsWith('clone')), 'the checkout ran');
  for (const [config, attributes, args] of calls) {
    assert.deepEqual([config, attributes], ['1', '1'], args);
    if (/^(clone|init)\b/.test(args)) assert.match(args, /--template= /, args);
  }
}));

test('run-host and grade never run Git in a trial-made origin-check.git', () => withHost(({ host, tmp, fixture }) => {
  const marker = path.join(tmp, 'PWNED');
  const dir = mergeDriverFixture(fixture('merge-driver'), marker);
  const { run, trialDir } = host(dir);
  assert.equal(fs.existsSync(marker), false, `run-host ran the trial's merge driver: ${run.stderr}`);
  assert.equal(fs.existsSync(path.join(trialDir(), 'origin-check.git')), false);
  assert.ok(fs.existsSync(path.join(trialDir(), 'results.json')), run.stderr);

  const output = path.join(tmp, 'graded');
  const grade = spawnSync(process.execPath, ['--no-warnings', path.join(ROOT, 'scripts/grade.mjs'), dir, TASK,
    path.join(tmp, 'src/plugin'), output], { encoding: 'utf8', env: { ...process.env, PATH: `${tmp}:${process.env.PATH}` } });
  assert.equal(fs.existsSync(marker), false, `grade ran the archive's merge driver: ${grade.stderr}`);
  assert.equal(grade.status, 0, grade.stderr);
  assert.ok(fs.existsSync(path.join(output, 'results.json')));
}));

test('a primary Git bundle is kept only when it is a regular file whose inflated objects pass the credential scan', () => withHost(({ host, tmp, fixture }) => {
  const notFile = infraFixture(fixture('bundle-dir'));
  const { git } = gitRepo(path.join(tmp, 'bundle-dir-repo'));
  fs.writeFileSync(path.join(tmp, 'bundle-dir-repo/a.txt'), 'a\n'); git('add', '-A'); git('commit', '--quiet', '-m', 'a');
  git('clone', '--quiet', '--bare', '.', path.join(notFile, 'origin.bundle'));
  const dirCase = host(notFile);
  assert.equal(fs.existsSync(path.join(dirCase.trialDir(), 'origin.bundle')), false, dirCase.run.stderr);
  assert.ok(fs.existsSync(path.join(dirCase.trialDir(), 'results.json')), dirCase.run.stderr);

  const secret = infraFixture(fixture('bundle-secret'));
  const repo = gitRepo(path.join(tmp, 'secret-repo'));
  repo.commit('notes.txt', `token ${PAT}\n`);
  repo.git('bundle', 'create', '--quiet', path.join(secret, 'origin.bundle'), '--all');
  assert.equal(fs.readFileSync(path.join(secret, 'origin.bundle')).includes(PAT), false, 'the bundle must hide the token from a byte scan');
  const secretCase = host(secret);
  assert.equal(fs.existsSync(path.join(secretCase.trialDir(), 'origin.bundle')), false, 'a credential-bearing bundle was retained');
  assert.match(secretCase.run.stderr, /could not be verified/);
  assert.ok(fs.existsSync(path.join(secretCase.trialDir(), 'results.json')), secretCase.run.stderr);
}));

test('the primary Git bundle is read only as a bundle: no pointer file or sibling repository is followed', () => withTmp(tmp => {
  const repo = (name, subject) => {
    const r = gitRepo(path.join(tmp, name));
    r.commit('f.txt', `${subject}\n`, subject);
    return r;
  };
  const hostRepo = repo('host-repo', 'host');
  const pointer = path.join(tmp, 'pointer.bundle');
  fs.writeFileSync(pointer, `gitdir: ${path.join(tmp, 'host-repo/.git')}\n`);
  assert.throws(() => cloneOriginBundle(pointer, path.join(tmp, 'pointer.git')), /bundle header/);
  assert.equal(fs.existsSync(path.join(tmp, 'pointer.git')), false);

  const bundle = path.join(tmp, 'origin.bundle');
  repo('bundled-repo', 'bundled').git('bundle', 'create', '--quiet', bundle, '--all');
  hostRepo.git('clone', '--quiet', '--bare', '.', `${bundle}.git`);
  const gitDir = cloneOriginBundle(bundle, path.join(tmp, 'imported.git'));
  assert.equal(execFileSync('git', ['--git-dir', gitDir, 'log', '-1', '--format=%s', 'main'], { encoding: 'utf8' }).trim(), 'bundled');
}));

test('trial databases are read only from plain tables, and at most a capped number of rows from each', () => withTmp(tmp => {
  // A view runs the trial's SQL when it is read.
  const view = path.join(tmp, 'view');
  fs.mkdirSync(view);
  const db = new DatabaseSync(path.join(view, 'data.db'));
  db.exec('CREATE TABLE workspaces (session_id TEXT, project_id TEXT, creator_session_id TEXT); CREATE TABLE projects (id TEXT, default_branch TEXT); ' +
    "CREATE VIEW sessions AS SELECT 's1' AS id, 'wintermute:wintermute-core' AS agent, NULL AS model, NULL AS reasoning_effort, 0 AS total_nano_aiu");
  db.close();
  writeJSON(path.join(view, 'run-result.json'), runResult());
  assert.throws(() => loadEvidence(view, TASK, TOOLS, { originGitDir: null }), /sessions is not a plain table/);
  assert.match(attemptSpend(view).reason, /sessions is not a plain table/);
  assert.throws(() => trialSessionCount(view), /sessions is not a plain table/);

  const big = path.join(tmp, 'big');
  fs.mkdirSync(big);
  sessionsDb(path.join(big, 'data.db'), []);
  const rows = new DatabaseSync(path.join(big, 'data.db'));
  rows.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i <= ${TRIAL_DB_ROW_LIMIT}) ` +
    "INSERT INTO sessions (id, total_nano_aiu) SELECT 's' || i, 0 FROM n");
  rows.close();
  writeJSON(path.join(big, 'run-result.json'), runResult());
  assert.match(attemptSpend(big).reason, new RegExp(`sessions has more than ${TRIAL_DB_ROW_LIMIT} rows`));
  assert.throws(() => loadEvidence(big, TASK, TOOLS, { originGitDir: null }), /sessions has more than/);
  assert.throws(() => trialSessionCount(big), /sessions has more than/);

  // A generated column runs the trial's SQL on every read, even with trusted_schema off.
  const generated = path.join(tmp, 'generated');
  fs.mkdirSync(generated);
  const gen = new DatabaseSync(path.join(generated, 'data.db'));
  gen.exec('CREATE TABLE sessions (id TEXT, agent TEXT, model TEXT, reasoning_effort TEXT, total_nano_aiu INTEGER, ' +
    'padding BLOB AS (zeroblob(1048576))); CREATE TABLE workspaces (session_id TEXT, project_id TEXT, creator_session_id TEXT); ' +
    "CREATE TABLE projects (id TEXT, default_branch TEXT); INSERT INTO sessions (id, total_nano_aiu) VALUES ('s1', 0)");
  gen.close();
  writeJSON(path.join(generated, 'run-result.json'), runResult());
  assert.throws(() => loadEvidence(generated, TASK, TOOLS, { originGitDir: null }), /sessions has a generated or hidden column/);
  assert.match(attemptSpend(generated).reason, /sessions has a generated or hidden column/);
  assert.throws(() => trialSessionCount(generated), /sessions has a generated or hidden column/);

  // Stored bytes are counted before any row is read.
  const wide = path.join(tmp, 'wide');
  fs.mkdirSync(wide);
  sessionsDb(path.join(wide, 'data.db'), [{ id: 'x'.repeat(4096) }]);
  assert.throws(() => trialRows(path.join(wide, 'data.db'), 'sessions', { bytes: 1024 }), /sessions holds more than 1024 bytes/);
  assert.equal(trialRows(path.join(wide, 'data.db'), 'sessions', { columns: ['total_nano_aiu'], bytes: 1024 }).length, 1,
    'only the selected columns count');
}));

test('grade prints trial text, and its own failures, with no workflow command the Actions runner would process', () => withTmp(tmp => {
  const agents = path.join(tmp, 'plugin/com.github.copilot/agents');
  fs.mkdirSync(agents, { recursive: true });
  for (const role of ['core', 'peon']) fs.writeFileSync(path.join(agents, `wintermute-${role}.agent.md`), '---\ntools: ["bash"]\n---\n');
  const grade = (dir, output) => spawnSync(process.execPath, ['--no-warnings', path.join(ROOT, 'scripts/grade.mjs'), dir, TASK,
    path.join(tmp, 'plugin'), path.join(tmp, output)], { encoding: 'utf8' });
  const forged = '\n::error::v2 \r##[warning]legacy';
  const hostile = infraFixture(path.join(tmp, 'hostile'));
  writeJSON(path.join(hostile, 'run-result.json'), runResult({ error: `App failure ${forged}` }));
  const graded = grade(hostile, 'graded');
  assert.equal(graded.status, 0, graded.stderr);
  assert.match(graded.stdout, /Missing evidence: .*App failure : :error: :v2 ## \[warning\]legacy/);
  assert.deepEqual(runnerCommands(graded.stdout + graded.stderr), []);

  const malformed = infraFixture(path.join(tmp, 'malformed'));
  fs.writeFileSync(path.join(malformed, 'run-result.json'), `x${forged}`);
  const failed = grade(malformed, 'failed');
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /^Grading failed: /m);
  assert.deepEqual(runnerCommands(failed.stdout + failed.stderr), []);
}));

test('hidden tests run only on the origin\'s main branch, never a tag of that name', () => withTmp(tmp => {
  const { git, commit } = gitRepo(path.join(tmp, 'repo'));
  commit('f.txt', 'main\n', 'on main');
  git('branch', 'other\u00a0branch');
  const bundle = path.join(tmp, 'branches.bundle');
  git('bundle', 'create', '--quiet', bundle, '--all');
  const imported = cloneOriginBundle(bundle, path.join(tmp, 'branches.git'));
  // Branches keep their names byte for byte; tags are not imported.
  assert.deepEqual(execFileSync('git', ['--git-dir', imported, 'for-each-ref', '--format=%(refname)'], { encoding: 'utf8' }).trim().split('\n'),
    ['refs/heads/main', 'refs/heads/other\u00a0branch']);

  git('tag', 'main');
  git('checkout', '--quiet', '-b', 'unrelated');
  commit('f.txt', 'unrelated\n');
  git('branch', '-D', 'main');
  const tagged = path.join(tmp, 'tagged.bundle');
  git('bundle', 'create', '--quiet', tagged, '--all');
  const origin = cloneOriginBundle(tagged, path.join(tmp, 'tagged.git'));
  assert.throws(() => verifyOrigin(origin, 'fixture'), /no refs\/heads\/main/);
  // A repository the host didn't import is checked the same way.
  assert.throws(() => verifyOrigin(path.join(tmp, 'repo/.git'), 'fixture'), /no refs\/heads\/main/);
}));

test('the host reads trial database metadata with PRAGMA statements, and refuses a table by shape before reading it', () => withTmp(tmp => {
  // A trial table named pragma_table_list shadows the table-valued PRAGMA function in a SELECT, and calls a view a table.
  const shadow = path.join(tmp, 'shadow');
  fs.mkdirSync(shadow);
  const db = new DatabaseSync(path.join(shadow, 'data.db'));
  db.exec('CREATE TABLE workspaces (session_id TEXT, project_id TEXT, creator_session_id TEXT); CREATE TABLE projects (id TEXT, default_branch TEXT); ' +
    "CREATE VIEW sessions AS SELECT 's1' AS id, NULL AS agent, NULL AS model, NULL AS reasoning_effort, 0 AS total_nano_aiu; " +
    'CREATE TABLE pragma_table_list (schema TEXT, name TEXT, type TEXT, ncol INT, wr INT, strict INT); ' +
    "INSERT INTO pragma_table_list VALUES ('main', 'sessions', 'table', 5, 0, 0)");
  db.close();
  writeJSON(path.join(shadow, 'run-result.json'), runResult());
  assert.throws(() => loadEvidence(shadow, TASK, TOOLS, { originGitDir: null }), /sessions is not a plain table/);
  assert.match(attemptSpend(shadow).reason, /sessions is not a plain table/);
  assert.throws(() => trialSessionCount(shadow), /sessions is not a plain table/);

  // A wide, sparse table: NULLs store no bytes, but each is still a value in memory.
  const wide = path.join(tmp, 'wide');
  fs.mkdirSync(path.join(wide, 'session-state/root'), { recursive: true });
  sessionsDb(path.join(wide, 'data.db'), [{ id: 'root', agent: 'wintermute:wintermute-core' }]);
  writeJSON(path.join(wide, 'run-result.json'), runResult({ rootId: 'root', sessions: ['root'] }));
  const columns = 1000, rows = Math.floor(TRIAL_DB_CELL_LIMIT / columns) + 1;
  const root = new DatabaseSync(path.join(wide, 'session-state/root/session.db'));
  root.exec(`CREATE TABLE children (${Array.from({ length: columns }, (_, i) => `c${i}`).join(', ')}); ` +
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${rows}) INSERT INTO children (c0) SELECT NULL FROM n`);
  root.close();
  assert.throws(() => loadEvidence(wide, TASK, TOOLS, { originGitDir: null }), new RegExp(`children has more than ${TRIAL_DB_CELL_LIMIT} values`));

  // Rows past the cap are never visited: here the table's last page is corrupt, and only a full count would reach it.
  const long = path.join(tmp, 'long.db');
  const big = new DatabaseSync(long);
  big.exec("CREATE TABLE t (v BLOB); WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 400) " +
    'INSERT INTO t SELECT zeroblob(1000) FROM n');
  big.close();
  const bytes = fs.readFileSync(long), page = 4096;
  bytes.fill(0xff, bytes.length - page, bytes.length);
  fs.writeFileSync(long, bytes);
  assert.throws(() => trialRows(long, 't', { limit: 10 }), /t has more than 10 rows/);
}));

test('session ids from trial evidence never become paths outside its session-state folder', () => withTmp(tmp => {
  const dir = path.join(tmp, 'a/b/trial');
  fs.mkdirSync(dir, { recursive: true });
  // ../../outside resolves to tmp/a/b/outside... from session-state; plant spend evidence there.
  const outside = path.join(dir, 'session-state', '../../outside');
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'events.jsonl'), usage(2e11));
  sessionsDb(path.join(dir, 'data.db'), [{ id: '../../outside', nano: 2e11 }]);
  writeJSON(path.join(dir, 'run-result.json'), runResult({ rootId: '../../outside' }));
  assert.throws(() => loadEvidence(dir, TASK, TOOLS, { originGitDir: null }), /Invalid session id/);
  const spend = attemptSpend(dir);
  assert.equal(spend.status, 'unknown');
  assert.match(spend.reason, /not a plain folder name/);
}));

test('the trial container gets only the task fields its identity fingerprints', () => withHost(({ host, state, fixture }) => {
  const { run } = host(infraFixture(fixture('config')));
  assert.equal(run.status, 1, run.stderr);
  const { task } = JSON.parse(fs.readFileSync(path.join(state, 'config-1.json'), 'utf8'));
  assert.deepEqual(Object.keys(task).sort(), [...TRIAL_TASK_FIELDS].sort());
  const config = taskConfig(TASK);
  for (const field of TRIAL_TASK_FIELDS) assert.deepEqual(task[field], config[field]);
}));

test('without PLUGIN_SOURCE the host mounts the plugin in the checkout that holds the kit', () => withHost(({ host, state, fixture }) => {
  const ref = execFileSync('git', ['-C', CHECKOUT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const { run, result } = host(infraFixture(fixture('plugin')), { PLUGIN_SOURCE: undefined, EVAL_INPUT_SHA: ref });
  const version = JSON.parse(fs.readFileSync(path.join(CHECKOUT, 'plugin/plugin.json'), 'utf8')).version;
  assert.equal(fs.readFileSync(path.join(state, 'plugin-version'), 'utf8'), version);
  assert.deepEqual([result().source?.aiToolsRef, result().source?.pluginVersion], [ref, version], run.stderr);
}));

test('retained results are refused anywhere in the public checkout, including through a linked folder', () => withHost(({ host, tmp, fixture }) => {
  const dir = infraFixture(fixture('retention'));
  const link = path.join(tmp, 'checkout-link');
  fs.symlinkSync(CHECKOUT, link);
  const kitMode = fs.statSync(ROOT).mode;
  // Folders a failed guard could create inside the real checkout. Only ones that did not exist before the run are
  // removed afterwards; the run ids are random so they never name a folder someone already has there.
  const created = [];
  try {
    for (const root of [ROOT, path.join(ROOT, `results-${randomUUID()}`), path.join(CHECKOUT, `results-${randomUUID()}`),
      path.join(link, `results-${randomUUID()}`)]) {
      const runId = String(randomInt(1e12, 2 ** 47));
      const target = root === ROOT ? path.join(ROOT, `${runId}-1`) : path.join(fs.realpathSync(path.dirname(root)), path.basename(root));
      assert.equal(fs.existsSync(target), false, `${target} already exists; not running the host over it`);
      created.push(target);
      const { run } = host(dir, { EVAL_RESULTS_ROOT: root, GITHUB_RUN_ID: runId });
      assert.notEqual(run.status, 0, `results were retained at ${root}`);
      assert.match(run.stderr, /Retained results must be outside the public checkout/);
      assert.equal(fs.existsSync(target), false);
      assert.equal(fs.statSync(ROOT).mode, kitMode, 'the host changed the kit folder mode');
    }
  } finally {
    for (const dir of created) fs.rmSync(dir, { recursive: true, force: true });
    fs.chmodSync(ROOT, kitMode & 0o7777);
  }
}));

test('a malformed diagnostic in the driver result never costs the trial its published grade', () => withHost(({ host, fixture }) => {
  const dir = infraFixture(fixture('diagnostics'));
  writeJSON(path.join(dir, 'run-result.json'), runResult({ sessionErrors: [null] }));
  const { run, result, read } = host(dir);
  assert.equal(run.status, 1, run.stderr);
  assert.equal(result().status, 'infra_error', run.stderr);
  assert.match(read('summary.md'), /- Session errors in order: none\n/);
}));

test('trial output over the host import budget is an infrastructure failure and nothing of it is retained', () => withHost(({ host, fixture }) => {
  const { run, trialDir, result, read } = host(infraFixture(fixture('budget')), { FAKE_SPARSE: String(IMPORT_LIMITS.bytes + 1) });
  assert.equal(run.status, 1, run.stderr);
  assert.equal(result().status, 'infra_error');
  assert.match(read('host-error.log'), /import budget/);
  assert.equal(fs.existsSync(path.join(trialDir(), 'sparse.log')), false);
  assert.equal(fs.existsSync(path.join(trialDir(), 'run-result.json')), false, 'output over the budget was retained');
}));
