import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { usageCost, spendState } from './metrics.mjs';
import { isSessionId, sessionStateDir } from './session-ids.mjs';

// Design rule 6: an infrastructure stop is retried once, with the same policy in both arms, inside the caps the
// first attempt already used. Missing usage is never free budget.
// v2: spend accounting skips runtime housekeeping folders such as .session-operation-locks, which changes when a
// retry is affordable.
export const RETRY_POLICY = 'infra-once-shared-caps-v2';
const INFRA_TERMINATIONS = new Set(['infra_error', 'budget_unknown']);
const AGENT_TERMINATIONS = new Set(['timeout', 'stalled', 'budget', 'no_landing', 'human_wait', 'agent_error']);

export const trialCaps = task => ({ budgetUsd: Math.min(15, task.budget_usd), timeoutSeconds: Math.min(2700, task.timeout_seconds) });

const unknown = reason => ({ status: 'unknown', usd: null, reason });
const short = id => String(id).slice(0, 8);

// Sessions the driver or the App's WebSocket named: each must be in the accounting, or spend is unknown.
function namedSessions(dir) {
  const named = new Set();
  const runFile = path.join(dir, 'run-result.json');
  if (fs.existsSync(runFile)) {
    const run = JSON.parse(fs.readFileSync(runFile, 'utf8'));
    for (const id of [run.rootId, ...(run.sessions ?? [])]) if (typeof id === 'string' && id) named.add(id);
  }
  const ws = path.join(dir, 'ws.jsonl');
  if (fs.existsSync(ws)) for (const line of fs.readFileSync(ws, 'utf8').split('\n').filter(Boolean)) {
    const m = JSON.parse(line).in;
    if (m?.type === 'session_created' && typeof m.session_id === 'string') named.add(m.session_id);
  }
  return named;
}

function sessionSpend(id, events, databaseNano) {
  const cost = usageCost(events, databaseNano);
  // The live guard's own check: a model message whose turn has no charge is unpaid, unknown work.
  if (spendState([events]).status === 'unknown') return { reason: `session ${short(id)} has a model call without a charge` };
  if (cost.status === 'complete') return { nano: cost.nano };
  // Zero spend needs positive evidence: a log with no model message and no usage receipt, and a DB total of 0.
  const modelWork = events.some(e => e.type === 'assistant.message' && e.data?.model);
  if (events.length && !modelWork && !cost.missing && cost.records === 0 && databaseNano === 0) return { nano: 0 };
  return { reason: `session ${short(id)} usage is ${events.length ? cost.status : 'without an event log'}` };
}

// Spend of one exported attempt across every session the App recorded, not only the root's swarm. Never throws:
// evidence it cannot read is unknown spend.
export function attemptSpend(dir) {
  try {
    const file = path.join(dir, 'data.db');
    if (!fs.existsSync(file)) return unknown('no session database');
    const db = new DatabaseSync(file, { readOnly: true });
    let rows;
    try { rows = db.prepare('SELECT id, total_nano_aiu FROM sessions').all(); } finally { db.close(); }
    const state = path.join(dir, 'session-state');
    // Session folders only: the runtime also keeps hidden housekeeping folders such as .session-operation-locks there.
    const ids = new Set([...rows.map(r => r.id), ...(fs.existsSync(state) ? fs.readdirSync(state).filter(f => !f.startsWith('.')) : [])]);
    const named = namedSessions(dir);
    if (![...ids, ...named].every(isSessionId)) return unknown('a session id is not a plain folder name');
    for (const id of named) if (!ids.has(id)) return unknown(`session ${short(id)} was created but has no usage record`);
    let nano = 0;
    for (const id of ids) {
      const row = rows.find(r => r.id === id);
      const log = path.join(sessionStateDir(dir, id), 'events.jsonl');
      const events = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map(JSON.parse) : [];
      const spent = sessionSpend(id, events, row ? Number(row.total_nano_aiu ?? 0) : null);
      if (spent.reason) return unknown(spent.reason);
      nano += spent.nano;
    }
    return { status: 'known', usd: nano / 1e11, sessions: ids.size };
  } catch (error) {
    return unknown(`accounting evidence unreadable (${String(error.message ?? error).split('\n')[0].slice(0, 120)})`);
  }
}

// The agent clock starts at the prompt's acknowledgment, or at its dispatch when no acknowledgment arrived.
// A root without either time may have run for an unknown time, so it is not retried.
function agentSeconds(run) {
  const start = run.promptAt ?? run.promptSentAt;
  if (!start) return run.rootId ? null : 0;
  const seconds = (Date.parse(run.samplingEndedAt) - Date.parse(start)) / 1000;
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

// `spend` may be a function: it is called only when nothing cheaper has ruled the retry out.
export function retryDecision(result, spend, caps, run = {}) {
  const no = reason => ({ retry: false, reason });
  if (result.status !== 'infra_error') return no('not an infrastructure error');
  if (AGENT_TERMINATIONS.has(result.termination)) return no(`agent ${result.termination} is a graded failure`);
  if (result.violations > 0) return no('a validated invariant violation is never retried');
  if (result.infraClass === 'account_gate') return no('account-gate failures fail fast');
  if (result.driver?.failFast) return no(`${result.driver.failFast} failures fail fast`);
  if (!result.infraClass && !INFRA_TERMINATIONS.has(result.termination)) return no('no infrastructure stop to retry');
  const used = agentSeconds(run);
  if (used === null) return no("the first attempt's agent time is unknown");
  if (typeof spend === 'function') spend = spend();
  if (spend.status !== 'known') return no(`the first attempt's spend is unknown (${spend.reason})`);
  const budgetUsd = Math.round((caps.budgetUsd - spend.usd) * 1e7) / 1e7;
  const timeoutSeconds = Math.floor(caps.timeoutSeconds - used);
  if (!(budgetUsd > 0) || !(timeoutSeconds > 0)) return no(`no shared budget left ($${budgetUsd}, ${timeoutSeconds} s)`);
  return { retry: true, reason: `${result.termination} after $${spend.usd} and ${used} s`, spentUsd: spend.usd, usedSeconds: used,
    caps: { budgetUsd, timeoutSeconds } };
}
