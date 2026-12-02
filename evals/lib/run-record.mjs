import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ATTEMPT_STATUSES, CHECK_NAMES, COST_STATUSES, CREDENTIAL_TYPES, IDENTITY_FIELDS, INFRA_CLASSES, PATTERNS,
  RECORD_LIMIT_BYTES, SCHEMAS, TERMINATIONS, TRACE_CHECK_STATUSES } from './eval-run-codes.mjs';
import { validateCredential } from './security.mjs';
import { readFact, requestedTasks } from './run-facts.mjs';
import { matches, validateRecord } from './report-schema.mjs';
import { MIN_FREE_BYTES } from './run-checks.mjs';

// eval-run's run job ends by building one small record (run-report contract, section 6) from the step outcomes, the
// facts the steps wrote and run-host's results.json files. The record holds only numbers, fixed codes, task ids, SHAs
// and digests: every string is copied only when it matches its pattern, and free text is never copied. The report job
// treats the record as untrusted and validates it again (lib/report-schema.mjs).

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const count = v => Number.isSafeInteger(v) && v >= 0 ? v : null;
const measure = v => Number.isFinite(v) && v >= 0 ? v : null;
const bool = v => typeof v === 'boolean' ? v : null;
const oneOf = (values, v) => values.includes(v) ? v : null;
const pattern = (name, v) => matches(PATTERNS[name], v) ? v : null;
const list = (name, v) => Array.isArray(v) && v.every(x => matches(PATTERNS[name], x)) ? [...v] : null;

// COPILOT_EVAL_PAT's state under run-host's own format rule. The value is never returned or printed.
export function secretState(value) {
  try { return validateCredential(value ?? '') ? 'valid' : 'absent'; } catch { return 'invalid'; }
}
// A task oracle passes when its seed fails, its reference passes, and both ran in network-free containers.
export const oraclePassed = r => r?.seed?.passed === false && r?.reference?.passed === true &&
  r.seed.network === 'none' && r.reference.network === 'none';

function identityOf(value) {
  if (!isObject(value)) return null;
  const out = {};
  for (const [key, rule] of Object.entries(IDENTITY_FIELDS)) {
    const v = value[key];
    const ok = rule === 'version3' ? v === 3 : rule === 'credentialType' ? CREDENTIAL_TYPES.includes(v) : matches(PATTERNS[rule], v);
    if (!ok) return null;
    out[key] = v;
  }
  return out;
}
function traceOf(value) {
  if (!isObject(value) || typeof value.complete !== 'boolean' || count(value.violations) === null || !isObject(value.checks)) return null;
  const checks = {};
  for (const [id, check] of Object.entries(value.checks)) {
    if (!matches(PATTERNS.checkId, id) || !TRACE_CHECK_STATUSES.includes(check?.status)) return null;
    checks[id] = { status: check.status };
  }
  return { complete: value.complete, violations: value.violations, checks };
}
function hiddenOf(value) {
  if (!isObject(value) || typeof value.passed !== 'boolean') return null;
  const [tests, pass, expectedTests] = [value.tests, value.pass, value.expectedTests].map(count);
  return tests === null || pass === null || expectedTests === null ? null : { passed: value.passed, tests, pass, expectedTests };
}
function sourceOf(value) {
  if (!isObject(value)) return null;
  const s = { aiToolsRef: pattern('sha', value.aiToolsRef), pluginVersion: pattern('pluginVersion', value.pluginVersion),
    pluginHash: pattern('hex64', value.pluginHash), coreAgentSha256: pattern('hex64', value.coreAgentSha256), arm: pattern('arm', value.arm) };
  return Object.values(s).includes(null) ? null : s;
}

// One attempt row (contract 6.2) from a run-host results.json, or null when the result can't make a valid row: another
// task or trial, an unknown status, or an incomplete identity (a host error before run-host built it).
export function attemptRow(result, { task, trial }) {
  if (!isObject(result) || result.task !== task || result.trial !== trial || !ATTEMPT_STATUSES.includes(result.status)) return null;
  const identity = identityOf(result.identity);
  if (!identity) return null;
  if (result.status === 'credential_missing') {
    if (isObject(result.attempt) && (result.attempt.number !== 1 || result.attempt.final !== true)) return null;
    return { task, trial, split: null, status: 'credential_missing', termination: 'credential_missing', infraClass: null,
      passed: false, completion: null, violations: null, wallSeconds: null, costUsd: null, costStatus: null, scorer: null,
      hidden: null, identity, observed: { rootModels: null, rootEfforts: null, runtimeVersions: null }, trace: null,
      attempt: { number: 1, final: true }, source: null };
  }
  const number = result.attempt?.number, final = result.attempt?.final;
  if (![1, 2].includes(number) || typeof final !== 'boolean') return null;
  const observed = isObject(result.observed) ? result.observed : {};
  const row = {
    task, trial, split: pattern('split', result.split), status: result.status,
    termination: oneOf(TERMINATIONS, result.termination), infraClass: oneOf(INFRA_CLASSES, result.infraClass),
    passed: result.passed === true, completion: bool(result.completion), violations: count(result.violations),
    wallSeconds: measure(result.wallSeconds), costUsd: measure(result.costUsd), costStatus: oneOf(COST_STATUSES, result.costStatus),
    scorer: pattern('scorer', result.scorer), hidden: hiddenOf(result.hidden), identity,
    observed: { rootModels: list('model', observed.rootModels), rootEfforts: list('effort', observed.rootEfforts),
      runtimeVersions: list('runtimeVersion', observed.runtimeVersions) },
    trace: traceOf(result.trace), attempt: { number, final }, source: sourceOf(result.source),
  };
  if (isObject(result.driverFailure)) row.driverFailure = { reason: 'driver_interrupted' };
  return row;
}

const readJson = file => { try { return fs.lstatSync(file).isFile() ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined; } catch { return undefined; } };
// The trial's attempt rows from run-host's results (<root>/<run id>-<attempt>/<arm>-<task>-<trial>[-retry]/results.json),
// or null when they don't form a valid sequence: attempt 1, then attempt 2 only when attempt 1 wasn't final.
export function trialRows(resultsRoot, { runId, runAttempt, arm = 'candidate', task, trial }) {
  const dir = path.join(resultsRoot, `${runId}-${runAttempt}`), base = `${arm}-${task}-${trial}`;
  const first = readJson(path.join(dir, base, 'results.json'));
  const retry = readJson(path.join(dir, `${base}-retry`, 'results.json'));
  if (first === undefined) return null;
  const rows = [attemptRow(first, { task, trial })];
  if (retry !== undefined) rows.push(attemptRow(retry, { task, trial }));
  const valid = rows.every(Boolean) && rows.every((r, i) => r.attempt.number === i + 1 && r.attempt.final === (i === rows.length - 1));
  return valid ? rows : null;
}

const stepRan = outcome => outcome === 'success' || outcome === 'failure';
// A check's value from its step's outcome and the verdict in its fact: a step that succeeded without a passing fact
// is a failure, a skipped or cancelled step is not_run.
const checkOf = (outcome, passed) => outcome === 'success' ? (passed === true ? 'pass' : 'fail') : outcome === 'failure' ? 'fail' : 'not_run';
const state = (outcome, ok, bad) => outcome === 'success' ? ok : outcome === 'failure' ? bad : 'not_run';
const imageOf = fact => ({ digest: pattern('digest', fact?.digest), config: pattern('digest', fact?.config) });
const SETUP_STEPS = [['stage', 'stage_failed'], ['image', null], ['network', 'network_check_failed'], ['oracle', 'oracle_failed']];

// The setup code of a job whose trial produced no valid rows: the first setup step that failed, else host_error.
export function setupOutcome(outcomes, image) {
  for (const [step, code] of SETUP_STEPS) {
    if (outcomes[step] !== 'failure') continue;
    if (step === 'image') return image?.failure === 'image_mismatch' ? 'image_mismatch' : 'image_unavailable';
    return code;
  }
  return 'host_error';
}

function common(env, facts, outcomes) {
  const stage = readFact(facts, 'stage'), image = readFact(facts, 'image');
  return {
    runId: env.EVAL_RUN_ID, runAttempt: Number(env.EVAL_RUN_ATTEMPT), key: env.EVAL_KEY,
    inputSha: env.EVAL_INPUT_SHA, pinSha: env.EVAL_PIN_SHA, holdoutSha: env.EVAL_HOLDOUT_SHA,
    hiddenDigest: outcomes.stage === 'success' ? pattern('digest', stage?.hiddenDigest) : null,
    image: outcomes.image === 'success' ? imageOf(image) : { digest: pattern('digest', image?.digest), config: null },
  };
}

// The record for one matrix job. `env` holds the job's trusted values (EVAL_RUN_ID, EVAL_RUN_ATTEMPT, EVAL_KEY,
// EVAL_MODE, EVAL_TASKS, EVAL_INPUT_SHA, EVAL_PIN_SHA, EVAL_HOLDOUT_SHA, EVAL_BASELINE), `outcomes` the steps' outcomes.
// EVAL_TASKS is the gate's canonical list. A failed recheck skips every protected step, so a trial ends host_error and
// a check job check_failed.
export function buildRecord({ env, facts, outcomes, resultsRoot, runner = runnerIdentity() }) {
  const image = readFact(facts, 'image'), disk = readFact(facts, 'disk');
  const evidence = state(outcomes.evidence, 'uploaded', 'failed');
  if (env.EVAL_MODE === 'check') {
    const network = readFact(facts, 'network'), memory = readFact(facts, 'memory'), markers = readFact(facts, 'markers');
    const oracle = readFact(facts, 'oracle'), secret = readFact(facts, 'secret'), plumbing = readFact(facts, 'plumbing');
    const tasks = requestedTasks(env.EVAL_TASKS);
    const pulled = stepRan(outcomes.image) && image && image.failure !== 'image_unavailable';
    // One network step makes three checks; a failed step can still have passed some of them.
    const networkCheck = name => stepRan(outcomes.network) ? (network?.[name] === 'pass' ? 'pass' : 'fail') : 'not_run';
    const checks = {
      image_pull: stepRan(outcomes.image) ? (pulled ? 'pass' : 'fail') : 'not_run',
      image_config: pulled ? (image.failure === null ? 'pass' : 'fail') : 'not_run',
      image_mismatch_refused: !stepRan(outcomes.image) ? 'not_run' : image?.mismatchRefused === true ? 'pass'
        : image?.mismatchRefused === false ? 'fail' : 'not_run',
      network_host: networkCheck('host'), network_container: networkCheck('container'), network_ipv6: networkCheck('ipv6'),
      memory: checkOf(outcomes.memory, memory?.passed), markers: checkOf(outcomes.markers, markers?.passed),
      oracle: checkOf(outcomes.oracle, oracle?.passed), credential_plumbing: checkOf(outcomes.plumbing, plumbing?.passed),
      disk: checkOf(outcomes.disk, count(disk?.freeBytes) !== null && disk.freeBytes >= MIN_FREE_BYTES),
    };
    const oracleTasks = Object.fromEntries(tasks.map(t => [t, ['pass', 'fail'].includes(oracle?.tasks?.[t]) ? oracle.tasks[t]
      : outcomes.oracle === 'failure' ? 'fail' : 'not_run']));
    return { schema: SCHEMAS.check, ...common(env, facts, outcomes), runner: pattern('runner', runner),
      secret: ['valid', 'invalid', 'absent'].includes(secret?.state) ? secret.state : 'absent', checks, oracle: oracleTasks,
      memory: { oomKilled: bool(memory?.oomKilled), hostOom: bool(memory?.hostOom), maxLagMs: count(memory?.maxLagMs) },
      disk: { afterPullBytes: count(image?.afterPullBytes), afterChecksBytes: count(disk?.freeBytes) }, evidence,
      outcome: CHECK_NAMES.every(n => checks[n] === 'pass') ? 'check_passed' : 'check_failed' };
  }
  const [, task, trial] = /^(.+)_([1-5])$/.exec(env.EVAL_KEY) ?? [];
  const rows = stepRan(outcomes.trial)
    ? trialRows(resultsRoot, { runId: env.EVAL_RUN_ID, runAttempt: env.EVAL_RUN_ATTEMPT, task, trial: Number(trial) }) : null;
  return { schema: SCHEMAS.trial, ...common(env, facts, outcomes), task, trial: Number(trial),
    baseline: env.EVAL_BASELINE === 'true', network: state(outcomes.network, 'pass', 'fail'),
    disk: { afterPullBytes: count(image?.afterPullBytes), afterTrialBytes: count(disk?.freeBytes) }, evidence,
    outcome: rows ? rows.at(-1).status : setupOutcome(outcomes, image), attempts: rows ?? [] };
}

// The runner identity run-host records (scripts/run-host.mjs).
export const runnerIdentity = () => `${os.arch()}/${os.cpus().length}/${os.totalmem()}`;

// The record, checked as the report job will check it. A trial record whose rows don't validate falls back to its
// setup code with no rows; a record that still fails is a bug, so the job uploads nothing and the key ends `missing`.
export function checkedRecord(record, env) {
  const tasks = requestedTasks(env.EVAL_TASKS);
  const gate = { inputs: { sha: env.EVAL_INPUT_SHA, mode: env.EVAL_MODE, tasks, baseline: env.EVAL_BASELINE === 'true' },
    keys: [env.EVAL_KEY] };
  const context = { gate, runId: env.EVAL_RUN_ID, runAttempt: Number(env.EVAL_RUN_ATTEMPT), pinSha: env.EVAL_PIN_SHA,
    holdoutSha: env.EVAL_HOLDOUT_SHA };
  const fits = r => validateRecord(r, context) && Buffer.byteLength(JSON.stringify(r)) <= RECORD_LIMIT_BYTES;
  if (fits(record)) return record;
  if (record.schema === SCHEMAS.trial && record.attempts.length) {
    const fallback = { ...record, outcome: 'host_error', attempts: [] };
    if (fits(fallback)) return fallback;
  }
  throw new Error('The run record is invalid');
}
