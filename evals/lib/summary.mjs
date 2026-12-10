import { ACCOUNT_ID, describeGate } from './account.mjs';

const yes = v => v === true ? 'yes' : v === false ? 'no' : 'not reported';
// Every value from the trial goes through cell() before it is printed: a table cell with no line break, pipe or
// backtick, so no trial text can start a line of the job log or step summary. The Actions runner also reads a
// workflow command from `::` at a line's start and from `##[` anywhere in a line, so a space breaks up both.
export const cell = v => String(v ?? 'none').replace(/[|`\s]+/g, ' ').slice(0, 200)
  .replace(/##\[/g, '## [').replace(/:(?=:)/g, ': ').trim() || 'none';
const short = id => cell(id).slice(0, 8);
// An error's first line as one safe cell: its message can quote trial text.
export const errorLine = error => cell(String(error?.message ?? error).split(/\r\n|\n|\r/)[0]);
const fixed = (v, digits) => typeof v === 'number' ? v.toFixed(digits) : cell(v);
// The driver's fields come from the trial's run-result.json: only an object, or a list of them, is read; anything else
// counts as none.
const record = v => v && typeof v === 'object' && !Array.isArray(v) ? v : null;
const records = v => Array.isArray(v) ? v.filter(record) : [];

function diagnostics(result) {
  const d = record(result.driver) ?? {};
  const se = record(d.sessionError);
  const errors = records(d.sessionErrors).map(e => `${cell(e.errorType ?? 'untyped')} → ${cell(e.category)}, status ${cell(e.status)}, ` +
    `session ${short(e.session)}`);
  const su = record(d.spendUnknown);
  const flags = [d.protocolError && 'non-JSON App frame', d.humanWait && 'human wait'].filter(Boolean);
  const td = record(d.teardown);
  const teardown = !td ? 'none' : td.error ? `error (${cell(td.error)})`
    : `waited ${fixed(td.waitedSeconds, 1)} s for ${cell(td.pendingAtStart)} in-flight compaction(s)${td.timedOut ? `, ${cell(td.pendingAtEnd)} still running` : ''}`;
  const cost = result.costStatus === 'incomplete_shutdown_cancel'
    ? `incomplete_shutdown_cancel (a compaction cancelled at shutdown after the trial has no charge); at least $${result.costLowerBoundUsd.toFixed(4)}`
    : cell(result.costStatus);
  const rows = result.sessionDetails.map(s => `| ${short(s.id)} | ${cell(s.role)}${s.unit ? ` (${cell(s.unit)})` : ''} | ` +
    `${cell(s.agents.join(', ') || 'not observed')} | ${cell(s.models.join(', ') || 'not observed')} | ` +
    `${cell(s.efforts.join(', ') || 'not observed')} | ${s.usd?.toFixed(4) ?? 'not measured'} | ${cell(s.costStatus)} |`);
  return '**Diagnostics**\n\n' +
    `- Termination: ${cell(result.termination)}; infra class: ${cell(result.infraClass)}\n` +
    `- Infra errors: ${cell(result.infraErrors?.join('; ') || 'none')}\n` +
    `- Driver error: ${cell(d.error)}${d.errorMessage ? ` (${cell(d.errorMessage)})` : ''}\n` +
    `- Session error setting termination: ${se ? `${cell(se.category)} → ${cell(se.termination)}, status ${cell(se.status)}` : 'none'}\n` +
    `- Session errors in order: ${errors.join('; ') || 'none'}\n` +
    `- Spend unknown: ${su ? `${cell(su.reason)}, session ${short(su.session)}` : 'none'}\n` +
    `- Driver flags: ${flags.join(', ') || 'none'}\n` +
    `- Cost status: ${cost}\n` +
    `- Teardown (not in wall time): ${teardown}\n` +
    `- Children: ${result.childCount ?? 'unknown'}\n\n` +
    '| Session | Role | Agent | Model | Effort | USD | Usage |\n|---|---|---|---|---|---|---|\n' +
    (rows.length ? `${rows.join('\n')}\n` : '| none | | | | | | |\n') + '\n';
}

// The diagnostics are a help, not the result: when they can't be formatted, the summary keeps its table and verdict.
function formattedDiagnostics(result) {
  if (!Array.isArray(result.sessionDetails)) return '';
  try { return diagnostics(result); }
  catch { return '**Diagnostics** could not be formatted; see `results.json`.\n\n'; }
}

function attemptNote(a) {
  if (!a) return '';
  if (a.number > 1) return `**Attempt ${a.number} (final), retry of \`${cell(a.retryOf)}\`:** shared caps left: ` +
    `$${a.caps.budgetUsd.toFixed(4)} and ${a.caps.timeoutSeconds} s, after attempt 1 (${cell(a.previous?.termination)}) ` +
    `counted $${(a.previous?.countedUsd ?? 0).toFixed(4)} and used ${a.previous?.hostSeconds ?? 0} s of attempt time.\n\n`;
  if (a.retry) return `**Attempt 1, retried:** ${cell(a.retryDecision)}. Statistics use the retry, \`${cell(a.retry)}\`.\n\n`;
  return '';
}

export function trialSummary(result, { taskId, trial, arm, resultsPath }) {
  const gate = result.infraClass === 'account_gate';
  const notRun = result.status === 'credential_missing' || gate;
  const a = result.attempt;
  const label = !a ? '' : a.number > 1 ? ', attempt 2 (retry)' : a.retry ? ', attempt 1 (retried)' : '';
  const notRetried = a && !a.retry && a.number === 1 && result.status === 'infra_error' ? `**Not retried:** ${cell(a.retryDecision)}.\n\n` : '';
  return `### ${taskId}, trial ${trial}, ${arm}${label}\n\n` +
    '| Status | Task | Hidden | USD | Final report s | Landing s | Trace violations |\n|---|---|---|---|---|---|---|\n' +
    `| ${gate ? 'infra_error (account gate)' : result.status} | ${notRun ? 'not run' : result.passed ? 'passed' : 'failed'} | ` +
    `${gate ? 'not evaluated' : result.hidden ? `${cell(result.hidden.pass)}/${cell(result.hidden.tests)}` : 'not run'} | ` +
    `${result.costUsd?.toFixed(4) ?? (result.costStatus === 'incomplete_shutdown_cancel'
      ? `≥ ${result.costLowerBoundUsd.toFixed(4)}` : 'not measured')} | ${result.wallSeconds?.toFixed(1) ?? 'not measured'} | ` +
    `${result.landingSeconds?.toFixed(1) ?? 'not measured'} | ` +
    `${gate ? 'not evaluated' : result.violations ?? 'not evaluated'} |\n\n` + attemptNote(a) + notRetried +
    (result.status === 'credential_missing'
      ? '**Credential missing:** container build, task oracles, pinned App boot, WebSocket connection and Wintermute install passed. No session or model call was started. Set COPILOT_EVAL_PAT to enable trials.\n\n'
      : gate
        ? `**Account gate failed before root creation (credential/infrastructure, not an agent result):** ${describeGate(result.accountGate)}. ` +
          'Wintermute never ran: no root or child session and no model call. Task, hidden tests, cost, time and invariants are not evaluated. ' +
          'Run the account preflight (`preflight_only: true`) before another trial.\n\n'
        : (result.driverFailure ? `**Trial failed:** ${cell(result.driverFailure.reason)}.\n\n` : '') +
          `Invariants: ${Object.entries(result.trace.checks).map(([id, check]) => `${id}: ${check.status}`).join('; ') || 'no usable trace evidence'}.\n\n`) +
    formattedDiagnostics(result) +
    `Results: \`${resultsPath}\`\n\n`;
}

export function preflightSummary(result, { arm, resultsPath }) {
  const account = result.accountGate?.account;
  return `### Account preflight, ${arm}\n\n` +
    '| Status | Account gate | Seeded account | Copilot access | App access | Sessions |\n|---|---|---|---|---|---|\n' +
    `| ${result.status} | ${result.accountGate?.status ?? 'unknown'} | ` +
    `${!account ? 'not reported' : account.id === ACCOUNT_ID ? 'recognised' : 'other account'} | ` +
    `${yes(account?.hasCopilotAccess)} | ${yes(account?.copilotApp)} | ${result.sessions ?? 'no evidence'} |\n\n` +
    (result.passed
      ? `**Account preflight passed:** App ${cell(result.app?.version)} recognised the seeded fine-grained PAT account with Copilot and App access. ` +
        'No session or model call was started. This confirms the account gate only, not that a model call will succeed.\n\n'
      : `**Account preflight failed (credential/infrastructure, not an agent result):** ${result.reasons.map(cell).join('; ')}. ` +
        'No Wintermute session or model call was started.\n\n') +
    `Results: \`${resultsPath}\`\n\n`;
}

// The summary `npm run grade` prints and writes for one re-graded trial.
export function gradeSummary(result, { task, hidden, driverFailure }) {
  const list = values => values.map(cell).join('; ');
  return '| Task | Result | Hidden | Trace violations | USD | Final report s | Landing s | Children |\n|---|---|---|---|---|---|---|---|\n' +
    `| ${cell(task)} | ${result.status}; ${result.passed ? 'task passed' : 'not passed'} | ${hidden ? `${cell(hidden.pass)}/${cell(hidden.tests)}` : 'missing'} | ` +
    `${result.violations} | ${result.costUsd?.toFixed(4) ?? `incomplete (DB ${result.databaseUsd?.toFixed(4) ?? 'missing'})`} | ` +
    `${result.wallSeconds?.toFixed(1) ?? 'missing'} | ${result.landingSeconds?.toFixed(1) ?? 'missing'} | ${result.childCount ?? 'missing'} |\n\n` +
    (driverFailure ? `**Trial failed:** ${cell(driverFailure.reason)}.\n\n` : '') +
    Object.entries(result.trace.checks).map(([k, v]) => `- ${k}: ${v.status}${v.issues.length ? ` — ${list(v.issues)}` : ''}` +
      `${v.notes?.length ? ` (${list(v.notes)})` : ''}`).join('\n') +
    (result.infraErrors.length ? `\n\nMissing evidence: ${result.infraErrors.map(cell).join(', ')}.\n` : '\n');
}
