import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { trialIdentity, workingTree, rescoreIdentity, recordedFacts, launchDescriptor, LEGACY_LAUNCH, IDENTITY_VERSION } from '../lib/identity.mjs';
import { ROOT } from '../lib/tasks.mjs';
import { TRIAL_LIMITS, HARNESS_MOUNTS, COLLECTOR_MOUNTS } from '../lib/launch.mjs';
import { compare } from '../lib/statistics.mjs';

const copy = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-identity-'));
  for (const f of ['app-pin.json', 'harness', 'eval-container', 'scripts', 'lib', 'tasks']) fs.cpSync(path.join(ROOT, f), path.join(dir, f), { recursive: true });
  return dir;
};
// Fabricated eval commits and a fabricated result recorded under identity version 1 (eval commit in `driver`, image index
// digest in `container`).
const label = text => createHash('sha256').update(`wintermute-eval identity fixture ${text}`).digest('hex');
const EVAL_A = label('eval commit A').slice(0, 40), EVAL_B = label('eval commit B').slice(0, 40);
const recordedV1 = commit => ({ app: label('app'), harness: label('harness'), container: `sha256:${label('image index')}`,
  runner: 'arm64/4/17179869184', caps: '15/2700', task: label('task'), driver: commit, retryPolicy: 'infra-once-shared-caps-v1' });

test('J3, R4 and R15: a trial identity changes with what the container receives and runs, not with grading or unused files', () => {
  const dir = copy();
  try {
    const before = trialIdentity(workingTree(dir), 'roman-duration');
    assert.equal(before.identityVersion, IDENTITY_VERSION);
    // Grading, and files a trial never receives: the answer sheet, the runner smoke script, the image recipe (the image
    // is identified by its built config digest), hidden tests and grading-only task fields.
    for (const [file, text] of [['lib/trace.mjs', '// grading change'], ['lib/policy.mjs', '// not imported in the container'],
      ['harness/answers.md', 'New answer.'], ['eval-container/app-boot-smoke.sh', '# comment'], ['eval-container/Dockerfile', '# recipe comment'],
      ['tasks/roman-duration/task.toml', 'owner_models = ["sol:low"]'], ['lib/metrics.mjs', '// after the spend guard'],
      ['tasks/roman-duration/tests/added.test.mjs', '// hidden']]) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.appendFileSync(path.join(dir, file), `\n${text}\n`);
    }
    assert.deepEqual(trialIdentity(workingTree(dir), 'roman-duration'), before);
    // What the container receives (kickoff parts, files, seed bytes and modes) and runs (driver, spend guard), and the
    // task fields and effective caps the driver reads.
    for (const [label, change, field] of [
      ['shared kickoff rules', d => fs.appendFileSync(path.join(d, 'harness/kickoff-rules.md'), '\nNew rule.\n'), 'inputs'],
      ['agent instructions', d => fs.appendFileSync(path.join(d, 'harness/instructions.md'), '\nMore.\n'), 'inputs'],
      ['task kickoff notes', d => fs.appendFileSync(path.join(d, 'tasks/roman-duration/harness/kickoff.md'), '\nNote.\n'), 'inputs'],
      ['seed bytes', d => fs.appendFileSync(path.join(d, 'tasks/roman-duration/environment/seed/SPEC.md'), '\nAlso a CLI.\n'), 'inputs'],
      ['seed file mode', d => fs.chmodSync(path.join(d, 'tasks/roman-duration/environment/seed/package.json'), 0o755), 'inputs'],
      ['driver', d => fs.appendFileSync(path.join(d, 'scripts/driver.mjs'), '\n// driver change\n'), 'driver'],
      ['spend guard', d => fs.writeFileSync(path.join(d, 'lib/metrics.mjs'), fs.readFileSync(path.join(d, 'lib/metrics.mjs'), 'utf8').replace('nano / 1e11', 'nano / 1e10')), 'driver'],
      ['effective timeout', d => { const p = path.join(d, 'tasks/roman-duration/task.toml'); fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('timeout_seconds = 2700', 'timeout_seconds = 1800')); }, 'caps'],
      ['app pin', d => { const p = path.join(d, 'app-pin.json'); fs.writeFileSync(p, JSON.stringify({ ...JSON.parse(fs.readFileSync(p, 'utf8')), version: 'other' })); }, 'app'],
    ]) {
      const scratch = copy();
      try {
        change(scratch);
        assert.notEqual(trialIdentity(workingTree(scratch), 'roman-duration')[field], before[field], label);
      } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('J3: run-host assembles the inputs and launch from lib/launch.mjs, the code identity fingerprints', () => {
  const host = fs.readFileSync(path.join(ROOT, 'scripts/run-host.mjs'), 'utf8');
  // Each attempt's Docker timeout comes from its own caps (a retry's are reduced) plus the fingerprinted pad.
  for (const use of ['kickoffText(', 'INPUT_FILES', 'seedDir(', 'dockerRunArgs(', 'timeout: hostTimeoutMs(caps)']) assert.ok(host.includes(use), use);
  assert.ok(!host.includes("'--cpus'") && !host.includes('kickoff-rules.md'), 'no second copy of the launch or the kickoff assembly');
  // The baseline descriptor is preserved only for the exact collector launch fragment and approved wrapper bytes. The
  // hosted runner's container limits (TRIAL_LIMITS) replaced the VM's and are the only difference.
  const vmLimits = ['--tmpfs', '/run/eval:rw,exec,size=8g,mode=1777', '--shm-size', '1g', '--memory', '12g', '--cpus', '4'];
  const at = LEGACY_LAUNCH.args.indexOf('--tmpfs');
  assert.deepEqual(LEGACY_LAUNCH.args.slice(at, at + vmLimits.length), vmLimits);
  assert.deepEqual(launchDescriptor(workingTree(ROOT).read), { ...LEGACY_LAUNCH,
    args: [...LEGACY_LAUNCH.args.slice(0, at), ...TRIAL_LIMITS, ...LEGACY_LAUNCH.args.slice(at + vmLimits.length)] });
});

test('neither a different Docker limit nor an unrecognized wrapper command is normalized away', async () => {
  const before = trialIdentity(workingTree(ROOT), 'smoke');
  for (const [from, to] of [
    ["'--cpus', '2'", "'--cpus', '3'"],
    ["'--no-warnings', '/harness/scripts/collect-trial.mjs'", "'--trace-warnings', '/harness/scripts/collect-trial.mjs'"],
  ]) {
    const dir = copy();
    try {
      const launch = path.join(dir, 'lib/launch.mjs');
      const source = fs.readFileSync(launch, 'utf8');
      assert.ok(source.includes(from));
      fs.writeFileSync(launch, source.replace(from, to));
      const changed = await import(pathToFileURL(path.join(dir, 'lib/identity.mjs')));
      const after = changed.trialIdentity(changed.workingTree(dir), 'smoke');
      assert.notEqual(after.launch, before.launch, to);
      assert.deepEqual(after, { ...before, launch: after.launch });
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test('changing only the wrapper source changes the v3 launch identity', () => {
  const tree = workingTree(ROOT);
  const baseline = trialIdentity(tree, 'smoke');
  const wrapper = 'scripts/collect-trial.mjs', source = String(tree.read(wrapper));
  assert.ok(source.includes("stdio: 'inherit'"));
  const changed = timeout => trialIdentity({ ...tree, read: file => file === wrapper
    ? source.replace("stdio: 'inherit'", `stdio: 'inherit', timeout: ${timeout}`) : tree.read(file) }, 'smoke');
  const first = changed(1000);
  assert.notEqual(first.launch, baseline.launch);
  assert.notEqual(first.launch, changed(2000).launch);
  assert.deepEqual(first, { ...baseline, launch: first.launch });
});

const legacyTask = 'fabricated';
const legacyInputs = 'ab11f0de1c70d6f55823515d28971288af3ae25d2e3de54e012ab13db0430c2c';

async function legacyFixture(t, { changeLiveFormat = false } = {}) {
  const dir = copy();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const block = "  const input = path.join(temp, 'input');\n        maxBuffer: 8 * 1024 * 1024,\n";
  const digest = createHash('sha256').update(block).digest('hex');
  // Accept only this fabricated launch in the copied module; the historical launch is not in this repository.
  const identityFile = path.join(dir, 'lib/identity.mjs');
  const source = fs.readFileSync(identityFile, 'utf8');
  fs.writeFileSync(identityFile, source.replace(/const LEGACY_LAUNCH_BLOCK = '[a-f0-9]{64}';/, `const LEGACY_LAUNCH_BLOCK = '${digest}';`));
  if (changeLiveFormat) {
    const launch = path.join(dir, 'lib/launch.mjs');
    fs.renameSync(launch, path.join(dir, 'lib/original-launch.mjs'));
    fs.writeFileSync(launch, `export * from './original-launch.mjs';
import { kickoffText as original } from './original-launch.mjs';
export const kickoffText = (...args) => 'Live kickoff preface.\\n' + original(...args);
`);
  }
  const api = await import(pathToFileURL(identityFile));
  const { read } = api.workingTree(dir);
  const files = new Map([
    ['scripts/run-host.mjs', block],
    [`tasks/${legacyTask}/task.toml`, `id = "${legacyTask}"\nbudget_usd = 15\ntimeout_seconds = 2700\n`],
    [`tasks/${legacyTask}/instruction.md`, 'Task instruction.\n'],
    ['harness/kickoff-rules.md', Buffer.from('Shared rules.\r\n')],
    [`tasks/${legacyTask}/harness/kickoff.md`, 'Task kickoff.'],
    ['app-pin.json', '{"version":"fabricated"}\n'],
    ['harness/instructions.md', 'Agent instructions.\n'],
  ]);
  const tree = {
    read: file => files.get(file) ?? read(file),
    entries: dir => dir === `tasks/${legacyTask}/environment/seed`
      ? [{ path: 'README.md', mode: '100644', bytes: Buffer.from('Seed contents.\n') }] : [],
  };
  const recorded = recordedV1(EVAL_A);
  const rescored = api.rescoreFromTree(recorded, tree, { [recorded.container]: { config: 'fabricated config' } }, legacyTask);
  assert.equal(rescored.note, null);
  return { api, tree, rescored };
}

test('rescoring produces the exact legacy input fingerprint', async t => {
  const { rescored } = await legacyFixture(t);
  assert.equal(rescored.identity.inputs, legacyInputs);
});

test('changing the live kickoff format does not change the legacy input fingerprint', async t => {
  const { api, tree, rescored } = await legacyFixture(t, { changeLiveFormat: true });
  assert.notEqual(api.trialIdentity(tree, legacyTask).inputs, legacyInputs);
  assert.equal(rescored.identity.inputs, legacyInputs);
});

test('rescoring refuses a launch it does not recognise, keeping the recorded identity', () => {
  // The kit keeps only the digest of the launch that version 1 and 2 results ran, so a commit of today's kit, whose
  // launch lives in lib/launch.mjs, is not a recognised one.
  const dir = copy();
  try {
    const git = (...args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe', encoding: 'utf8',
      env: { ...process.env, GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@example.invalid', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@example.invalid' } }).trim();
    git('init', '--quiet');
    git('add', '.'); git('commit', '--quiet', '-m', 'current launch');
    const head = git('rev-parse', 'HEAD');
    const result = rescoreIdentity(recordedV1(head), dir, 'roman-duration');
    assert.deepEqual(result.identity, recordedV1(head));
    assert.match(result.note, /not a recognised one/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Version 1 and 2 results came from the earlier private eval repository, whose commits this repository doesn't have.
test('a legacy result whose eval commit is not in this clone, or that names none, keeps its recorded identity', () => {
  const missing = recordedV1('f'.repeat(40));
  let { identity, note } = rescoreIdentity(missing, ROOT, 'roman-duration');
  assert.deepEqual(identity, missing);
  assert.match(note, /not in this clone/);
  ({ identity, note } = rescoreIdentity({ ...missing, driver: 'local' }, ROOT, 'roman-duration'));
  assert.deepEqual(identity, { ...missing, driver: 'local' });
  assert.match(note, /names no eval commit/);
});

const row = (task, trial, identity, extra = {}) => ({ task, trial, identity, status: 'complete', split: 'regression', passed: true, violations: 0,
  trace: { complete: true, checks: {} }, wallSeconds: 100, costUsd: 1, scorer: `0123456789abcdef:${task.padStart(16, '0')}`, ...extra });
const v3 = { identityVersion: 3, app: 'a', inputs: 'i', container: 'sha256:c', runner: 'r', caps: '15/2700', task: 't', driver: 'd', launch: 'l' };
const tasks = ['a', 'b', 'c', 'd', 'e', 'f'];

test('compare pairs re-scored results across eval commits and refuses an unconverted row; the retry policy matters only to a retry', () => {
  const baseline = tasks.map(t => row(t, 1, { ...v3, evalCommit: EVAL_A.slice(0, 7), image: 'sha256:1', retryPolicy: 'infra-once-shared-caps-v1' }));
  const candidate = tasks.map(t => row(t, 1, { ...v3, evalCommit: EVAL_B.slice(0, 7), image: 'sha256:2', retryPolicy: 'infra-once-shared-caps-v2' }));
  assert.doesNotThrow(() => compare(baseline, candidate));
  const legacy = candidate.map((r, i) => i ? r : { ...r, identity: recordedV1(EVAL_B) });
  assert.throws(() => compare(baseline, legacy), /identity mismatch/i);
  const retriedRow = candidate.map((r, i) => i ? r : { ...r, attempt: { number: 2, final: true } });
  assert.throws(() => compare(baseline, retriedRow), /identity mismatch/i, 'a retry under another retry policy');
});

test('J6: a regrade keeps run-host\'s attempt facts, so compare still pairs the final attempt of a retried trial', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-regrade-'));
  try {
    const attempt = { number: 1, final: false, policy: 'infra-once-shared-caps-v2', retry: 'candidate-a-1-retry' };
    fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify({ attempt, source: { arm: 'candidate' }, status: 'infra_error' }));
    assert.deepEqual(recordedFacts(dir), { attempt, source: { arm: 'candidate' } });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const identity = { ...v3, retryPolicy: 'infra-once-shared-caps-v2' };
  const baseline = tasks.map(t => row(t, 1, identity));
  const candidate = [...tasks.map(t => row(t, 1, identity, t === 'a' ? { attempt: { number: 2, final: true } } : {})),
    row('a', 1, identity, { status: 'infra_error', attempt: { number: 1, final: false } })];
  assert.doesNotThrow(() => compare(baseline, candidate));
});

test('J7: two unconverted rows pair only when their whole recorded identity matches', () => {
  const v2 = { identityVersion: 2, app: 'a', container: 'sha256:recipe', harness: 'h', runner: 'r', caps: '15/2700', task: 't', driver: 'd', launch: 'l' };
  const baseline = tasks.map(t => row(t, 1, { ...v2, evalCommit: EVAL_A.slice(0, 7), image: 'sha256:1' }));
  assert.doesNotThrow(() => compare(baseline, tasks.map(t => row(t, 1, { ...v2, evalCommit: EVAL_B.slice(0, 7), image: 'sha256:2' }))));
  assert.throws(() => compare(baseline, tasks.map(t => row(t, 1, { ...v2, harness: 'other instructions' }))), /identity mismatch/i);
});

test('the container gets every module its mounted code imports, and none of the host-only trial-output reader', () => {
  const mounted = [...HARNESS_MOUNTS, ...COLLECTOR_MOUNTS];
  for (const file of mounted) {
    const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
    for (const [, spec] of source.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) {
      assert.ok(mounted.includes(path.posix.join(path.posix.dirname(file), spec)), `${file} imports ${spec}, which is not mounted`);
    }
  }
  // Host-only code: changing it changes no trial's identity.
  const tree = workingTree(ROOT), module = 'lib/trial-output.mjs';
  assert.ok(tree.read(module), `${module} is missing`);
  const changed = { ...tree, read: p => p === module ? Buffer.from('changed') : tree.read(p) };
  assert.deepEqual(trialIdentity(changed, 'fixture'), trialIdentity(tree, 'fixture'));
});
