import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { CHECK_NAMES, KIT_STATES, PATTERNS } from './eval-run-codes.mjs';
import { REPO } from './gate.mjs';
import { matches, rejectedContext, validTarget } from './report-schema.mjs';

const value = x => x ?? 'n/a';
const code = x => `\`${value(x)}\``;
const bool = v => v == null ? 'n/a' : v ? 'yes' : 'no';
const fixed = (v, places) => Number.isFinite(v) ? v.toFixed(places) : 'n/a';
function runLink(run, env) {
  if (env.EVAL_SERVER_URL !== 'https://github.com' || env.EVAL_HOLDOUT_REPO !== 'alan-purring/wintermute-holdout' ||
      !matches(PATTERNS.runId, run.runId) || !Number.isInteger(run.runAttempt) || run.runAttempt < 1 || run.runAttempt > 999)
    throw Error('Invalid run link context');
  return `https://github.com/alan-purring/wintermute-holdout/actions/runs/${run.runId}/attempts/${run.runAttempt}`;
}

const marker = (runId, runAttempt, requestId) =>
  `<!-- wintermute-eval run=${runId} attempt=${runAttempt} request=${requestId ?? '-'} -->`;
const KIT_DIFFERS = "`differs`: this run used the pin's eval kit and tasks, not the tested commit's";
const kitRow = kit => kit === 'differs' ? KIT_DIFFERS : code(KIT_STATES.includes(kit) ? kit : 'unknown');
// `n/a` is a legal branch name, so an absent branch is `-`, which no branch input can be.
const branchRow = branch => code(branch ?? '-');

export function renderComment(run, published, env) {
  const { inputs } = run.gate;
  const lines = [marker(run.runId, run.runAttempt, inputs.requestId),
    `### Wintermute eval: ${code(run.outcome)}`, '', '| Field | Value |', '| --- | --- |'];
  const field = (label, text) => lines.push(`| ${label} | ${text} |`);
  field('Mode', code(inputs.mode));
  field('Input SHA', code(inputs.sha));
  field('PR', code(inputs.pr));
  field('Branch', branchRow(inputs.branch));
  field('Request', code(inputs.requestId));
  field('Pin SHA', code(run.pinSha));
  field('Kit', kitRow(run.kit));
  field('Holdout SHA', code(run.holdoutSha));
  field('Hidden digest', code(run.hiddenDigest));
  field('Image', code(run.image?.digest));
  field('Tasks × trials', `${code(inputs.tasks.join(', '))} × ${code(inputs.trials)}`);
  field('Baseline', code(run.baseline));
  field('Comparison', `${code(run.comparison.code)} / ${code(run.comparison.reason)}`);
  field('Records', `${code(run.records.valid)} valid, ${code(run.records.invalid)} invalid, ${code(run.records.missing)} missing`);
  if (published) {
    if (published.status === 'published' && matches(PATTERNS.sha, published.commit)) field('Results', code(published.commit));
    else if (published.status === 'results_push_failed' && published.commit === null) field('Results', code(published.status));
    else throw Error('Invalid publication receipt');
  }
  field('Run', runLink(run, env));
  if (inputs.mode === 'trials') {
    lines.push('', '| Task | Trial | Outcome | Passed | Violations | Wall s | Cost $ | Attempts |',
      '| --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const { key, outcome, record } of run.trials) {
      const [task, trial] = key.split('_'), final = record?.attempts.at(-1);
      lines.push(`| ${task} | ${trial} | ${outcome} | ${bool(final?.passed)} | ${value(final?.violations)} | ` +
        `${fixed(final?.wallSeconds, 0)} | ${fixed(final?.costUsd, 2)} | ${record?.attempts.length ?? 0} |`);
    }
  } else {
    lines.push('', '| Check | Status |', '| --- | --- |');
    for (const key of CHECK_NAMES) field(key, value(run.check?.checks[key]));
    for (const task of inputs.tasks) field(`oracle:${task}`, value(run.check?.oracle[task]));
  }
  const decision = run.comparison.decision;
  if (decision) {
    lines.push('', '| Metric | Value |', '| --- | --- |');
    for (const k of ['pairs', 'tasks']) field(k, decision[k]);
    for (const k of ['time', 'cost']) {
      field(`${k}.ratio`, fixed(decision[k].ratio, 3));
      field(`${k}.ci`, decision[k].ci?.map(v => fixed(v, 3)).join(', ') ?? 'n/a');
    }
    for (const k of ['violationCounts', 'infra']) for (const arm of ['baseline', 'candidate']) field(`${k}.${arm}`, decision[k][arm]);
  }
  return lines.join('\n') + '\n';
}

export function prepareRejection({ out, env }) {
  const r = rejectedContext(env);
  const body = [marker(r.runId, r.runAttempt, r.requestId), `### Wintermute eval: ${code(r.code)}`,
    '', '| Field | Value |', '| --- | --- |', `| Input SHA | ${code(r.inputSha)} |`, `| PR | ${code(r.pr)} |`,
    `| Branch | ${branchRow(r.branch)} |`, `| Request | ${code(r.requestId)} |`,
    `| Pin SHA | ${code(r.pinSha)} |`, `| Run | ${runLink(r, env)} |`, ''].join('\n');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'rejection.json'), JSON.stringify(r, null, 2) + '\n');
  fs.writeFileSync(path.join(out, 'comment.md'), body);
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, body);
}

// Only the status word, the validated target and a three-digit HTTP code reach the log: gh's output and the API's
// error body are free text and stay out of it.
function post(out, target, env) {
  if (!validTarget(target)) throw Error('Invalid comment target');
  const file = path.resolve(out, 'comment.md');
  let status = 'no_target', http = null;
  if (target.kind !== 'none') {
    status = 'comment_failed';
    if (env.GH_TOKEN) {
      const r = spawnSync('gh', ['api', '--hostname', 'github.com', '--method', 'POST',
        `repos/${REPO}/issues/${target.number}/comments`, '-F', `body=@${file}`], {
        env: { PATH: env.PATH, HOME: env.HOME, GH_TOKEN: env.GH_TOKEN, GH_PROMPT_DISABLED: '1' },
        stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' });
      if (r.status === 0 && !r.error) status = 'posted';
      else http = [...String(r.stderr ?? '').matchAll(/\bHTTP ([1-5]\d\d)\b/g)].at(-1)?.[1] ?? null;
    }
  }
  fs.writeFileSync(path.join(out, 'commented.json'), JSON.stringify({ status }) + '\n');
  const where = target.kind === 'none' ? 'none' : `${target.kind} ${target.number}`;
  return { status, message: `Comment ${status}: target ${where}${http ? `, HTTP ${http}` : ''}` };
}

export function postComment({ out, env }) {
  const accepted = path.join(out, 'run.json'), rejected = path.join(out, 'rejection.json');
  if (fs.existsSync(accepted) === fs.existsSync(rejected)) throw Error('Expected exactly one accepted or rejected report');
  if (fs.existsSync(rejected)) return post(out, JSON.parse(fs.readFileSync(rejected)).comment, env);
  const run = JSON.parse(fs.readFileSync(accepted));
  const receipt = path.join(out, 'published.json');
  const published = fs.existsSync(receipt) ? JSON.parse(fs.readFileSync(receipt)) : { status: 'results_push_failed', commit: null };
  fs.writeFileSync(path.join(out, 'comment.md'), renderComment(run, published, env));
  return post(out, run.comment, env);
}
