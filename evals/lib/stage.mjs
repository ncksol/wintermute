import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

// eval-run's run job completes each requested task in the pinned kit: the task inputs (task.toml, instruction, harness
// notes, environment and seed) are the pinned kit's own, which the user reviewed with the pin; the hidden tests and
// reference solution come from the holdout. It then deletes the holdout checkout, so that no later step or container can
// reach it, and records the hidden-file inventory digest. Only regular files and directories are used; links in staged
// inputs or their parents through the kit or holdout root fail the stage. Refused paths are JSON-quoted for the log.
export const TASK_INPUTS = Object.freeze(['task.toml', 'instruction.md', 'harness', 'environment']);
export const HIDDEN_DIRS = Object.freeze(['tests', 'solution']);

const modeOf = stat => stat.mode & 0o111 ? '100755' : '100644';
function copyRegular(from, to) {
  const stat = fs.lstatSync(from);
  if (stat.isDirectory()) {
    fs.mkdirSync(to);
    for (const name of fs.readdirSync(from).sort()) copyRegular(path.join(from, name), path.join(to, name));
  } else if (stat.isFile()) {
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(to, modeOf(stat) === '100755' ? 0o755 : 0o644);
  } else throw new Error(`Only regular files and directories are staged: ${JSON.stringify(from)}`);
}
function inventory(dir, prefix) {
  const files = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const p = path.join(dir, name), stat = fs.lstatSync(p);
    if (stat.isDirectory()) files.push(...inventory(p, `${prefix}/${name}`));
    else if (stat.isFile()) files.push({ path: `${prefix}/${name}`, mode: modeOf(stat),
      sha256: createHash('sha256').update(fs.readFileSync(p)).digest('hex') });
    else throw new Error(`Only regular files and directories are staged: ${JSON.stringify(p)}`);
  }
  return files;
}
// One line per hidden file, "<mode> <sha256> tasks/<id>/<tests|solution>/<path>", sorted by path.
export function hiddenDigest(files) {
  const lines = [...files].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    .map(f => `${f.mode} ${f.sha256} ${f.path}\n`).join('');
  return `sha256:${createHash('sha256').update(lines).digest('hex')}`;
}
// True when root/parts... is a directory reached through directories only; a link on the way fails the stage.
function directory(root, ...parts) {
  let p = path.resolve(root);
  for (const part of ['', ...parts]) {
    p = path.join(p, part);
    const stat = fs.lstatSync(p, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) throw new Error(`Only regular files and directories are staged: ${JSON.stringify(p)}`);
    if (!stat?.isDirectory()) return false;
  }
  if (fs.realpathSync(p) !== path.join(fs.realpathSync(root), ...parts)) {
    throw new Error(`A staged path leaves its checkout: ${JSON.stringify(p)}`);
  }
  return true;
}

// The user's per-trial caps. The kit checks its own task.toml against them by type as well as by size:
// run-host adds a pad to timeout_seconds, and a string there would concatenate.
export const TRIAL_CAPS = Object.freeze({ timeoutSeconds: 2700, budgetUsd: 15 });
export function checkStagedLimits(config) {
  const { timeout_seconds: timeout, budget_usd: budget } = config;
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > TRIAL_CAPS.timeoutSeconds ||
    typeof budget !== 'number' || !Number.isFinite(budget) || budget <= 0 || budget > TRIAL_CAPS.budgetUsd) {
    throw new Error('Invalid staged task limits');
  }
  return config;
}

function checkRegular(p) {
  const stat = fs.lstatSync(p);
  if (stat.isDirectory()) for (const name of fs.readdirSync(p)) checkRegular(path.join(p, name));
  else if (!stat.isFile()) throw new Error(`Only regular files and directories are staged: ${JSON.stringify(p)}`);
}

// `kit` and `holdout` are the two roots. Returns { tasks, hiddenDigest, files }; the holdout checkout is
// gone afterwards, whether or not staging worked.
export function stageTasks({ kit, holdout, tasks, validate }) {
  try {
    const files = [];
    for (const id of tasks) {
      if (!directory(kit, 'tasks', id)) throw new Error(`Task ${id} is not in the pinned kit`);
      const dest = path.join(kit, 'tasks', id);
      for (const item of TASK_INPUTS) {
        const input = path.join(dest, item);
        if (!fs.lstatSync(input, { throwIfNoEntry: false })) throw new Error(`Task ${id} has no ${item}`);
        checkRegular(input);
      }
      for (const dir of HIDDEN_DIRS) fs.rmSync(path.join(dest, dir), { recursive: true, force: true });
      for (const dir of HIDDEN_DIRS) {
        const hidden = path.join(holdout, 'tasks', id, dir);
        if (!directory(holdout, 'tasks', id, dir)) throw new Error(`The holdout has no ${dir} for task ${id}`);
        const listed = inventory(hidden, `tasks/${id}/${dir}`);
        if (!listed.length) throw new Error(`The holdout's ${dir} for task ${id} is empty`);
        copyRegular(hidden, path.join(dest, dir));
        files.push(...listed);
      }
      validate(id);
    }
    return { tasks: [...tasks], hiddenDigest: hiddenDigest(files), files: files.length };
  } finally {
    fs.rmSync(holdout, { recursive: true, force: true });
    if (fs.existsSync(holdout)) throw new Error('The holdout checkout could not be removed');
  }
}
