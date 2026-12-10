import { PATTERNS } from './eval-run-codes.mjs';
import { matrixFor, parseTasks } from './gate.mjs';

export const HOLDOUT = 'alan-purring/wintermute-holdout';
export const EVAL_WORKFLOW = 'eval.yml';
export const CAPS = Object.freeze({ trialsPerDay: 10, runsPerDay: 20, historyDays: 30 });

// The runs API doesn't return dispatch inputs. The holdout caller sets this title so the relay can account for them.
export const CALLER_RUN_NAME = "eval|req=${{ inputs.request_id || '-' }}|mode=${{ inputs.mode }}|trials=${{ inputs.trials }}" +
  "|ref=${{ inputs.branch || (inputs.pr && format('pr:{0}', inputs.pr)) || '-' }}|tasks=${{ inputs.tasks }}";

export function formatTitle({ requestId, mode, trials, branch, tasks }) {
  return `eval|req=${requestId}|mode=${mode}|trials=${trials}|ref=${branch}|tasks=${tasks.join(',')}`;
}

const TITLE = /^eval\|req=([^|]*)\|mode=(check|trials)\|trials=([1-5])\|ref=([^|]*)\|tasks=([^|]*)$/;
export function parseTitle(title) {
  const m = typeof title === 'string' ? TITLE.exec(title) : null;
  if (!m || !(m[1] === '-' || PATTERNS.requestId.test(m[1]))) return null;
  // The caller preserves whitespace-only inputs; the gate treats them as absent. Truly empty inputs render as '-'.
  const rawRef = /^(?:pr:)?\s+$/.test(m[4]) ? '-' : m[4].trim();
  const ref = rawRef.startsWith('pr:') ? `pr:${rawRef.slice(3).trim()}` : rawRef;
  if (!(ref === '-' || /^pr:[1-9][0-9]{0,8}$/.test(ref) || PATTERNS.branch.test(ref))) return null;
  const tasks = parseTasks(m[5]);
  return tasks ? { requestId: m[1] === '-' ? null : m[1], mode: m[2], trials: Number(m[3]), ref, tasks } : null;
}

export function parseRequest(env) {
  const raw = name => env[`RELAY_${name}`] ?? '';
  const action = ['request', 'status'].includes(raw('ACTION')) ? raw('ACTION') : null;
  const requestId = PATTERNS.requestId.test(raw('REQUEST_ID')) ? raw('REQUEST_ID') : null;
  const branchText = raw('BRANCH').trim() || 'main';
  const branch = PATTERNS.branch.test(branchText) ? branchText : null;
  const mode = ['check', 'trials'].includes(raw('MODE')) ? raw('MODE') : null;
  const tasks = parseTasks(raw('TASKS'));
  const trialText = raw('TRIALS').trim();
  const trials = /^[1-5]$/.test(trialText) ? Number(trialText) : null;
  const valid = requestId !== null && (action === 'status' ||
    (action === 'request' && branch !== null && mode !== null && tasks !== null && trials !== null));
  return { valid, request: { action, requestId, branch, mode, tasks, trials } };
}

const DAY = 86400000;
export const utcDayStart = ms => Math.floor(ms / DAY) * DAY;
export const historySince = ms => new Date(utcDayStart(ms) - (CAPS.historyDays - 1) * DAY).toISOString();
// The id is the first field. A truncated task list must not release an id or hide its run from status.
const carriesId = (run, id) => typeof run.display_title === 'string' && run.display_title.startsWith(`eval|req=${id}|`);

// runs covers the 30-day window; admitted(id) reports whether the gate let any run job start.
export function admission({ request, runs, admitted, now }) {
  if (runs.some(r => r.status !== 'completed')) return 'busy';
  if (runs.some(r => carriesId(r, request.requestId))) return 'duplicate_request';
  const today = runs.filter(r => Date.parse(r.created_at) >= utcDayStart(now));
  if (today.length >= CAPS.runsPerDay) return 'cap_reached';
  if (request.mode === 'trials') {
    const used = today.reduce((sum, run) => {
      const title = parseTitle(run.display_title);
      return sum + (title === null ? CAPS.trialsPerDay :
        title.mode === 'trials' && admitted(run.id, title, run.conclusion) ? title.tasks.length * title.trials : 0);
    }, 0);
    if (used + request.tasks.length * request.trials > CAPS.trialsPerDay) return 'cap_reached';
  }
  return null;
}

export function jobLabel(name, conclusion) {
  if (typeof name !== 'string') return null;
  const label = name.startsWith('eval / ') ? name.slice('eval / '.length) : name;
  if (['gate', 'report', 'reject'].includes(label)) return label;
  // Older pins let GitHub append all three matrix values; newer pins name the job with just its key.
  const m = /^run \(([^,()]+)(?:, ([^,()]*), ([0-5]))?\)$/.exec(label);
  if (m && PATTERNS.key.test(m[1]) && (m[2] === undefined ||
    (m[1] === 'check' ? m[2] === '' && m[3] === '0' : `${m[2]}_${m[3]}` === m[1]))) return `run (${m[1]})`;
  // Only known unexpanded names or skipped run jobs prove no trial ran; an unfamiliar format must fail closed.
  if (['run', 'run (matrix.key)', 'run (${{ matrix.key }})'].includes(label)) return 'run';
  return conclusion === 'skipped' && label.startsWith('run') ? 'run' : null;
}

export const admittedFromJobs = jobs => jobs.some(job => job.conclusion !== 'skipped' && jobLabel(job.name)?.startsWith('run ('));

const CONCLUSIONS = ['success', 'failure', 'startup_failure', 'cancelled', 'skipped', 'timed_out', 'action_required', 'neutral', 'stale'];
export function statusLines(run, jobs) {
  const state = ['in_progress', 'completed'].includes(run.status) ? run.status : 'queued';
  const lines = [`status: ${state}`, `run: ${run.id}`];
  if (state === 'completed') lines.push(`conclusion: ${CONCLUSIONS.includes(run.conclusion) ? run.conclusion : 'unknown'}`);
  for (const job of jobs) {
    const label = jobLabel(job.name, job.conclusion);
    if (label) lines.push(`job: ${label} ${CONCLUSIONS.includes(job.conclusion) ? job.conclusion :
      job.status === 'completed' ? 'unknown' : 'pending'}`);
  }
  return lines;
}

export class RelayFailure extends Error {
  constructor(code) { super(code); this.code = code; }
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const positiveId = id => Number.isSafeInteger(id) && id > 0;

export async function runRelay({ env, holdout, headOf, now = Date.now, sleep = pause }) {
  const { valid, request } = parseRequest(env);
  const out = (code, ...fields) => ({ code, lines: [`relay: ${code}`, `action: ${request.action ?? 'n/a'}`,
    `request: ${request.requestId ?? 'n/a'}`, ...fields] });
  if (!valid) return out('invalid_input');
  try {
    if (request.action === 'status') {
      const runs = await holdout.runs(historySince(now()));
      const found = runs.filter(r => carriesId(r, request.requestId))
        .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id)[0];
      if (!found) return out('not_found');
      const [state, ...jobs] = statusLines(found, await holdout.jobs(found.id));
      return out(state.slice('status: '.length), ...jobs);
    }

    const sha = headOf(request.branch);
    if (sha === null) return out('branch_not_found');
    if (typeof sha !== 'string' || !PATTERNS.sha.test(sha)) return out('relay_error');
    if (await holdout.hasActiveRun()) return out('busy');
    const at = now(), runs = await holdout.runs(historySince(at));
    // Apply refusals that need no job reads first. Only inspect the runs whose admission could affect the trial cap.
    const candidates = [];
    const check = admitted => admission({ request, runs, admitted, now: at });
    const refused = check((id, title, conclusion) => { candidates.push({ id, title, conclusion }); return false; });
    if (refused) return out(refused);
    const admitted = new Set();
    for (const { id, title, conclusion } of candidates) {
      const jobs = await holdout.jobs(id, { allAttempts: true });
      if (!jobs.length) {
        if (conclusion === 'cancelled' || conclusion === 'startup_failure') continue;
        return out('history_unavailable');
      }
      const expected = new Set(matrixFor(title, true).include.map(row => `run (${row.key})`));
      for (const job of jobs) {
        const label = jobLabel(job.name, job.conclusion);
        if (!label || (job.conclusion !== 'skipped' && label.startsWith('run (') && !expected.has(label)))
          return out('history_unavailable');
      }
      if (admittedFromJobs(jobs)) admitted.add(id);
    }
    if (admitted.size && check(id => admitted.has(id))) return out('cap_reached');

    const sent = await holdout.dispatch({ sha, branch: request.branch, pr: '', mode: request.mode,
      tasks: request.tasks.join(','), trials: String(request.trials), baseline: 'false', request_id: request.requestId });
    if (sent.status === 'dispatch_failed' && Number.isInteger(sent.http) && sent.http >= 400 && sent.http < 500)
      return out('dispatch_failed', `http: ${sent.http}`);

    // Keep the request slot while the dispatch becomes visible, even when the POST's response was lost.
    const runId = sent.status === 'dispatched' && positiveId(sent.runId) ? sent.runId : null;
    const since = new Date(utcDayStart(at)).toISOString(), signal = AbortSignal.timeout(30000);
    for (let i = 0; i <= 10 && !signal.aborted; i++) {
      try {
        const listed = await holdout.runs(since, { signal });
        const found = listed.find(r => runId === null ? carriesId(r, request.requestId) : r.id === runId);
        if (found && positiveId(found.id)) return out('dispatched', `sha: ${sha}`, `branch: ${request.branch}`, `run: ${found.id}`);
      } catch { /* Retry the read within the deadline, never the POST. */ }
      if (i < 10 && !signal.aborted) await sleep(3000);
    }
    return out('dispatch_unknown', `sha: ${sha}`);
  } catch (error) {
    return out(error instanceof RelayFailure && error.code === 'history_unavailable' ? 'history_unavailable' : 'relay_error');
  }
}
