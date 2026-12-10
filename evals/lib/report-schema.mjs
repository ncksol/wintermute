import { ATTEMPT_STATUSES, CHECK_NAMES, CHECK_OUTCOMES, CHECK_STATUSES, COST_STATUSES, CREDENTIAL_TYPES,
  EVIDENCE_STATES, IDENTITY_FIELDS, INFRA_CLASSES, NETWORK_STATES, PATTERNS, SCHEMAS, SECRET_STATES,
  REJECTION_CODES, SETUP_OUTCOMES, TERMINATIONS, TRACE_CHECK_STATUSES } from './eval-run-codes.mjs';
import { pinProven } from './gate.mjs';

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const bool = v => typeof v === 'boolean';
const equals = value => v => v === value;
const oneOf = values => v => values.includes(v);
const nullable = check => v => v === null || check(v);
const count = v => Number.isSafeInteger(v) && v >= 0;
const measure = v => Number.isFinite(v) && v >= 0;
const between = (min, max) => v => Number.isInteger(v) && v >= min && v <= max;
const list = item => v => Array.isArray(v) && v.every(item);
const map = (key, value) => v => isObject(v) && Object.entries(v).every(([k, x]) => key(k) && value(x));
const shape = (required, optional = {}) => v => isObject(v) &&
  Object.entries(required).every(([k, fn]) => Object.hasOwn(v, k) && fn(v[k])) &&
  Object.keys(v).every(k => Object.hasOwn(required, k) || (Object.hasOwn(optional, k) && optional[k](v[k])));
const fields = (keys, test) => Object.fromEntries(keys.map(k => [k, test]));
export const matches = (pattern, v) => typeof v === 'string' && pattern.exec(v)?.[0] === v;
const pattern = name => v => matches(PATTERNS[name], v);
const sha = pattern('sha'), digest = nullable(pattern('digest')), task = pattern('task'), trial = between(1, 5);
const image = shape({ digest, config: digest });
const identity = shape(Object.fromEntries(Object.entries(IDENTITY_FIELDS).map(([k, rule]) =>
  [k, rule === 'version3' ? equals(3) : rule === 'credentialType' ? oneOf(CREDENTIAL_TYPES) : pattern(rule)])));
const checkStatus = oneOf(CHECK_STATUSES);
const id = { runId: pattern('runId'), runAttempt: between(1, 999), inputSha: sha, pinSha: sha, holdoutSha: sha,
  hiddenDigest: digest, image };
const common = { ...id, evidence: oneOf(EVIDENCE_STATES) };
const row = shape({
  task, trial, split: nullable(pattern('split')), status: oneOf(ATTEMPT_STATUSES), termination: nullable(oneOf(TERMINATIONS)),
  infraClass: nullable(oneOf(INFRA_CLASSES)), passed: bool, completion: nullable(bool), violations: nullable(count),
  wallSeconds: nullable(measure), costUsd: nullable(measure), costStatus: nullable(oneOf(COST_STATUSES)),
  scorer: nullable(pattern('scorer')), hidden: nullable(shape({ passed: bool, tests: count, pass: count, expectedTests: count })),
  identity, observed: shape({ rootModels: nullable(list(pattern('model'))), rootEfforts: nullable(list(pattern('effort'))),
    runtimeVersions: nullable(list(pattern('runtimeVersion'))) }),
  trace: nullable(shape({ complete: bool, violations: count, checks: map(pattern('checkId'), shape({ status: oneOf(TRACE_CHECK_STATUSES) })) })),
  attempt: shape({ number: between(1, 2), final: bool }),
  source: nullable(shape({ aiToolsRef: sha, pluginVersion: pattern('pluginVersion'), pluginHash: pattern('hex64'),
    coreAgentSha256: pattern('hex64'), arm: pattern('arm') })),
}, { driverFailure: shape({ reason: equals('driver_interrupted') }) });
const validRow = r => row(r) && (r.status !== 'credential_missing' || (!r.passed && r.termination === 'credential_missing'));
const attempts = rows => rows.length <= 2 && rows.every((r, i) =>
  r.attempt.number === i + 1 && r.attempt.final === (i === rows.length - 1));
const trialRecord = shape({ schema: equals(SCHEMAS.trial), ...common, key: pattern('key'), task, trial,
  baseline: bool, network: oneOf(NETWORK_STATES), disk: shape(fields(['afterPullBytes', 'afterTrialBytes'], nullable(count))),
  outcome: oneOf([...ATTEMPT_STATUSES, ...SETUP_OUTCOMES]), attempts: list(validRow) });
const checkRecord = shape({ schema: equals(SCHEMAS.check), ...common, key: equals('check'),
  runner: pattern('runner'), secret: oneOf(SECRET_STATES), checks: shape(fields(CHECK_NAMES, checkStatus)),
  oracle: map(task, checkStatus), memory: shape({ oomKilled: nullable(bool), hostOom: nullable(bool), maxLagMs: nullable(count) }),
  disk: shape(fields(['afterPullBytes', 'afterChecksBytes'], nullable(count))), outcome: oneOf(CHECK_OUTCOMES) });

export function validateRecord(r, { gate, runId, runAttempt, pinSha, holdoutSha }) {
  if (!isObject(r) || r.inputSha !== gate.inputs.sha || r.runId !== runId || r.pinSha !== pinSha ||
      r.holdoutSha !== holdoutSha || r.runAttempt > runAttempt || !gate.keys.includes(r.key)) return false;
  if (gate.inputs.mode === 'check') {
    return checkRecord(r) && shape(fields(gate.inputs.tasks, checkStatus))(r.oracle) &&
      r.outcome === (Object.values(r.checks).every(v => v === 'pass') ? 'check_passed' : 'check_failed');
  }
  return trialRecord(r) && r.baseline === gate.inputs.baseline && r.key === `${r.task}_${r.trial}` &&
    attempts(r.attempts) && r.attempts.every(a => a.task === r.task && a.trial === r.trial) &&
    (r.attempts.length ? r.outcome === r.attempts.at(-1).status : SETUP_OUTCOMES.includes(r.outcome));
}

export const gradedFinal = r => r?.attempt.final === true && r.status === 'complete' && count(r.violations) &&
  r.scorer !== null && r.hidden !== null && r.identity.credentialType === 'fine-grained-pat';

const baseline = shape({ schema: equals(SCHEMAS.baseline), ...id, tasks: list(task), trials: trial, rows: list(validRow) });
export function validateBaseline(b, name) {
  if (!baseline(b) || `${b.runId}-${b.runAttempt}.json` !== name || !b.tasks.length ||
      new Set(b.tasks).size !== b.tasks.length) return false;
  let i = 0;
  for (const t of b.tasks) for (let n = 1; n <= b.trials; n++) {
    const start = i;
    while (b.rows[i]?.task === t && b.rows[i].trial === n) i++;
    const rows = b.rows.slice(start, i);
    if (!rows.length || !attempts(rows) || !gradedFinal(rows.at(-1))) return false;
  }
  return i === b.rows.length;
}

export const validNumber = between(1, 999999999);
export const validTarget = v => shape({ kind: oneOf(['pr', 'issue', 'none']), number: nullable(validNumber) })(v) &&
  (v.kind === 'none') === (v.number === null);

function runContext(env, accepted) {
  let gate;
  try { gate = JSON.parse(env.EVAL_GATE); }
  catch (e) { if (e instanceof SyntaxError) throw Error('Invalid gate JSON'); throw e; }
  const present = fn => accepted ? fn : nullable(fn);
  const taskList = v => list(task)(v) && v.length >= 1 && v.length <= 10 && new Set(v).size === v.length;
  const inputs = shape({ sha: present(sha), pr: nullable(validNumber), branch: nullable(pattern('branch')),
    requestId: nullable(pattern('requestId')), mode: present(oneOf(['check', 'trials'])), tasks: present(taskList),
    trials: present(trial), baseline: present(bool) });
  const proof = { onMain: present(bool), pr: nullable(validNumber), branch: nullable(pattern('branch')) };
  if (!shape({ schema: equals(SCHEMAS.gate), ok: equals(accepted), code: accepted ? equals('accepted') : oneOf(REJECTION_CODES),
    inputs, sha: shape(proof), pin: shape({ sha, ...proof }), keys: list(pattern('key')), comment: validTarget })(gate) ||
      gate.pin.sha !== env.EVAL_PIN_SHA || !pattern('runId')(env.EVAL_RUN_ID) || !matches(/^[1-9][0-9]{0,2}$/, env.EVAL_RUN_ATTEMPT) ||
      (gate.comment.kind === 'pr' && gate.comment.number !== gate.inputs.pr)) throw Error('Invalid gate or run context');
  return { gate, runId: env.EVAL_RUN_ID, runAttempt: Number(env.EVAL_RUN_ATTEMPT), pinSha: env.EVAL_PIN_SHA };
}

export function acceptedContext(env) {
  const ctx = runContext(env, true), { gate } = ctx;
  if (!sha(env.EVAL_HOLDOUT_SHA)) throw Error('Invalid holdout SHA');
  const keys = gate.inputs.mode === 'check' ? ['check'] :
    gate.inputs.tasks.flatMap(t => Array.from({ length: gate.inputs.trials }, (_, i) => `${t}_${i + 1}`));
  if (keys.length !== gate.keys.length || keys.some((key, i) => key !== gate.keys[i])) throw Error('Invalid gate keys');
  return { ...ctx, holdoutSha: env.EVAL_HOLDOUT_SHA };
}

export function rejectedContext(env) {
  const { gate, runId, runAttempt, pinSha } = runContext(env, false);
  if (gate.keys.length || !pinProven(gate)) throw Error('Rejection requires a proven pin');
  return { schema: SCHEMAS.rejection, runId, runAttempt, code: gate.code, inputSha: gate.inputs.sha, pr: gate.inputs.pr,
    branch: gate.inputs.branch, requestId: gate.inputs.requestId, pinSha, comment: gate.comment };
}
