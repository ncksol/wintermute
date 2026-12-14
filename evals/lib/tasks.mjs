import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
// Git on the candidate checkout reads no host config or attributes, system ones included: no hooks, filters or replace
// refs from the host.
const gitEnv = () => ({ PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1',
  GIT_NO_REPLACE_OBJECTS: '1' });

const KIND_VALUES = ['yes', 'no', 'either'];
// Each unit's expected review kind (task.toml critical_<unit> and security_<unit>), for the review_kind check: null when
// the task states none. Grading only: the trial never sees them (lib/launch.mjs TRIAL_TASK_FIELDS).
export function reviewKinds(config) {
  const invalid = why => new Error(`Invalid task review-kind expectations: ${why}`);
  if (Object.hasOwn(config, 'critical')) throw invalid('use critical_<unit> and security_<unit>, not critical');
  const units = Object.keys(config).filter(k => k.startsWith('unit_')).map(k => k.slice(5));
  const keyed = Object.keys(config).filter(k => /^(critical|security)_/.test(k));
  if (!keyed.length) return null;
  const stray = keyed.find(k => !units.includes(k.replace(/^(critical|security)_/, '')));
  if (stray) throw invalid(`${stray} names no unit_ key`);
  const kinds = [];
  for (const unit of units) {
    const critical = config[`critical_${unit}`], security = config[`security_${unit}`];
    if (!KIND_VALUES.includes(critical) || !KIND_VALUES.includes(security)) {
      throw invalid(`unit ${unit} needs critical_${unit} and security_${unit}, each "yes", "no" or "either"`);
    }
    // Touching security is a critical trigger (core 1.12.0:58).
    if (security === 'yes' && critical !== 'yes' || security === 'either' && critical === 'no') {
      throw invalid(`unit ${unit}: security_${unit} = "${security}" with critical_${unit} = "${critical}"`);
    }
    kinds.push([unit, { critical, security }]);
  }
  // fromEntries, so a unit labelled __proto__ stays an own key.
  return Object.fromEntries(kinds);
}

export function taskConfig(id) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) throw new Error('Invalid task id');
  const dir = path.join(ROOT, 'tasks', id);
  const config = {};
  // Our task metadata uses the JSON-compatible scalar/array subset of TOML.
  for (const line of fs.readFileSync(path.join(dir, 'task.toml'), 'utf8').split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const m = line.match(/^([a-z_]+)\s*=\s*(.+)$/);
    if (!m) throw new Error(`Unsupported task metadata: ${id}`);
    config[m[1]] = JSON.parse(m[2]);
  }
  if (config.id !== id || config.timeout_seconds > 2700 || config.budget_usd > 15 ||
    !(config.timeout_seconds > 0) || !(config.budget_usd > 0) || !Array.isArray(config.targets) ||
    !Number.isInteger(config.expected_tests) || config.expected_tests < 1) throw new Error('Invalid task limits');
  config.units = Object.fromEntries(Object.entries(config).filter(([k]) => k.startsWith('unit_')).map(([k, v]) => [k.slice(5), v]));
  config.reviewKinds = reviewKinds(config);
  return { ...config, dir };
}

export function verifyTree(tree, testsDir, { image, expectedTests, timeoutMs = 110000, outputLimitBytes = 1024 * 1024 } = {}) {
  if (!Number.isInteger(expectedTests) || expectedTests < 1) throw new Error('Trusted expected test count is required');
  // eval-run sets WINTERMUTE_EVAL_RUN: there, candidate code and task inputs run only in the offline verifier container.
  if (!image && process.env.WINTERMUTE_EVAL_RUN === '1') throw new Error('eval-run verifies only in the offline verifier container');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 110000 ||
      !Number.isInteger(outputLimitBytes) || outputLimitBytes < 1024 || outputLimitBytes > 1024 * 1024) throw new Error('Invalid verifier limits');
  const dest = path.join(tree, '.hidden-tests');
  // lstat: a link there, dangling or not, is the candidate's and is never followed.
  if (fs.lstatSync(dest, { throwIfNoEntry: false })) return { passed: false, tests: 0, pass: 0, expectedTests, failure: 'reserved_path',
    output: 'Candidate contains reserved hidden-test directory' };
  fs.cpSync(testsDir, dest, { recursive: true, dereference: false });
  const testFiles = fs.readdirSync(dest).filter(f => f.endsWith('.mjs')).map(f => `.hidden-tests/${f}`);
  const reportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wintermute-report-'));
  const container = image ? `wintermute-verifier-${randomUUID()}` : null;
  try {
    const report = path.join(reportDir, 'events.jsonl');
    const command = image ? 'docker' : process.execPath;
    const args = image ? [
    'run', '--rm', '--name', container, '--label', 'wintermute-eval=1', '--network', 'none', '--cap-drop', 'ALL',
    '--cap-add', 'SETUID', '--cap-add', 'SETGID', '--cap-add', 'KILL', '--security-opt', 'no-new-privileges',
    '--pids-limit', '256', '--memory', '2g', '--cpus', '2', '--read-only',
    '-e', 'WINTERMUTE_VERIFIER_ISOLATED=1', '-v', `${path.join(ROOT, 'verifier')}:/verifier:ro`,
    '--tmpfs', '/tmp:rw,noexec,size=64m', '-v', `${tree}:/candidate:ro`, '-w', '/candidate',
    image, 'node', '/verifier/launch.mjs', '/tmp/events.jsonl', String(timeoutMs), String(outputLimitBytes), ...testFiles,
    ] : [path.join(ROOT, 'verifier/launch.mjs'), report, String(timeoutMs), String(outputLimitBytes), ...testFiles];
    const run = spawnSync(command, args, { cwd: tree, encoding: 'utf8', timeout: timeoutMs + 30000,
      maxBuffer: 8 * 1024 * 1024, env: { PATH: process.env.PATH, HOME: process.env.HOME } });
    const packets = (run.stdout ?? '').split('\n').slice(0, -1).filter(Boolean).map(JSON.parse);
    const limit = packets.find(p => ['timeout', 'output_limit'].includes(p.limitTripped))?.limitTripped;
    if (run.error && !limit) throw run.error;
    if (!run.stdout) throw new Error(`Hidden reporter missing: ${run.stderr ?? ''}`);
    const envelope = packets.findLast(p => Array.isArray(p.events));
    if (!envelope?.verifierStarted) {
      if (!envelope && packets.some(p => p.verifierStarted) && run.status !== 0) {
        return { passed: false, tests: 0, pass: 0, expectedTests, failure: limit ?? 'terminated',
          killNotes: packets.filter(p => p.killNote).map(p => p.killNote), exitCode: run.status, output: run.stderr };
      }
      throw new Error(`Hidden verifier could not start: ${envelope?.output ?? run.stderr ?? ''}`);
    }
    const { events, output: diagnostic, killNotes } = envelope;
    const failure = limit ?? envelope.failure;
    const summary = events.filter(e => e.type === 'test:summary').at(-1)?.data;
    const counts = summary?.counts;
    const individual = events.filter(e => ['test:pass', 'test:fail'].includes(e.type) && e.data.details?.type !== 'suite');
    const tests = counts?.tests ?? individual.length, pass = counts?.passed ?? individual.filter(e => e.type === 'test:pass').length;
    const countsAgree = !!counts && individual.length === tests && individual.filter(e => e.type === 'test:pass').length === pass;
    const output = `${diagnostic ?? ''}${run.stderr ?? ''}` + events.filter(e => ['test:stdout', 'test:stderr', 'test:fail'].includes(e.type))
      .map(e => JSON.stringify(e)).join('\n');
    return { passed: !failure && run.status === 0 && summary?.success === true && tests === expectedTests &&
      pass === tests && countsAgree, tests, pass, expectedTests, countsAgree, failure, killNotes, exitCode: run.status, output,
      network: image ? 'none' : 'local-oracle-only' };
  } finally {
    try {
      if (container) {
        const cleanup = spawnSync('docker', ['rm', '--force', container], { encoding: 'utf8', timeout: 30000 });
        if (cleanup.error) throw cleanup.error;
        if (cleanup.status !== 0 && !/No such container/i.test(cleanup.stderr ?? '')) {
          throw new Error(`Verifier container cleanup failed: ${cleanup.stderr ?? ''}`);
        }
      }
    } finally { fs.rmSync(reportDir, { recursive: true, force: true }); }
  }
}

export function oracle(id, options = {}) {
  const task = taskConfig(id);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wintermute-oracle-'));
  try {
    const seed = path.join(tmp, 'seed'), reference = path.join(tmp, 'reference');
    fs.cpSync(path.join(task.dir, 'environment/seed'), seed, { recursive: true });
    fs.cpSync(seed, reference, { recursive: true });
    fs.cpSync(path.join(task.dir, 'solution'), reference, { recursive: true });
    return { task: id, seed: verifyTree(seed, path.join(task.dir, 'tests'), { ...options, expectedTests: task.expected_tests }),
      reference: verifyTree(reference, path.join(task.dir, 'tests'), { ...options, expectedTests: task.expected_tests }) };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

export function verifyOrigin(origin, id, options) {
  const task = taskConfig(id);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wintermute-hidden-'));
  const tree = path.join(tmp, 'candidate');
  try {
    // The origin's main branch exactly: `clone --branch main` would also take a tag named main.
    let main;
    try {
      main = execFileSync('git', ['--git-dir', origin, 'rev-parse', '--verify', '--end-of-options', 'refs/heads/main^{commit}'],
        { encoding: 'utf8', stdio: 'pipe', env: gitEnv() }).trim();
    } catch { throw new Error('The origin has no refs/heads/main commit'); }
    // No template: a hook installed in Git's template folder would otherwise run on checkout.
    execFileSync('git', ['clone', '--template=', '--no-local', '--branch', 'main', origin, tree], { stdio: 'pipe', timeout: 30000, env: gitEnv() });
    const sha = execFileSync('git', ['-C', tree, 'rev-parse', '--verify', '--end-of-options', 'HEAD^{commit}'], { encoding: 'utf8', env: gitEnv() }).trim();
    if (sha !== main) throw new Error('The candidate checkout is not the origin\'s refs/heads/main');
    return { sha, ...verifyTree(tree, path.join(task.dir, 'tests'), { ...options, expectedTests: task.expected_tests }) };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
