import { PATTERNS } from './eval-run-codes.mjs';

const key = r => `${r.task}/${r.trial}`;
const canonical = v => JSON.stringify(Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object'
  ? Object.keys(v).sort().map(k => [k, canonical(v[k])]) : v);
const mean = a => a.reduce((s, n) => s + n, 0) / a.length;
// Identity version 3 (lib/identity.mjs): digests of what changes a trial's behaviour, so results recorded at different
// eval commits pair when nothing trial-affecting changed. The retry policy matters only to a retried attempt.
const experimentFields = ['identityVersion', 'app', 'inputs', 'container', 'runner', 'caps', 'task', 'driver', 'launch', 'credentialType',
  'requestedRootModel', 'requestedRootEffort', 'node', 'switches', 'costFormula'];
const retried = r => Number(r.attempt?.number) > 1;
// A version 3 identity is compared on its fields; an older one only with a row of the same version and every recorded
// field equal except provenance, so an unconverted row never pairs on a partial match.
const experimentIdentity = r => r.identity?.identityVersion === 3
  ? Object.fromEntries(experimentFields.filter(k => r.identity[k] !== undefined).map(k => [k, r.identity[k]]))
  : Object.fromEntries(Object.entries(r.identity ?? {}).filter(([k]) => !['evalCommit', 'image', 'retryPolicy'].includes(k)));
const observedIdentity = r => Object.fromEntries(['rootModels', 'rootEfforts', 'runtimeVersions']
  .map(k => [k, r.observed?.[k] ?? r.identity?.[k] ?? null]));
const interrupted = r => r.status === 'failed' && r.termination === 'driver_interrupted';
const missingObservation = (r, value) => interrupted(r) && (value == null || Array.isArray(value) && !value.length);
function sameObservedIdentity(br, cr) {
  const b = observedIdentity(br), c = observedIdentity(cr);
  return Object.keys(b).every(k => canonical(b[k]) === canonical(c[k]) || missingObservation(br, b[k]) || missingObservation(cr, c[k]));
}

// Only the final attempt of a retried trial is a sample; the superseded attempt stays in the retained results.
const finalAttempts = rows => rows.filter(r => r.attempt?.final !== false);

export function compare(baseline, candidate, options = {}) {
  // The public fixture task checks the kit itself and is never a scored sample.
  if ([...baseline, ...candidate].some(r => r.split === 'fixture' || r.task === 'fixture')) {
    throw new Error('The fixture task is not scored; leave its results out of a comparison');
  }
  const superseded = { baseline: baseline.length, candidate: candidate.length };
  baseline = finalAttempts(baseline);
  candidate = finalAttempts(candidate);
  superseded.baseline -= baseline.length;
  superseded.candidate -= candidate.length;
  const { samples = 10000, margin = 0.15, costMargin = 0.25, maxInfraImbalance = 0.25, seed = 173, minTasks = 6 } = options;
  if (!Number.isInteger(samples) || samples < 100 || margin < 0 || costMargin < 0 ||
      !Number.isInteger(minTasks) || minTasks < 6) throw new Error('Invalid experiment settings: minimum 6 task clusters');
  const map = rows => {
    const m = new Map();
    for (const r of rows) {
      if (!r.task || !Number.isInteger(r.trial) || m.has(key(r))) throw new Error('Invalid or duplicate pair');
      m.set(key(r), r);
    }
    return m;
  };
  // Every graded row in either arm, infra rows included, must name its grading rules, and each task must be graded
  // under one set: a regrade keeps the execution identity, so the rules are compared on their own. Rules include
  // the task's configuration and hidden tests, so they differ between tasks; the grader code they name is shared.
  const graded = [...baseline, ...candidate].filter(r => Number.isInteger(r.violations) || Object.keys(r.trace?.checks ?? {}).length);
  const rules = new Map();
  const named = r => typeof r.scorer === 'string' && PATTERNS.scorer.test(r.scorer) ? r.scorer : null;
  for (const r of graded) rules.set(r.task, new Set([...(rules.get(r.task) ?? []), named(r)]));
  if ([...rules.values()].some(set => set.size > 1 || set.has(null)) ||
      new Set(graded.map(r => r.scorer.split(':')[0])).size > 1) {
    throw new Error('Scoring rules differ or are unrecorded; grade every row of a task with the same grader');
  }
  const b = map(baseline), c = map(candidate);
  if (!b.size || b.size !== c.size || [...b.keys()].some(k => !c.has(k))) throw new Error('Pairing requires the same task/trial keys');
  const pairs = [];
  let incompleteMetrics = false, costExcludedPairs = 0;
  const infra = { baseline: 0, candidate: 0 };
  const driverFailures = { baseline: [], candidate: [] };
  const describeFailure = r => ({ task: r.task, trial: r.trial, reason: r.driverFailure?.reason ?? 'Driver interrupted' });
  for (const [k, br] of b) {
    const cr = c.get(k);
    if (br.status === 'infra_error') infra.baseline++;
    if (cr.status === 'infra_error') infra.candidate++;
    if (interrupted(br)) driverFailures.baseline.push(describeFailure(br));
    if (interrupted(cr)) driverFailures.candidate.push(describeFailure(cr));
    if (br.status === 'infra_error' || cr.status === 'infra_error') continue;
    if (!br.identity || !cr.identity || canonical(experimentIdentity(br)) !== canonical(experimentIdentity(cr)) ||
        !sameObservedIdentity(br, cr) ||
        (retried(br) || retried(cr)) && br.identity.retryPolicy !== cr.identity.retryPolicy) throw new Error(`Runtime identity mismatch for pair ${k}`);
    for (const r of [br, cr]) {
      if (typeof r.passed !== 'boolean' || !Number.isInteger(r.violations)) throw new Error(`Incomplete metrics for pair ${k}`);
      if (!(r.wallSeconds > 0) || !Number.isFinite(r.wallSeconds) || r === cr && r.trace?.complete === false) incompleteMetrics = true;
    }
    // A pair with an unknown cost on either side stays in correctness and time, and leaves only the cost comparison.
    const costKnown = [br, cr].every(r => r.costUsd > 0 && Number.isFinite(r.costUsd));
    if (!costKnown) costExcludedPairs++;
    pairs.push([br, cr, costKnown]);
  }
  const timeClusters = new Map(), costClusters = new Map();
  const add = (map, task, value) => { if (!map.has(task)) map.set(task, []); map.get(task).push(value); };
  for (const [br, cr, costKnown] of pairs) {
    add(timeClusters, br.task, Math.log(cr.wallSeconds / br.wallSeconds));
    if (costKnown) add(costClusters, br.task, Math.log(cr.costUsd / br.costUsd));
  }
  let rng = seed >>> 0;
  const random = () => { rng = (Math.imul(1664525, rng) + 1013904223) >>> 0; return rng / 4294967296; };
  function ratio(clusters, alpha) {
    const taskMeans = [...clusters.values()].map(mean);
    if (!taskMeans.length || incompleteMetrics) return { ratio: null, ci: null };
    if (clusters.size < minTasks) return { ratio: Math.exp(mean(taskMeans)), ci: null };
    const draws = [];
    for (let i = 0; i < samples; i++) draws.push(Math.exp(mean(taskMeans.map(() => taskMeans[Math.floor(random() * taskMeans.length)]))));
    draws.sort((a, b) => a - b);
    return { ratio: Math.exp(mean(taskMeans)), ci: [draws[Math.floor(samples * alpha / 2)], draws[Math.ceil(samples * (1 - alpha / 2)) - 1]] };
  }
  const taskGates = [];
  for (const task of new Set(candidate.map(r => r.task))) {
    const rows = candidate.filter(r => r.task === task && r.status !== 'infra_error');
    if (!rows.length) continue;
    const pass = rows.filter(r => r.passed).length;
    taskGates.push({ task, k: rows.length, pass, passK: pass === rows.length,
      passed: rows[0].split === 'capability' || pass >= Math.max(1, rows.length - 1) });
  }
  const time = ratio(timeClusters, 0.1);
  // One guardrail is active; a second (robustness) requires a declared correction.
  const cost = ratio(costClusters, 0.05);
  const failedChecks = r => Math.max(r.violations ?? 0, Object.values(r.trace?.checks ?? {}).filter(c => c.status === 'fail').length);
  const violationCounts = { baseline: baseline.reduce((n, r) => n + failedChecks(r), 0),
    candidate: candidate.reduce((n, r) => n + failedChecks(r), 0) };
  const gateFail = violationCounts.candidate > 0 || taskGates.some(g => !g.passed);
  const decision = gateFail ? 'absolute_gate_failed'
    : Math.abs(infra.baseline - infra.candidate) / b.size > maxInfraImbalance ? 'invalid_infra_imbalance'
    : timeClusters.size < minTasks || incompleteMetrics || !cost.ci ? 'inconclusive'
    : cost.ci[0] > 1 + costMargin ? 'cost_guardrail_failed'
    : time.ci[0] > 1 + margin ? 'unacceptably_slower'
    : time.ci[1] < 1 + margin ? 'non_inferior' : 'inconclusive';
  return { decision, reason: decision === 'inconclusive' ? timeClusters.size < minTasks
    ? 'insufficient_task_clusters' : incompleteMetrics ? 'incomplete_metrics'
    : !cost.ci ? 'insufficient_cost_clusters' : 'overlapping_interval' : null,
    pairs: pairs.length, tasks: timeClusters.size, costPairs: pairs.length - costExcludedPairs, costExcludedPairs, superseded,
    costTasks: costClusters.size, time, cost, infra, taskGates, violationCounts,
    ...(driverFailures.baseline.length || driverFailures.candidate.length ? { driverFailures } : {}),
    detectablySlower: time.ci ? time.ci[0] > 1 : null,
    method: { estimand: 'equal-task mean paired log ratio', bootstrap: 'task-cluster percentile',
      samples, seed, margin, costMargin, maxInfraImbalance, minTasks, timeCI: 0.9, costCI: 0.95 } };
}
