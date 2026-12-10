import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { kickoffParts, kickoffText, INPUT_FILES, seedDir, TRIAL_TASK_FIELDS, HARNESS_MOUNTS, HOST_TIMEOUT_PAD_SECONDS,
  dockerRunArgs, measuredLaunchArgs, LAUNCH_PLACEHOLDERS } from './launch.mjs';
import { trialCaps } from './retry.mjs';

// A trial's identity names only what can change how a trial behaves: what the container receives (kickoff, files, seed),
// how the host launches it, the runnable image, the driver code, the task fields and caps the driver reads. Grading is
// covered by `scorer`, so a grading change never breaks pairing. Version 3 fingerprints the delivered inputs and the
// effective launch and caps instead of source text, and the image by its config digest instead of its recipe.
export const IDENTITY_VERSION = 3;

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = parts => {
  const sum = createHash('sha256');
  for (const [name, bytes] of parts) sum.update(name).update('\0').update(bytes ?? '\u0000missing').update('\0');
  return sum.digest('hex');
};

// The driver imports only the spend guard from lib/metrics.mjs; the rest of that file was grading code until it moved.
export function spendGuard(source) {
  const text = String(source ?? '');
  const start = text.indexOf('export function nanoCharge(');
  const end = text.indexOf('\n}\n', text.indexOf('export function spendState('));
  if (start < 0 || end < 0) throw new Error('Spend guard not found in lib/metrics.mjs');
  return text.slice(start, end + 2);
}
export function taskFields(toml) {
  const config = {};
  for (const line of String(toml ?? '').split('\n')) {
    const m = line.match(/^([a-z_]+)\s*=\s*(.+)$/);
    if (m && TRIAL_TASK_FIELDS.includes(m[1])) config[m[1]] = JSON.parse(m[2]);
  }
  return config;
}
const capsText = caps => `${caps.budgetUsd}/${caps.timeoutSeconds}`;

// Only the reviewed wrapper can use the v3 exception: it controls how the driver starts and loads capture code afterward.
const COLLECTOR_WRAPPER_SHA256 = '06c9140db626b894612261c60335af6827828a02e9a85c8212f9ed4c70ce4100';
export function launchDescriptor(read) {
  const wrapper = read('scripts/collect-trial.mjs');
  const collectorWrapper = wrapper == null ? null : sha256(wrapper);
  const args = dockerRunArgs(LAUNCH_PLACEHOLDERS);
  const measured = collectorWrapper === COLLECTOR_WRAPPER_SHA256 ? measuredLaunchArgs(args, LAUNCH_PLACEHOLDERS) : args;
  return { args: measured, hostTimeoutPadSeconds: HOST_TIMEOUT_PAD_SECONDS, kickoff: kickoffParts('<task>'),
    inputs: INPUT_FILES, seed: seedDir('<task>'), mounts: HARNESS_MOUNTS, ...(measured === args ? { collectorWrapper } : {}) };
}
const launchDigest = descriptor => digest([['launch', JSON.stringify(descriptor)]]);

// read(relPath) returns the file's bytes or null; entries(relDir) returns [{ path, mode, bytes }] under that directory.
export function trialIdentity(tree, taskId) {
  return identityFromTree(tree, taskId);
}

function identityFromTree({ read, entries }, taskId, { legacy = false } = {}) {
  const config = taskFields(read(`tasks/${taskId}/task.toml`));
  const seedPath = legacy ? legacyTaskPath(LEGACY_LAUNCH.seed, taskId) : seedDir(taskId);
  const seed = entries(seedPath).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  if (!seed.length) throw new Error(`Seed ${seedPath} not found`);
  const inputFiles = legacy ? LEGACY_LAUNCH.inputs : INPUT_FILES;
  return {
    app: sha256(JSON.stringify(JSON.parse(String(read('app-pin.json'))))),
    inputs: digest([['kickoff.md', legacy ? legacyKickoffText(read, taskId) : kickoffText(read, taskId)],
      ...inputFiles.map(([from, to]) => [to, read(from)]),
      ...seed.map(e => [`seed/${e.path}:${e.mode}`, e.bytes])]),
    driver: digest([['scripts/driver.mjs', read('scripts/driver.mjs')], ['lib/security.mjs', read('lib/security.mjs')],
      ['lib/control.mjs', read('lib/control.mjs')], ['lib/account.mjs', read('lib/account.mjs')],
      ['spend-guard', spendGuard(read('lib/metrics.mjs'))]]),
    launch: launchDigest(legacy ? LEGACY_LAUNCH : launchDescriptor(read)),
    task: digest([['config', JSON.stringify(TRIAL_TASK_FIELDS.map(k => [k, config[k] ?? null]))]]),
    caps: capsText(trialCaps(config)),
    identityVersion: IDENTITY_VERSION,
  };
}

const modeOf = stat => stat.isSymbolicLink() ? '120000' : stat.mode & 0o111 ? '100755' : '100644';
export function workingTree(root) {
  return {
    read: p => fs.existsSync(path.join(root, p)) ? fs.readFileSync(path.join(root, p)) : null,
    entries: dir => {
      const base = path.join(root, dir);
      if (!fs.existsSync(base)) return [];
      return fs.readdirSync(base, { recursive: true }).map(String).flatMap(f => {
        const p = path.join(base, f), stat = fs.lstatSync(p);
        if (stat.isSymbolicLink()) return [{ path: f, mode: modeOf(stat), bytes: fs.readlinkSync(p) }];
        return stat.isFile() ? [{ path: f, mode: modeOf(stat), bytes: fs.readFileSync(p) }] : [];
      });
    },
  };
}
export function commitTree(root, commit) {
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
  return {
    read: p => { try { return git('show', '--end-of-options', `${commit}:${p}`); } catch { return null; } },
    entries: dir => {
      let listing;
      try { listing = String(git('ls-tree', '-r', '-z', '--end-of-options', commit, '--', `${dir}/`)); } catch { return []; }
      return listing.split('\0').filter(Boolean).map(line => {
        const [meta, file] = line.split('\t');
        const [mode, , oid] = meta.split(' ');
        return { path: file.slice(dir.length + 1), mode, bytes: git('cat-file', 'blob', '--end-of-options', oid) };
      });
    },
  };
}

// Results recorded before version 3 ran the launch below (scripts/run-host.mjs in three earlier harness commits): the
// /input assembly and docker run block, from `const input = path.join(temp, 'input');` through its maxBuffer line,
// had this sha256. Their launch is recognised only when the commit's block is byte-identical.
const LEGACY_LAUNCH_BLOCK = 'ab202b27c8585e0e34cbbb77ee0d9fcdd646e4de5746da907fff4249bb6e6921';
export const LEGACY_LAUNCH = {
  args: ['run', '--rm', '--name', '<name>', '--label', 'wintermute-eval=1', '-i', '--tmpfs', '/run/eval:rw,exec,size=8g,mode=1777',
    '--shm-size', '1g', '--memory', '12g', '--cpus', '4', '-v', '<plugin>:/plugin:ro', '-v', '<input>:/input:ro', '-v', '<out>:/out:rw',
    '-v', '<root>/scripts/driver.mjs:/harness/scripts/driver.mjs:ro', '-v', '<root>/lib/security.mjs:/harness/lib/security.mjs:ro',
    '-v', '<root>/lib/metrics.mjs:/harness/lib/metrics.mjs:ro', '-v', '<root>/lib/policy.mjs:/harness/lib/policy.mjs:ro',
    '-v', '<root>/lib/control.mjs:/harness/lib/control.mjs:ro', '-v', '<root>/lib/account.mjs:/harness/lib/account.mjs:ro',
    '<image>', 'node', '--no-warnings', '/harness/scripts/driver.mjs'],
  hostTimeoutPadSeconds: 900,
  kickoff: ['tasks/<task>/instruction.md', 'harness/kickoff-rules.md', 'tasks/<task>/harness/kickoff.md'],
  inputs: [['app-pin.json', 'app-pin.json'], ['harness/instructions.md', 'instructions.md']],
  seed: 'tasks/<task>/environment/seed',
  mounts: ['scripts/driver.mjs', 'lib/security.mjs', 'lib/metrics.mjs', 'lib/policy.mjs', 'lib/control.mjs', 'lib/account.mjs'],
};

const legacyTaskPath = (pattern, taskId) => pattern.replace('<task>', () => taskId);
// Preserve the bytes delivered by the recognised legacy launch, even if the live kickoff format changes.
function legacyKickoffText(read, taskId) {
  return LEGACY_LAUNCH.kickoff.map(pattern => {
    const file = legacyTaskPath(pattern, taskId);
    const bytes = read(file);
    if (bytes == null) throw new Error(`Kickoff part ${file} not found`);
    return String(bytes);
  }).join('\n\n');
}

export function legacyLaunchBlock(source) {
  const text = String(source ?? '');
  const start = text.indexOf("  const input = path.join(temp, 'input');");
  const marker = '        maxBuffer: 8 * 1024 * 1024,\n';
  const end = text.indexOf(marker, start);
  return start < 0 || end < 0 ? null : text.slice(start, end + marker.length);
}

// Trials run only the pinned image and record its config digest (lib/image.mjs, image-pin.json). Builds before version 3
// recorded only the image id; their build-log lines are in receipts/image-builds.json.
export function imageReceipts(root) {
  const file = path.join(root, 'receipts/image-builds.json');
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
}

// A result recorded under version 1 (eval commit in `driver`, image index digest in `container`) or 2 (eval commit in
// `evalCommit`, index digest in `image`) gets version 3, computed from that commit's files with the launch the commit
// really ran, the caps the driver recorded and the image config from the build receipt. Anything that can't be
// established stays as recorded, with a note, so compare refuses it rather than pairing it on a guess.
export function rescoreIdentity(identity = {}, root, taskId, recorded = {}) {
  if (identity.identityVersion === IDENTITY_VERSION) return { identity, note: null };
  const commit = identity.identityVersion === 2 ? identity.evalCommit : identity.driver;
  if (!/^[a-f0-9]{40}$/.test(commit ?? '')) return { identity, note: 'Identity not recomputed: the result names no eval commit' };
  const short = commit.slice(0, 7);
  try { execFileSync('git', ['-C', root, 'cat-file', '-e', '--end-of-options', `${commit}^{commit}`], { stdio: 'ignore' }); }
  catch { return { identity, note: `Identity not recomputed: eval commit ${short} is not in this clone (fetch full history)` }; }
  return rescoreFromTree(identity, commitTree(root, commit), imageReceipts(root), taskId, recorded);
}
// The same, from a tree of the eval commit's files (`read` and `entries`, as from commitTree or workingTree).
export function rescoreFromTree(identity, tree, receipts, taskId, recorded = {}) {
  const commit = identity.identityVersion === 2 ? identity.evalCommit : identity.driver, short = String(commit).slice(0, 7);
  const block = legacyLaunchBlock(tree.read('scripts/run-host.mjs'));
  if (!block || sha256(block) !== LEGACY_LAUNCH_BLOCK) return { identity, note: `Identity not recomputed: the launch at ${short} is not a recognised one` };
  try {
    const computed = identityFromTree(tree, taskId, { legacy: true });
    const index = identity.identityVersion === 2 ? identity.image : identity.container;
    const receipt = receipts[index];
    const { harness, ...kept } = identity;
    // The first attempt's effective caps: as the driver recorded them, or from the task caps the identity recorded (a
    // retry's driver records only what was left). A result with neither is not recomputed.
    const raw = String(identity.caps ?? '').match(/^(\d+(?:\.\d+)?)\/(\d+)$/);
    const caps = recorded.caps ? capsText(recorded.caps) : raw ? capsText(trialCaps({ budget_usd: Number(raw[1]), timeout_seconds: Number(raw[2]) })) : null;
    if (!caps) return { identity, note: `Identity not recomputed from ${short}: no recorded caps` };
    return { identity: { ...kept, ...computed, caps, evalCommit: commit, image: index,
      container: receipt?.config ?? `unknown:${index}` },
    note: receipt ? null : `Image ${index} has no build receipt; its config digest is unknown` };
  } catch (error) {
    return { identity, note: `Identity not recomputed from ${short}: ${error.message}` };
  }
}

// A regrade keeps the attempt and source facts, and any host-recorded interruption even when the driver exported nothing.
export function recordedFacts(dir) {
  const file = path.join(dir, 'results.json');
  if (!fs.existsSync(file)) return {};
  const { attempt, source, status, termination, driverFailure, identity, trial } = JSON.parse(fs.readFileSync(file, 'utf8'));
  return { ...(attempt && typeof attempt === 'object' ? { attempt } : {}), ...(source ? { source } : {}),
    ...(status === 'failed' && termination === 'driver_interrupted' && driverFailure ? { driverFailure, identity, trial } : {}) };
}
