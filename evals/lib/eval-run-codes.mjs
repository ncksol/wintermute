// Fixed codes and string patterns shared by the eval-run workflow's run job (lib/run-record.mjs) and report job
// (lib/report-*.mjs). Every string that leaves the run job matches one of these; free text never does.

const freeze = value => Object.freeze(value);

export const RUN_OUTCOMES = freeze(['invalid_input', 'pin_not_allowed', 'sha_not_allowed', 'head_mismatch',
  'baseline_not_allowed', 'gate_error', 'check_passed', 'check_failed', 'complete', 'credential_missing',
  'network_check_failed', 'incomplete']);
export const GATE_CODES = freeze(['accepted', 'invalid_input', 'pin_not_allowed', 'sha_not_allowed', 'head_mismatch',
  'baseline_not_allowed', 'gate_error']);

// Gate rejections a proven pin decided: the reject job posts them. The other two end the run in the gate job's summary
// only, with no comment, record, secret, write token or holdout access.
export const REJECTION_CODES = freeze(['invalid_input', 'sha_not_allowed', 'head_mismatch', 'baseline_not_allowed']);
export const SILENT_CODES = freeze(['pin_not_allowed', 'gate_error']);
// A setup code means no trial ran in that job; the attempt list is empty.
export const SETUP_OUTCOMES = freeze(['stage_failed', 'image_unavailable', 'image_mismatch', 'network_check_failed',
  'oracle_failed', 'host_error']);
export const TRIAL_OUTCOMES = freeze(['complete', 'failed', 'infra_error', 'credential_missing', ...SETUP_OUTCOMES,
  'missing', 'record_invalid']);
export const CHECK_NAMES = freeze(['image_pull', 'image_config', 'image_mismatch_refused', 'network_host',
  'network_container', 'network_ipv6', 'memory', 'markers', 'oracle', 'credential_plumbing', 'disk']);
export const CHECK_STATUSES = freeze(['pass', 'fail', 'not_run']);
export const CHECK_OUTCOMES = freeze(['check_passed', 'check_failed']);
export const SECRET_STATES = freeze(['valid', 'invalid', 'absent']);
export const NETWORK_STATES = freeze(['pass', 'fail', 'not_run']);
export const EVIDENCE_STATES = freeze(['uploaded', 'failed', 'not_run']);
export const BASELINE_CODES = freeze(['not_requested', 'candidate_written', 'baseline_incomplete']);
export const COMPARE_DECISIONS = freeze(['absolute_gate_failed', 'invalid_infra_imbalance', 'inconclusive',
  'cost_guardrail_failed', 'unacceptably_slower', 'non_inferior']);
export const COMPARE_REASONS = freeze(['insufficient_task_clusters', 'incomplete_metrics', 'insufficient_cost_clusters',
  'overlapping_interval']);
export const COMPARISON_CODES = freeze(['not_run', 'baseline_mismatch', 'not_comparable', ...COMPARE_DECISIONS]);
export const NOT_COMPARABLE_REASONS = freeze(['keys_mismatch', 'identity_mismatch', 'scoring_mismatch', 'invalid_rows']);
export const PUBLISH_CODES = freeze(['published', 'results_push_failed']);
export const COMMENT_CODES = freeze(['posted', 'no_target', 'comment_failed']);
export const KIT_STATES = freeze(['same', 'differs', 'unknown']);

export const ATTEMPT_STATUSES = freeze(['complete', 'failed', 'infra_error', 'credential_missing']);
export const TERMINATIONS = freeze(['done', 'infra_error', 'budget', 'budget_unknown', 'credential_missing', 'human_wait',
  'preflight', 'stalled', 'timeout', 'agent_error', 'no_landing', 'driver_interrupted']);
export const COST_STATUSES = freeze(['complete', 'incomplete_shutdown_cancel', 'incomplete']);
export const TRACE_CHECK_STATUSES = freeze(['pass', 'fail', 'incomplete']);
export const CREDENTIAL_TYPES = freeze(['fine-grained-pat', 'absent']);
export const INFRA_CLASSES = freeze(['account_gate']);

export const SCHEMAS = freeze({ gate: 'wintermute-eval/gate@2', trial: 'wintermute-eval/trial@1',
  check: 'wintermute-eval/check@1', run: 'wintermute-eval/run@2', baseline: 'wintermute-eval/baseline@1',
  rejection: 'wintermute-eval/rejection@2' });

export const PATTERNS = freeze({
  sha: /^[0-9a-f]{40}$/,
  // A branch of ncksol/wintermute the relay and the gate accept: a letter or digit first, at most 80 characters, not HEAD
  // or `n/a` (the report's word for no branch), and, like `git check-ref-format refs/heads/<name>`, no `..`, `//`,
  // trailing `/` or `.`, path component starting with `.` or path component ending in `.lock`. Within this character set
  // the pattern refuses every name Git refuses.
  branch: /^(?!HEAD$)(?!n\/a$)(?!.*\.\.)(?!.*\/\/)(?!.*[/.]$)(?!.*\/\.)(?!.*\.lock(?:\/|$))[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$/,
  // The relay's request id, chosen by the requester and unique for 30 days.
  requestId: /^[a-z0-9][a-z0-9-]{7,39}$/,
  runId: /^[1-9][0-9]{0,19}$/,
  // One task-id grammar for the gate, staging, the oracle, the records and the report: lowercase words joined by
  // single hyphens, at most 63 characters, never the public fixture.
  task: /^(?!fixture$)(?=.{1,63}$)[a-z0-9]+(?:-[a-z0-9]+)*$/,
  key: /^(check|(?!fixture_)(?=[a-z0-9-]{1,63}_[1-5]$)[a-z0-9]+(?:-[a-z0-9]+)*_[1-5])$/,
  digest: /^sha256:[0-9a-f]{64}$/,
  hex64: /^[0-9a-f]{64}$/,
  scorer: /^[0-9a-f]{16}:[0-9a-f]{16}$/,
  split: /^(?!fixture$)[a-z0-9][a-z0-9-]{0,31}$/,
  caps: /^[0-9]{1,4}(\.[0-9]{1,4})?\/[0-9]{1,5}$/,
  runner: /^(arm64|x64)\/[0-9]{1,4}\/[0-9]{1,16}$/,
  node: /^v[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$/,
  switches: /^[a-z_]{1,32}=[0-9a-z]{1,8}(,[a-z_]{1,32}=[0-9a-z]{1,8}){0,15}$/,
  slug: /^[a-z0-9][a-z0-9-]{0,63}$/,
  model: /^[a-z0-9][a-z0-9.-]{0,63}$/,
  effort: /^[a-z]{1,16}$/,
  runtimeVersion: /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/,
  checkId: /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/,
  pluginVersion: /^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$/,
  arm: /^[a-zA-Z0-9_-]{1,32}$/,
  recordArtifact: /^eval-records_([1-9][0-9]{0,19})_([1-9][0-9]{0,2})_(check|(?=[a-z0-9-]{1,63}_[1-5]$)[a-z0-9]+(?:-[a-z0-9]+)*_[1-5])$/,
  baselineFile: /^([1-9][0-9]{0,19})-([1-9][0-9]{0,2})\.json$/,
});

// Field patterns of an attempt row's identity (lib/identity.mjs, version 3).
export const IDENTITY_FIELDS = freeze({
  identityVersion: 'version3', app: 'hex64', inputs: 'hex64', driver: 'hex64', launch: 'hex64', task: 'hex64',
  caps: 'caps', container: 'digest', image: 'digest', runner: 'runner', evalCommit: 'sha', credentialType: 'credentialType',
  requestedRootModel: 'model', requestedRootEffort: 'effort', node: 'node', switches: 'switches', costFormula: 'slug',
  retryPolicy: 'slug',
});

export const RECORD_LIMIT_BYTES = 256 * 1024;
