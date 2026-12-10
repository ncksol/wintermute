import path from 'node:path';

// How run-host launches a trial: its inputs and measured Docker arguments (lib/identity.mjs).

// The kickoff the root agent receives: the task's instruction, the shared rules, then the task's kickoff notes.
export const kickoffParts = taskId => [`tasks/${taskId}/instruction.md`, 'harness/kickoff-rules.md', `tasks/${taskId}/harness/kickoff.md`];
export function kickoffText(read, taskId) {
  return kickoffParts(taskId).map(p => {
    const bytes = read(p);
    if (bytes == null) throw new Error(`Kickoff part ${p} not found`);
    return String(bytes);
  }).join('\n\n');
}
// Files copied into /input besides kickoff.md and the seed; config.json carries the task fields in TRIAL_TASK_FIELDS.
export const INPUT_FILES = [['app-pin.json', 'app-pin.json'], ['harness/instructions.md', 'instructions.md']];
export const seedDir = taskId => `tasks/${taskId}/environment/seed`;
// Task fields the driver reads from config.json (scripts/driver.mjs); the rest of the task config is grading only.
export const TRIAL_TASK_FIELDS = ['id', 'timeout_seconds', 'budget_usd', 'targets'];
// The task as config.json carries it: the fingerprinted fields only, so the container sees no grading-only value.
export const trialTaskConfig = task => Object.fromEntries(TRIAL_TASK_FIELDS.map(field => [field, task[field]]));

// Harness files mounted read-only into the container. Nothing in the container imports lib/policy.mjs any more; the
// mount stays so that the launch matches the baselines' (removing it would change the fingerprint, not the trial).
export const HARNESS_MOUNTS = ['scripts/driver.mjs', 'lib/security.mjs', 'lib/metrics.mjs', 'lib/policy.mjs', 'lib/control.mjs', 'lib/account.mjs'];
export const COLLECTOR_MOUNTS = Object.freeze(['scripts/collect-trial.mjs', 'lib/retired-heads.mjs']);
const mounts = (root, files) => files.flatMap(f => ['-v', `${path.join(root, f)}:/harness/${f}:ro`]);
// The collector is PID 1 and the driver's parent for the whole trial. A driver killed by a signal counts as a trial failure.
const collector = ({ root, image }) => [...mounts(root, COLLECTOR_MOUNTS), image,
  'node', '--no-warnings', '/harness/scripts/collect-trial.mjs', '/run/eval/origin.git', '/out'];
const driverCommand = ['node', '--no-warnings', '/harness/scripts/driver.mjs'];
// The host stops a container that outlives the task timeout by this much.
export const HOST_TIMEOUT_PAD_SECONDS = 900;
// The Docker timeout of an attempt with these caps: a retry's are what the first attempt left.
export const hostTimeoutMs = caps => (caps.timeoutSeconds + HOST_TIMEOUT_PAD_SECONDS) * 1000;
// Sized for the hosted ubuntu-24.04-arm runner (2 CPUs, 8 GB): the tmpfs and shm pages count against the 5 GB, and the
// equal swap limit stops the container swapping past it. scripts/memory-check.mjs fills a container to these limits.
export const TRIAL_LIMITS = Object.freeze(['--tmpfs', '/run/eval:rw,exec,size=2g,mode=1777', '--shm-size', '512m',
  '--memory', '5g', '--memory-swap', '5g', '--cpus', '2']);
export function dockerRunArgs({ name, plugin, input, raw, root, image }) {
  return ['run', '--rm', '--name', name, '--label', 'wintermute-eval=1', '-i', ...TRIAL_LIMITS,
    '-v', `${plugin}:/plugin:ro`, '-v', `${input}:/input:ro`, '-v', `${raw}:/out:rw`,
    ...mounts(root, HARNESS_MOUNTS),
    ...collector({ root, image }), ...driverCommand];
}
export const LAUNCH_PLACEHOLDERS = { name: '<name>', plugin: '<plugin>', input: '<input>', raw: '<out>', root: '<root>', image: '<image>' };

// Keep the v3 exception fixed, independently of the live wrapper. Unrecognized mounts and commands stay measured.
export function measuredLaunchArgs(args, { root, image }) {
  const expected = ['-v', `${path.join(root, 'scripts/collect-trial.mjs')}:/harness/scripts/collect-trial.mjs:ro`,
    '-v', `${path.join(root, 'lib/retired-heads.mjs')}:/harness/lib/retired-heads.mjs:ro`, image,
    'node', '--no-warnings', '/harness/scripts/collect-trial.mjs', '/run/eval/origin.git', '/out'];
  const start = args.lastIndexOf(image) - 4;
  if (start < 0 || !expected.every((arg, i) => arg === args[start + i])) return args;
  return [...args.slice(0, start), image, ...args.slice(start + expected.length)];
}
