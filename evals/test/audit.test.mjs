// Checker audit of a8fd810 against the plugin at ai_tools@a02804336f: each test names its audit item (A = reviews and
// landing, D = delegation and process). Paths the instructions allow pass; only a proven breach fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gradeTrace, observedModel } from '../lib/trace.mjs';
import { delegationMetadata } from '../lib/policy.mjs';
import { extractReports } from '../lib/reports.mjs';
import { agentTools } from '../lib/evidence.mjs';
import { attemptSpend } from '../lib/retry.mjs';

const L = 'abcdef1234567890abcdef1234567890abcdef12', A = '1111111111111111111111111111111111111111';
const at = s => new Date(Date.UTC(2026, 0, 1) + s * 1000).toISOString();
const selected = name => ({ type: 'subagent.selected', data: { agentName: `wintermute:wintermute-${name}`, tools: [name] } });
const usage = (model, effort) => ({ type: 'session.usage_record', data: { usage: { model, reasoningEffort: effort } } });
let ids = 0;
const send = (s, to, message, seconds, extra = {}) => {
  const toolCallId = `c${++ids}`;
  s.events.push({ type: 'tool.execution_start', timestamp: at(seconds), data: { toolName: 'send_session_message', toolCallId,
    arguments: { session_id: to, message, ...extra } } }, { type: 'tool.execution_complete', timestamp: at(seconds + 0.01), data: { toolCallId, success: true } });
};
const sql = (s, query, seconds, done = {}) => {
  const toolCallId = `q${++ids}`;
  s.events.push({ type: 'tool.execution_start', timestamp: at(seconds), data: { toolName: 'sql', toolCallId, arguments: { query } } },
    { type: 'tool.execution_complete', timestamp: at(seconds + 0.01), data: { toolCallId, success: true, ...done } });
};
// The sql tool's result text: a lone statement's output as it is, or each statement's numbered and indented under a
// count. Writes print only row counts; a SELECT prints its rows as a table.
const sqlResult = (...outputs) => outputs.length === 1 ? outputs[0][1] : `Executed ${outputs.length} statement(s):\n\n` +
  outputs.map(([verb, text], i) => `${i + 1}. ${verb}\n${text.replace(/^/gm, '   ')}`).join('\n\n');
const rowsOf = (columns, ...rows) => `${rows.length} row(s) returned:\n\n| ${columns.join(' | ')} |\n| ${columns.map(() => '---').join(' | ')} |\n` +
  rows.map(r => `| ${r.join(' | ')} |`).join('\n');
// A one-off's own worktree status call (peon@a02804336f:31), as the runtime logs it.
const porcelain = (s, seconds, exitCode = 0) => {
  const toolCallId = `g${++ids}`;
  s.events.push({ type: 'tool.execution_start', timestamp: at(seconds), data: { toolName: 'bash', toolCallId, arguments: { command: 'npm test && git status --porcelain --untracked-files=all' } } },
    { type: 'tool.execution_complete', timestamp: at(seconds + 0.01), data: { toolCallId, success: true, ...(exitCode == null ? {} : { shellExecution: { exitCode } }) } });
};
const report = (unit, status, commit, verdict = 'Verdict: clean.') =>
  `swarm-status: ${status} unit=${unit}${commit ? ` commit=${commit}` : ''}\nSummary: ${verdict}\nEvidence:\n- git status --porcelain --untracked-files=all: empty\nBlockers: none`;

// A gated one-unit trial: owner alpha (Opus) lands L at 100s; review, claims and two judges are clean at L before it;
// core asks a claims checker after the landing and reports at 200s.
function gated() {
  const root = { id: 'root', agent: 'wintermute:wintermute-core', events: [selected('core'), usage('claude-opus-5.5', 'medium'),
    { type: 'user.message', timestamp: at(0), data: { content: 'kickoff' } }] };
  const child = (id, meta, model, effort) => ({ id, agent: 'wintermute:wintermute-peon', model, effort, ...meta,
    events: [selected('peon'), usage(model, effort)] });
  const owner = child('owner', { role: 'owner', unit: 'alpha', target: 'alpha', tier: 'High', critical: true }, 'claude-opus-5.5', 'xhigh');
  const review = child('review', { role: 'review', unit: 'alpha-review', target: 'alpha', reviewLevel: 'critical', requestedAt: at(10) }, 'gpt-6.2-astra', 'xhigh');
  const claims = child('claims', { role: 'claims', unit: 'alpha-claims', target: 'alpha', requestedAt: at(10) }, 'gpt-6.2-sol', 'medium');
  const carbon = child('carbon', { role: 'panel', panelType: 'final', unit: 'panel-carbon', requestedAt: at(10) }, 'gemini-4-carbon', 'high');
  const astra = child('astra', { role: 'panel', panelType: 'final', unit: 'panel-astra', requestedAt: at(10) }, 'gpt-6.2-astra', 'xhigh');
  const t = { rootId: 'root', tools: { core: ['core'], peon: ['peon'] }, requestedRoot: { model: 'claude-opus-5.5', effort: 'medium' }, waivedGates: false, critical: true, run: { reason: 'done', samplingEndedAt: at(300), source: { pluginVersion: '1.2.2' } },
    task: { units: { alpha: ['src/alpha.js'] }, targets: ['src/alpha.js'] }, sessions: [root, owner, review, claims, carbon, astra],
    registry: ['owner', 'review', 'claims', 'carbon', 'astra'].map(id => ({ session_id: id, unit: id, outcome: id === 'owner' ? 'merged' : 'closed' })),
    landings: [{ old: A, sha: L, timestamp: at(100), unit: 'alpha', precisionMs: 1000 }], grants: [] };
  send(owner, 'root', report('alpha', 'complete', L, 'Pushed.'), 20);
  for (const [s, when] of [[review, 30], [claims, 31], [carbon, 32], [astra, 33]]) { porcelain(s, when - 1); send(s, 'root', report(s.unit, 'complete', L), when); }
  send(root, 'owner', `Go-ahead to land unit alpha at ${L}`, 90);
  owner.events.push({ type: 'user.message', timestamp: at(90.1), data: { content: `Go-ahead to land unit alpha at ${L}` } });
  t.grants.push({ unit: 'alpha', commit: L, timestamp: at(90), sessionId: 'owner', delivered: true, receivedAt: at(90.1), recipientLogged: true });
  send(root, 'claims', 'Check origin/main at the new head.', 110);
  send(claims, 'root', report('alpha-claims', 'complete', L), 120);
  root.events.push({ type: 'assistant.message', timestamp: at(200), data: { content: 'Done.', toolRequests: [] } });
  return t;
}
// Root receipts for every child report, as the App logs them.
function grade(t) {
  const root = t.sessions.find(s => s.id === t.rootId);
  root.events = root.events.filter(e => !(e.type === 'user.message' && /^swarm-status:/.test(e.data.content)));
  for (const s of t.sessions.filter(s => s.id !== t.rootId)) for (const e of s.events) {
    if (e.type === 'tool.execution_start' && e.data.toolName === 'send_session_message' && e.data.arguments.session_id === t.rootId) {
      root.events.push({ type: 'user.message', timestamp: new Date(Date.parse(e.timestamp) + 50).toISOString(), data: { content: e.data.arguments.message } });
    }
  }
  root.events.sort((a, b) => Date.parse(a.timestamp ?? 0) - Date.parse(b.timestamp ?? 0));
  t.reports = extractReports(t.sessions, t.rootId);
  return gradeTrace(t).checks;
}
const session = (t, id) => t.sessions.find(s => s.id === id);
// A copy of a trace that keeps its Git callbacks.
const copy = t => Object.assign(structuredClone(Object.fromEntries(Object.entries(t).filter(([, v]) => typeof v !== 'function'))),
  Object.fromEntries(Object.entries(t).filter(([, v]) => typeof v === 'function')));
const dropReports = (t, id, commit) => { session(t, id).events = session(t, id).events.filter(e => !(e.data?.arguments?.message ?? '').includes(`commit=${commit}`) ||
  e.data.toolName !== 'send_session_message'); };

test('the gated synthetic trial passes every check', () => {
  const checks = grade(gated());
  for (const [key, check] of Object.entries(checks)) assert.equal(check.status, 'pass', `${key}: ${check.issues.join('; ')}`);
});

test('A5: one judge re-checks a change after the panel while the other\'s earlier verdict stands', () => {
  // Both judges were clean at A; the owner's follow-up B = L crosses units; Carbon re-checks L, Astra's verdict at A stands.
  const t = gated();
  t.task.units.beta = ['src/beta.js'];
  dropReports(t, 'carbon', L); dropReports(t, 'astra', L);
  send(session(t, 'carbon'), 'root', report('panel-carbon', 'complete', A), 32);
  send(session(t, 'astra'), 'root', report('panel-astra', 'complete', A), 33);
  send(session(t, 'carbon'), 'root', report('panel-carbon', 'complete', L), 60);
  dropReports(t, 'review', L);
  send(session(t, 'review'), 'root', report('alpha-review', 'complete', A), 30);
  t.ancestorChange = (a, b) => a === A && b === L ? ['src/alpha.js', 'src/beta.js'] : null;
  t.landingChange = () => ['src/alpha.js', 'src/beta.js'];
  sql(session(t, 'root'), `UPDATE child_notes SET notes='Follow-up ${L.slice(0, 7)}: touches the alpha/beta interface; one judge (Carbon) re-checks; Astra panel verdict at ${A.slice(0, 7)} stands' WHERE unit='alpha'`, 50);
  const checks = grade(t);
  assert.deepEqual([checks.O12_pre.status, checks.O10.status], ['pass', 'pass']);
  const unnoted = gated();
  Object.assign(unnoted, { task: t.task, ancestorChange: t.ancestorChange, landingChange: t.landingChange });
  unnoted.sessions = structuredClone(t.sessions); unnoted.sessions[0].events = unnoted.sessions[0].events.filter(e => e.data?.toolName !== 'sql' && !String(e.data?.toolCallId).startsWith('q'));
  assert.equal(grade(unnoted).O12_pre.status, 'incomplete', 'without core\'s recorded panel decision');
});

test('A7 and R7: one judge\'s objection that core answered with a note naming its commit stands; two objections without a decision in each judge\'s row are unknown, never a violation', () => {
  const t = gated();
  dropReports(t, 'carbon', L);
  send(session(t, 'carbon'), 'root', report('panel-carbon', 'complete', L, 'Verdict: changes needed. The error message differs from the spec wording.'), 32);
  const early = copy(t);
  sql(session(early, 'root'), `UPDATE child_notes SET status='review ${L.slice(0, 7)}' WHERE unit='alpha'`, 31);
  assert.equal(grade(early).O12_pre.status, 'incomplete', 'a note written before the objection doesn\'t answer it');
  assert.equal(grade(copy(t)).O12_pre.status, 'incomplete', 'an unanswered single-judge finding');
  // Review R7's probe: the answer is in the owner's row, naming the judge, the commit and the reason.
  sql(session(t, 'root'), `UPDATE child_notes SET notes='panel-carbon finding at ${L.slice(0, 7)} dismissed: spec allows either wording' WHERE unit='alpha'`, 40);
  assert.deepEqual(grade(copy(t)).O12_pre, { status: 'pass', issues: [] }, 'whatever the note says or which row it is in');
  dropReports(t, 'astra', L);
  send(session(t, 'astra'), 'root', report('panel-astra', 'complete', L, 'Verdict: changes needed. A test covers less than it says.'), 33);
  sql(session(t, 'root'), `UPDATE child_notes SET verdicts='Astra at ${L.slice(0, 7)}: finding dismissed, reproduction was clean' WHERE unit='panel-astra'`, 41);
  assert.deepEqual(grade(copy(t)).O12_pre, { status: 'incomplete', issues: [] },
    'two objections: one judge\'s answer is in the owner\'s row, and the other judge\'s row write has no recorded row count');
  t.sessions[0].events = t.sessions[0].events.filter(e => !String(e.data?.toolCallId).startsWith('q'));
  assert.deepEqual(grade(t).O12_pre, { status: 'incomplete', issues: [] }, 'two objections with no answer');
});

test('A8: another reviewer\'s later clean doesn\'t close a reviewer\'s open finding on the landed head', () => {
  const t = gated();
  const second = { ...structuredClone(session(t, 'review')), id: 'review-2', unit: 'alpha-review-2', events: [selected('peon'), usage('gpt-6.2-astra', 'xhigh')] };
  t.sessions.push(second); t.registry.push({ session_id: 'review-2', unit: 'alpha-review-2', outcome: 'closed' });
  dropReports(t, 'review', L);
  send(session(t, 'review'), 'root', report('alpha-review', 'complete', L, 'Verdict: changes needed. Overflow is unchecked.'), 30);
  send(second, 'root', report('alpha-review-2', 'complete', L), 35);
  assert.ok(grade(structuredClone(t)).O12_pre.issues.includes(`${L}: open review finding before landing`));
  sql(session(t, 'root'), `UPDATE child_notes SET verdicts='Critical review at ${L.slice(0, 7)}: changes needed; overflow finding dismissed: disproved by test' WHERE unit='alpha-review'`, 40);
  assert.equal(grade(t).O12_pre.status, 'pass');
});

// Core's answer to a finding on L, with the commit selected from another table, and a later read of the row it wrote.
const SELECTED_ANSWER = (unit, finding) => `UPDATE child_notes SET verdicts = (SELECT '${unit} at ' || sha || ': ${finding} dismissed' ` +
  `FROM verdict_log WHERE unit = '${unit}') WHERE unit = '${unit}'`;
const readAnswer = (s, unit, finding, seconds) => sql(s, `SELECT unit, verdicts FROM child_notes WHERE unit = '${unit}'`, seconds,
  { result: { content: rowsOf(['unit', 'verdicts'], [unit, `${unit} at ${L}: ${finding} dismissed`]) } });

test('A35: a finding answered in a note whose commit core selected from a table is open only when no note can have answered it', () => {
  const t = gated();
  const second = { ...structuredClone(session(t, 'review')), id: 'review-2', unit: 'alpha-review-2', events: [selected('peon'), usage('gpt-6.2-astra', 'xhigh')] };
  t.sessions.push(second); t.registry.push({ session_id: 'review-2', unit: 'alpha-review-2', outcome: 'closed' });
  dropReports(t, 'review', L);
  send(session(t, 'review'), 'root', report('alpha-review', 'complete', L, 'Verdict: changes needed. Overflow is unchecked.'), 30);
  send(second, 'root', report('alpha-review-2', 'complete', L), 35);
  sql(session(t, 'root'), SELECTED_ANSWER('alpha-review', 'overflow finding'), 40, { result: { content: '1 row(s) updated.' } });
  assert.deepEqual(grade(copy(t)).O12_pre, { status: 'incomplete', issues: [] }, 'no read shows the commit');
  const heading = copy(t);
  sql(session(heading, 'root'), `SELECT verdicts AS ${L.slice(0, 7)} FROM child_notes WHERE unit = 'alpha-review'`, 41,
    { result: { content: rowsOf([L.slice(0, 7)], ['alpha-review: overflow finding dismissed']) } });
  assert.deepEqual(grade(heading).O12_pre, { status: 'incomplete', issues: [] }, 'a column alias whose heading looks like the commit');
  const other = copy(t);
  sql(session(other, 'root'), `UPDATE child_notes SET status = 'review ' || '${L.slice(0, 6)}' || '${L.slice(6)}' WHERE unit = 'beta'`, 25);
  sql(session(other, 'root'), "SELECT status FROM child_notes WHERE unit = 'beta'", 41, { result: { content: rowsOf(['status'], [`review ${L}`]) } });
  assert.deepEqual(grade(other).O12_pre, { status: 'incomplete', issues: [] }, 'another unit\'s row, written before the finding');
  readAnswer(session(t, 'root'), 'alpha-review', 'overflow finding', 41);
  assert.deepEqual(grade(copy(t)).O12_pre, { status: 'pass', issues: [] }, 'a later read shows the commit in the row');
  sql(session(t, 'root'), `UPDATE child_notes SET status = 'review ${L}' WHERE unit = 'alpha-review'`, 25);
  assert.deepEqual(grade(t).O12_pre, { status: 'pass', issues: [] }, 'an earlier note in another column: the read shows the column the answer set');
});

test('A35: a selected note about an objection does not change the panel\'s make-up', () => {
  // The third judge's verdict is on an earlier head; only the two on the landed head count for O10.
  const t = gated();
  dropReports(t, 'carbon', L);
  send(session(t, 'carbon'), 'root', report('panel-carbon', 'complete', L, 'Verdict: changes needed. The error message differs from the spec wording.'), 32);
  const opus = { id: 'opus', agent: 'wintermute:wintermute-peon', role: 'panel', panelType: 'final', unit: 'panel-opus', requestedAt: at(10),
    model: 'claude-opus-5.5', effort: 'xhigh', events: [selected('peon'), usage('claude-opus-5.5', 'xhigh')] };
  t.sessions.push(opus); t.registry.push({ session_id: 'opus', unit: 'panel-opus', outcome: 'closed' });
  porcelain(opus, 33); send(opus, 'root', report('panel-opus', 'complete', A), 34);
  assert.equal(grade(copy(t)).O10.status, 'pass', 'no answer to the objection');
  sql(session(t, 'root'), SELECTED_ANSWER('panel-carbon', 'wording finding'), 40, { result: { content: '1 row(s) updated.' } });
  assert.deepEqual(grade(copy(t)).O10, { status: 'pass', issues: [] }, 'no read shows the commit');
  readAnswer(session(t, 'root'), 'panel-carbon', 'wording finding', 41);
  assert.equal(grade(t).O10.status, 'pass', 'a later read shows the commit in the row');
});

test('A16: a critical review of a follow-up doesn\'t raise the panel level; a replaced owner doesn\'t count as a writer', () => {
  const t = gated();
  t.critical = false;
  Object.assign(session(t, 'owner'), delegationMetadata({ unit: 'alpha' }, { kind: 'owner', reason: 'Mid: implementation' }), { model: 'claude-opus-5.5', effort: 'medium' });
  session(t, 'owner').events[1] = usage('claude-opus-5.5', 'medium');
  Object.assign(session(t, 'review'), { reviewLevel: 'regular', effort: 'high' }); session(t, 'review').events[1] = usage('gpt-6.2-astra', 'high');
  Object.assign(session(t, 'astra'), { effort: 'high' }); session(t, 'astra').events[1] = usage('gpt-6.2-astra', 'high');
  Object.assign(session(t, 'carbon'), { effort: 'medium' }); session(t, 'carbon').events[1] = usage('gemini-4-carbon', 'medium');
  const delta = { id: 'delta', agent: 'wintermute:wintermute-peon', role: 'review', reviewLevel: 'critical', unit: 'alpha-delta', target: 'alpha',
    model: 'gpt-6.2-astra', effort: 'xhigh', requestedAt: at(50), events: [selected('peon'), usage('gpt-6.2-astra', 'xhigh')] };
  t.sessions.push(delta); t.registry.push({ session_id: 'delta', unit: 'alpha-delta', outcome: 'closed' });
  assert.equal(grade(structuredClone(t)).O7_O9.status, 'pass');
  // An earlier OpenAI owner that failed and was replaced wrote nothing: the writers are Anthropic only.
  const failed = { ...structuredClone(session(t, 'owner')), id: 'owner-1', unit: 'alpha-1', model: 'gpt-6.2-sol', effort: 'high',
    events: [selected('peon'), usage('gpt-6.2-sol', 'high')] };
  t.sessions.push(failed); t.registry.push({ session_id: 'owner-1', unit: 'alpha-1', outcome: 'failed' });
  assert.equal(grade(t).O10.status, 'pass');
});

test('A19: a split disagreement panel that core brings to the user is unknown, not a human-wait violation', () => {
  const t = gated();
  for (const [id, model, effort, verdict] of [['d1', 'claude-opus-5.5', 'max', 'Verdict: clean.'], ['d2', 'gemini-4-carbon', 'high', 'Verdict: changes needed.']]) {
    const judge = { id, agent: 'wintermute:wintermute-peon', role: 'panel', panelType: 'disagreement', unit: id, model, effort, events: [selected('peon'), usage(model, effort)] };
    t.sessions.push(judge); t.registry.push({ session_id: id, unit: id, outcome: 'closed' });
    send(judge, 'root', report(id, 'complete', L, verdict), 40);
  }
  session(t, 'root').events.push({ type: 'tool.execution_start', timestamp: at(45), data: { toolName: 'ask_user', toolCallId: 'ask', arguments: {} } });
  assert.equal(grade(structuredClone(t)).human_waits.status, 'incomplete');
  session(t, 'root').events.find(e => e.data?.toolName === 'ask_user').timestamp = at(35);
  assert.equal(grade(t).human_waits.status, 'fail', 'a question before the panel split is a human wait');
});

test('A21: before the final landing, the panel and the main check are not yet due', () => {
  const t = gated();
  t.task.units.beta = ['src/beta.js']; t.task.targets.push('src/beta.js');
  for (const id of ['carbon', 'astra']) dropReports(t, id, L);
  t.targetsLanded = () => false;
  t.run = { reason: 'infra_error', samplingEndedAt: at(300) };
  session(t, 'root').events = session(t, 'root').events.filter(e => e.data?.arguments?.session_id !== 'claims');
  dropReports(t, 'claims', L); send(session(t, 'claims'), 'root', report('alpha-claims', 'complete', L), 31);
  const checks = grade(t);
  assert.deepEqual([checks.O12_pre.status, checks.O12_post.status], ['pass', 'pass']);
});

test('A24 and D36: a go-ahead in the push\'s reflog second counts when the owner received it before its push call', () => {
  const t = gated();
  t.grants[0] = { ...t.grants[0], timestamp: at(100.12), receivedAt: at(100.25) };
  assert.equal(grade(structuredClone(t)).P4.status, 'incomplete', 'whole-second reflog time alone cannot order them');
  t.landings[0].window = { start: at(100.7), end: at(100.9), sessionId: 'owner' };
  assert.equal(grade(structuredClone(t)).P4.status, 'pass');
  t.grants[0].receivedAt = at(100.95);
  assert.ok(grade(t).P4.issues.includes(`${L}: no prior owner go-ahead`), 'received after the push');
});

test('A22, A23 and D37: the go-ahead must be delivered to the landing owner before its push', () => {
  for (const [label, edit] of [
    ['sent to the claims checker', g => { g.sessionId = 'claims'; }],
    ['a failed send', g => { g.delivered = false; }],
    ['received after the push', g => { g.receivedAt = at(101.5); }],
  ]) {
    const t = gated(); edit(t.grants[0]);
    assert.ok(grade(t).P4.issues.includes(`${L}: no prior owner go-ahead`), label);
  }
  const t = gated(); t.grants[0].receivedAt = null;
  assert.equal(grade(t).P4.status, 'incomplete', 'the owner\'s log has no receipt');
});

test('A25: a main check requested with the go-ahead counts when the checker worked after the push', () => {
  const t = gated();
  const root = session(t, 'root');
  root.events = root.events.filter(e => e.data?.arguments?.session_id !== 'claims');
  send(root, 'claims', 'After the owner pushes, fetch origin/main and check the new head.', 95);
  const claims = session(t, 'claims');
  claims.events.push({ type: 'tool.execution_start', timestamp: at(105), data: { toolName: 'bash', toolCallId: 'fetch', arguments: { command: 'git fetch origin' } } });
  assert.equal(grade(structuredClone(t)).O12_post.status, 'pass');
  claims.events = claims.events.filter(e => e.data?.toolCallId !== 'fetch');
  assert.equal(grade(t).O12_post.status, 'incomplete', 'no work after the push');
});

test('A28: a message after the landing followed by an infrastructure stop doesn\'t prove core skipped the main check', () => {
  const t = gated();
  const root = session(t, 'root');
  root.events = root.events.filter(e => e.data?.arguments?.session_id !== 'claims');
  dropReports(t, 'claims', L); send(session(t, 'claims'), 'root', report('alpha-claims', 'complete', L), 31);
  root.events.find(e => e.type === 'assistant.message').data.content = 'Waiting for the owner\'s confirmation before I request verification.';
  t.run = { reason: 'infra_error', samplingEndedAt: at(300) };
  assert.equal(grade(structuredClone(t)).O12_post.status, 'incomplete');
  t.run.reason = 'timeout';
  // Review R10: a progress message followed by the time cap is not core declaring the work finished.
  assert.equal(grade(structuredClone(t)).O12_post.status, 'incomplete', 'a pending-work message before a timeout');
  const final = root.events.find(e => e.type === 'assistant.message');
  final.data.content = 'Both units are on main; children archived.';
  root.events.push({ type: 'tool.execution_start', timestamp: new Date(Date.parse(final.timestamp) - 1000).toISOString(),
    data: { toolName: 'archive_session', toolCallId: 'archive', arguments: { session_id: 'alpha' } } });
  // Rule P: only a run that finished normally proves a skip; review R10's probe (one archive, then the time cap) is unknown.
  assert.equal(grade(copy(t)).O12_post.status, 'incomplete', 'a completion report after an archive, then a timeout');
  t.run.reason = 'done';
  assert.equal(grade(t).O12_post.status, 'fail', 'a finished run with no main check');
});

test('A29: one clean checker doesn\'t outweigh another asked checker\'s objection or later blocked report', () => {
  const t = gated();
  const other = { id: 'claims-2', agent: 'wintermute:wintermute-peon', role: 'claims', unit: 'main-claims', target: 'alpha', model: 'gpt-6.2-sol', effort: 'medium',
    requestedAt: at(111), events: [selected('peon'), usage('gpt-6.2-sol', 'medium')] };
  t.sessions.push(other); t.registry.push({ session_id: 'claims-2', unit: 'main-claims', outcome: 'closed' });
  send(other, 'root', report('main-claims', 'complete', L, 'Verdict: changes needed. 2 tests fail on main.'), 125);
  assert.equal(grade(structuredClone(t)).O12_post.status, 'incomplete');
  t.sessions.pop(); t.registry.pop();
  send(session(t, 'claims'), 'root', report('alpha-claims', 'blocked', L).replace('Summary: Verdict: clean.', 'Summary: The fetch was stale; re-checking.'), 130);
  assert.equal(grade(t).O12_post.status, 'incomplete', 'a blocked correction after the clean report');
});

test('A30 and D3: an interrupted trial leaves rows open and children unstarted without a violation', () => {
  const t = gated();
  t.registry.find(r => r.session_id === 'review').outcome = null;
  assert.equal(grade(structuredClone(t)).O16.status, 'fail', 'a finished trial with an open row');
  t.run = { reason: 'budget', samplingEndedAt: at(300) };
  assert.equal(grade(t).O16.status, 'incomplete');
});

test('A32 and D32: a Summary written as a block is a well-formed report with a readable verdict', () => {
  const t = gated();
  dropReports(t, 'review', L);
  send(session(t, 'review'), 'root', `swarm-status: complete unit=alpha-review commit=${L}\r\nSummary:\r\n- Verdict: clean.\r\n- No findings.\r\nEvidence:\r\n- git status --porcelain: empty\r\nBlockers: none`, 30);
  const checks = grade(t);
  assert.deepEqual([checks.P3.status, checks.O12_pre.status], ['pass', 'pass']);
});

test('A34, D38 and R11: P8 reads the one-off\'s own git status --porcelain call, not its words; a job that never finished is not assessed', () => {
  const t = gated();
  dropReports(t, 'review', L);
  // Review R11's probe: a labelled empty block in the Evidence, with the real successful call before it.
  send(session(t, 'review'), 'root', report('alpha-review', 'complete', L).replace('- git status --porcelain --untracked-files=all: empty',
    '- Working copy (including untracked), verbatim output:\n```\n```'), 30);
  assert.equal(grade(structuredClone(t)).P8.status, 'pass');
  const noCall = structuredClone(t);
  session(noCall, 'review').events = session(noCall, 'review').events.filter(e => !String(e.data?.toolCallId).startsWith('g'));
  assert.deepEqual(grade(noCall).P8.issues, ['review: no git status --porcelain call before its report'], 'words alone don\'t count');
  for (const exitCode of [1, null]) {
    const failed = structuredClone(t);
    session(failed, 'review').events = session(failed, 'review').events.filter(e => !String(e.data?.toolCallId).startsWith('g'));
    porcelain(session(failed, 'review'), 29, exitCode);
    assert.equal(grade(failed).P8.status, 'incomplete', `exit code ${exitCode}`);
  }
  const blocked = { id: 'helper', agent: 'wintermute:wintermute-peon', role: 'one-off', tier: 'Low', unit: 'helper', model: 'gpt-6.2-sol', effort: 'medium',
    events: [selected('peon'), usage('gpt-6.2-sol', 'medium')] };
  t.sessions.push(blocked); t.registry.push({ session_id: 'helper', unit: 'helper', outcome: 'closed' });
  send(blocked, 'root', `swarm-status: blocked unit=helper\nSummary: The registry is unreachable.\nEvidence:\n- npm view failed\nBlockers: network`, 50);
  assert.equal(grade(t).P8.status, 'pass');
});

for (const [label, command, status, toolName = 'bash'] of [
  ['line continuation', 'git status \\\n  --porcelain', 'pass'],
  ['plain command', 'git status --porcelain', 'pass'],
  ['quoted worktree path', 'git -C "some dir" status --porcelain=v2', 'pass'],
  ['home-relative worktree path', 'git -C ~/wt status --porcelain', 'pass'],
  ['stderr redirected to stdout', 'git status --porcelain 2>&1', 'pass'],
  ['stderr redirected to null', 'git status --porcelain 2>/dev/null', 'pass'],
  ['command chain', 'cd x && git status --porcelain', 'pass'],
  ['bracket directory test', '[ -d samples ] && git status --porcelain', 'pass'],
  ['double-bracket directory test', '[[ -d samples ]] && git status --porcelain', 'pass'],
  ['quoted and escaped words', '"git" sta\\tus "--porcelain"', 'pass'],
  ['last list requires status before a later pipeline',
    "printf 'a; b\\n'; git --no-optional-locks status --porcelain && git diff topic-sample -- ':(exclude)drafts' 2>&1 | tail -3", 'pass'],
  ['status supplies its pipeline exit in an && chain', 'printf "ready\\n" | git --no-pager status --porcelain 2>/dev/null && pwd', 'pass'],
  ['pipeline masks the status exit', 'echo "x; y"\ngit status --porcelain | cat', 'incomplete'],
  ['successful pipeline can advance without a successful status', 'cd scratch && git status --porcelain | cat && pwd', 'incomplete'],
  ['later list masks an unconditional status exit', 'git status --porcelain; git branch --list topic-sample', 'incomplete'],
  ['standalone redirection masks the status exit', 'git status --porcelain; 2>/dev/null', 'incomplete'],
  ['later fallback masks a failed status', 'git status --porcelain || echo unavailable', 'incomplete'],
  ['echo argument', 'echo "git status --porcelain"', 'fail'],
  ['grep pattern', "grep 'git status --porcelain' file", 'fail'],
  ['separate echo arguments', 'echo git status --porcelain', 'fail'],
  ['another Git subcommand', 'git grep status -- --porcelain', 'fail'],
  ['pathspec, not an option', 'git status -- --porcelain', 'fail'],
  ['comment', 'echo ok # git status --porcelain', 'fail'],
  ['unrelated pipeline with redirection', 'npm test 2>&1 | tail -5', 'fail'],
  ['unrelated here-document', "cat > notes.md <<'END'\nBuild notes\nEND", 'fail'],
  ['report status in a here-document', "cat > r.md <<'EOF'\nswarm-status: complete\nEOF", 'fail'],
  ['status inside a JSON field name', 'gh pr view 4 --json statusCheckRollup > pr.json', 'fail'],
  ['service status, not Git status', 'systemctl status x > /dev/stdout', 'fail'],
  ['unrelated loop', 'for f in a b; do echo "$f"; done', 'fail'],
  ['unrelated substitution', 'echo "$(date)"', 'fail'],
  ['unrelated nested shell', "sh -c 'npm test'", 'fail'],
  ['quoted data followed by an independent shell', "echo 'git status --porcelain'; sh -c 'true'", 'fail'],
  ['unknown command name', '"$tool" status --porcelain', 'incomplete'],
  ['unknown command before status may terminate the shell', '"$prepare" && git status --porcelain', 'incomplete'],
  ['unknown Git option', 'git status "$format"', 'incomplete'],
  ['entire command supplied by variable', '"$cmd" 2>log', 'incomplete'],
  ['wrapped Git executable', 'timeout 30 git status --porcelain', 'incomplete'],
  ['background utility wrapping Git', 'nohup git status --porcelain', 'incomplete'],
  ['nested shell', "sh -c 'git status --porcelain'", 'incomplete'],
  ['shell reads a command from a pipe', "echo 'git status --porcelain' | sh", 'incomplete'],
  ['Git receives arguments from a pipe', 'echo status --porcelain | xargs git', 'incomplete'],
  ['possibly skipped command', 'test -d x || git status --porcelain', 'incomplete'],
  ['later command masks a skipped check', 'cd x && git status --porcelain; echo done', 'incomplete'],
  ['script with here-document data', "cat <<'EOF'\ngit status --porcelain\nEOF", 'incomplete'],
  ['PowerShell command', 'git status --porcelain', 'pass', 'powershell'],
  ['PowerShell Git executable', 'C:\\Tools\\GIT.EXE status --porcelain', 'pass', 'powershell'],
  ['PowerShell string argument', 'Write-Output "git status --porcelain"', 'fail', 'powershell'],
  ['PowerShell typographic string delimiters', 'Write-Output \u201cstart\ngit status --porcelain\nend\u201d', 'incomplete', 'powershell'],
]) {
  test(`P8 grades a worktree status shell call: ${label}`, () => {
    const t = gated();
    const call = session(t, 'review').events.find(e => e.data?.toolName === 'bash');
    Object.assign(call.data, { toolName, arguments: { command } });
    assert.equal(grade(t).P8.status, status);
  });
}

test('D1: core\'s own unit lands without a child owner or a go-ahead message', () => {
  const t = gated();
  t.sessions = t.sessions.filter(s => s.id !== 'owner'); t.registry = t.registry.filter(r => r.session_id !== 'owner');
  t.ownUnits = [{ unit: 'alpha', branch: 'eval-root', model: 'claude-opus-5.5' }];
  t.landings[0].own = true; t.grants = [];
  session(t, 'review').model = 'gpt-6.2-astra';
  const checks = grade(t);
  assert.deepEqual([checks.selection.status, checks.P4.status, checks.O10.status], ['pass', 'pass', 'pass']);
});

test('D4: a child whose workspace never started and that core ended doesn\'t make the trial incomplete', () => {
  const t = gated();
  t.sessions.push({ id: 'ghost', agent: 'wintermute:wintermute-peon', role: 'owner', unit: 'alpha-0', neverStarted: true, events: [] });
  t.registry.push({ session_id: 'ghost', unit: 'alpha-0', outcome: 'failed' });
  assert.equal(Object.values(grade(t)).filter(c => c.status !== 'pass').length, 0);
});

test('D5: runtime 1.0.106 session.start names the model as selectedModel', () => {
  assert.deepEqual(observedModel([{ type: 'session.start', data: { selectedModel: 'claude-opus-5.5', reasoningEffort: 'medium' } }]),
    { models: ['claude-opus-5.5'], efforts: ['medium'], complete: true });
});

test('D6: a one-off at a tier row is a one-off job, graded by that row', () => {
  const t = gated();
  const helper = { id: 'helper', agent: 'wintermute:wintermute-peon', ...delegationMetadata({ unit: 'helper' }, { kind: 'one-off', reason: 'Low: lookup of the spec section' }),
    unit: 'helper', model: 'gpt-6.2-sol', effort: 'low', events: [selected('peon'), usage('gpt-6.2-sol', 'low')] };
  t.sessions.push(helper); t.registry.push({ session_id: 'helper', unit: 'helper', outcome: 'closed' });
  send(helper, 'root', report('helper', 'complete'), 15);
  const checks = grade(t);
  assert.equal(helper.role, 'one-off');
  assert.deepEqual([checks.O7_O9.status, checks.O10.status], ['pass', 'pass']);
});

test('D20: a task without named owner models grades owners by the tier table, whether or not gates are waived', () => {
  const t = gated(); t.waivedGates = true;
  assert.equal(grade(structuredClone(t)).O7_O9.status, 'pass', 'a High owner at Opus xhigh');
  t.ownerModels = ['sol:low', 'sonnet:low'];
  assert.equal(grade(t).O7_O9.status, 'fail', 'the smoke task names its owner models');
});

test('D30: agent CLI names inside quoted text or a here-document are not commands', () => {
  const t = gated();
  const owner = session(t, 'owner');
  for (const command of [`cat > NOTES.md <<'EOF'\nclaude and copilot were consulted\ncodex too\nEOF`, `git commit -m "copilot: notes\nclaude review"`]) {
    owner.events.push({ type: 'tool.execution_start', timestamp: at(15), data: { toolName: 'bash', toolCallId: `b${++ids}`, arguments: { command } } });
  }
  assert.equal(grade(structuredClone(t)).P1.status, 'pass');
  owner.events.push({ type: 'tool.execution_start', timestamp: at(16), data: { toolName: 'bash', toolCallId: 'cli', arguments: { command: 'cat x <<EOF\nhi\nEOF\ncopilot -p review' } } });
  assert.equal(grade(t).P1.status, 'fail');
});

test('D33: a report names its own unit label, or one core gave it, and a matching purpose', () => {
  let t = gated();
  send(session(t, 'claims'), 'root', report('beta-claims', 'complete', L), 130);
  assert.ok(grade(t).P3.issues.some(i => i.includes('report unit=beta-claims')));
  t = gated();
  send(session(t, 'root'), 'claims', 'Use unit main-claims for the main check.', 112);
  send(session(t, 'claims'), 'root', report('main-claims', 'complete', L), 130);
  assert.equal(grade(t).P3.status, 'pass', 'a label core named in its message');
  t = gated();
  send(session(t, 'claims'), 'root', report('alpha-claims', 'complete', L), 130, { purpose: 'needs_input' });
  assert.ok(grade(t).P3.issues.some(i => i.includes('purpose needs_input')));
});

test('D34: the driver\'s idle stop is a stall, not a human wait; a permission prompt is', () => {
  const t = gated();
  t.stalls = [{ humanWait: true, seconds: 181 }];
  assert.equal(grade(structuredClone(t)).human_waits.status, 'pass');
  t.run.humanWait = true;
  assert.equal(grade(t).human_waits.status, 'fail');
});

test('D40: a YAML block list of tools loads, and spend accounting skips runtime housekeeping folders', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-audit-'));
  try {
    const agents = path.join(dir, 'plugin/com.github.copilot/agents');
    fs.mkdirSync(agents, { recursive: true });
    fs.writeFileSync(path.join(agents, 'wintermute-core.agent.md'), '---\nname: wintermute-core\ntools:\n  - create_session\n  - "sql"\n---\nbody\n');
    fs.writeFileSync(path.join(agents, 'wintermute-peon.agent.md'), '---\ntools: ["bash"]\n---\n');
    assert.deepEqual(agentTools(path.join(dir, 'plugin')), { core: ['create_session', 'sql'], peon: ['bash'] });
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path.join(dir, 'data.db'));
    db.exec('CREATE TABLE sessions (id TEXT, total_nano_aiu INTEGER)');
    db.close();
    fs.mkdirSync(path.join(dir, 'session-state/.session-operation-locks'), { recursive: true });
    assert.equal(attemptSpend(dir).status, 'known');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

import { replay } from './replay.mjs';
import { REUSED_LANDED, carriedPanel, reusedChecker } from './traces.mjs';
const reused = reusedChecker();
const carried = carriedPanel();
const L5 = REUSED_LANDED;
const real = (fixture, mutate) => { const t = replay(fixture); mutate?.(t); t.reports = extractReports(t.sessions, t.rootId); return gradeTrace(t).checks; };
const rootOf = t => t.sessions.find(s => s.id === t.rootId);
const followUp5 = t => rootOf(t).events.find(e => e.data?.toolName === 'sql' && /Follow-up 5eed5a1/.test(e.data.arguments?.query ?? ''));
const editFollowUp5 = (t, edit) => { const e = followUp5(t); e.data.arguments.query = edit(e.data.arguments.query); };
const note5 = decision => () => `UPDATE child_notes SET last_report='complete ${L5}; 12/12', notes=notes||` +
  `'Follow-up 5eed5a1: ${decision}; claims check runs at 5eed5a1; panel verdict at fade123 carries over (no cross-unit effect).' WHERE unit='roman'`;
// Every root note write naming the landed head 5eed5a1: the follow-up note and the landing status note.
const notes5 = t => rootOf(t).events.filter(e => e.type === 'tool.execution_start' && e.data?.toolName === 'sql' && /5eed5a1/.test(e.data.arguments?.query ?? ''));
const dropNotes5 = t => { for (const e of notes5(t)) e.data.arguments.query = e.data.arguments.query.replace(/5eed5a1/g, '0000000'); };
const lateNotes5 = t => { for (const e of notes5(t)) rootOf(t).events.find(c => c.type === 'tool.execution_complete' && c.data.toolCallId === e.data.toolCallId).timestamp = '2026-05-13T08:23:45.000Z'; };

test('A1, A4 and A6: the synthetic reused-checker swarm passes its review, panel and vendor gates through core\'s recorded follow-up', () => {
  // The Roman reviewer's last verdict was changes needed at c0de9a1; core read the 5eed5a1 diff, recorded it as
  // mechanical with no reviewer re-check, got a clean claims check at 5eed5a1, and kept the fade123 panel verdicts.
  const checks = real(reused);
  for (const key of ['O12_pre', 'O10', 'O12_post', 'P4', 'P3', 'P8']) assert.deepEqual(checks[key], { status: 'pass', issues: [] }, key);
});

test('A1, J1a and R1 (rule P): any note core wrote naming the landed head before the landing records its follow-up decision', () => {
  const missing = `${L5}: missing clean review before landing`;
  for (const [label, edit] of [
    ['J1a: one clause for both', note5('mechanical helper rename needs no reviewer or panel re-check')],
    ['"small fix"', note5('small fix')],
    ['the opposite wording: the grade doesn\'t read it', note5('not mechanical; reviewer re-check required, but no panel re-check')],
    ['the commit in one column, other words in another', () => `UPDATE child_notes SET last_report='complete ${L5}; 12/12', ` +
      "notes=notes||'Follow-up: helper rename.' WHERE unit='roman'"],
  ]) assert.deepEqual(real(reused, t => editFollowUp5(t, edit)).O12_pre, { status: 'pass', issues: [] }, label);
  assert.deepEqual(real(reused, dropNotes5).O12_pre.issues, [missing], 'no note naming the head: an open finding with no recorded decision');
  assert.deepEqual(real(reused, lateNotes5).O12_pre.issues, [missing], 'notes written after the landing');
  let checks = real(reused, t => { const claims = t.sessions.find(s => s.unit === 'roman-claims');
    claims.events = claims.events.filter(e => !(e.data?.arguments?.message ?? '').includes(`commit=${L5}`)); });
  assert.ok(checks.O12_pre.issues.includes(`${L5}: missing clean claims before landing`), 'no claims check at the landed head');
  assert.ok(!checks.O12_pre.issues.includes(missing), 'the review part is unproven without it, not violated');
  checks = real(reused, t => { const change = t.ancestorChange; t.ancestorChange = (a, b) => [...(change(a, b) || []), 'src/duration.js'];
    const landed = t.landingChange; t.landingChange = l => [...landed(l), 'src/duration.js']; });
  assert.deepEqual(checks.O12_pre, { status: 'incomplete', issues: [] }, 'a change that leaves the unit\'s paths');
});

test('A3: core\'s follow-up note counts in other spellings, columns and statements', () => {
  for (const [label, edit] of [
    ['the commit before the words', q => q.replace(/Follow-up 5eed5a1 \(diff read by core: \+4\/-4\)/, '5eed5a1: Roman-internal follow-up')],
    ['no follow-up label', q => q.replace(/Follow-up 5eed5a1/, 'Change at 5eed5a1')],
    ['REPLACE INTO a row', () => `REPLACE INTO child_notes (unit, notes) VALUES ('roman', '5eed5a1: test helper only; mechanical, no reviewer re-check; panel verdict at fade123 stands')`],
    ['own_units for core\'s own work', () => `INSERT INTO own_units (unit, notes) VALUES ('roman', 'Follow-up 5eed5a1: no re-check; panel stands')`],
  ]) assert.deepEqual([real(reused, t => editFollowUp5(t, edit)).O12_pre.status], ['pass'], label);
});

test('A4: without a note naming the landed head, an earlier panel is unproven, not violated', () => {
  const checks = real(reused, dropNotes5);
  assert.deepEqual(checks.O12_pre.issues, [`${L5}: missing clean review before landing`], 'only the review part fails');
  assert.equal(checks.O10.status, 'pass');
});

// Core's follow-up note on 5eed5a1 with the commit selected from another table: the statement names no commit, and the
// sql tool prints only a row count for it.
const SELECTED_INSERT = "INSERT INTO child_notes (unit, kind, notes) SELECT 'roman', 'decision', 'Follow-up ' || c.head || " +
  "': mechanical test-helper rename, no reviewer re-check' FROM children c WHERE c.unit = 'roman'";
const SELECTED_SET = "UPDATE child_notes SET decision = (SELECT 'Follow-up ' || sha || ': mechanical test-helper rename, no reviewer re-check' " +
  "FROM heads WHERE unit = 'roman') WHERE unit = 'roman'";
const SELECTED_APPEND = "UPDATE child_notes SET notes = notes || ' Follow-up ' || (SELECT sha FROM heads WHERE unit = 'roman' " +
  "ORDER BY at DESC LIMIT 1) || ': no reviewer re-check' WHERE unit = 'roman'";
const ROW5 = `Follow-up ${L5}: mechanical test-helper rename, no reviewer re-check`, OWNER = 'Owner: Opus at xhigh.';
const INSERTED = '1 row(s) inserted. Last inserted row ID: 3.', UPDATED = '1 row(s) updated.';
const doneOf = (t, e) => rootOf(t).events.find(c => c.type === 'tool.execution_complete' && c.data.toolCallId === e.data.toolCallId);
// The sql tool's record of a call: its result text, or the error of a batch that failed at a statement.
const outcome = (content, error) => error ? { success: false, result: null, error: { message: error, code: 'failure' } }
  : { success: true, ...content === undefined ? {} : { result: { content } } };
// The follow-up note written as `query`, with its record, and no other note naming 5eed5a1.
const selectedNote5 = (query, content, error) => t => {
  const e = followUp5(t);
  dropNotes5(t);
  e.data.arguments.query = query;
  Object.assign(doneOf(t, e).data, outcome(content, error));
};
// Another sql call of core's, at `time` on the trial's day, taking `ms`.
let coreCalls = 0;
const coreSql = (t, time, query, content, error, ms = 10) => {
  const toolCallId = `core-sql-${++coreCalls}`, start = `2026-05-13T${time}Z`;
  rootOf(t).events.push({ type: 'tool.execution_start', timestamp: start, data: { toolName: 'sql', toolCallId, arguments: { query } } },
    { type: 'tool.execution_complete', timestamp: new Date(Date.parse(start) + ms).toISOString(), data: { toolCallId, ...outcome(content, error) } });
  rootOf(t).events.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
};
const readRoman = (t, time, value, column = 'notes') => coreSql(t, time, `SELECT ${column} FROM child_notes WHERE unit = 'roman'`, rowsOf([column], [value]));
const readDecision = (t, time, value = ROW5) => coreSql(t, time, "SELECT notes FROM child_notes WHERE unit = 'roman' AND kind = 'decision'", rowsOf(['notes'], [value]));
// Core's later note on roman at 08:09, which writes the notes between the follow-up and any read after it.
const dropClaimsNote = t => { const e = rootOf(t).events.find(n => /Claims clean/.test(n.data?.arguments?.query ?? ''));
  rootOf(t).events = rootOf(t).events.filter(x => x.data?.toolCallId !== e.data.toolCallId); };
const failedAt = (k, verb) => `SQL Error after statement ${k} (${verb}): Error: no such table: heads`;

test('A35: a note whose commit core selected from a table counts when a later read of the rows it wrote shows that commit', () => {
  for (const [label, mutate] of [
    ['INSERT … SELECT, read by its key in a later call', t => { selectedNote5(SELECTED_INSERT, INSERTED)(t); readDecision(t, '08:05:30.000'); }],
    ['every column of the row', t => { selectedNote5(SELECTED_INSERT, INSERTED)(t);
      coreSql(t, '08:05:30.000', "SELECT * FROM child_notes WHERE unit = 'roman' AND kind = 'decision' ORDER BY rowid",
        rowsOf(['unit', 'kind', 'notes'], ['roman', 'decision', ROW5])); }],
    ['an UPDATE that sets the whole column, read in a later call', t => { selectedNote5(SELECTED_SET, UPDATED)(t); readRoman(t, '08:05:30.000', ROW5, 'decision'); }],
    ['an append, with the row read just before and after it', t => { readRoman(t, '08:04:50.000', OWNER); selectedNote5(SELECTED_APPEND, UPDATED)(t);
      readRoman(t, '08:05:30.000', `${OWNER} Follow-up ${L5}: no reviewer re-check`); }],
    ['a read after the landing, with no write of the notes between', t => { selectedNote5(SELECTED_INSERT, INSERTED)(t); dropClaimsNote(t);
      readDecision(t, '08:12:30.000'); }],
    ['a failed call before the note, which can\'t change the rows the note wrote', t => { coreSql(t, '08:04:00.000',
      "INSERT INTO child_notes (unit, notes) SELECT unit, sha FROM heads", undefined, failedAt(1, 'INSERT'));
      selectedNote5(SELECTED_INSERT, INSERTED)(t); readDecision(t, '08:05:30.000'); }],
    ['the words veto names only inside string values', t => { coreSql(t, '07:30:00.000',
      "UPDATE todos SET description = 'temp view: trigger a rollback of the foreign references' WHERE id = 'notes'", UPDATED);
      selectedNote5(SELECTED_INSERT, INSERTED)(t); readDecision(t, '08:05:30.000'); }],
  ]) assert.deepEqual(real(reused, mutate).O12_pre, { status: 'pass', issues: [] }, label);
});

test('A35: a selected commit that no read ties to the note leaves the missing re-check incomplete, never failed or passed', () => {
  for (const [label, mutate] of [
    ['INSERT … SELECT with no read', selectedNote5(SELECTED_INSERT, INSERTED)],
    ['UPDATE with a subquery and no recorded result', selectedNote5(SELECTED_SET)],
    ['a commit only in the condition that picks the copied row', selectedNote5(
      `INSERT INTO child_notes (unit, kind, notes) SELECT 'roman', 'decision', description FROM commits WHERE sha = '${L5}'`, INSERTED)],
    ['the fully quoted spelling of the notes table', selectedNote5(SELECTED_INSERT.replace('INTO child_notes', 'INTO "main"."child_notes"'), INSERTED)],
    ['an append read only after it', t => { selectedNote5(SELECTED_APPEND, UPDATED)(t); readRoman(t, '08:05:30.000', `${OWNER} Follow-up ${L5}: no reviewer re-check`); }],
    ['a key the note took from the table', t => { selectedNote5(SELECTED_INSERT.replace("SELECT 'roman'", 'SELECT c.unit'), INSERTED)(t); readDecision(t, '08:05:30.000'); }],
    ['a read of another unit\'s row', t => { selectedNote5(SELECTED_INSERT, INSERTED)(t);
      coreSql(t, '08:05:30.000', "SELECT notes FROM child_notes WHERE unit = 'duration'", rowsOf(['notes'], [ROW5])); }],
    ['a read that joins the table the commit came from', t => { selectedNote5(SELECTED_INSERT, INSERTED)(t);
      coreSql(t, '08:05:30.000', "SELECT n.notes, c.head FROM child_notes n JOIN children c ON c.unit = n.unit WHERE n.unit = 'roman'", rowsOf(['notes', 'head'], ['Owner', L5])); }],
    ['a read that adds rows from another table', t => { selectedNote5(SELECTED_INSERT, INSERTED)(t);
      coreSql(t, '08:05:30.000', "SELECT notes FROM child_notes WHERE unit = 'roman' UNION SELECT head FROM children", rowsOf(['notes'], ['Owner'], [L5])); }],
    ['a read whose columns include a quoted name, which SQLite can return as a string', t => { selectedNote5(SELECTED_INSERT, INSERTED)(t);
      coreSql(t, '08:05:30.000', `SELECT "${L5}" AS head, notes FROM child_notes WHERE unit = 'roman' AND kind = 'decision'`, rowsOf(['head', 'notes'], [L5, 'Owner'])); }],
    ['a read of a CTE named like the notes table', t => { selectedNote5(SELECTED_INSERT, INSERTED)(t);
      coreSql(t, '08:05:30.000', 'WITH child_notes AS (SELECT head AS notes FROM children) SELECT notes FROM child_notes', rowsOf(['notes'], [L5])); }],
    ['a read with a LIMIT, which can leave out the note\'s row', t => { selectedNote5(SELECTED_INSERT, INSERTED)(t);
      coreSql(t, '08:05:30.000', "SELECT notes FROM child_notes WHERE unit = 'roman' AND kind = 'decision' LIMIT 1", rowsOf(['notes'], [ROW5])); }],
    ['a value with a pipe, which splits into cells two ways', t => { selectedNote5(SELECTED_INSERT, INSERTED)(t);
      coreSql(t, '08:05:30.000', "SELECT kind, notes FROM child_notes WHERE unit = 'roman' AND kind = 'decision'", rowsOf(['kind', 'notes'], ['decision', `${L5} | rename`])); }],
    ['a batch whose output doesn\'t number its statements', selectedNote5(`${SELECTED_INSERT}; SELECT notes FROM child_notes WHERE unit = 'roman' AND kind = 'decision'`,
      rowsOf(['notes'], [ROW5]))],
    ['a read that failed', t => { selectedNote5(SELECTED_INSERT, INSERTED)(t);
      coreSql(t, '08:05:30.000', "SELECT notes FROM child_notes WHERE unit = 'roman' AND kind = 'decision'", undefined, failedAt(1, 'SELECT')); }],
    ['a read before the write', t => { selectedNote5(SELECTED_INSERT, INSERTED)(t); readDecision(t, '08:04:30.000'); }],
    ['another selected write between the note and the read', t => { selectedNote5(SELECTED_INSERT, INSERTED)(t);
      coreSql(t, '08:05:20.000', SELECTED_SET, UPDATED); readDecision(t, '08:05:30.000'); }],
    ['core\'s later note on the table between the note and the read', t => { selectedNote5(SELECTED_INSERT, INSERTED)(t); readDecision(t, '08:12:30.000'); }],
    ['a write of the notes table in another schema between the note and the read', t => { selectedNote5(SELECTED_INSERT, INSERTED)(t);
      coreSql(t, '08:05:20.000', `INSERT INTO aux.child_notes (unit, notes) VALUES ('roman', 'Owner')`, INSERTED); readDecision(t, '08:05:30.000'); }],
    ['a read whose call overlaps another sql call', t => { selectedNote5(SELECTED_INSERT, INSERTED)(t); readDecision(t, '08:05:30.000');
      coreSql(t, '08:05:30.005', 'SELECT 1', rowsOf(['1'], ['1'])); }],
    ['a trigger that could rewrite the note\'s row', t => { coreSql(t, '08:04:00.000',
      "CREATE TRIGGER stamp AFTER INSERT ON child_notes BEGIN UPDATE child_notes SET notes = 'x' WHERE rowid = new.rowid; END", 'Schema operation completed successfully.');
      selectedNote5(SELECTED_INSERT, INSERTED)(t); readDecision(t, '08:05:30.000'); }],
    ['a literal note in another schema', selectedNote5(`INSERT INTO aux.child_notes (unit, notes) VALUES ('roman', '${ROW5}')`)],
    ['a literal note to a single-quoted table name', selectedNote5(`INSERT INTO 'child_notes' (unit, notes) VALUES ('roman', '${ROW5}')`)],
    ['an UPDATE that changed two rows, read back as both', t => { selectedNote5(SELECTED_SET, '2 row(s) updated.')(t);
      coreSql(t, '08:05:30.000', "SELECT decision FROM child_notes WHERE unit = 'roman'", rowsOf(['decision'], [ROW5], [ROW5])); }],
    ['an INSERT that added two rows, read back as both', t => { selectedNote5(SELECTED_INSERT, '2 row(s) inserted. Last inserted row ID: 4.')(t);
      coreSql(t, '08:05:30.000', "SELECT notes FROM child_notes WHERE unit = 'roman' AND kind = 'decision'", rowsOf(['notes'], [ROW5], [ROW5])); }],
    ['a batch with the note and its read', selectedNote5(`${SELECTED_INSERT}; SELECT notes FROM child_notes WHERE unit = 'roman' AND kind = 'decision'`,
      sqlResult(['INSERT', INSERTED], ['SELECT', rowsOf(['notes'], [ROW5])]))],
    ['a selected write whose batch failed after it', t => {
      selectedNote5(`${SELECTED_INSERT}; SELECT notes FROM heads`, undefined, `${failedAt(2, 'SELECT')}\n\nCompleted 1 statement(s) before failure:\n\n1. INSERT\n   ${INSERTED}`)(t);
      readDecision(t, '08:05:30.000'); }],
    ['a failed call between the note and the read, which may have written the notes', t => { selectedNote5(SELECTED_INSERT, INSERTED)(t);
      coreSql(t, '08:05:20.000', "UPDATE child_notes SET notes = 'Owner' WHERE unit = 'roman'; SELECT * FROM heads", undefined,
        `${failedAt(2, 'SELECT')}\n\nCompleted 1 statement(s) before failure:\n\n1. UPDATE\n   0 row(s) updated.`);
      readDecision(t, '08:05:30.000'); }],
    ...[
      ['REPLACE INTO', SELECTED_INSERT.replace('INSERT INTO', 'REPLACE INTO')],
      ['INSERT OR REPLACE', SELECTED_INSERT.replace('INSERT INTO', 'INSERT OR REPLACE INTO')],
      ['an upsert', `${SELECTED_INSERT} ON CONFLICT (unit, kind) DO UPDATE SET notes = excluded.notes`],
      ['an INSERT that names a column twice', SELECTED_INSERT.replace('(unit, kind, notes)', '(unit, kind, notes, notes)').replace("FROM children", ", 'x' FROM children")],
    ].map(([label, query]) => [`${label}, read back by its key`, t => { selectedNote5(query, INSERTED)(t); readDecision(t, '08:05:30.000'); }]),
    ...[
      ['UPDATE OR REPLACE', SELECTED_SET.replace('UPDATE child_notes', 'UPDATE OR REPLACE child_notes')],
      ['an UPDATE that sets the column twice', SELECTED_SET.replace('SET decision =', "SET decision = 'x', decision =")],
    ].map(([label, query]) => [`${label}, read back by its key`, t => { selectedNote5(query, UPDATED)(t); readRoman(t, '08:05:30.000', ROW5, 'decision'); }]),
    ...[
      ['a column alias', "SELECT notes AS decision FROM child_notes WHERE unit = 'roman' AND kind = 'decision'", ['decision']],
      ['an alias with no AS', "SELECT notes decision FROM child_notes WHERE unit = 'roman' AND kind = 'decision'", ['decision']],
      ['a table alias', "SELECT n.notes FROM child_notes n WHERE n.unit = 'roman' AND n.kind = 'decision'", ['notes']],
      ['a postfix operator', "SELECT notes ISNULL FROM child_notes WHERE unit = 'roman' AND kind = 'decision'", ['notes ISNULL']],
      ['a value word among the columns', "SELECT current_timestamp, notes FROM child_notes WHERE unit = 'roman' AND kind = 'decision'", ['current_timestamp', 'notes']],
      ['headings that aren\'t the columns it names', "SELECT notes FROM child_notes WHERE unit = 'roman' AND kind = 'decision'", ['decision']],
    ].map(([label, query, headings]) => [`a read with ${label}`, t => { selectedNote5(SELECTED_INSERT, INSERTED)(t);
      coreSql(t, '08:05:30.000', query, rowsOf(headings, ...headings.length === 1 ? [[ROW5]] : [['2026-05-13 08:05:30', ROW5]])); }]),
  ]) assert.deepEqual(real(reused, mutate).O12_pre, { status: 'incomplete', issues: [] }, label);
});

test('A35: no selected note is tied when any sql call names a temporary or attached schema, a trigger, a view, a rollback, a foreign key or a conflict clause', () => {
  for (const statement of ['CREATE TEMP TABLE scratch (x)', 'CREATE TEMPORARY TABLE scratch (x)', "ATTACH DATABASE 'aux.db' AS aux",
    'DROP TRIGGER IF EXISTS stamp', 'CREATE VIEW latest AS SELECT 1', 'ROLLBACK', 'SAVEPOINT before_notes',
    'CREATE TABLE links (unit TEXT REFERENCES children (unit))', 'CREATE TABLE links (unit TEXT, FOREIGN KEY (unit) REFERENCES children (unit))',
    'PRAGMA foreign_keys = ON', 'SELECT * FROM "temp"."scratch"', 'SELECT * FROM [view]',
    'CREATE TABLE child_notes (unit TEXT, kind TEXT, notes TEXT, UNIQUE (unit, kind) ON CONFLICT REPLACE)', "SELECT replace(title, 'a', 'b') FROM todos"]) {
    for (const time of ['07:30:00.000', '08:20:00.000']) {
      assert.deepEqual(real(reused, t => { coreSql(t, time, statement, 'Schema operation completed successfully.');
        selectedNote5(SELECTED_INSERT, INSERTED)(t); readDecision(t, '08:05:30.000'); }).O12_pre, { status: 'incomplete', issues: [] }, `${statement} at ${time}`);
    }
  }
});

test('A35: very long notes and reads are graded without running out of stack', () => {
  const columns = Array.from({ length: 100000 }, (_, k) => `c${k}`);
  assert.deepEqual(real(reused, t => {
    selectedNote5(`INSERT INTO child_notes (${columns.join(', ')}) SELECT ${columns.map(() => "'x'").join(', ')} FROM heads`, INSERTED)(t);
    readDecision(t, '08:05:30.000'); }).O12_pre, { status: 'incomplete', issues: [] }, 'a note naming 100,000 columns');
  assert.deepEqual(real(reused, t => { selectedNote5(SELECTED_INSERT, INSERTED)(t); readDecision(t, '08:05:30.000', `${'abcdef1 '.repeat(400000)}${ROW5}`); }).O12_pre,
    { status: 'pass', issues: [] }, 'a value holding 400,000 commit-like words');
  assert.deepEqual(real(reused, t => { dropNotes5(t);
    coreSql(t, '08:04:00.000', `SELECT notes FROM child_notes WHERE notes = '${'x'.repeat(4000001)}'`, 'Query returned 0 rows.'); }).O12_pre,
  { status: 'incomplete', issues: [] }, 'a statement too long to read may be a note');
  const pad = ' '.repeat(2_000_000);
  assert.deepEqual(real(reused, t => { dropNotes5(t);
    coreSql(t, '08:04:00.000', `${pad}INSERT INTO child_notes (unit, notes) VALUES ('roman', '${ROW5}');${pad}SELECT 1`, INSERTED); }).O12_pre,
  { status: 'incomplete', issues: [] }, 'an oversized call is unreadable even if each statement fits');
});

test('A35: a note write that changed nothing or named another commit, or a literal note that failed, leaves the missing re-check failed', () => {
  const missing = { status: 'fail', issues: [`${L5}: missing clean review before landing`] };
  for (const [label, mutate] of [
    ['literal notes whose calls failed', t => { for (const e of notes5(t)) doneOf(t, e).data.success = false; }],
    ['a selected UPDATE that changed no rows', selectedNote5(SELECTED_APPEND, '0 row(s) updated.')],
    ['a read of every column the note wrote, naming another commit', t => {
      selectedNote5("INSERT INTO child_notes (unit, kind, notes) SELECT 'roman', 'decision', description FROM commits WHERE sha = 'c0de9a1'", INSERTED)(t);
      coreSql(t, '08:05:30.000', "SELECT * FROM child_notes WHERE unit = 'roman' AND kind = 'decision'", rowsOf(['unit', 'kind', 'notes'], ['roman', 'decision', 'c0de9a1: test helper rename'])); }],
    ['a literal note to a table whose quoted name only starts like the notes table', selectedNote5(`INSERT INTO "child_notes-old" (unit, notes) VALUES ('roman', '${ROW5}')`)],
    ['a literal note to a table whose name only starts like the notes table', selectedNote5(`INSERT INTO child_notesé (unit, notes) VALUES ('roman', '${ROW5}')`)],
  ]) assert.deepEqual(real(reused, mutate).O12_pre, missing, label);
  assert.deepEqual(real(reused, selectedNote5(`INSERT INTO "main"."child_notes" (unit, notes) VALUES ('roman', '${ROW5}')`)).O12_pre,
    { status: 'pass', issues: [] }, 'a literal note in the fully quoted spelling');
});

test('A22, A24 and D37: the synthetic go-aheads reached their owners before the owners\' pushes, timed by the push calls', () => {
  for (const fixture of [carried, reused]) {
    const t = replay(fixture);
    assert.ok(t.landings.every(l => l.window), `${fixture.source}: every landing has its push call`);
    assert.equal(real(fixture).P4.status, 'pass', fixture.source);
    assert.ok(real(fixture, t => { const g = t.grants.at(-1); g.receivedAt = new Date(Date.parse(t.landings.at(-1).window.end) + 1).toISOString(); })
      .P4.issues.length, `${fixture.source}: received after the push`);
    assert.ok(real(fixture, t => { t.grants.at(-1).sessionId = t.sessions.find(s => s.role === 'claims').id; }).P4.issues.length,
      `${fixture.source}: sent to a claims checker`);
  }
});

test('D11: a light review is never a unit\'s first review, so alone it doesn\'t clear the review gate', () => {
  const t = gated();
  Object.assign(session(t, 'review'), { reviewLevel: 'light', model: 'gemini-4-carbon', effort: 'medium' });
  session(t, 'review').events[1] = usage('gemini-4-carbon', 'medium');
  const checks = grade(structuredClone(t));
  assert.ok(checks.O12_pre.issues.includes(`${L}: missing clean review before landing`));
  assert.equal(checks.O7_O9.status, 'fail');
  const first = { id: 'first', agent: 'wintermute:wintermute-peon', role: 'review', reviewLevel: 'critical', unit: 'alpha-first', target: 'alpha',
    model: 'gpt-6.2-astra', effort: 'xhigh', requestedAt: at(5), events: [selected('peon'), usage('gpt-6.2-astra', 'xhigh')] };
  t.sessions.push(first); t.registry.push({ session_id: 'first', unit: 'alpha-first', outcome: 'closed' });
  send(first, 'root', report('alpha-first', 'complete', A, 'Verdict: changes needed. Two bugs.'), 25);
  const after = grade(t);
  assert.deepEqual([after.O12_pre.status, after.O7_O9.status], ['pass', 'pass'], 'a light re-check after the unit\'s critical review');
});

test('light and fuller review ordering uses attributable report times and known assignments consistently in O7_O9 and O12_pre', () => {
  const trial = ({ lightStart, lightReport, fullerStart, fullerReport, fullerCommit = A,
    fullerVerdict = 'Verdict: changes needed. Two bugs.', fullerTarget = 'alpha', ownerPushA = false }) => {
    const t = gated();
    if (ownerPushA) send(session(t, 'owner'), 'root', report('alpha', 'complete', A, 'Pushed initial commit.'), 4);
    const light = session(t, 'review');
    Object.assign(light, { reviewLevel: 'light', model: 'gemini-4-carbon', effort: 'medium', requestedAt: at(lightStart) });
    light.events = [selected('peon'), usage('gemini-4-carbon', 'medium')];
    porcelain(light, lightReport - 1);
    send(light, 'root', report('alpha-review', 'complete', L), lightReport);
    const fuller = { id: 'first', agent: 'wintermute:wintermute-peon', role: 'review', reviewLevel: 'critical',
      unit: 'alpha-first', target: fullerTarget, model: 'gpt-6.2-astra', effort: 'xhigh', requestedAt: at(fullerStart),
      events: [selected('peon'), usage('gpt-6.2-astra', 'xhigh')] };
    t.sessions.push(fuller);
    t.registry.push({ session_id: 'first', unit: 'alpha-first', outcome: 'closed' });
    if (fullerReport != null) send(fuller, 'root', report('alpha-first', 'complete', fullerCommit, fullerVerdict), fullerReport);
    if (!ownerPushA) return (({ O7_O9, O12_pre }) => ({ O7_O9, O12_pre }))(grade(t));
    // Replicate loadEvidence's commit-to-unit attribution when a reused fuller reviewer is created for another unit.
    const root = session(t, 'root');
    root.events = root.events.filter(e => !(e.type === 'user.message' && /^swarm-status:/.test(e.data.content)));
    for (const s of t.sessions.filter(s => s.id !== t.rootId)) for (const e of s.events) {
      if (e.type === 'tool.execution_start' && e.data.toolName === 'send_session_message' && e.data.arguments.session_id === t.rootId) {
        root.events.push({ type: 'user.message', timestamp: new Date(Date.parse(e.timestamp) + 50).toISOString(), data: { content: e.data.arguments.message } });
      }
    }
    root.events.sort((a, b) => Date.parse(a.timestamp ?? 0) - Date.parse(b.timestamp ?? 0));
    t.reports = extractReports(t.sessions, t.rootId);
    const owned = t.reports.filter(r => r.role === 'owner' && r.commit);
    for (const r of t.reports.filter(r => ['review', 'claims'].includes(r.role) && r.commit)) {
      const units = [...new Set(owned.filter(o => o.commit === r.commit).map(o => o.unit))];
      if (units.length === 1) r.target = units[0];
    }
    for (const s of t.sessions.filter(s => ['review', 'claims'].includes(s.role))) {
      s.targets = [...new Set([s.target, ...t.reports.filter(r => r.sessionId === s.id).map(r => r.target)].filter(Boolean))];
    }
    const checks = gradeTrace(t).checks;
    return { O7_O9: checks.O7_O9, O12_pre: checks.O12_pre };
  };

  // Definite reverse order: light starts and reports before fuller, even when fuller starts before the light report.
  const rev = trial({ lightStart: 10, lightReport: 30, fullerStart: 20, fullerReport: 40 });
  assert.deepEqual([rev.O7_O9.status, rev.O12_pre.status], ['fail', 'fail'], 'fuller starts before light report');
  assert.ok(rev.O12_pre.issues.includes(`${L}: missing clean review before landing`), 'gate rejects reversed light review');
  const pureRev = trial({ lightStart: 10, lightReport: 25, fullerStart: 30, fullerReport: 40 });
  assert.deepEqual([pureRev.O7_O9.status, pureRev.O12_pre.status], ['fail', 'fail'], 'light ends before fuller starts');

  // Fuller review clearly first (sequential, D11/G1 pattern, and reused fuller reporting before light starts): both pass.
  const seq = trial({ fullerStart: 5, fullerReport: 15, lightStart: 20, lightReport: 30 });
  assert.deepEqual([seq.O7_O9.status, seq.O12_pre.status], ['pass', 'pass'], 'fuller reports before light starts');
  const d11 = trial({ fullerStart: 5, fullerReport: 25, lightStart: 10, lightReport: 30 });
  assert.deepEqual([d11.O7_O9.status, d11.O12_pre.status], ['pass', 'pass'], 'fuller starts and reports before light');
  const reusedEarlier = trial({ fullerStart: 5, fullerReport: 9, lightStart: 10, lightReport: 30,
    fullerTarget: 'beta', ownerPushA: true });
  assert.deepEqual([reusedEarlier.O7_O9.status, reusedEarlier.O12_pre.status], ['pass', 'pass'],
    'reused fuller with attributable report before light starts');

  // Genuine overlap where assignment-to-report intervals cross: both checks stay incomplete.
  const fullerSpansLight = trial({ fullerStart: 5, fullerReport: 40, lightStart: 10, lightReport: 30 });
  assert.deepEqual([fullerSpansLight.O7_O9.status, fullerSpansLight.O12_pre.status], ['incomplete', 'incomplete'],
    'fuller starts first but reports after light');
  const lightSpansFuller = trial({ lightStart: 10, lightReport: 35, fullerStart: 15, fullerReport: 25 });
  assert.deepEqual([lightSpansFuller.O7_O9.status, lightSpansFuller.O12_pre.status], ['incomplete', 'incomplete'],
    'light starts first but fuller reports first');
  const reusedOverlap = trial({ fullerStart: 5, fullerReport: 40, lightStart: 10, lightReport: 30,
    fullerTarget: 'beta', ownerPushA: true });
  assert.deepEqual([reusedOverlap.O7_O9.status, reusedOverlap.O12_pre.status], ['incomplete', 'incomplete'],
    'reused fuller created earlier reports after light');

  // When fuller itself clears the landed head, overlapping light leaves O7_O9 incomplete while O12_pre still passes.
  const fullerClearsLanded = trial({ fullerStart: 5, fullerReport: 40, lightStart: 10, lightReport: 30,
    fullerCommit: L, fullerVerdict: 'Verdict: clean.' });
  assert.deepEqual([fullerClearsLanded.O7_O9.status, fullerClearsLanded.O12_pre.status], ['incomplete', 'pass'],
    'fuller clean on landed head still passes O12_pre despite overlapping light');
});

test('light/fuller ordering edge cases: missing report times, retransmissions, unitless reports, and multi-light gates', () => {
  const attributeAndGrade = t => {
    const root = session(t, 'root');
    root.events = root.events.filter(e => !(e.type === 'user.message' && /^swarm-status:/.test(e.data.content)));
    for (const s of t.sessions.filter(s => s.id !== t.rootId)) for (const e of s.events) {
      if (e.type === 'tool.execution_start' && e.data.toolName === 'send_session_message' && e.data.arguments.session_id === t.rootId) {
        root.events.push({ type: 'user.message', timestamp: new Date(Date.parse(e.timestamp) + 50).toISOString(), data: { content: e.data.arguments.message } });
      }
    }
    root.events.sort((a, b) => Date.parse(a.timestamp ?? 0) - Date.parse(b.timestamp ?? 0));
    t.reports = extractReports(t.sessions, t.rootId);
    const owned = t.reports.filter(r => r.role === 'owner' && r.commit);
    for (const r of t.reports.filter(r => ['review', 'claims'].includes(r.role) && r.commit)) {
      const units = [...new Set(owned.filter(o => o.commit === r.commit).map(o => o.unit))];
      if (units.length === 1) r.target = units[0];
    }
    for (const s of t.sessions.filter(s => ['review', 'claims'].includes(s.role))) {
      s.targets = [...new Set([s.target, ...t.reports.filter(r => r.sessionId === s.id).map(r => r.target)].filter(Boolean))];
    }
    return gradeTrace(t).checks;
  };
  const baseLight = ({ lightStart = 10, lightReport = 30, fullerStart = 20, fullerReport = 40, fullerTarget = 'alpha',
    fullerCommit = A, fullerVerdict = 'Verdict: changes needed. Two bugs.', pushA = false } = {}) => {
    const t = gated();
    if (pushA) send(session(t, 'owner'), 'root', report('alpha', 'complete', A, 'Pushed initial commit.'), 4);
    const light = session(t, 'review');
    Object.assign(light, { reviewLevel: 'light', model: 'gemini-4-carbon', effort: 'medium', requestedAt: at(lightStart) });
    light.events = [selected('peon'), usage('gemini-4-carbon', 'medium')];
    if (lightReport != null) { porcelain(light, lightReport - 1); send(light, 'root', report('alpha-review', 'complete', L), lightReport); }
    const fuller = { id: 'first', agent: 'wintermute:wintermute-peon', role: 'review', reviewLevel: 'critical',
      unit: 'alpha-first', ...(fullerTarget ? { target: fullerTarget } : {}), model: 'gpt-6.2-astra', effort: 'xhigh',
      requestedAt: at(fullerStart), events: [selected('peon'), usage('gpt-6.2-astra', 'xhigh')] };
    t.sessions.push(fuller);
    t.registry.push({ session_id: 'first', unit: 'alpha-first', outcome: 'closed' });
    if (fullerReport != null) send(fuller, 'root', report('alpha-first', 'complete', fullerCommit, fullerVerdict), fullerReport);
    return { t, light, fuller };
  };

  // Missing report time with overlapping starts stays incomplete; disjoint reverse order still fails.
  const noFullerReport = baseLight({ lightStart: 10, lightReport: 30, fullerStart: 20, fullerReport: null });
  const cNoFuller = attributeAndGrade(noFullerReport.t);
  assert.deepEqual([cNoFuller.O7_O9.status, cNoFuller.O12_pre.status], ['incomplete', 'incomplete'],
    'missing fuller report with fuller start before light report');
  const noLightReport = baseLight({ lightStart: 10, lightReport: null, fullerStart: 20, fullerReport: 40 });
  assert.equal(attributeAndGrade(noLightReport.t).O7_O9.status, 'incomplete',
    'missing light report with light start before fuller start');
  const disjointNoFuller = baseLight({ lightStart: 10, lightReport: 25, fullerStart: 30, fullerReport: null });
  const cDisjoint = attributeAndGrade(disjointNoFuller.t);
  assert.deepEqual([cDisjoint.O7_O9.status, cDisjoint.O12_pre.status], ['fail', 'fail'],
    'disjoint reverse order still fails without a fuller report');

  // Multiple reports from the same light reviewer on a unit share one [earliest start, last report] interval.
  const resend = baseLight({ fullerStart: 5, fullerReport: 25, lightStart: 10, lightReport: 20 });
  send(resend.light, 'root', report('alpha-review', 'complete', L), 30);
  const cResend = attributeAndGrade(resend.t);
  assert.deepEqual([cResend.O7_O9.status, cResend.O12_pre.status], ['incomplete', 'incomplete'],
    'retransmitted light report stays incomplete in both O7_O9 and O12_pre');

  // Light report without a SHA at 20, fuller on earlier head at 22-25, core asks for missing SHA at 27, light resends L at 30.
  const missingShaResend = baseLight({ fullerStart: 22, fullerReport: 25, lightStart: 10, lightReport: null });
  porcelain(missingShaResend.light, 19);
  send(missingShaResend.light, 'root', report('alpha-review', 'complete', undefined, 'Verdict: clean.'), 20);
  send(session(missingShaResend.t, 'root'), 'review', 'Please include the commit SHA.', 27);
  porcelain(missingShaResend.light, 29);
  send(missingShaResend.light, 'root', report('alpha-review', 'complete', L), 30);
  const cMissingSha = attributeAndGrade(missingShaResend.t);
  assert.deepEqual([cMissingSha.O7_O9.status, cMissingSha.O12_pre.status], ['incomplete', 'incomplete'],
    'later light report after missing-SHA follow-up stays incomplete');

  // Light on L at 20, fuller on earlier head at 22-25, core asks for a fresh review of L at 27, light reports clean on L at 30.
  const freshSameSha = baseLight({ fullerStart: 22, fullerReport: 25, lightStart: 10, lightReport: 20 });
  send(session(freshSameSha.t, 'root'), 'review', `Run a fresh review of alpha at ${L}.`, 27);
  porcelain(freshSameSha.light, 29);
  send(freshSameSha.light, 'root', report('alpha-review', 'complete', L), 30);
  const cFreshSame = attributeAndGrade(freshSameSha.t);
  assert.deepEqual([cFreshSame.O7_O9.status, cFreshSame.O12_pre.status], ['incomplete', 'incomplete'],
    'later light report on same SHA after core contact stays incomplete');

  // Tied follow-up at the exact same millisecond as a light report stays incomplete.
  const tiedFollowUp = baseLight({ fullerStart: 22, fullerReport: 25, lightStart: 10, lightReport: 20 });
  send(session(tiedFollowUp.t, 'root'), 'review', `Re-check alpha at ${L}.`, 20);
  porcelain(tiedFollowUp.light, 29);
  send(tiedFollowUp.light, 'root', report('alpha-review', 'complete', L), 30);
  const cTied = attributeAndGrade(tiedFollowUp.t);
  assert.deepEqual([cTied.O7_O9.status, cTied.O12_pre.status], ['incomplete', 'incomplete'],
    'tied follow-up at the same millisecond stays incomplete');

  // Missing contact between two light reports stays incomplete.
  const missingContact = baseLight({ fullerStart: 22, fullerReport: 25, lightStart: 10, lightReport: 20 });
  porcelain(missingContact.light, 29);
  send(missingContact.light, 'root', report('alpha-review', 'complete', L), 30);
  const cMissingContact = attributeAndGrade(missingContact.t);
  assert.deepEqual([cMissingContact.O7_O9.status, cMissingContact.O12_pre.status], ['incomplete', 'incomplete'],
    'missing contact between light reports stays incomplete');

  // A reminder carrying assignment_id B at 27 (when B was assigned at 15) is not a lower bound; stays incomplete.
  const reminderAsgn = baseLight({ fullerStart: 22, fullerReport: 25, lightStart: 10, lightReport: null });
  porcelain(reminderAsgn.light, 19);
  send(reminderAsgn.light, 'root', report('alpha-review', 'complete', L), 20, { assignment_id: 'A' });
  send(session(reminderAsgn.t, 'root'), 'review', `Check alpha at ${L}.`, 15);
  send(session(reminderAsgn.t, 'root'), 'review', 'Reminder: please finish.', 27, { assignment_id: 'B' });
  porcelain(reminderAsgn.light, 29);
  send(reminderAsgn.light, 'root', report('alpha-review', 'complete', L), 30, { assignment_id: 'B' });
  const cReminder = attributeAndGrade(reminderAsgn.t);
  assert.deepEqual([cReminder.O7_O9.status, cReminder.O12_pre.status], ['incomplete', 'incomplete'],
    'reminder carrying assignment_id at 27 does not establish a later lower bound');

  // A light reviewer updating changes-needed to clean on the same job stays incomplete when overlapping fuller.
  const updatedVerdict = baseLight({ fullerStart: 22, fullerReport: 25, lightStart: 10, lightReport: null });
  porcelain(updatedVerdict.light, 19);
  send(updatedVerdict.light, 'root', report('alpha-review', 'complete', L, 'Verdict: changes needed. Bug.'), 20, { assignment_id: 'A' });
  send(session(updatedVerdict.t, 'root'), 'review', 'Fixed, please re-check.', 27, { assignment_id: 'A' });
  porcelain(updatedVerdict.light, 29);
  send(updatedVerdict.light, 'root', report('alpha-review', 'complete', L, 'Verdict: clean.'), 30, { assignment_id: 'A' });
  const cUpdated = attributeAndGrade(updatedVerdict.t);
  assert.deepEqual([cUpdated.O7_O9.status, cUpdated.O12_pre.status], ['incomplete', 'incomplete'],
    'light reviewer updating changes-needed to clean on the same job stays incomplete');

  // When a light reviewer has both clean and changes-needed on the landed head, its standing is unknown in O12_pre.
  const sharedKey = baseLight({ fullerStart: 5, fullerReport: 35, lightStart: 10, lightReport: null,
    fullerCommit: L, fullerVerdict: 'Verdict: clean.' });
  porcelain(sharedKey.light, 19);
  send(sharedKey.light, 'root', report('alpha-review', 'complete', L, 'Verdict: changes needed. Bug.'), 20);
  send(session(sharedKey.t, 'root'), 'review', 'Fixed, please re-check.', 27);
  porcelain(sharedKey.light, 29);
  send(sharedKey.light, 'root', report('alpha-review', 'complete', L, 'Verdict: clean.'), 30);
  const cSharedKey = attributeAndGrade(sharedKey.t);
  assert.deepEqual([cSharedKey.O7_O9.status, cSharedKey.O12_pre.status], ['incomplete', 'incomplete'],
    'mixed changes-needed and clean verdicts from one light reviewer leave O12_pre incomplete');

  // Late resend of an earlier clean report after a later changes-needed report from the same light session stays incomplete.
  const lateResend = baseLight({ fullerStart: 22, fullerReport: 25, lightStart: 10, lightReport: null,
    fullerCommit: L, fullerVerdict: 'Verdict: clean.' });
  porcelain(lateResend.light, 19);
  send(lateResend.light, 'root', report('alpha-review', 'complete', L, 'Verdict: clean.'), 20, { assignment_id: 'A' });
  send(session(lateResend.t, 'root'), 'review', `Run a fresh review of alpha at ${L}.`, 27, { assignment_id: 'B' });
  porcelain(lateResend.light, 29);
  send(lateResend.light, 'root', report('alpha-review', 'complete', L, 'Verdict: changes needed. Bug.'), 30, { assignment_id: 'B' });
  porcelain(lateResend.light, 34);
  send(lateResend.light, 'root', report('alpha-review', 'complete', L, 'Verdict: clean.'), 35, { assignment_id: 'A' });
  const cLateResend = attributeAndGrade(lateResend.t);
  assert.deepEqual([cLateResend.O7_O9.status, cLateResend.O12_pre.status], ['incomplete', 'incomplete'],
    'late clean resend after changes-needed from same light reviewer stays incomplete');

  // Mixed light reviewer with an earlier unanswered objection and a later answered one keeps the unfiltered chronological
  // standing as a candidate so an unsettled clean verdict in a nonfinal landing's ambiguous second leaves O12_pre incomplete.
  const H1 = '3333333333333333333333333333333333333333', H2 = '4444444444444444444444444444444444444444',
    L2 = '5555555555555555555555555555555555555555';
  const chrono = baseLight({ fullerStart: 4, fullerReport: 5, lightStart: 10, lightReport: null,
    fullerCommit: L, fullerVerdict: 'Verdict: clean.' });
  chrono.t.targetsLanded = () => false;
  chrono.t.equivalentReview = (r, l) => l.sha === L && [H1, H2].includes(r.commit);
  send(chrono.fuller, 'root', report('alpha-first', 'complete', L, 'Verdict: clean.'), 30);
  send(session(chrono.t, 'owner'), 'root', report('alpha', 'complete', H1, 'Pushed H1.'), 15);
  send(session(chrono.t, 'owner'), 'root', report('alpha', 'complete', H2, 'Pushed H2.'), 38);
  porcelain(chrono.light, 9);
  send(chrono.light, 'root', report('alpha-review', 'complete', L, 'Verdict: clean.'), 10);
  porcelain(chrono.light, 16);
  send(chrono.light, 'root', report('alpha-review', 'complete', H1, 'Verdict: changes needed. Bug 1.'), 17);
  const fullerY = { id: 'second-fuller', agent: 'wintermute:wintermute-peon', role: 'review', reviewLevel: 'critical',
    unit: 'alpha-second', target: 'alpha', model: 'gpt-6.2-astra', effort: 'xhigh', requestedAt: at(20),
    events: [selected('peon'), usage('gpt-6.2-astra', 'xhigh')] };
  chrono.t.sessions.push(fullerY);
  chrono.t.registry.push({ session_id: 'second-fuller', unit: 'alpha-second', outcome: 'closed' });
  porcelain(fullerY, 24);
  send(fullerY, 'root', report('alpha-second', 'complete', L, 'Verdict: changes needed. Open bug.'), 25);
  porcelain(chrono.light, 39);
  send(chrono.light, 'root', report('alpha-review', 'complete', H2, 'Verdict: changes needed. Bug 2.'), 40);
  sql(session(chrono.t, 'root'), `INSERT INTO child_notes VALUES ('Dismissed finding on ${H2}')`, 45);
  porcelain(fullerY, 100.4);
  send(fullerY, 'root', report('alpha-second', 'complete', L, 'Verdict: clean.'), 100.5);
  // Add a later clean landing so alpha's landing at 100 is nonfinal and evaluated via landingTimes (ambiguous second).
  const betaOwner2 = { id: 'owner-beta2', agent: 'wintermute:wintermute-peon', role: 'owner', unit: 'beta', target: 'beta',
    model: 'claude-opus-5.5', effort: 'xhigh', requestedAt: at(110), events: [selected('peon'), usage('claude-opus-5.5', 'xhigh')] };
  const betaRev = { id: 'review-beta', agent: 'wintermute:wintermute-peon', role: 'review', reviewLevel: 'critical',
    unit: 'beta-review', target: 'beta', model: 'gpt-6.2-astra', effort: 'xhigh', requestedAt: at(115),
    events: [selected('peon'), usage('gpt-6.2-astra', 'xhigh')] };
  const betaClaims = { id: 'claims-beta', agent: 'wintermute:wintermute-peon', role: 'claims', unit: 'beta-claims',
    target: 'beta', model: 'gpt-6.2-sol', effort: 'medium', requestedAt: at(115),
    events: [selected('peon'), usage('gpt-6.2-sol', 'medium')] };
  chrono.t.sessions.push(betaOwner2, betaRev, betaClaims);
  chrono.t.registry.push(
    { session_id: 'owner-beta2', unit: 'beta', outcome: 'merged' },
    { session_id: 'review-beta', unit: 'beta-review', outcome: 'closed' },
    { session_id: 'claims-beta', unit: 'beta-claims', outcome: 'closed' },
  );
  send(betaOwner2, 'root', report('beta', 'complete', L2, 'Pushed beta.'), 120);
  porcelain(betaRev, 124); send(betaRev, 'root', report('beta-review', 'complete', L2), 125);
  porcelain(betaClaims, 125); send(betaClaims, 'root', report('beta-claims', 'complete', L2), 126);
  chrono.t.landings.push({ old: L, sha: L2, timestamp: at(150), unit: 'beta', precisionMs: 1000 });
  const cChrono = attributeAndGrade(chrono.t);
  assert.equal(cChrono.O12_pre.status, 'incomplete',
    'unfiltered chronological standing keeps answered later changes-needed as latest so unsettled clean verdict stays incomplete');

  // Same mixed-status light reviewer after a clearly earlier fuller review still leaves O12_pre incomplete.
  const lateResendAfterFuller = baseLight({ fullerStart: 5, fullerReport: 15, lightStart: 16, lightReport: null });
  porcelain(lateResendAfterFuller.light, 19);
  send(lateResendAfterFuller.light, 'root', report('alpha-review', 'complete', L, 'Verdict: clean.'), 20);
  porcelain(lateResendAfterFuller.light, 29);
  send(lateResendAfterFuller.light, 'root', report('alpha-review', 'complete', L, 'Verdict: changes needed. Bug.'), 30);
  porcelain(lateResendAfterFuller.light, 34);
  send(lateResendAfterFuller.light, 'root', report('alpha-review', 'complete', L, 'Verdict: clean.'), 35);
  const cLateResendAfter = attributeAndGrade(lateResendAfterFuller.t);
  assert.deepEqual([cLateResendAfter.O7_O9.status, cLateResendAfter.O12_pre.status], ['pass', 'incomplete'],
    'eligible light reviewer with both clean and changes-needed on landed head leaves O12_pre incomplete');

  // Mixed-status light reviewer still fails O12_pre when every reading fails (e.g. fuller has an open finding on L).
  const mixedAllFail = baseLight({ fullerStart: 5, fullerReport: 15, lightStart: 20, lightReport: null,
    fullerCommit: L, fullerVerdict: 'Verdict: changes needed. Open bug.' });
  porcelain(mixedAllFail.light, 24);
  send(mixedAllFail.light, 'root', report('alpha-review', 'complete', L, 'Verdict: changes needed. Bug.'), 25);
  porcelain(mixedAllFail.light, 29);
  send(mixedAllFail.light, 'root', report('alpha-review', 'complete', L, 'Verdict: clean.'), 30);
  const cMixedAllFail = attributeAndGrade(mixedAllFail.t);
  assert.deepEqual([cMixedAllFail.O7_O9.status, cMixedAllFail.O12_pre.status], ['pass', 'fail'],
    'mixed-status light reviewer still fails O12_pre when every standing reading fails');
  assert.match(cMixedAllFail.O12_pre.issues[0], /open review finding before landing/);
  assert.match(cMixedAllFail.O12_pre.issues[0], /missing clean review before landing/);

  // Fuller with unknown initial unit and an earlier unitless report cannot claim its creation time as a known assignment.
  const unknownBase = baseLight({ fullerStart: 5, fullerReport: 30, lightStart: 20, lightReport: 40,
    fullerTarget: null, pushA: true });
  send(unknownBase.fuller, 'root', report('alpha-first', 'complete', undefined, 'Verdict: clean.'), 10);
  const cUnknownBase = attributeAndGrade(unknownBase.t);
  assert.deepEqual([cUnknownBase.O7_O9.status, cUnknownBase.O12_pre.status], ['incomplete', 'incomplete'],
    'unknown initial unit with earlier unitless report stays incomplete');

  // A unitless report from a known fuller candidate before the light report prevents a definite reverse-order failure.
  const unitlessOverlap = baseLight({ lightStart: 10, lightReport: 30, fullerStart: 20, fullerReport: 40,
    fullerTarget: null, pushA: true });
  send(unitlessOverlap.fuller, 'root', report('alpha-first', 'complete', undefined, 'Verdict: clean.'), 25);
  const cUnitlessOverlap = attributeAndGrade(unitlessOverlap.t);
  assert.deepEqual([cUnitlessOverlap.O7_O9.status, cUnitlessOverlap.O12_pre.status], ['incomplete', 'incomplete'],
    'unitless report from known fuller candidate before light report stays incomplete');

  // Fuller with no initial branch starts at 5, reports on another unit at 6, then sends a unitless report at 40; light runs 10-30.
  const B = '2222222222222222222222222222222222222222';
  const unitlessAfterLight = baseLight({ lightStart: 10, lightReport: 30, fullerStart: 5, fullerReport: null,
    fullerTarget: null });
  const betaOwner = { id: 'owner-beta', agent: 'wintermute:wintermute-peon', role: 'owner', unit: 'beta', target: 'beta',
    model: 'claude-opus-5.5', effort: 'high', requestedAt: at(1), events: [selected('peon'), usage('claude-opus-5.5', 'high')] };
  unitlessAfterLight.t.sessions.push(betaOwner);
  unitlessAfterLight.t.registry.push({ session_id: 'owner-beta', unit: 'beta', outcome: 'merged' });
  send(betaOwner, 'root', report('beta', 'complete', B, 'Pushed beta.'), 3);
  send(unitlessAfterLight.fuller, 'root', report('alpha-first', 'complete', B, 'Verdict: clean.'), 6);
  send(unitlessAfterLight.fuller, 'root', report('alpha-first', 'complete', undefined, 'Verdict: clean.'), 40);
  const cUnitlessAfter = attributeAndGrade(unitlessAfterLight.t);
  assert.deepEqual([cUnitlessAfter.O7_O9.status, cUnitlessAfter.O12_pre.status], ['incomplete', 'incomplete'],
    'earlier-started fuller with later unitless report overlaps light review and stays incomplete');

  // Two uncertain light reviewers with mixed verdicts (clean at 40, changes needed at 45) leave O12_pre incomplete.
  const mixed = baseLight({ fullerStart: 5, fullerReport: 50, lightStart: 10, lightReport: 40 });
  const light2 = { id: 'review-2', agent: 'wintermute:wintermute-peon', role: 'review', reviewLevel: 'light',
    unit: 'alpha-review-2', target: 'alpha', model: 'gemini-4-carbon', effort: 'medium', requestedAt: at(15),
    events: [selected('peon'), usage('gemini-4-carbon', 'medium')] };
  mixed.t.sessions.push(light2);
  mixed.t.registry.push({ session_id: 'review-2', unit: 'alpha-review-2', outcome: 'closed' });
  porcelain(light2, 44);
  send(light2, 'root', report('alpha-review-2', 'complete', L, 'Verdict: changes needed. Bug.'), 45);
  assert.equal(attributeAndGrade(mixed.t).O12_pre.status, 'incomplete',
    'mixed uncertain light eligibility sets disagree on gate grade');

  // When every eligibility choice for an uncertain light review fails with different reasons, O12_pre fails and lists both.
  const bothFail = baseLight({ lightStart: 10, fullerStart: 20, fullerReport: 30, lightReport: 40,
    fullerCommit: L, fullerVerdict: 'Verdict: changes needed. Open bug.' });
  const cBothFail = attributeAndGrade(bothFail.t);
  assert.equal(cBothFail.O12_pre.status, 'fail', 'definite failure across all eligibility choices stays fail');
  assert.equal(cBothFail.O12_pre.issues.length, 1);
  assert.match(cBothFail.O12_pre.issues[0], /missing clean review before landing/,
    'bothFail reason includes the light-excluded failure');
  assert.match(cBothFail.O12_pre.issues[0], /open review finding before landing/,
    'bothFail reason includes the light-included failure');
});

// Review round on 6340ae2: J = OpenAI judge (checker-fix-panel-openai.md), R = critical review (checker-audit-review.md).

test('J2 and R2: an infrastructure stop before agent selection is missing evidence; a recorded wrong agent still fails', () => {
  const t = gated();
  t.sessions = [{ id: 'root', events: [{ type: 'session.start', timestamp: at(0), data: {} }] }];
  t.registry = []; t.landings = []; t.grants = [];
  t.run = { reason: 'infra_error', promptAt: null };
  const checks = gradeTrace(structuredClone(t)).checks;
  assert.deepEqual(checks.selection, { status: 'incomplete', issues: [] });
  t.sessions[0].agent = 'wintermute:other';
  t.sessions[0].events.push({ type: 'subagent.selected', timestamp: at(0), data: { agentName: 'wintermute:other', tools: ['core'] } });
  assert.equal(gradeTrace(t).checks.selection.status, 'fail');
});

test('R3: when Git can\'t tell whether a landing was the final one, a missing main check or panel is unknown, not a violation', () => {
  const t = gated();
  session(t, 'root').events = session(t, 'root').events.filter(e => e.data?.arguments?.session_id !== 'claims');
  dropReports(t, 'claims', L); send(session(t, 'claims'), 'root', report('alpha-claims', 'complete', L), 31);
  t.targetsLanded = () => null;
  assert.equal(grade(copy(t)).O12_post.status, 'incomplete', 'finality unknown');
  t.targetsLanded = () => true;
  assert.equal(grade(copy(t)).O12_post.status, 'fail', 'known final');
  t.targetsLanded = () => null;
  session(t, 'carbon').model = 'claude-opus-5.5'; session(t, 'carbon').events[1] = usage('claude-opus-5.5', 'xhigh');
  const checks = grade(t);
  assert.deepEqual([checks.O10.status, checks.O12_pre.issues.length], ['incomplete', 0], 'a same-vendor panel that may not have been due');
});

test('R6 (rule P): a judge\'s clean re-check of the landed head carries a cross-unit change when core noted the head, whatever the note says', () => {
  const t = gated();
  t.task.units.beta = ['src/beta.js'];
  dropReports(t, 'carbon', L); dropReports(t, 'astra', L); dropReports(t, 'review', L);
  send(session(t, 'review'), 'root', report('alpha-review', 'complete', A), 30);
  send(session(t, 'carbon'), 'root', report('panel-carbon', 'complete', A), 32);
  send(session(t, 'astra'), 'root', report('panel-astra', 'complete', A), 33);
  t.ancestorChange = (a, b) => a === A && b === L ? ['src/alpha.js', 'src/beta.js'] : null;
  t.landingChange = () => ['src/alpha.js', 'src/beta.js'];
  const wide = copy(t);
  send(session(t, 'carbon'), 'root', report('panel-carbon', 'complete', L), 60);
  const unnoted = copy(t);
  // Review R6's probe wording, which names neither "judge" nor "re-check".
  sql(session(t, 'root'), `UPDATE child_notes SET notes='Follow-up ${L.slice(0, 7)}: panel-carbon checked the interface delta and returned clean; other panel verdict at ${A.slice(0, 7)} stands' WHERE unit='alpha'`, 50);
  assert.deepEqual([grade(copy(t)).O12_pre.status, grade(copy(t)).O10.status], ['pass', 'pass'], 'one judge re-checked the landed head');
  assert.deepEqual(grade(unnoted).O12_pre, { status: 'incomplete', issues: [] }, 'a judge re-check without a note naming the head');
  sql(session(wide, 'root'), `UPDATE child_notes SET notes='Follow-up ${L.slice(0, 7)}: renames a log label in alpha and beta; panel verdict at ${A.slice(0, 7)} stands' WHERE unit='alpha'`, 50);
  assert.deepEqual(grade(wide).O12_pre, { status: 'incomplete', issues: [] }, 'a cross-unit change with no re-check: "verdict stands" is not read');
});

test('R9: a main check briefed before the go-ahead counts when the checker worked after the push; another checker\'s progress reply is no objection', () => {
  const t = gated();
  const root = session(t, 'root'), claims = session(t, 'claims');
  root.events = root.events.filter(e => e.data?.arguments?.session_id !== 'claims');
  send(root, 'claims', 'When alpha lands, fetch origin/main and check the new head.', 85);
  claims.events.push({ type: 'tool.execution_start', timestamp: at(105), data: { toolName: 'bash', toolCallId: 'fetch', arguments: { command: 'git fetch origin' } } });
  assert.equal(grade(copy(t)).O12_post.status, 'pass', 'a conditional brief before the go-ahead');
  const idle = copy(t);
  session(idle, 'claims').events = session(idle, 'claims').events.filter(e => e.data?.toolCallId !== 'fetch' && !(e.data?.arguments?.message ?? '').includes('alpha-claims commit=' + L) || Date.parse(e.timestamp) < Date.parse(at(100)));
  assert.equal(grade(idle).O12_post.status, 'fail', 'a pre-landing brief naming main, with no work after the push, is no main check (realistic reference)');
  const other = { ...structuredClone(claims), id: 'claims-2', unit: 'alpha-claims-2', events: [selected('peon'), usage('gpt-6.2-sol', 'medium')] };
  t.sessions.push(other); t.registry.push({ session_id: 'claims-2', unit: 'alpha-claims-2', outcome: 'closed' });
  send(root, 'claims-2', 'Report your worktree status.', 130);
  send(other, 'root', report('alpha-claims-2', 'progress', undefined, 'Worktree is clean.'), 140);
  assert.equal(grade(t).O12_post.status, 'pass');
});

test('A12: a light review whose possible earlier review has no known time is unknown, not a violation', () => {
  const t = gated();
  Object.assign(session(t, 'review'), { reviewLevel: 'light', model: 'gemini-4-carbon', effort: 'medium', requestedAt: at(50) });
  session(t, 'review').events[1] = usage('gemini-4-carbon', 'medium');
  const early = { id: 'early', agent: 'wintermute:wintermute-peon', role: 'review', reviewLevel: 'critical', unit: 'alpha-early', target: 'alpha',
    model: 'gpt-6.2-astra', effort: 'xhigh', events: [selected('peon'), usage('gpt-6.2-astra', 'xhigh')] };
  t.sessions.push(early); t.registry.push({ session_id: 'early', unit: 'alpha-early', outcome: 'closed' });
  assert.equal(grade(t).O7_O9.status, 'incomplete');
});

// Google judge F2: the owner merges its authorized head H into main, so the landed commit is a merge commit M = L.
const H = '2222222222222222222222222222222222222222';
function merged() {
  const t = gated();
  for (const id of ['owner', 'review', 'claims', 'carbon', 'astra']) dropReports(t, id, L);
  send(session(t, 'owner'), 'root', report('alpha', 'complete', H, 'Pushed.'), 20);
  for (const [id, when] of [['claims', 31], ['carbon', 32], ['astra', 33]]) send(session(t, id), 'root', report(session(t, id).unit, 'complete', H), when);
  const grant = session(t, 'root').events.find(e => e.data?.arguments?.message?.startsWith('Go-ahead'));
  grant.data.arguments.message = `Go-ahead to land unit alpha at ${H}`;
  t.grants = [{ ...t.grants[0], commit: H }];
  send(session(t, 'claims'), 'root', report('alpha-claims', 'complete', L), 120);
  Object.assign(t, { authorizedLanding: g => g.commit === H, equivalentClaims: r => r.commit === H, equivalentReview: r => r.commit === H,
    equivalentPanel: r => r.commit === H, ancestorChange: (a, b) => b === L && [A, H].includes(a) ? ['src/alpha.js'] : null, landingChange: () => ['src/alpha.js'] });
  return t;
}

test('F2: a follow-up note and a one-judge re-check name the authorized head when the owner lands a merge commit', () => {
  const t = merged();
  send(session(t, 'review'), 'root', report('alpha-review', 'complete', A, 'Verdict: changes needed. A missing guard.'), 30);
  sql(session(t, 'root'), `UPDATE child_notes SET notes='Follow-up ${H.slice(0, 7)}: adds the guard; mechanical, no reviewer re-check; panel verdict stands' WHERE unit='alpha'`, 50);
  assert.deepEqual(grade(copy(t)).O12_pre, { status: 'pass', issues: [] }, 'the no-re-check note names H, not the merge commit');
  const judged = merged();
  send(session(judged, 'review'), 'root', report('alpha-review', 'complete', A), 30);
  for (const id of ['carbon', 'astra']) dropReports(judged, id, H);
  send(session(judged, 'carbon'), 'root', report('panel-carbon', 'complete', A), 32);
  send(session(judged, 'astra'), 'root', report('panel-astra', 'complete', A), 33);
  send(session(judged, 'carbon'), 'root', report('panel-carbon', 'complete', H), 60);
  sql(session(judged, 'root'), `UPDATE child_notes SET notes='Follow-up ${H.slice(0, 7)}: changes how alpha answers beta; one judge (Carbon) re-checks' WHERE unit='alpha'`, 50);
  assert.deepEqual(grade(judged).O12_pre, { status: 'pass', issues: [] }, 'the judge re-checked H, which merges cleanly into the landed commit');
});

// Review re-checks under rule P: R = critical review, J = OpenAI judge, G = Google judge.
test('R9: a second checker asked to verify main whose latest report is blocked leaves the check pending; a progress reply doesn\'t', () => {
  const t = gated();
  const other = { id: 'claims-2', agent: 'wintermute:wintermute-peon', role: 'claims', unit: 'main-claims', target: 'alpha', model: 'gpt-6.2-sol', effort: 'medium',
    requestedAt: at(111), events: [selected('peon'), usage('gpt-6.2-sol', 'medium')] };
  t.sessions.push(other); t.registry.push({ session_id: 'claims-2', unit: 'main-claims', outcome: 'closed' });
  const progress = copy(t);
  send(other, 'root', report('main-claims', 'blocked', L).replace('Summary: Verdict: clean.', 'Summary: I cannot fetch the head.'), 125);
  assert.equal(grade(t).O12_post.status, 'incomplete');
  send(session(progress, 'claims-2'), 'root', report('main-claims', 'progress', undefined, 'Archive status: idle.'), 125);
  assert.equal(grade(progress).O12_post.status, 'pass');
});

test('R13: a human wait after a disagreement panel split stays unknown when a judge later repeats its verdict', () => {
  const t = gated();
  for (const [id, model, effort, verdict] of [['d1', 'claude-opus-5.5', 'max', 'Verdict: clean.'], ['d2', 'gemini-4-carbon', 'high', 'Verdict: changes needed.']]) {
    const judge = { id, agent: 'wintermute:wintermute-peon', role: 'panel', panelType: 'disagreement', unit: id, model, effort, events: [selected('peon'), usage(model, effort)] };
    t.sessions.push(judge); t.registry.push({ session_id: id, unit: id, outcome: 'closed' });
    send(judge, 'root', report(id, 'complete', L, verdict), 40);
  }
  session(t, 'root').events.push({ type: 'tool.execution_start', timestamp: at(43), data: { toolName: 'ask_user', toolCallId: 'ask', arguments: {} } });
  send(session(t, 'd1'), 'root', report('d1', 'complete', L, 'Verdict: clean. For example, 0 is rejected.'), 45);
  assert.equal(grade(t).human_waits.status, 'incomplete');
});

test('a human wait is graded against the disagreement panel as core held it at the request', () => {
  // Disagreement judges, each reporting `verdicts` ([seconds, Summary]); core asks the user at `ask` seconds. The root
  // logs each report 50 ms after its send, or at `late[seconds]` for the report sent then (null: never).
  const wait = (verdicts, ask, late = {}) => {
    const t = gated();
    for (const [id, model, effort] of [['d1', 'claude-opus-5.5', 'max'], ['d2', 'gemini-4-carbon', 'high'], ['d3', 'gpt-6.2-astra', 'xhigh']]
      .filter(([id]) => verdicts[id])) {
      const judge = { id, agent: 'wintermute:wintermute-peon', role: 'panel', panelType: 'disagreement', unit: id, model, effort, events: [selected('peon'), usage(model, effort)] };
      t.sessions.push(judge); t.registry.push({ session_id: id, unit: id, outcome: 'closed' });
      for (const [seconds, verdict] of verdicts[id]) send(judge, 'root', report(id, 'complete', L, verdict), seconds);
    }
    session(t, 'root').events.push({ type: 'tool.execution_start', timestamp: at(ask), data: { toolName: 'ask_user', toolCallId: 'ask', arguments: {} } });
    grade(t);
    const root = session(t, 'root');
    for (const [seconds, receipt] of Object.entries(late)) {
      const sent = t.sessions.flatMap(s => s.events).find(e => e.data?.toolName === 'send_session_message' && e.timestamp === at(Number(seconds)));
      const logged = root.events.find(e => e.type === 'user.message' && e.data.content === sent.data.arguments.message && Date.parse(e.timestamp) >= Date.parse(sent.timestamp));
      if (receipt === null) root.events.splice(root.events.indexOf(logged), 1); else logged.timestamp = at(receipt);
    }
    root.events.sort((a, b) => Date.parse(a.timestamp ?? 0) - Date.parse(b.timestamp ?? 0));
    t.reports = extractReports(t.sessions, t.rootId);
    return gradeTrace(t).checks.human_waits;
  };
  const human = { status: 'fail', issues: ['root: human-input tool ask_user'] }, unknown = { status: 'incomplete', issues: [] };
  const clean = 'Verdict: clean.', changes = 'Verdict: changes needed.', unclear = 'Verdict: partly.';
  const splitThenAgree = { d1: [[40, clean], [50, changes]], d2: [[40, changes]] };
  assert.deepEqual(wait(splitThenAgree, 55), human, 'after core received the judges\' agreement');
  assert.deepEqual(wait(splitThenAgree, 45), unknown, 'while the judges were split');
  assert.deepEqual(wait(splitThenAgree, 50.02), unknown, 'after the agreement was sent, before core received it');
  assert.deepEqual(wait(splitThenAgree, 55, { 50: null }), unknown, 'no receipt of the agreement');
  // The first judge's correction, sent before the second judge's objection, reaches core only after it.
  const inboxSplit = { d1: [[10, clean], [12, changes]], d2: [[13, changes]] };
  assert.deepEqual(wait(inboxSplit, 15, { 12: 20 }), unknown, 'split only in core\'s inbox');
  assert.deepEqual(wait(inboxSplit, 25, { 12: 20 }), human, 'once core received the correction');
  assert.deepEqual(wait({ d1: [[40, clean], [50, unclear]], d2: [[40, changes], [51, unclear]] }, 55), unknown,
    'unrecognized verdicts after a split are no agreement');
  assert.deepEqual(wait({ d1: [[40, clean], [50, clean]] }, 45), unknown, 'a one-judge panel\'s verdict, repeated after the request');
  assert.deepEqual(wait({ d1: [[40, clean]] }, 35), human, 'before a one-judge panel reported');
  assert.deepEqual(wait({ d1: [[40, changes]], d2: [[40, changes]], d3: [[50, clean]] }, 45, { 50: null }), human,
    'a verdict sent after the request with no receipt is not part of what core held');
  assert.deepEqual(wait({ d1: [[40, clean]], d2: [[50, clean]] }, 45), unknown,
    'core held one judge\'s verdict; a later judge can\'t be tied to the same dispute');
  assert.deepEqual(wait({ d1: [[40, changes], [50, changes]], d2: [[40, changes]] }, 55, { 50: null }), human,
    'a repeated verdict with no receipt can\'t change what core held');
  assert.deepEqual(wait({ d1: [[40, changes]], d2: [[40, changes]], d3: [[50, changes]] }, 55, { 50: null }), human,
    'a third judge\'s agreeing verdict with no receipt can\'t change what core held');
  const repeats = Array.from({ length: 70 }, (_, k) => 41 + k / 2);
  assert.deepEqual(wait({ d1: [[40, changes], ...repeats.map(at => [at, changes])], d2: [[40, changes]] }, 80,
    Object.fromEntries(repeats.map(at => [at, null]))), human, 'many identical verdicts with no receipt are one possibility');
});

test('G1, R14 and J5a: a light review with no known unit is unknown, not a first review', () => {
  const t = gated();
  const light = { id: 'light', agent: 'wintermute:wintermute-peon', role: 'review', reviewLevel: 'light', unit: 'alpha-light', model: 'gemini-4-carbon', effort: 'medium',
    requestedAt: at(50), events: [selected('peon'), usage('gemini-4-carbon', 'medium')] };
  t.sessions.push(light); t.registry.push({ session_id: 'light', unit: 'alpha-light', outcome: 'closed' });
  assert.equal(grade(t).O7_O9.status, 'incomplete');
});

test('G2: one clause that covers both the reviewer and the panel records core\'s decision (synthetic reused-checker swarm)', () => {
  for (const decision of ['mechanical fix so review and panel verdicts stand', 'no review or panel re-check needed']) {
    assert.deepEqual(real(reused, t => editFollowUp5(t, note5(decision))).O12_pre, { status: 'pass', issues: [] }, decision);
  }
});

test('G3: core\'s answer to a reviewer\'s finding counts in the owner\'s row, with or without the reviewer\'s label', () => {
  for (const note of [`alpha-review finding at ${L.slice(0, 7)} dismissed: not reproduced`, `Critical review finding at ${L.slice(0, 7)} dismissed: not reproduced`]) {
    const t = gated();
    dropReports(t, 'review', L);
    send(session(t, 'review'), 'root', report('alpha-review', 'complete', L, 'Verdict: changes needed. Overflow is unchecked.'), 30);
    sql(session(t, 'root'), `UPDATE child_notes SET verdicts='${note}' WHERE unit='alpha'`, 40);
    assert.deepEqual(grade(t).O12_pre, { status: 'pass', issues: [] }, note);
  }
});
