import fs from 'node:fs';
import path from 'node:path';
import { PATTERNS } from './eval-run-codes.mjs';

// eval-run's run job steps leave small JSON facts in one private folder ($RUNNER_TEMP/eval-facts) for
// scripts/run-record.mjs build. The folder is never mounted into a container; it goes into the raw-evidence artifact.
const NAME = /^[a-z][a-z0-9-]{0,31}$/;

export function writeFact(dir, name, value) {
  if (!NAME.test(name)) throw new Error('Invalid fact name');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(dir, `${name}.json`), `${JSON.stringify(value, null, 2)}\n`);
}

// The fact, or null when a step didn't write it or wrote something unreadable.
export function readFact(dir, name) {
  if (!NAME.test(name)) throw new Error('Invalid fact name');
  try {
    const file = path.join(dir, `${name}.json`);
    if (!fs.lstatSync(file).isFile()) return null;
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch { return null; }
}

// `--name value` pairs; anything else throws.
export function parseFlags(argv, names) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i]?.startsWith('--') ? argv[i].slice(2) : null;
    if (!names.includes(name) || typeof argv[i + 1] !== 'string' || Object.hasOwn(flags, name)) {
      throw new Error(`Usage: ${names.map(n => `--${n} <value>`).join(' ')}`);
    }
    flags[name] = argv[i + 1];
  }
  for (const name of names) if (!flags[name]) throw new Error(`Missing --${name}`);
  return flags;
}

// The requested task ids from EVAL_TASKS: the gate's canonical list (comma-joined, no spaces), in its one grammar.
export function requestedTasks(value = process.env.EVAL_TASKS) {
  const tasks = String(value ?? '').split(',');
  if (!tasks.every(t => PATTERNS.task.test(t)) || new Set(tasks).size !== tasks.length) throw new Error('Invalid EVAL_TASKS');
  return tasks;
}
