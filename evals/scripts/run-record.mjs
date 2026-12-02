import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, oracle } from '../lib/tasks.mjs';
import { readImagePin, verifyPinnedImage } from '../lib/image.mjs';
import { parseFlags, requestedTasks, writeFact } from '../lib/run-facts.mjs';
import { freeBytes, dockerRootDir } from '../lib/run-checks.mjs';
import { secretState, oraclePassed, buildRecord, checkedRecord } from '../lib/run-record.mjs';

// eval-run's run job steps that leave a fact for the record, and the record itself (lib/run-record.mjs).
//   oracle   run each requested task's oracle in the pinned image, offline, into oracle-results/ (run-host needs them)
//   secret   COPILOT_EVAL_PAT's format state, also the step output `state` (never used, never printed)
//   plumbing run-host on the first task without COPILOT_EVAL_PAT; it must end credential_missing (mode=check)
//   disk     free bytes where Docker keeps its images
//   build    the record, into --out/record.json; exits 1 after saving a check_failed record, so the job fails
const [command, ...rest] = process.argv.slice(2);
const fail = message => { console.error(message); process.exitCode = 1; };

if (command === 'oracle') {
  const { facts } = parseFlags(rest, ['facts']);
  const { id: image } = verifyPinnedImage(readImagePin(ROOT));
  const tasks = {};
  for (const id of requestedTasks()) {
    try {
      const result = oracle(id, { image });
      fs.mkdirSync(path.join(ROOT, 'oracle-results'), { recursive: true });
      fs.writeFileSync(path.join(ROOT, 'oracle-results', `${id}.json`), JSON.stringify(result, null, 2));
      tasks[id] = oraclePassed(result) ? 'pass' : 'fail';
      console.log(`${id}: seed ${result.seed.pass}/${result.seed.tests}, reference ${result.reference.pass}/${result.reference.tests}: ${tasks[id]}`);
    } catch (error) {
      tasks[id] = 'fail';
      console.error(`${id}: the oracle failed to run: ${String(error.message).split('\n')[0]}`);
    }
  }
  const passed = Object.values(tasks).every(v => v === 'pass');
  writeFact(facts, 'oracle', { tasks, passed });
  if (!passed) fail('A task oracle failed');
} else if (command === 'secret') {
  const { facts } = parseFlags(rest, ['facts']);
  const value = secretState(process.env.COPILOT_EVAL_PAT);
  delete process.env.COPILOT_EVAL_PAT;
  writeFact(facts, 'secret', { state: value });
  // The trial step gets COPILOT_EVAL_PAT only when this state is valid; otherwise run-host sees none and the trial
  // ends credential_missing before any model call.
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `state=${value}\n`);
  console.log(`COPILOT_EVAL_PAT: ${value}`);
  if (value === 'invalid') console.log('::warning::COPILOT_EVAL_PAT is not a fine-grained PAT; the trial runs without it and ends credential_missing');
} else if (command === 'plumbing') {
  const { facts } = parseFlags(rest, ['facts']);
  const [task] = requestedTasks();
  const env = { ...process.env, EVAL_TASK: task, EVAL_TRIAL: '1' };
  delete env.COPILOT_EVAL_PAT;
  const run = spawnSync(process.execPath, [path.join(ROOT, 'scripts/run-host.mjs')], { env, stdio: 'inherit', timeout: 60 * 60 * 1000 });
  const file = path.join(process.env.EVAL_RESULTS_ROOT, `${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}`,
    `candidate-${task}-1`, 'results.json');
  let result = null;
  try { result = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const passed = result?.status === 'credential_missing' && result.passed === false && result.identity?.credentialType === 'absent';
  writeFact(facts, 'plumbing', { task, exitCode: run.status, status: typeof result?.status === 'string' ? result.status.slice(0, 32) : null, passed });
  console.log(`run-host without COPILOT_EVAL_PAT on ${task}: ${result?.status ?? 'no results.json'}: ${passed ? 'pass' : 'FAIL'}`);
  if (!passed) fail('The run without a credential did not end credential_missing');
} else if (command === 'disk') {
  const { facts } = parseFlags(rest, ['facts']);
  const dir = dockerRootDir();
  const bytes = freeBytes(dir);
  writeFact(facts, 'disk', { freeBytes: bytes });
  console.log(`Free disk at ${dir}: ${bytes ?? 'unknown'} bytes`);
} else if (command === 'build') {
  const { facts, results, out } = parseFlags(rest, ['facts', 'results', 'out']);
  const outcomes = JSON.parse(process.env.EVAL_STEP_OUTCOMES);
  const record = checkedRecord(buildRecord({ env: process.env, facts, outcomes, resultsRoot: results }), process.env);
  fs.mkdirSync(out, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(out, 'record.json'), `${JSON.stringify(record)}\n`);
  console.log(`Record ${record.key}: ${record.outcome}`);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    `### Eval record ${record.key}: \`${record.outcome}\`\n\n` + (record.checks
      ? Object.entries(record.checks).map(([k, v]) => `- ${k}: ${v}`).join('\n') + '\n\n'
      : `${record.attempts.length} attempt(s); network ${record.network}; evidence ${record.evidence}\n\n`));
  if (record.outcome === 'check_failed') fail('A check failed');
} else throw new Error('Usage: run-record.mjs oracle|secret|plumbing|disk --facts DIR | build --facts DIR --results DIR --out DIR');
