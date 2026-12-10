import fs from 'node:fs';
import path from 'node:path';
import { compare } from './statistics.mjs';
import { COMPARE_DECISIONS, COMPARE_REASONS, KIT_STATES, PATTERNS, RECORD_LIMIT_BYTES, SCHEMAS } from './eval-run-codes.mjs';
import { acceptedContext, gradedFinal, matches, validateBaseline, validateRecord } from './report-schema.mjs';
import { renderComment } from './report-comment.mjs';
import { readCandidate } from './report-publish.mjs';

const json = value => JSON.stringify(value, null, 2) + '\n';
const stat = p => fs.lstatSync(p, { throwIfNoEntry: false });
function parse(bytes) {
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch (error) { if (error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA') return null; throw error; }
  try { return JSON.parse(text); }
  catch (error) { if (error instanceof SyntaxError) return null; throw error; }
}
function artifact(dir, context, runId, attempt, key) {
  if (!stat(dir)?.isDirectory()) return null;
  const contents = fs.readdirSync(dir);
  if (contents.length !== 1 || contents[0] !== 'record.json') return null;
  const file = path.join(dir, 'record.json'), s = stat(file);
  if (!s?.isFile() || s.nlink !== 1 || s.size > RECORD_LIMIT_BYTES) return null;
  const r = parse(fs.readFileSync(file));
  return r?.key === key && r.runId === runId && r.runAttempt === attempt && validateRecord(r, context) ? r : null;
}

// Keep a bad newest artifact visible instead of falling back to an old success.
export function selectRecords(keys, entries) {
  const winners = new Map(keys.map(key => [key, { key, attempt: 0, outcome: 'missing', record: null }]));
  for (const { key, attempt, record } of entries) {
    const previous = winners.get(key);
    if (!previous || previous.attempt > attempt) continue;
    const winner = previous.attempt === attempt ? null : record;
    winners.set(key, { key, attempt, outcome: winner?.outcome ?? 'record_invalid', record: winner });
  }
  return winners;
}
function collect(records, ctx) {
  const entries = [];
  let ignored = 0;
  const root = stat(records);
  if (root && !root.isDirectory()) throw Error('Invalid records directory');
  for (const name of root ? fs.readdirSync(records) : []) {
    const match = PATTERNS.recordArtifact.exec(name);
    if (!match || match[0] !== name || !ctx.gate.keys.includes(match[3])) { ignored++; continue; }
    const [, id, a, key] = match, attempt = Number(a);
    entries.push({ key, attempt, record: artifact(path.join(records, name), ctx, id, attempt, key) });
  }
  const winners = [...selectRecords(ctx.gate.keys, entries).values()].map(({ key, outcome, record }) => ({ key, outcome, record }));
  const first = winners.find(w => w.record)?.record;
  let hiddenDigest = first?.hiddenDigest ?? null, image = first?.image ?? null;
  for (const w of winners) {
    if (!w.record) continue;
    const differentHidden = w.record.hiddenDigest !== first.hiddenDigest;
    const differentImage = w.record.image.digest !== first.image.digest || w.record.image.config !== first.image.config;
    if (differentHidden) hiddenDigest = null;
    if (differentImage) image = null;
    if (differentHidden || differentImage) { w.record = null; w.outcome = 'record_invalid'; }
  }
  return { winners, hiddenDigest, image, records: { valid: winners.filter(w => w.record).length,
    invalid: winners.filter(w => w.outcome === 'record_invalid').length,
    missing: winners.filter(w => w.outcome === 'missing').length, ignored } };
}
function runOutcome(winners, mode) {
  if (mode === 'check') return winners[0]?.record?.outcome ?? 'check_failed';
  for (const code of ['credential_missing', 'network_check_failed'])
    if (winners.some(w => w.outcome === code)) return code;
  return winners.every(w => w.outcome === 'complete') ? 'complete' : 'incomplete';
}
function latestBaseline(holdout) {
  const dir = path.join(holdout, 'baselines'), s = stat(dir);
  if (!s) return null;
  if (!s.isDirectory()) throw Error('Invalid baselines directory');
  let latest = null;
  for (const name of fs.readdirSync(dir)) {
    if (!matches(PATTERNS.baselineFile, name)) continue;
    const [, id, attempt] = PATTERNS.baselineFile.exec(name), pair = [BigInt(id), Number(attempt)];
    if (!latest || pair[0] > latest.pair[0] || (pair[0] === latest.pair[0] && pair[1] > latest.pair[1]))
      latest = { name, file: path.join(dir, name), pair };
  }
  return latest;
}
function comparison(holdout, gate, winners, candidateBytes) {
  const promoted = gate.inputs.mode === 'trials' ? latestBaseline(holdout) : null;
  const result = (code, reason = null, decision = null) => ({ code, reason, baseline: promoted?.name ?? null, decision });
  if (!promoted) return result('not_run');
  const s = stat(promoted.file);
  if (!s?.isFile()) return result('baseline_mismatch');
  const original = candidateBytes(holdout, promoted.name, s.size);
  if (!original || original.length !== s.size || !original.equals(fs.readFileSync(promoted.file))) return result('baseline_mismatch');
  const baseline = parse(original);
  if (!validateBaseline(baseline, promoted.name)) return result('baseline_mismatch');
  const keyOf = r => `${r.task}_${r.trial}`, keys = new Set(gate.keys);
  const rows = baseline.rows.filter(r => keys.has(keyOf(r)));
  if (new Set(rows.map(keyOf)).size !== keys.size) return result('not_comparable', 'keys_mismatch');
  if (winners.some(w => !w.record)) return result('not_comparable', 'invalid_rows');
  let decision;
  try { decision = compare(rows, winners.flatMap(w => w.record.attempts)); }
  catch (e) {
    const reason = [['Pairing requires', 'keys_mismatch'], ['Runtime identity mismatch', 'identity_mismatch'],
      ['Scoring rules differ', 'scoring_mismatch']].find(([prefix]) => e.message.startsWith(prefix))?.[1] ?? 'invalid_rows';
    return result('not_comparable', reason);
  }
  if (!COMPARE_DECISIONS.includes(decision.decision) || !(decision.reason === null || COMPARE_REASONS.includes(decision.reason)))
    throw Error('Unknown comparison decision');
  return result(decision.decision, decision.reason, decision);
}

export function buildReport({ records, holdout, out, env, candidateBytes = readCandidate }) {
  const ctx = acceptedContext(env), { gate, runId, runAttempt, pinSha, holdoutSha } = ctx;
  const { winners, hiddenDigest, image, records: counts } = collect(records, ctx);
  const { inputs } = gate;
  const eligible = inputs.baseline && inputs.mode === 'trials' && inputs.pr === null &&
    (inputs.branch === null || inputs.branch === 'main') && gate.sha.onMain && gate.pin.onMain &&
    winners.every(w => w.record?.runAttempt === runAttempt && gradedFinal(w.record.attempts.at(-1)));
  // The report job's kit comparison (scripts/kit-compare.mjs); anything but a known state is unknown.
  const kit = KIT_STATES.includes(env.EVAL_KIT) ? env.EVAL_KIT : 'unknown';
  const run = { schema: SCHEMAS.run, runId, runAttempt, outcome: runOutcome(winners, inputs.mode),
    gate: { code: gate.code, inputs, sha: gate.sha, pin: gate.pin }, pinSha, holdoutSha, hiddenDigest, image, kit,
    baseline: eligible ? 'candidate_written' : inputs.baseline ? 'baseline_incomplete' : 'not_requested',
    comparison: comparison(holdout, gate, winners, candidateBytes), comment: gate.comment, records: counts,
    trials: inputs.mode === 'trials' ? winners : [], check: inputs.mode === 'check' ? winners[0].record : null };
  const summary = renderComment(run, null, env);
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'run.json'), json(run));
  const candidate = path.join(out, 'candidate.json');
  if (eligible) fs.writeFileSync(candidate, json({ schema: SCHEMAS.baseline, runId, runAttempt, inputSha: inputs.sha,
    pinSha, holdoutSha, hiddenDigest, image, tasks: inputs.tasks, trials: inputs.trials,
    rows: winners.flatMap(w => w.record.attempts) }));
  else fs.rmSync(candidate, { force: true });
  fs.writeFileSync(path.join(out, 'summary.md'), summary);
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, summary);
  return run;
}
