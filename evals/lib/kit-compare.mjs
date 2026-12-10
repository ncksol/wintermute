import { spawnSync } from 'node:child_process';
import { PATTERNS } from './eval-run-codes.mjs';
import { REPO_URL } from './gate.mjs';

// A run takes its workflow, eval code and task inputs from the pin, and only the plugin from the tested commit.
// Exclude unit tests and the eval README; harness and task Markdown can be run inputs.
// Scored runs don't use the Vally suite. Remove its exclusion if that changes.
export function kitPaths(names) {
  return names.filter(name => name === '.github/workflows/eval-run.yml' || (name.startsWith('evals/') &&
    !name.startsWith('evals/test/') && !name.startsWith('evals/vally/') && name !== 'evals/README.md'));
}

// Fetch the tested commit anonymously without checking it out. A comparison failure never stops the report.
export function compareKit({ kit, pin, sha, url = `${REPO_URL}.git`, exec = spawnSync }) {
  if (!PATTERNS.sha.test(pin) || !PATTERNS.sha.test(sha)) return 'unknown';
  if (pin === sha) return 'same';
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1' };
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  const git = args => exec('git', ['-C', kit, ...args], { env, encoding: 'utf8', timeout: 300000, maxBuffer: 16 * 1024 * 1024 });
  const fetched = git(['fetch', '-q', '--depth', '1', '--no-tags', '--no-write-fetch-head', url, `+${sha}:refs/eval/tested`]);
  if (fetched.error || fetched.status !== 0) return 'unknown';
  // Keep both sides of a rename visible: a code file moved to an excluded path still changes the kit.
  const diff = git(['diff', '--name-only', '--no-renames', '-z', pin, 'refs/eval/tested', '--', 'evals', '.github/workflows/eval-run.yml']);
  if (diff.error || diff.status !== 0) return 'unknown';
  return kitPaths(diff.stdout.split('\0').filter(Boolean)).length ? 'differs' : 'same';
}
