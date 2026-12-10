import test from 'node:test';
import assert from 'node:assert/strict';
import { gradeEvidence } from '../lib/evidence.mjs';
import { trialSummary, gradeSummary, preflightSummary, errorLine } from '../lib/summary.mjs';
import { runnerCommands } from './runner-commands.mjs';

const ROOT = '3a7b9c1d-0000-4000-8000-000000000000', CHILD = '7c1d2e3f-0000-4000-8000-000000000001';
const usage = (id, model, reasoningEffort) => ({ id, type: 'session.usage_record', data: { usage: { model, reasoningEffort,
  accounting: { usageId: id }, copilotUsage: { totalNanoAiu: 100_000_000_000 } } } });
function evidence(run) {
  return {
    rootId: ROOT, tools: { core: ['create_session'], peon: ['bash'] }, registry: [], reports: [], grants: [], landings: [],
    waivedGates: true, task: { id: 'smoke', split: 'smoke', units: { alpha: ['alpha.md'] }, timeout_seconds: 2700 },
    sessions: [
      { id: ROOT, agent: 'wintermute:wintermute-core', databaseNano: 100_000_000_000, events: [
        { type: 'subagent.selected', data: { agentName: 'wintermute:wintermute-core', tools: ['create_session'] } },
        { type: 'user.message', data: {} }, usage('r1', 'claude-opus-5.5', 'medium')] },
      { id: CHILD, agent: 'wintermute:wintermute-peon', role: 'owner', unit: 'alpha', databaseNano: 100_000_000_000, events: [
        { type: 'subagent.selected', data: { agentName: 'wintermute:wintermute-peon', tools: ['bash'] } },
        usage('c1', 'gpt-6.1-sol', 'low')] },
    ],
    run: { promptAt: '2026-01-01T00:00:00Z', ...run },
  };
}
const render = run => {
  const result = gradeEvidence(evidence(run), { passed: true, pass: 2, tests: 2 });
  return { result, summary: trialSummary(result, { taskId: 'smoke', trial: 1, arm: 'a', resultsPath: '/r/results.json' }) };
};

test('the trial summary names the stop reason and every observed session, without the runner', () => {
  const { result, summary } = render({ reason: 'infra_error', error: 'App/protocol/setup failure',
    errorMessage: 'App protocol request | failed`\nsecond line',
    sessionError: { termination: 'infra_error', category: 'model_rate_limit', status: 429 },
    sessionErrors: [{ termination: 'infra_error', category: 'model_rate_limit', status: 429, session: CHILD, errorType: 'model_call' }] });
  assert.equal(result.driver.sessionError.status, 429);
  assert.equal(result.driver.sessionErrors.length, 1);
  assert.deepEqual(result.sessionDetails.map(s => [s.role, s.agents, s.models, s.efforts, s.usd, s.costStatus]), [
    ['root', ['wintermute:wintermute-core'], ['claude-opus-5.5'], ['medium'], 1, 'complete'],
    ['owner', ['wintermute:wintermute-peon'], ['gpt-6.1-sol'], ['low'], 1, 'complete']]);
  assert.match(summary, /- Termination: infra_error; infra class: none\n/);
  assert.match(summary, /- Infra errors: App\/protocol\/setup failure\n/);
  assert.match(summary, /- Driver error: App\/protocol\/setup failure \(App protocol request failed second line\)\n/);
  assert.match(summary, /- Session error setting termination: model_rate_limit → infra_error, status 429\n/);
  assert.match(summary, /- Session errors in order: model_call → model_rate_limit, status 429, session 7c1d2e3f\n/);
  assert.match(summary, /- Children: 1\n/);
  assert.match(summary, /\| 3a7b9c1d \| root \| wintermute:wintermute-core \| claude-opus-5\.5 \| medium \| 1\.0000 \| complete \|\n/);
  assert.match(summary, /\| 7c1d2e3f \| owner \(alpha\) \| wintermute:wintermute-peon \| gpt-6\.1-sol \| low \| 1\.0000 \| complete \|\n/);
  assert.doesNotMatch(summary, /^second line/m);
  assert.doesNotMatch(summary, new RegExp(ROOT));
});

test('a spend-unknown stop names its reason and session', () => {
  const { summary } = render({ reason: 'budget_unknown',
    spendUnknown: { reason: 'latest turn ended (assistant.message) without a usage charge', session: ROOT } });
  assert.match(summary, /- Termination: budget_unknown;/);
  assert.match(summary, /- Spend unknown: latest turn ended \(assistant\.message\) without a usage charge, session 3a7b9c1d\n/);
  assert.match(summary, /- Session error setting termination: none\n- Session errors in order: none\n/);
});

test('a shutdown-cancelled compaction shows as a cost lower bound, and teardown time is reported apart', () => {
  const e = evidence({ reason: 'done', samplingEndedAt: '2026-01-01T00:05:00Z',
    teardown: { pendingAtStart: 1, pendingAtEnd: 0, waitedSeconds: 12.5, timedOut: false } });
  e.sessions[1].events.push({ id: 'cancel', type: 'session.compaction_complete', timestamp: '2026-01-01T00:05:02Z', data: {
    success: false, outcome: 'cancelled', outcomeReason: 'session_shutdown', summarizerProgress: { outputEventCount: 3 } } });
  const result = gradeEvidence(e, { passed: true, pass: 2, tests: 2 });
  const summary = trialSummary(result, { taskId: 'smoke', trial: 1, arm: 'a', resultsPath: '/r/results.json' });
  assert.equal(result.teardownSeconds, 12.5);
  assert.match(summary, /^\| complete \| failed \| 2\/2 \| ≥ 2\.0000 \|/m);
  assert.match(summary, /- Cost status: incomplete_shutdown_cancel \(.*\); at least \$2\.0000\n/);
  assert.match(summary, /- Teardown \(not in wall time\): waited 12\.5 s for 1 in-flight compaction\(s\)\n/);
  assert.match(summary, /\| 7c1d2e3f \| owner \(alpha\) \| .* \| incomplete_shutdown_cancel \|\n/);
});

test('trial text in the summaries holds no workflow command the Actions runner would process', () => {
  const forged = '\n::error::v2 \r  ::warning::cr ##[error]legacy ###[set-output name=x;]y :::notice::z';
  assert.deepEqual(runnerCommands(forged).map(c => c.command), ['error', 'warning'], 'the forged text holds commands');
  assert.deepEqual(runnerCommands('::stop-commands::t0k3n\n::error::x\n##[warning]y\n::t0k3n::\n::notice::z').map(c => c.command),
    ['stop-commands', 't0k3n', 'notice'], 'stop-commands pauses both syntaxes until its token');
  assert.deepEqual(runnerCommands(`cell ${forged.replaceAll(/[\r\n]/g, ' ').replaceAll('::', '')}`).map(c => c.command), ['error'],
    'and a legacy command mid-line');
  const { result, summary } = render({ reason: 'infra_error', error: `App failure${forged}`,
    teardown: { waitedSeconds: `1${forged}`, pendingAtStart: forged, timedOut: true, pendingAtEnd: forged } });
  assert.deepEqual(runnerCommands(summary), []);
  assert.match(summary, /- Teardown \(not in wall time\): waited 1 : :error: :v2 : :warning: :cr ## \[error\]legacy ### \[set-output name=x;\]y : : :notice: :z s for /);
  result.trace.checks.O7_O9 = { status: 'fail', issues: [`Missing explicit peon/model/effort at ${forged}`], notes: [forged] };
  const graded = gradeSummary(result, { task: 'smoke', hidden: null, driverFailure: { reason: `Trial driver ended${forged}` } });
  assert.deepEqual(runnerCommands(graded), []);
  assert.match(graded, /^- O7_O9: fail — Missing explicit peon\/model\/effort at : :error: :v2 /m);
  const preflight = preflightSummary({ status: 'infra_error', passed: false, reasons: [`driver: ${forged}`], app: { version: forged },
    accountGate: { status: 'unknown' }, sessions: 0 }, { arm: 'a', resultsPath: '/r/results.json' });
  assert.deepEqual(runnerCommands(preflight), []);
});

test('an error message that quotes trial text prints as one line with no workflow command', () => {
  // As Node words a failed removal, a failed JSON parse and an error with a multi-line message.
  for (const error of [new Error("EACCES: permission denied, unlink '/tmp/t/raw/locked ##[error]forged\n::warning::x/kept'"),
    new SyntaxError('Unexpected token \'x\', "x\n::error::forged" is not valid JSON'), '##[set-output name=a;]b\r::error::c']) {
    const line = `Trial cleanup failed at /tmp/t: ${errorLine(error)}`;
    assert.doesNotMatch(line, /[\r\n]/);
    assert.deepEqual(runnerCommands(line), [], line);
  }
});

test('malformed diagnostics from the trial never stop the summary', () => {
  for (const run of [{ sessionErrors: 'oops' }, { sessionErrors: [null, 5, 'x'] }, { sessionError: 'x', spendUnknown: 7, teardown: 'late' }]) {
    const { summary } = render({ reason: 'infra_error', error: 'App failure', ...run });
    assert.match(summary, /- Session errors in order: none\n/, JSON.stringify(run));
    assert.match(summary, /- Teardown \(not in wall time\): none\n/, JSON.stringify(run));
  }
  // A diagnostic the summary can't format leaves the rest of the summary, the result's table and verdict.
  const { result } = render({ reason: 'infra_error', error: 'App failure' });
  result.sessionDetails[0].agents = null;
  const summary = trialSummary(result, { taskId: 'smoke', trial: 1, arm: 'a', resultsPath: '/r/results.json' });
  assert.match(summary, /^\| infra_error \| failed \|/m);
  assert.match(summary, /\*\*Diagnostics\*\* could not be formatted/);
});
