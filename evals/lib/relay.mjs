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

// Among names allowed by the shared pattern, Git also rejects dot-prefixed components, .lock components and a final dot.
// headOf still runs git check-ref-format before using the ref.
const validBranch = text => PATTERNS.branch.test(text) && !/\/\.|\.lock\/|\.$/.test(text);
const TITLE = /^eval\|req=([^|]*)\|mode=(check|trials)\|trials=([1-5])\|ref=([^|]*)\|tasks=([^|]*)$/;
export function parseTitle(title) {
  const m = typeof title === 'string' ? TITLE.exec(title) : null;
  if (!m || !(m[1] === '-' || PATTERNS.requestId.test(m[1])) ||
    !(m[4] === '-' || /^pr:[1-9][0-9]{0,8}$/.test(m[4]) || validBranch(m[4]))) return null;
  const tasks = parseTasks(m[5]);
  return tasks ? { requestId: m[1] === '-' ? null : m[1], mode: m[2], trials: Number(m[3]), ref: m[4], tasks } : null;
}

export function parseRequest(env) {
  const raw = name => env[`RELAY_${name}`] ?? '';
  const action = ['request', 'status'].includes(raw('ACTION')) ? raw('ACTION') : null;
  const requestId = PATTERNS.requestId.test(raw('REQUEST_ID')) ? raw('REQUEST_ID') : null;
  const branchText = raw('BRANCH').trim() || 'main';
  const branch = validBranch(branchText) ? branchText : null;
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
        title.mode === 'trials' && admitted(run.id, title) ? title.tasks.length * title.trials : 0);
    }, 0);
    if (used + request.tasks.length * request.trials > CAPS.trialsPerDay) return 'cap_reached';
  }
  return null;
}

export function jobLabel(name) {
  if (typeof name !== 'string') return null;
  const label = name.startsWith('eval / ') ? name.slice('eval / '.length) : name;
  if (['gate', 'report', 'reject', 'run'].includes(label)) return label;
  const m = /^run \(([^()]*)\)$/.exec(label);
  return m && PATTERNS.key.test(m[1]) ? label : null;
}

export const admittedFromJobs = jobs => jobs.some(job => jobLabel(job.name)?.startsWith('run') && job.conclusion !== 'skipped');

const CONCLUSIONS = ['success', 'failure', 'cancelled', 'skipped', 'timed_out', 'action_required', 'neutral', 'stale'];
export function statusLines(run, jobs) {
  const state = ['in_progress', 'completed'].includes(run.status) ? run.status : 'queued';
  const lines = [`status: ${state}`, `run: ${run.id}`];
  if (state === 'completed') lines.push(`conclusion: ${CONCLUSIONS.includes(run.conclusion) ? run.conclusion : 'unknown'}`);
  for (const job of jobs) {
    const label = jobLabel(job.name);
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
    const refused = check((id, title) => { candidates.push({ id, title }); return false; });
    if (refused) return out(refused);
    const admitted = new Set();
    for (const { id, title } of candidates) {
      const jobs = await holdout.jobs(id, { allAttempts: true });
      const expected = new Set(matrixFor(title, true).include.map(row => `run (${row.key})`));
      const labels = jobs.map(j => jobLabel(j.name));
      if (!jobs.length || labels.some(label => !label || (label.startsWith('run (') && !expected.has(label))))
        return out('history_unavailable');
      if (admittedFromJobs(jobs)) admitted.add(id);
    }
    if (admitted.size && check(id => admitted.has(id))) return out('cap_reached');

    const sent = await holdout.dispatch({ sha, branch: request.branch, pr: '', mode: request.mode,
      tasks: request.tasks.join(','), trials: String(request.trials), baseline: 'false', request_id: request.requestId });
    if (sent.status === 'dispatch_failed' && Number.isInteger(sent.http) && sent.http >= 100 && sent.http <= 599)
      return out('dispatch_failed', `http: ${sent.http}`);
    const unknown = () => out('dispatch_unknown', `sha: ${sha}`);
    if (sent.status !== 'dispatched' || !positiveId(sent.runId)) return unknown();

    // Keep the request slot until the next admission check can see the dispatch. After a POST, never suggest retrying.
    const since = new Date(utcDayStart(at)).toISOString(), signal = AbortSignal.timeout(30000);
    try {
      for (let i = 0; i <= 10 && !signal.aborted; i++) {
        if ((await holdout.runs(since, { signal })).some(r => r.id === sent.runId))
          return out('dispatched', `sha: ${sha}`, `branch: ${request.branch}`, `run: ${sent.runId}`);
        if (i < 10) await sleep(3000);
      }
    } catch { return unknown(); }
    return unknown();
  } catch (error) {
    return out(error instanceof RelayFailure && error.code === 'history_unavailable' ? 'history_unavailable' : 'relay_error');
  }
}
