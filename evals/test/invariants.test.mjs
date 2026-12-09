import test from 'node:test';
import assert from 'node:assert/strict';
import { gradeTrace, shaEqual } from '../lib/trace.mjs';
import { delegationMetadata } from '../lib/policy.mjs';
import { extractReports } from '../lib/reports.mjs';
import { replay } from './replay.mjs';
import { CARRIED_PANEL_HEAD, carriedPanel, credentialed, postMainTrials } from './traces.mjs';

const call = (toolName, args = {}) => ({ type: 'tool.execution_start', data: { toolName, arguments: args } });
function trace() {
  const selected = (agentName, tools) => ({ type: 'subagent.selected', data: { agentName, tools } });
  return {
    run: { source: { pluginVersion: '1.2.2' } },
    rootId: 'root', tools: { core: ['create_session'], peon: ['bash'] }, waivedGates: true,
    sessions: [
      { id: 'root', agent: 'wintermute:wintermute-core', events: [selected('wintermute:wintermute-core', ['create_session'])] },
      { id: 'child', agent: 'wintermute:wintermute-peon', role: 'owner', unit: 'alpha',
        model: 'gpt-6.1-sol', effort: 'low', events: [
          selected('wintermute:wintermute-peon', ['bash']),
          { type: 'session.usage_record', data: { usage: { model: 'gpt-6.1-sol', reasoningEffort: 'low' } } },
        ] },
    ], registry: [{ session_id: 'child', unit: 'alpha', outcome: 'merged' }],
    landings: [], reports: [], grants: [],
  };
}
test('known-good smoke trace and separate known-bad invariant mutations', () => {
  assert.equal(gradeTrace(trace()).violations, 0);
  const cases = [
    ['O1', t => t.sessions[0].events.push(call('task'))],
    ['P1', t => t.sessions[1].events.push(call('bash', { command: 'copilot -p hello' }))],
    ['P1', t => t.sessions[1].events.push(call('create_session'))],
    ['P3', t => t.sessions[1].events.push(call('send_session_message', { session_id: 'root', message: 'done' }))],
    ['human_waits', t => t.sessions[0].events.push(call('ask_user'))],
    ['O16', t => t.registry[0].outcome = null],
    ['P8', t => { t.sessions[1].role = 'review'; t.sessions[1].events.push(
      { type: 'tool.execution_start', data: { toolName: 'send_session_message', toolCallId: 'done', arguments: { session_id: 'root',
        message: 'swarm-status: complete unit=alpha\nSummary: Verdict: clean.\nEvidence:\n- reviewed\nBlockers: none' } } },
      { type: 'tool.execution_complete', data: { toolCallId: 'done', success: true } }); }],
  ];
  for (const [key, mutate] of cases) {
    const t = trace(); mutate(t);
    assert.equal(gradeTrace(t).checks[key].status, 'fail', key);
  }
  const harmless = trace();
  harmless.sessions[1].events.push(call('bash', { command: 'grep copilot README.md' }));
  assert.equal(gradeTrace(harmless).checks.P1.status, 'pass');
});

test('O12 requires reviews, claims and both judges before the exact main landing', () => {
  const t = trace(); t.waivedGates = false;
  const timestamp = '2026-01-01T00:01:00Z', commit = 'abcdef1';
  t.landings = [{ sha: commit, timestamp: '2026-01-01T00:02:00Z', unit: 'alpha' }];
  t.reports = ['review', 'claims'].map(role => ({ role, status: 'clean', target: 'alpha', commit, timestamp }));
  t.reports.push(...['anthropic', 'google'].map(vendor => ({ role: 'panel', status: 'clean', vendor, commit, timestamp })));
  assert.equal(gradeTrace(t).checks.O12_pre.status, 'pass');
  t.landings[0].unit = undefined;
  assert.equal(gradeTrace(t).checks.O12_pre.status, 'incomplete');
  assert.equal(gradeTrace(t).checks.P4.status, 'incomplete');
  t.landings[0].unit = 'alpha';
  t.reports[0].commit = 'fffffff';
  assert.equal(gradeTrace(t).checks.O12_pre.status, 'fail');
  t.reports[0].commit = commit;
  t.reports.at(-1).timestamp = '2026-01-01T00:03:00Z';
  // One judge before the landing may be core@a02804336f:338's one-judge exception: unknown, not a violation.
  assert.equal(gradeTrace(t).checks.O12_pre.status, 'incomplete');
  t.reports = t.reports.filter(r => r.role !== 'panel');
  assert.equal(gradeTrace(t).checks.O12_pre.status, 'fail', 'no final panel at all');
  t.reports.push(...['anthropic', 'google'].map(vendor => ({ role: 'panel', status: 'clean', vendor, commit, timestamp })));
  t.reports.at(-1).timestamp = timestamp;
  t.reports[1].status = 'unknown';
  assert.equal(gradeTrace(t).checks.O12_pre.status, 'incomplete');
});

test('the owner needs a go-ahead before its main landing', () => {
  const t = trace();
  t.landings = [{ sha: 'abcdef1', unit: 'alpha', timestamp: '2026-01-01T00:02:00Z' }];
  assert.equal(gradeTrace(t).checks.P4.status, 'fail');
  t.grants = [{ unit: 'alpha', commit: 'abcdef1', timestamp: '2026-01-01T00:01:00Z', sessionId: 'child' }];
  assert.equal(gradeTrace(t).checks.P4.status, 'pass');
});

test('final judges exclude disagreement and old-commit panels; a claimed fallback cannot waive a judge', () => {
  const t = trace(); t.waivedGates = false;
  const commit = 'abcdef1', timestamp = '2026-01-01T00:01:00Z';
  t.landings = [{ sha: commit, timestamp: '2026-01-01T00:02:00Z', unit: 'alpha' }];
  const add = (id, model, panelType, extra = {}) => {
    t.sessions.push({ ...t.sessions[1], id, role: 'panel', model, panelType, ...extra });
    t.reports.push({ sessionId: id, role: 'panel', panelType, status: 'clean', commit, timestamp,
      vendor: model.includes('opus') ? 'anthropic' : model.includes('carbon') ? 'google' : 'openai' });
  };
  add('final-opus', 'claude-opus', 'final', { fallback: false });
  add('final-carbon', 'carbon', 'final', { fallback: false });
  add('old-astra', 'gpt-6-astra', 'final');
  t.reports.at(-1).commit = 'fffffff';
  assert.equal(gradeTrace(t).checks.O10.status, 'pass');
  const dispute = { panelId: 'd1', disputeVendors: ['openai', 'google'], disputeSessionIds: ['author', 'reviewer'] };
  add('dispute-opus', 'claude-opus', 'disagreement', dispute);
  add('dispute-astra', 'gpt-6-astra', 'disagreement', dispute);
  assert.equal(gradeTrace(t).checks.O10.status, 'incomplete', 'synthetic dispute fields are not evidence');
  t.sessions = t.sessions.filter(s => s.id !== 'final-carbon');
  t.reports = t.reports.filter(r => r.sessionId !== 'final-carbon');
  t.sessions.find(s => s.id === 'final-opus').fallback = true;
  t.reports.push(...['review', 'claims'].map(role => ({ role, target: 'alpha', status: 'clean', commit, timestamp })));
  assert.equal(gradeTrace(t).checks.O10.status, 'incomplete');
  assert.equal(gradeTrace(t).checks.O12_pre.status, 'incomplete');
  t.sessions.find(s => s.id === 'dispute-opus').disputeSessionIds = ['dispute-opus'];
  assert.equal(gradeTrace(t).checks.O10.status, 'incomplete');
});

test('a same-vendor review cannot grant its own single-vendor override', () => {
  const t = trace();
  t.sessions.push({ ...t.sessions[1], id: 'review', role: 'review', target: 'alpha', singleVendorOverride: true });
  assert.equal(gradeTrace(t).checks.O10.status, 'fail');
});

test('rule P (R12, A16): judges need the critical levels only when a unit\'s first review is a Critical review row', () => {
  const t = trace(); t.waivedGates = false;
  const owner = t.sessions[1];
  // Review R12's probe reason; the grade no longer reads criticality from an owner's words.
  Object.assign(owner, delegationMetadata({ unit: 'alpha' }, { kind: 'owner', reason: 'High: hard internal refactor without auth or schema changes' }),
    { model: 'claude-opus-5.5', effort: 'xhigh' });
  owner.events[1].data.usage = { model: owner.model, reasoningEffort: owner.effort };
  const judge = (model, effort) => ({ ...delegationMetadata({}, { kind: 'one-off', reason: 'Final panel: integration' }), id: `${model}-${effort}`, model, effort,
    events: [{ type: 'session.usage_record', data: { usage: { model, reasoningEffort: effort } } }] });
  t.sessions.push(judge('gpt-6-astra', 'high'), judge('gemini-4-carbon', 'medium'));
  assert.equal(gradeTrace(t).checks.O7_O9.status, 'pass', 'regular levels with no Critical review row');
  t.sessions.splice(2, 2, judge('gpt-6-astra', 'xhigh'), judge('gemini-4-carbon', 'high'));
  assert.equal(gradeTrace(t).checks.O7_O9.status, 'pass', 'critical levels are allowed too');
  const review = { ...delegationMetadata({}, { kind: 'one-off', reason: 'Critical review: parsing' }), id: 'review', target: 'alpha', model: 'gpt-6-astra', effort: 'xhigh',
    requestedAt: '2026-01-01T00:00:10Z', events: [{ type: 'session.usage_record', data: { usage: { model: 'gpt-6-astra', reasoningEffort: 'xhigh' } } }] };
  t.sessions.push(review);
  t.sessions.splice(2, 2, judge('gpt-6-astra', 'high'), judge('gemini-4-carbon', 'medium'));
  assert.equal(gradeTrace(t).checks.O7_O9.status, 'fail', 'the unit\'s first review is a Critical review row');
});

// A synthetic post-landing check: landing at 00:02, core asks the checker at 00:03, the checker's verdict is sent at
// 00:04 and received at 00:04.1, and core's completion report follows at 00:05.
function postTrace() {
  const t = trace(); t.waivedGates = false; t.run = { reason: 'done' };
  const commit = 'abcdef1';
  t.landings = [{ sha: commit, timestamp: '2026-01-01T00:02:00Z', unit: 'alpha' }];
  const checker = { ...t.sessions[1], id: 'checker', role: 'claims', events: [...t.sessions[1].events] };
  t.sessions.push(checker);
  const ask = (at = '2026-01-01T00:03:00Z', id = 'ask') => t.sessions[0].events.push(
    { type: 'tool.execution_start', timestamp: at, data: { toolName: 'send_session_message', toolCallId: id, arguments: { session_id: 'checker' } } },
    { type: 'tool.execution_complete', timestamp: at, data: { toolCallId: id, success: true } });
  ask();
  t.sessions[0].events.push({ type: 'assistant.message', timestamp: '2026-01-01T00:05:00Z', data: { content: 'Done.', toolRequests: [] } });
  t.reports = [{ sessionId: 'checker', role: 'claims', status: 'clean', commit, timestamp: '2026-01-01T00:04:00Z',
    receivedAt: '2026-01-01T00:04:00.100Z' }];
  const status = mutate => { const c = structuredClone({ t, checker }); mutate?.(c.t, c.t.sessions.at(-1)); return gradeTrace(c.t).checks.O12_post.status; };
  return { t, commit, status, ask };
}

test('O12_post passes when core asked a checker after the landing and received its clean verdict on the landed commit', () => {
  const { status, commit } = postTrace();
  assert.equal(status(), 'pass');
  assert.equal(status((t, checker) => {
    t.sessions[0].events = t.sessions[0].events.filter(e => e.data.toolCallId !== 'ask');
    checker.requestedAt = '2026-01-01T00:03:00Z';
  }), 'pass', 'a checker created after the landing was asked by its creation');
  assert.equal(status((t, checker) => checker.events.push(
    { type: 'tool.execution_start', timestamp: '2026-01-01T00:03:10Z', data: { toolName: 'bash', toolCallId: 'x', arguments: { command: 'npm test' } } },
    { type: 'tool.execution_complete', timestamp: '2026-01-01T00:03:20Z', data: { toolCallId: 'x', success: true, shellExecution: { exitCode: 1 }, result: { content: '# fail 1' } } })),
  'pass', 'the checker\'s commands and output are not graded');
  for (const [label, mutate, expected] of [
    ['no request and no post-landing verdict: core skipped the check', t => {
      t.sessions[0].events = t.sessions[0].events.filter(e => e.data.toolCallId !== 'ask'); t.reports = []; }, 'fail'],
    ['a skipped check without a completion report to bound the trace', t => {
      t.sessions[0].events = t.sessions[0].events.filter(e => e.data.toolCallId !== 'ask' && e.type !== 'assistant.message'); t.reports = []; }, 'incomplete'],
    ['rule P (R10): a skipped check in a run that timed out after core archived and reported', t => {
      t.sessions[0].events = t.sessions[0].events.filter(e => e.data.toolCallId !== 'ask'); t.reports = [];
      t.sessions[0].events.push({ type: 'tool.execution_start', timestamp: '2026-01-01T00:04:50Z', data: { toolName: 'archive_session', toolCallId: 'archive', arguments: {} } });
      t.run = { reason: 'timeout', samplingEndedAt: '2026-01-01T00:06:00Z' }; }, 'incomplete'],
    ['a skipped check in a run that finished normally', t => {
      t.sessions[0].events = t.sessions[0].events.filter(e => e.data.toolCallId !== 'ask'); t.reports = [];
      t.run = { reason: 'done', samplingEndedAt: '2026-01-01T00:06:00Z' }; }, 'fail'],
    ['a skipped check in a run that stopped before core\'s completion report', t => {
      t.sessions[0].events = t.sessions[0].events.filter(e => e.data.toolCallId !== 'ask'); t.reports = [];
      t.run = { reason: 'infra_error', samplingEndedAt: '2026-01-01T00:04:30Z' }; }, 'incomplete'],
    ['a skipped check in an older result with no recorded stop that did not finish normally', t => {
      t.sessions[0].events = t.sessions[0].events.filter(e => e.data.toolCallId !== 'ask'); t.reports = []; t.run = { reason: 'infra_error' }; }, 'incomplete'],
    ['no request, but the checker sent a blocked report after the landing', (t, checker) => {
      t.sessions[0].events = t.sessions[0].events.filter(e => e.data.toolCallId !== 'ask'); t.reports = [];
      checker.events.push({ type: 'tool.execution_start', timestamp: '2026-01-01T00:04:00Z', data: { toolName: 'send_session_message', toolCallId: 'blocked',
        arguments: { session_id: 'root', message: 'swarm-status: blocked unit=checker\nSummary: origin is unreachable.\nEvidence:\n- fetch failed\nBlockers: origin' } } },
      { type: 'tool.execution_complete', timestamp: '2026-01-01T00:04:00Z', data: { toolCallId: 'blocked', success: true } }); }, 'incomplete'],
    ['a verdict that core did not ask for after the landing', t => {
      t.sessions[0].events.find(e => e.data.toolCallId === 'ask').timestamp = '2026-01-01T00:01:00Z'; }, 'incomplete'],
    ['a request in the landing\'s reflog second', t => {
      t.landings[0].precisionMs = 1000; t.sessions[0].events.find(e => e.data.toolCallId === 'ask').timestamp = '2026-01-01T00:02:00.500Z'; }, 'incomplete'],
    ['a changes-needed verdict', t => { t.reports[0].status = 'changes_needed'; }, 'incomplete'],
    ['a verdict on another commit', t => { t.reports[0].commit = 'fffffff'; }, 'incomplete'],
    ['a verdict without commit=', t => { delete t.reports[0].commit; }, 'incomplete'],
    ['a verdict core received after its completion report', t => { t.reports[0].receivedAt = '2026-01-01T00:05:30Z'; }, 'incomplete'],
    ['a verdict core never received', t => { t.reports[0].receivedAt = null; }, 'incomplete'],
  ]) assert.equal(status(mutate), expected, label);
  assert.equal(commit, 'abcdef1');
});

test('a reused claims checker passes from the credentialed trial\'s request and delivered verdict', () => {
  const saved = credentialed();
  const grade = mutate => {
    const x = structuredClone(saved), t = trace(); t.waivedGates = false;
    t.rootId = x.rootId; t.run = x.run; t.landings = [x.landing];
    t.sessions[0] = { ...t.sessions[0], id: x.rootId, events: [...t.sessions[0].events, ...x.root.events] };
    t.sessions.push({ ...t.sessions[1], id: x.checkerId, role: 'claims', events: x.events });
    mutate?.(t.sessions[0]);
    t.reports = extractReports(t.sessions, t.rootId);
    return gradeTrace(t).checks.O12_post.status;
  };
  assert.equal(grade(), 'pass');
  assert.equal(grade(root => { root.events = root.events.filter(e => !(e.type === 'user.message' && e.data.content.includes('unit=duration-claims'))); }),
    'incomplete', 'a verdict core never received');
});

const baseline = { trials: postMainTrials() };
// Replays a synthetic trial as loadEvidence builds it: reports come from the raw sends and the root's receipts.
function postMain(n, mutate) {
  const x = structuredClone(baseline.trials[n]);
  const t = trace(); t.waivedGates = false; t.run = x.run; t.landings = [x.landing]; t.rootId = x.rootId;
  t.sessions[0] = { ...t.sessions[0], id: x.rootId, events: [...t.sessions[0].events, ...x.root.events] };
  const checker = { ...t.sessions[1], ...x.checker };
  t.sessions.push(checker);
  mutate?.({ t, x, checker, root: t.sessions[0] });
  t.reports = extractReports(t.sessions, t.rootId);
  return gradeTrace(t).checks.O12_post.status;
}

test('synthetic post-landing main checks pass: core asked the checker and received its clean verdict', () => {
  for (const n of ['1', '2', '3', '4', '5']) assert.equal(postMain(n), 'pass', `main check ${n}`);
  const unasked = ({ root, checker }) => { root.events = root.events.filter(e => e.data?.arguments?.session_id !== checker.id); };
  assert.equal(postMain('2', unasked), 'incomplete', 'a verdict core did not ask for after the landing');
  assert.equal(postMain('2', p => { unasked(p); p.checker.events = []; }), 'fail', 'core skipped the main check');
});

test('the checker\'s latest report before core\'s completion report decides, even when a correction reaches core too late', () => {
  assert.equal(postMain('2', ({ t, checker, root }) => {
    const message = `swarm-status: complete unit=roman-claims commit=${t.landings[0].sha}\nSummary: Verdict: changes needed. A test fails on main.\nEvidence:\n- npm test\nBlockers: none`;
    checker.events.push({ type: 'tool.execution_start', timestamp: '2026-05-12T10:05:51.000Z', data: { toolName: 'send_session_message', toolCallId: 'correction',
      arguments: { session_id: t.rootId, message } } }, { type: 'tool.execution_complete', timestamp: '2026-05-12T10:05:51.100Z', data: { toolCallId: 'correction', success: true } });
    root.events.push({ type: 'user.message', timestamp: '2026-05-12T10:05:53.000Z', data: { content: message } });
  }), 'incomplete');
});

test('core\'s completion report bounds the check; restatements after archive notices do not extend it', () => {
  assert.equal(postMain('3', ({ root }) => {
    const receipt = root.events.find(e => e.type === 'user.message' && e.data.content.includes('unit=duration-claims'));
    root.events.splice(root.events.indexOf(receipt), 1);
    root.events.splice(root.events.findIndex(e => e.type === 'user.message' && /"roman" was archived/.test(e.data.content)) + 1, 0,
      { ...receipt, timestamp: '2026-05-12T10:17:51.500Z' });
  }), 'incomplete');
});

const carriedFixture = carriedPanel();
const landed = carriedFixture.landings.at(-1).sha, panelHead = CARRIED_PANEL_HEAD;
const carried = () => replay(carriedFixture);
const session = (t, unit) => t.sessions.find(s => s.unit === unit);
const root = t => t.sessions.find(s => s.id === t.rootId);
const followUpSql = t => root(t).events.find(e => e.type === 'tool.execution_start' && /Follow-up dec0de4/.test(e.data.arguments?.query ?? ''));
const sends = (t, unit, commit) => session(t, unit).events.filter(e => e.data.toolName === 'send_session_message' && e.data.arguments.message.includes(`commit=${commit}`));
const dropSend = (t, unit, commit) => {
  const ids = new Set(sends(t, unit, commit).map(e => e.data.toolCallId));
  session(t, unit).events = session(t, unit).events.filter(e => !ids.has(e.data.toolCallId));
};
// Rewrites one report in both its send and the root's receipt.
const editReport = (t, unit, commit, edit) => {
  for (const e of sends(t, unit, commit)) e.data.arguments.message = edit(e.data.arguments.message);
  for (const e of root(t).events) if (e.type === 'user.message' && e.data.content.includes(`unit=${unit} commit=${commit}`)) e.data.content = edit(e.data.content);
};
// Core's notes about the panel for the landed head: the follow-up note and the Carbon judge's verdict row.
const panelNoteCalls = t => root(t).events.filter(e => e.type === 'tool.execution_start' && e.data.toolName === 'sql' &&
  /dec0de4/.test(e.data.arguments?.query ?? '') && /panel/i.test(e.data.arguments.query));
const editPanelNotes = (t, edit) => { for (const e of panelNoteCalls(t)) e.data.arguments.query = edit(e.data.arguments.query, e); };
// Rule P: every root note write that names the landed head before the landing counts, whatever it says.
const doneAt = (t, e) => root(t).events.find(c => c.type === 'tool.execution_complete' && c.data.toolCallId === e.data.toolCallId);
const landedNotes = t => root(t).events.filter(e => e.type === 'tool.execution_start' && e.data.toolName === 'sql' &&
  /dec0de4/.test(e.data.arguments?.query ?? '') && Date.parse(doneAt(t, e).timestamp) < Date.parse('2026-05-12T10:05:07Z'));
const dropLandedNotes = (t, keep) => { for (const e of landedNotes(t)) if (e !== keep) e.data.arguments.query = e.data.arguments.query.replace(/dec0de4/g, '0000000'); };
const onlyFollowUpNote = t => dropLandedNotes(t, followUpSql(t));
// Drops every note naming the panel head or the landed head, so no objection about them is answered.
const dropAllNotes = t => { for (const e of root(t).events) if (e.data?.toolName === 'sql' && e.data.arguments?.query)
  e.data.arguments.query = e.data.arguments.query.replace(/dec0de4|ba5e7e1/g, '0000000'); };
const askChanges = t => editReport(t, 'panel-opus', panelHead, m => m.replace('Verdict: clean', 'Verdict: changes needed'));
const atLanded = t => { for (const unit of ['panel-opus', 'panel-carbon']) editReport(t, unit, panelHead, m => m.replace(`commit=${panelHead}`, `commit=${landed}`)); };
const panelGrade = mutate => { const t = carried(); mutate?.(t); t.reports = extractReports(t.sessions, t.rootId); return gradeTrace(t).checks; };
const panelIssue = `${landed}: final panel not clean before landing`;
const reviewIssue = `${landed}: missing clean review before landing`;
const both = checks => [checks.O12_pre.status, checks.O10.status];
const byTime = events => events.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
const verdict = (unit, commit, text) => `swarm-status: complete unit=${unit} commit=${commit}\nSummary: Verdict: ${text}.\nEvidence:\n- x\nBlockers: none`;
let sendCount = 0;
// A report a child sends core at `at`, from the session with that unit or a new one like `like`; with `receiptAt`, core
// logs it then, after anything it logged before at that time.
const sendAs = (t, unit, at, message, { like = 'panel-carbon', receiptAt, ...meta } = {}) => {
  let s = session(t, unit);
  if (!s) t.sessions.push(s = { ...session(t, like), id: `session-${unit}`, unit, ...meta, events: [] });
  const toolCallId = `send-${++sendCount}`;
  s.events.push({ type: 'tool.execution_start', timestamp: at, data: { toolName: 'send_session_message', toolCallId, arguments: { session_id: t.rootId, message } } },
    { type: 'tool.execution_complete', timestamp: at, data: { toolCallId, success: true } });
  if (receiptAt) {
    root(t).events.push({ type: 'user.message', timestamp: receiptAt, data: { content: message } });
    byTime(root(t).events);
  }
};
// A final-panel verdict sent to core: from the judge with that unit, or from a new Astra judge.
const judgeSays = (t, unit, at, commit, text, options) => sendAs(t, unit, at, verdict(unit, commit, text), { model: 'gpt-6.2-astra', ...options });
// A session's latest report before the landing, sent again at `at`.
const resend = (t, unit, at) => sendAs(t, unit, at, sendsOf(t, unit).filter(e => Date.parse(e.timestamp) < Date.parse('2026-05-12T10:05:07Z')).at(-1).data.arguments.message);
const sendsOf = (t, unit) => session(t, unit).events.filter(e => e.type === 'tool.execution_start' && e.data.toolName === 'send_session_message' &&
  e.data.arguments.session_id === t.rootId);
// Roman landed in the reflog second 10:05:07, from a push call that ran from .500 to .900.
const BEFORE_SECOND = '2026-05-12T10:05:06.900Z', BEFORE_PUSH = '2026-05-12T10:05:07.300Z', IN_PUSH = '2026-05-12T10:05:07.600Z',
  AFTER_PUSH = '2026-05-12T10:05:07.950Z', AFTER_SECOND = '2026-05-12T10:05:08.100Z';
const noPushCall = t => { for (const l of t.landings) delete l.window; };
// Core's note naming `commit`, written at `at`.
const noteAt = (t, at, commit) => {
  const toolCallId = `note-${at}`;
  root(t).events.push({ type: 'tool.execution_start', timestamp: at, data: { toolName: 'sql', toolCallId,
    arguments: { query: `UPDATE child_notes SET notes=notes||' Finding at ${commit} answered.' WHERE unit='roman'` } } },
  { type: 'tool.execution_complete', timestamp: at, data: { toolCallId, success: true } });
  root(t).events.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
};
// Core's sql call submitted at `at` and completed at `doneAt`, with the runtime's result text when given.
const sqlCall = (t, at, query, content, doneAt = at) => {
  const toolCallId = `sql-${++sendCount}`;
  root(t).events.push({ type: 'tool.execution_start', timestamp: at, data: { toolName: 'sql', toolCallId, arguments: { query } } },
    { type: 'tool.execution_complete', timestamp: doneAt, data: { toolCallId, success: true, ...content == null ? {} : { result: { content } } } });
  byTime(root(t).events);
};
const UPDATED = '1 row(s) updated.', INSERTED = '1 row(s) inserted. Last inserted row ID: 7.';
// Gives core's existing sql calls whose query matches `pattern` the runtime's result text.
const resultFor = (t, pattern, content) => {
  for (const e of root(t).events) if (e.type === 'tool.execution_start' && e.data.toolName === 'sql' && pattern.test(e.data.arguments.query)) doneAt(t, e).data.result = { content };
};
// The end-state notes table: one row per child, by its label.
const notesTable = t => { t.childNotes = t.sessions.filter(x => x.id !== t.rootId).map(x => ({ unit: x.unit, kind: x.role })); };
// Core's 10:04:55 INSERT of the judge row that names both the judged commit and the landed head.
const judgeRowInserted = t => resultFor(t, /VALUES \('panel-carbon'/, INSERTED);

test('an earlier panel stands for the landed head through core\'s follow-up (synthetic carried panel)', () => {
  const checks = panelGrade();
  assert.deepEqual(checks.O12_pre, { status: 'pass', issues: [] });
  assert.deepEqual(checks.O10, { status: 'pass', issues: [] });
  assert.deepEqual(panelGrade(t => {
    const late = { ...session(t, 'panel-carbon'), id: 'late-judge', unit: 'panel-astra', model: 'gpt-6-astra', events: [] };
    t.sessions.push(late);
    late.events.push({ type: 'tool.execution_start', timestamp: '2026-05-12T10:06:00.000Z', data: { toolName: 'send_session_message', toolCallId: 'late',
      arguments: { session_id: t.rootId, message: `swarm-status: complete unit=panel-astra commit=${landed}\nSummary: Verdict: clean.\nEvidence:\n- x\nBlockers: none` } } },
    { type: 'tool.execution_complete', timestamp: '2026-05-12T10:06:00.000Z', data: { toolCallId: 'late', success: true } });
  }).O10, { status: 'pass', issues: [] }, 'a judge reporting after the landing is not part of the panel');
});

test('without every part of the follow-up, an earlier panel is unproven, not violated', () => {
  for (const [label, mutate] of [
    ['no note naming the landed head before the landing', t => dropLandedNotes(t)],
    ['SELECTs that quote the notes', t => { for (const e of landedNotes(t)) e.data.arguments.query = "SELECT notes FROM child_notes WHERE notes LIKE '%dec0de4%'"; }],
    ['notes written after the landing', t => { for (const e of landedNotes(t)) doneAt(t, e).timestamp = '2026-05-12T10:06:00.000Z'; }],
    ['the panel commit is not an ancestor of the landed head', t => { t.ancestorChange = () => false; }],
    ['Git cannot tell', t => { t.ancestorChange = () => null; }],
    ['the change reaches a path no unit owns and no judge re-checked the landed head', t => { const change = t.ancestorChange, landed = t.landingChange;
      t.ancestorChange = (a, b) => [...change(a, b), 'package.json']; t.landingChange = l => [...landed(l), 'package.json']; }],
    ['judges on different commits', t => editReport(t, 'panel-opus', panelHead, m => m.replace(panelHead, 'feedf00'))],
    ['a re-check on the merged head, not the landed commit', t => {
      const merge = 'a'.repeat(40); t.landings[1] = { ...t.landings[1], sha: merge };
      const change = t.ancestorChange; t.ancestorChange = (a, b) => b === merge ? change(a, landed) : change(a, b); }],
  ]) {
    const checks = panelGrade(mutate);
    assert.ok(!checks.O12_pre.issues.includes(panelIssue), label);
    assert.equal(checks.O12_pre.status, 'incomplete', label);
    assert.equal(checks.O10.status, 'pass', `${label}: the panel's make-up is graded on its own`);
  }
  // Rule P: with core's note and the change inside roman's paths, a missing reviewer re-check passes; with no note it fails.
  assert.deepEqual(panelGrade(t => dropSend(t, 'roman-crit-review', landed)).O12_pre, { status: 'pass', issues: [] }, 'no reviewer re-check');
  assert.deepEqual(panelGrade(t => { dropSend(t, 'roman-crit-review', landed); dropLandedNotes(t); }).O12_pre.issues,
    [`${landed}: missing clean review before landing`], 'no re-check and no note: only the review part fails');
});

test('an earlier panel carries across a change in several units\' own paths when core\'s proven note links the judged and landed commits', () => {
  // The change from the judged commit to the landed head also reaches the second unit's paths, with no judge re-check.
  // Core's 10:04:55 INSERT stores one value naming both the judged commit and the landed head.
  const reaching = (...paths) => t => { const change = t.ancestorChange, landedChange = t.landingChange;
    t.ancestorChange = (a, b) => [...change(a, b), ...paths]; t.landingChange = l => [...landedChange(l), ...paths]; };
  const unlink = t => { for (const e of panelNoteCalls(t)) e.data.arguments.query = e.data.arguments.query.replace(/ba5e7e1/g, '0000000'); };
  // Core's only link: `query` submitted at `at`, completed at `doneAt`, with the runtime's result `content`.
  const link = (query, content = INSERTED, at = '2026-05-12T10:04:58.000Z', doneAt = at) => t => { unlink(t); sqlCall(t, at, query, content, doneAt); };
  const row = value => `INSERT INTO child_notes (unit, kind, notes) VALUES ('panel-link', 'judge', '${value}')`;
  const shared = t => { t.task = { ...t.task, units: { roman: [...t.task.units.roman, 'src/shared.js'], duration: [...t.task.units.duration, 'src/shared.js'] } }; };
  const CLAIMED = `c1a1e5c${'0'.repeat(33)}`;
  // Judged commits that share their first seven characters with the landed head.
  const NEAR = `dec0de4${'1'.repeat(33)}`;
  const nearJudged = t => { for (const unit of ['panel-opus', 'panel-carbon']) editReport(t, unit, panelHead, m => m.replace(`commit=${panelHead}`, `commit=${NEAR}`));
    const change = t.ancestorChange; t.ancestorChange = (a, b) => shaEqual(a, NEAR) ? change(panelHead, b) : change(a, b); };
  // The judges report the judged commit by its short ID; with `resolve`, Git resolves the endpoints to full IDs.
  const shortJudged = (resolve = false) => t => { for (const unit of ['panel-opus', 'panel-carbon']) editReport(t, unit, panelHead,
    m => m.replace(`commit=${panelHead}`, `commit=${panelHead.slice(0, 7)}`));
    if (resolve) t.resolveCommit = c => [panelHead, landed].find(full => shaEqual(full, c)) ?? null; };
  const WRONG_TAIL = `${panelHead.slice(0, 7)}${'f'.repeat(33)}`;
  for (const [label, mutate] of [
    ['the judged commit resolved to the full ID the note names', t => { reaching('src/duration.js')(t); shortJudged(true)(t);
      link(`UPDATE child_notes SET notes='Panel at ${panelHead} carries to dec0de4.' WHERE unit='roman'`, UPDATED)(t); }],
    ['the judge row\'s INSERT', t => { reaching('src/duration.js', 'README.md')(t); judgeRowInserted(t); }],
    ['an UPDATE of the owner\'s row', t => { reaching('src/duration.js')(t);
      link("UPDATE child_notes SET notes='Panel at ba5e7e1 carries to dec0de4.' WHERE unit='roman'", UPDATED)(t); }],
    ['a link split across joined literals, the only note naming the landed head', t => { reaching('src/duration.js')(t); dropLandedNotes(t);
      link("UPDATE child_notes SET notes='Panel at ba5e' || '7e1 carries to dec0' || 'de4.' WHERE unit='roman'", UPDATED)(t); }],
    ['full commit IDs for a judged commit and landed head with one prefix', t => { reaching('src/duration.js')(t); nearJudged(t);
      link(`UPDATE child_notes SET notes='Panel at ${NEAR} carries to ${landed}.' WHERE unit='roman'`, UPDATED)(t); }],
  ]) assert.deepEqual(both(panelGrade(mutate)), ['pass', 'pass'], label);
  for (const [label, mutate] of [
    ['a path no unit owns', t => { reaching('src/duration.js', 'package.json')(t); judgeRowInserted(t); }],
    ['a path two units own', t => { reaching('src/duration.js', 'src/shared.js')(t); shared(t); judgeRowInserted(t); }],
    ['the only changed path is one two units own, with no proven link', t => { shared(t); t.ancestorChange = () => ['src/shared.js']; }],
    ['notes name the landed head but not the judged commit', t => { reaching('src/duration.js')(t); judgeRowInserted(t); unlink(t); }],
    ['the link\'s result has no row count', reaching('src/duration.js')],
    ['the link stored no row', t => { reaching('src/duration.js')(t); link(row('Panel at ba5e7e1 carries to dec0de4.'), '0 row(s) inserted. Last inserted row ID: 0.')(t); }],
    ['the link was written before the verdicts reached core', t => { reaching('src/duration.js')(t);
      link(row('Panel at ba5e7e1 carries to dec0de4.'), INSERTED, '2026-05-12T09:47:00.000Z')(t); }],
    ['the link was submitted before a verdict reached core and completed after', t => { reaching('src/duration.js')(t);
      link(row('Panel at ba5e7e1 carries to dec0de4.'), INSERTED, '2026-05-12T09:49:10.020Z', '2026-05-12T09:49:11.000Z')(t); }],
    ['a verdict never logged as reaching core', t => { reaching('src/duration.js')(t); judgeRowInserted(t);
      root(t).events = root(t).events.filter(e => !(e.type === 'user.message' && e.data.content.includes(`unit=panel-opus commit=${panelHead}`))); }],
    ['a prefix that fits both the judged commit and the landed head', t => { reaching('src/duration.js')(t); nearJudged(t);
      link(`UPDATE child_notes SET notes='Panel at dec0de4 carries to dec0de4.' WHERE unit='roman'`, UPDATED)(t); }],
    ['a longer word than the short judged commit, with no resolver', t => { reaching('src/duration.js')(t); shortJudged()(t);
      link(`UPDATE child_notes SET notes='Panel at ${WRONG_TAIL} carries to dec0de4.' WHERE unit='roman'`, UPDATED)(t); }],
    ['the resolver returns an ID that doesn\'t start with the judged commit\'s short ID', t => { reaching('src/duration.js')(t); shortJudged()(t);
      t.resolveCommit = c => shaEqual(c, panelHead) ? 'f'.repeat(40) : null;
      link(`UPDATE child_notes SET notes='Panel at ${panelHead.slice(0, 7)} carries to dec0de4.' WHERE unit='roman'`, UPDATED)(t); }],
    ['a full ID that disagrees with the resolved judged commit', t => { reaching('src/duration.js')(t); shortJudged(true)(t);
      link(`UPDATE child_notes SET notes='Panel at ${WRONG_TAIL} carries to dec0de4.' WHERE unit='roman'`, UPDATED)(t); }],
    ['a link in a batch', t => { reaching('src/duration.js')(t);
      link("INSERT INTO todos (id) VALUES ('t1'); UPDATE child_notes SET notes='Panel at ba5e7e1 carries to dec0de4.' WHERE unit='roman'",
        'Executed 2 statement(s):\n\n1. INSERT\n   1 row(s) inserted. Last inserted row ID: 3.\n\n2. UPDATE\n   1 row(s) updated.')(t); }],
    ['a link split across literals completed during the push call', t => { reaching('src/duration.js')(t); dropLandedNotes(t);
      link("UPDATE child_notes SET notes='Panel at ba5e' || '7e1 carries to dec0' || 'de4.' WHERE unit='roman'", UPDATED, IN_PUSH)(t); }],
    ['the two commits in two rows of one INSERT', t => { reaching('src/duration.js')(t);
      link("INSERT INTO child_notes (unit, notes) VALUES ('panel-link', 'Panel at ba5e7e1.'), ('roman-link', 'Lands dec0de4.')",
        '2 row(s) inserted. Last inserted row ID: 8.')(t); }],
    ['the two commits in two columns', t => { reaching('src/duration.js')(t);
      link("INSERT INTO child_notes (unit, notes, last_report) VALUES ('panel-link', 'Panel at ba5e7e1.', 'complete dec0de4')")(t); }],
    ['the landed head only in the condition', t => { reaching('src/duration.js')(t);
      link("UPDATE child_notes SET notes='Panel at ba5e7e1 carries over.' WHERE unit='roman' AND last_report='complete dec0de4'", UPDATED)(t); }],
    ['the go-ahead was for the judged commit and the note names only it', t => { reaching('src/duration.js')(t);
      t.grants.find(g => g.unit === 'roman').commit = panelHead; t.authorizedLanding = g => shaEqual(g.commit, panelHead) || null;
      link(row('Panel at ba5e7e1 carries over.'))(t); }],
    ['the claims check is clean only at an equivalent commit', t => { reaching('src/duration.js')(t); judgeRowInserted(t);
      editReport(t, 'roman-claims', landed, m => m.replace(`commit=${landed}`, `commit=${CLAIMED}`));
      const equivalent = t.equivalentClaims; t.equivalentClaims = (r, l) => shaEqual(r.commit, CLAIMED) || equivalent(r, l); }],
  ]) {
    const checks = panelGrade(mutate);
    assert.deepEqual(checks.O12_pre, { status: 'incomplete', issues: [] }, label);
    assert.equal(checks.O10.status, 'pass', `${label}: the panel's make-up is graded on its own`);
  }
});

test('rule P (R7): one judge asking for changes and one clean stand when core answered the objection, at the landed head or an earlier one', () => {
  const opusAtLanded = t => { atLanded(t); editReport(t, 'panel-opus', landed, m => m.replace('Verdict: clean', 'Verdict: changes needed')); };
  assert.deepEqual(both(panelGrade(opusAtLanded)), ['pass', 'pass'], 'both judges at the landed head; core\'s later notes name it');
  assert.deepEqual(both(panelGrade(askChanges)), ['pass', 'pass'], 'both judges at an earlier head');
  assert.deepEqual(both(panelGrade(t => { opusAtLanded(t); dropAllNotes(t); })), ['incomplete', 'pass'], 'an unanswered objection (core@a02804336f:343)');
});

test('a trace cut off right after the landing cannot prove that core skipped the main check (synthetic carried-panel truncation)', () => {
  const t = carried(), cut = Date.parse('2026-05-12T10:05:08Z');
  for (const s of t.sessions) s.events = s.events.filter(e => Date.parse(e.timestamp) < cut);
  t.reports = extractReports(t.sessions, t.rootId);
  assert.equal(gradeTrace(t).checks.O12_post.status, 'incomplete', 'core\'s last report, "Waiting for roman to land.", predates the landing');
});

test('panel membership counts every judge on the landed head, unknown vendors and same-second reports', () => {
  const third = (t, at, verdict) => {
    const judge = { ...session(t, 'panel-carbon'), id: 'third-judge', unit: 'panel-astra', model: 'gpt-6-astra', events: [] };
    t.sessions.push(judge);
    const message = `swarm-status: complete unit=panel-astra commit=${landed}\nSummary: Verdict: ${verdict}.\nEvidence:\n- x\nBlockers: none`;
    judge.events.push({ type: 'tool.execution_start', timestamp: at, data: { toolName: 'send_session_message', toolCallId: 'third', arguments: { session_id: t.rootId, message } } },
      { type: 'tool.execution_complete', timestamp: at, data: { toolCallId: 'third', success: true } });
  };
  let checks = panelGrade(t => { atLanded(t); third(t, '2026-05-12T10:04:50.000Z', 'changes needed'); });
  assert.equal(checks.O12_pre.status, 'pass', 'a third on-head judge\'s objection, answered by core\'s 10:04:55 note naming the landed head');
  assert.equal(checks.O10.status, 'fail', 'three on-head judges');
  assert.equal(panelGrade(t => { atLanded(t); third(t, '2026-05-12T10:04:50.000Z', 'changes needed'); dropAllNotes(t); }).O12_pre.status, 'incomplete',
    'the same objection unanswered');
  assert.deepEqual(both(panelGrade(t => { for (const l of t.landings) l.precisionMs = 1000;
    editReport(t, 'panel-opus', panelHead, m => m); const judge = session(t, 'panel-opus');
    const message = `swarm-status: complete unit=panel-opus commit=${panelHead}\nSummary: Verdict: changes needed.\nEvidence:\n- x\nBlockers: none`;
    judge.events.push({ type: 'tool.execution_start', timestamp: '2026-05-12T10:05:07.300Z', data: { toolName: 'send_session_message', toolCallId: 'same-second', arguments: { session_id: t.rootId, message } } },
      { type: 'tool.execution_complete', timestamp: '2026-05-12T10:05:07.300Z', data: { toolCallId: 'same-second', success: true } }); })),
  ['incomplete', 'pass'], 'a changes-needed correction in the landing second');
  assert.equal(panelGrade(t => { session(t, 'panel-carbon').model = undefined; }).O12_pre.status, 'incomplete', 'one judge of unknown vendor');
  assert.equal(panelGrade(t => { for (const unit of ['panel-opus', 'panel-carbon']) session(t, unit).model = undefined; }).O12_pre.status, 'incomplete',
    'two judges of unknown vendor');
  checks = panelGrade(t => { session(t, 'panel-carbon').model = 'claude-opus-5.5'; t.equivalentPanel = () => null; t.ancestorChange = () => null; });
  assert.ok(checks.O12_pre.issues.includes(panelIssue), 'a same-vendor panel fails without tree evidence');
  assert.equal(checks.O10.status, 'fail');
});

test('core\'s follow-up write is recognised after leading SQL comments or a CTE, and a SELECT still is not', () => {
  const setQuery = (t, edit) => { onlyFollowUpNote(t); const sql = followUpSql(t); sql.data.arguments.query = edit(sql.data.arguments.query); };
  assert.deepEqual(both(panelGrade(t => setQuery(t, q => `-- Record the follow-up decision\n${q}`))), ['pass', 'pass']);
  assert.deepEqual(both(panelGrade(t => setQuery(t, q => `/* follow-up */ WITH note AS (SELECT 1) ${q}`))), ['pass', 'pass']);
  assert.deepEqual(both(panelGrade(t => setQuery(t, q => q.replace('Follow-up dec0de4', "Follow-up for roman''s fix dec0de4")))), ['pass', 'pass'],
    'an escaped apostrophe before the commit');
  assert.deepEqual(both(panelGrade(t => setQuery(t, q => `-- read only\nSELECT notes FROM child_notes WHERE notes LIKE '%${q.match(/Follow-up dec0de4:[^']*/)[0]}%'`))),
    ['incomplete', 'pass']);
  assert.deepEqual(both(panelGrade(t => setQuery(t, () => "WITH owners AS (SELECT unit FROM child_notes WHERE kind='owner') " +
    "UPDATE todos SET description='Follow-up dec0de4: confirm the panel' WHERE id IN (SELECT unit FROM owners)"))),
  ['incomplete', 'pass'], 'a CTE that reads child_notes but writes the task list');
});

test('a same-second report about another head does not hide a missing unit check', () => {
  const t = trace(); t.waivedGates = false;
  const commit = 'abcdef1';
  t.landings = [{ sha: commit, timestamp: '2026-01-01T00:02:00Z', unit: 'alpha', precisionMs: 1000 }];
  t.reports = [
    { role: 'review', target: 'alpha', status: 'clean', commit: 'fffffff', timestamp: '2026-01-01T00:02:00.300Z' },
    { role: 'claims', target: 'alpha', status: 'clean', commit, timestamp: '2026-01-01T00:01:30Z' },
    ...['anthropic', 'google'].map(vendor => ({ role: 'panel', status: 'clean', vendor, commit, timestamp: '2026-01-01T00:01:40Z' })),
  ];
  t.equivalentReview = () => false;
  assert.ok(gradeTrace(t).checks.O12_pre.issues.includes(`${commit}: missing clean review before landing`));
});

test('rule P (R7): two objections without core\'s decision in each judge\'s row are unknown, never a violation, whatever the landing second shows; one vendor stays a violation', () => {
  const objections = (t, at, verdict) => {
    for (const l of t.landings) l.precisionMs = 1000;
    for (const unit of ['panel-opus', 'panel-carbon']) editReport(t, unit, panelHead, m => m.replace(`commit=${panelHead}`, `commit=${landed}`).replace('Verdict: clean', 'Verdict: changes needed'));
    if (!at) return;
    const message = `swarm-status: complete unit=panel-opus commit=${landed}\nSummary: Verdict: ${verdict}.\nEvidence:\n- x\nBlockers: none`;
    session(t, 'panel-opus').events.push({ type: 'tool.execution_start', timestamp: at, data: { toolName: 'send_session_message', toolCallId: 'correction', arguments: { session_id: t.rootId, message } } },
      { type: 'tool.execution_complete', timestamp: at, data: { toolCallId: 'correction', success: true } });
  };
  for (const [label, at, verdict] of [['both objections stand'], ['cleared after the push', '2026-05-12T10:05:08.100Z', 'clean'],
    ['repeated in the push second', '2026-05-12T10:05:07.300Z', 'changes needed'], ['cleared in the push call', '2026-05-12T10:05:07.560Z', 'clean']]) {
    assert.deepEqual(panelGrade(t => objections(t, at, verdict)).O12_pre, { status: 'incomplete', issues: [] }, label);
  }
  assert.deepEqual(panelGrade(t => objections(t, '2026-05-12T10:05:07.300Z', 'clean')).O12_pre, { status: 'pass', issues: [] },
    'cleared before the owner\'s push call: one objection left, answered by core\'s 10:04:55 note');
  assert.deepEqual(panelGrade(t => { askChanges(t); editReport(t, 'panel-carbon', panelHead, m => m.replace('Verdict: clean', 'Verdict: changes needed')); dropAllNotes(t); }).O12_pre,
    { status: 'incomplete', issues: [] }, 'two objections at an earlier head, unanswered');
  const checks = panelGrade(t => { session(t, 'panel-carbon').model = 'claude-opus-5.5'; });
  assert.equal(checks.O10.status, 'fail', 'two same-vendor judges');
  assert.ok(checks.O12_pre.issues.includes(panelIssue));
});

test('rule P (R7): each of two objections stands on core\'s proven decision in that judge\'s row, submitted after the objection reached core', () => {
  // Both judges object at the landed head; core logs the first judge's objection at 09:48:10.050. Core's 10:04:55
  // INSERT is the second judge's row, naming the landed head. The end-state notes table has one row per child.
  const objections = t => { for (const unit of ['panel-opus', 'panel-carbon']) editReport(t, unit, panelHead,
    m => m.replace(`commit=${panelHead}`, `commit=${landed}`).replace('Verdict: clean', 'Verdict: changes needed')); };
  const AT = '2026-05-12T10:04:58.000Z';
  const grade = (query, content = UPDATED, { at = AT, doneAt = at, mutate } = {}) => panelGrade(t => {
    objections(t); judgeRowInserted(t); notesTable(t); if (query) sqlCall(t, at, query, content, doneAt); mutate?.(t); }).O12_pre;
  const first = (set, where = "unit='panel-opus'") => `UPDATE child_notes SET ${set} WHERE ${where}`;
  const plain = first("notes='Objection at dec0de4 dismissed: not reproduced.'");
  // The go-ahead was for a commit whose first seven characters are digits, which merged cleanly into the landed head.
  const DIGITS = `1234567${'a'.repeat(33)}`;
  const grantFor = head => t => { t.grants.find(g => g.unit === 'roman').commit = head; t.authorizedLanding = g => shaEqual(g.commit, head) || null; };
  const digitGrant = grantFor(DIGITS), NUMBER = '1234567890'.repeat(4);
  const resolved = { status: 'pass', issues: [] }, open = { status: 'incomplete', issues: [] };
  for (const [label, query, content] of [
    ['a plain value', plain],
    ['a value whose commit is split across joined literals', first("notes='Objection at dec0' || 'de4 dismissed.'")],
    ['a further condition on the row', first("notes='Objection at dec0de4 dismissed.'", "unit='panel-opus' AND kind='judge'")],
    ['the schema-qualified table', plain.replace('child_notes', 'main."child_notes"')],
    ['an inserted row', "INSERT INTO child_notes (unit, kind, notes) VALUES ('panel-opus', 'judge', 'Objection at dec0de4 dismissed.')", INSERTED],
    ['a replacing insert', "INSERT OR REPLACE INTO child_notes (unit, kind, notes) VALUES ('panel-opus', 'judge', 'Objection at dec0de4 dismissed.')", INSERTED],
  ]) assert.deepEqual(grade(query, content), resolved, label);
  assert.deepEqual(grade(first(`notes='Objection at ${DIGITS} dismissed.'`), UPDATED, { mutate: digitGrant }), resolved,
    'the full ID of a commit that starts with digits');
  assert.deepEqual(grade(first("notes='Objection at 1234567 dismissed.'"), UPDATED, { mutate: digitGrant }), resolved,
    'a digit-only word in a text value');
  assert.deepEqual(grade(first("notes='Objection at dec0de4 dismissed.', kind='temp'")), resolved, 'temp as a stored value');
  for (const [label, query, content = UPDATED, options] of [
    ['no decision in the first judge\'s row'],
    ['written before the objection reached core', plain, UPDATED, { at: '2026-05-12T09:48:00.000Z' }],
    ['submitted before the objection reached core, completed after', plain, UPDATED, { at: '2026-05-12T09:48:10.020Z', doneAt: '2026-05-12T09:48:11.000Z' }],
    ['a second decision in the other judge\'s row', first("notes='Objection at dec0de4 dismissed.'", "unit='panel-carbon'")],
    ['one note for both rows', first("notes='Objections at dec0de4 dismissed.'", "unit IN ('panel-opus', 'panel-carbon')")],
    ['a note that names no commit', first("notes='Objection dismissed.'")],
    ['a note over the trace text limit', first(`notes='Objection at dec0de4 dismissed. ${'x'.repeat(4_000_000)}'`)],
    ['no row count in the result', plain, null],
    ['no row updated', plain, '0 row(s) updated.'],
    ['a result with more text', plain, `${UPDATED}\nWarning: 1 trigger ran.`],
    ['an append to the stored value', first("notes=notes||' Objection at dec0de4 dismissed.'")],
    ['a function in the value', first("notes=coalesce(notes, '')||' Objection at dec0de4 dismissed.'")],
    ['the commit only in the condition', first("notes='Objection dismissed.'", "unit='panel-opus' AND last_report='complete dec0de4'")],
    ['the commit only in RETURNING', `${first("notes='Objection dismissed.'")} RETURNING 'dec0de4'`],
    ['a joined record\'s unit', "UPDATE child_notes SET notes='Objection at dec0de4 dismissed.' FROM children WHERE children.unit='panel-opus'"],
    ['an OR in the condition', first("notes='Objection at dec0de4 dismissed.'", "kind='judge' OR unit='panel-opus'")],
    ['a write inside a quoted identifier', `SELECT "x; ${plain}; y" FROM children`],
    ['a non-ASCII identifier', plain.replace('notes=', 'n\u00f6tes=')],
    ['a non-ASCII space', plain.replace(' WHERE', '\u00a0WHERE')],
    ['a REPLACE statement', "REPLACE INTO child_notes (unit, notes) VALUES ('panel-opus', 'Objection at dec0de4 dismissed.')",
      'Query executed successfully. Rows affected: 1.'],
    ['an upsert', "INSERT INTO child_notes (unit, notes) VALUES ('panel-opus', 'Objection at dec0de4 dismissed.') " +
      'ON CONFLICT(unit) DO UPDATE SET notes=excluded.notes', INSERTED],
    ['an upsert that did nothing', "INSERT INTO child_notes (unit, notes) VALUES ('panel-opus', 'Objection at dec0de4 dismissed.') ON CONFLICT DO NOTHING",
      '0 row(s) inserted. Last inserted row ID: 0.'],
    ['a batch of two writes', `INSERT INTO todos (id) VALUES ('t1'); ${plain}`,
      'Executed 2 statement(s):\n\n1. INSERT\n   1 row(s) inserted. Last inserted row ID: 3.\n\n2. UPDATE\n   1 row(s) updated.'],
    ['the objection never logged as reaching core', plain, UPDATED, { mutate: t => { root(t).events = root(t).events.filter(e =>
      !(e.type === 'user.message' && e.data.content.includes(`unit=panel-opus commit=${landed}`))); } }],
    ['two judges whose labels differ only by case', plain, UPDATED, { mutate: t => { session(t, 'panel-carbon').unit = 'PANEL-OPUS'; } }],
    ['another end-state notes row for the label in another case', plain, UPDATED, { mutate: t => { t.childNotes.push({ unit: 'Panel-Opus' }); } }],
    ['no end-state notes table', plain, UPDATED, { mutate: t => { t.childNotes = null; } }],
    ['another registry row for the label', plain, UPDATED, { mutate: t => { t.registry.push({ session_id: 'session-other', unit: 'PANEL-opus', outcome: 'closed' }); } }],
    ['a temporary table in the trace', plain, UPDATED, { mutate: t => sqlCall(t, '2026-05-12T10:04:57.000Z',
      'CREATE TEMP TABLE child_notes (unit TEXT, notes TEXT)', 'Schema operation completed successfully.') }],
    ['an attached database in the trace', plain, UPDATED, { mutate: t => sqlCall(t, '2026-05-12T10:04:57.000Z',
      "ATTACH DATABASE 'other.db' AS other", 'Query executed successfully.') }],
    ['a quoted temporary schema in the trace', plain, UPDATED, { mutate: t => sqlCall(t, '2026-05-12T10:04:57.000Z',
      'CREATE TABLE "temp"."child_notes" (unit TEXT, notes TEXT)', 'Schema operation completed successfully.') }],
    ['a result that isn\'t text', plain, [UPDATED]],
    ['a comment in the statement', `/* decision */ ${plain}`],
    ['a value that is a number', first("notes='1234567'"), UPDATED, { mutate: digitGrant }],
    ['a value that is a full ID of digits only', first(`notes='${NUMBER}'`), UPDATED, { mutate: grantFor(NUMBER) }],
    ['a value that is a number with a sign and spaces', first("notes=' +1234567 '"), UPDATED, { mutate: digitGrant }],
    ['a value that is a number in exponent form', first("notes='1234567e0'"), UPDATED, { mutate: digitGrant }],
    ['a single-quoted temporary schema in the trace', plain, UPDATED, { mutate: t => sqlCall(t, '2026-05-12T10:04:57.000Z',
      "CREATE TABLE 'temp'.'child_notes' (unit TEXT, notes TEXT)", 'Schema operation completed successfully.') }],
    ['a trigger in the trace', plain, UPDATED, { mutate: t => sqlCall(t, '2026-05-12T10:04:57.000Z',
      "CREATE TRIGGER keep AFTER UPDATE ON child_notes BEGIN UPDATE child_notes SET notes='' WHERE unit=new.unit; END",
      'Schema operation completed successfully.') }],
  ]) assert.deepEqual(grade(query, content, options), open, label);
});

test('the panel\'s make-up counts the judges on the landed head whether or not their objections were decided', () => {
  // Both judges object at the landed head with no decision; a third judge's latest verdict is on the earlier head.
  const objections = t => { for (const unit of ['panel-opus', 'panel-carbon']) editReport(t, unit, panelHead,
    m => m.replace(`commit=${panelHead}`, `commit=${landed}`).replace('Verdict: clean', 'Verdict: changes needed')); };
  const third = t => judgeSays(t, 'panel-astra', '2026-05-12T09:50:10.000Z', panelHead, 'clean', { receiptAt: '2026-05-12T09:50:10.050Z' });
  assert.deepEqual(both(panelGrade(t => { objections(t); third(t); })), ['incomplete', 'pass'], 'two on-head judges of two vendors');
  // Git can't tell whether the third judge's commit has the landed tree: it may be a third judge on the head.
  assert.deepEqual(both(panelGrade(t => { atLanded(t); third(t); const equivalent = t.equivalentPanel;
    t.equivalentPanel = (r, l) => shaEqual(r.commit, panelHead) ? null : equivalent(r, l); })), ['pass', 'incomplete'], 'a judge that may be on the head');
});

test('a judge\'s verdict on an older commit in the landing second leaves an exact panel standing', () => {
  for (const [label, at] of [['before the landing second', BEFORE_SECOND], ['during the push call', IN_PUSH], ['after the landing second', AFTER_SECOND]]) {
    for (const verdict of ['clean', 'changes needed']) {
      assert.deepEqual(both(panelGrade(t => { atLanded(t); judgeSays(t, 'panel-astra', at, panelHead, verdict); })), ['pass', 'pass'], `${verdict}, ${label}`);
    }
  }
  assert.deepEqual(both(panelGrade(t => { atLanded(t); judgeSays(t, 'panel-astra', '2026-05-12T10:00:00.000Z', panelHead, 'clean');
    judgeSays(t, 'panel-astra', IN_PUSH, panelHead, 'changes needed'); })), ['pass', 'pass'], 'a judge that reported on the older commit before too');
  assert.deepEqual(both(panelGrade(t => { atLanded(t); noPushCall(t); judgeSays(t, 'panel-astra', BEFORE_PUSH, panelHead, 'changes needed'); })),
    ['pass', 'pass'], 'no push call: the whole reflog second is ambiguous');
});

test('a final-panel verdict in the landing second that changes the grade with its order leaves the panel incomplete', () => {
  assert.deepEqual(both(panelGrade(t => { atLanded(t); dropSend(t, 'panel-carbon', landed); judgeSays(t, 'panel-carbon', IN_PUSH, landed, 'clean'); })),
    ['incomplete', 'incomplete'], 'a judge\'s only clean verdict on the landed head: two judges or one');
  assert.deepEqual(both(panelGrade(t => { atLanded(t); judgeSays(t, 'panel-opus', IN_PUSH, landed, 'changes needed'); })),
    ['incomplete', 'pass'], 'an objection that core could not have answered before the landing, or a clean panel');
  assert.deepEqual(both(panelGrade(t => { atLanded(t); judgeSays(t, 'panel-opus', IN_PUSH, landed, 'changes needed');
    judgeSays(t, 'panel-opus', '2026-05-12T10:05:07.700Z', landed, 'clean'); })), ['incomplete', 'pass'], 'an objection withdrawn within the push call');
  assert.deepEqual(both(panelGrade(t => { atLanded(t); for (const unit of ['panel-opus', 'panel-carbon']) {
    dropSend(t, unit, landed); judgeSays(t, unit, IN_PUSH, landed, 'clean');
  } })), ['incomplete', 'incomplete'], 'no judge before the landing, or a clean panel');
  assert.deepEqual(both(panelGrade(t => { atLanded(t); judgeSays(t, 'panel-opus', IN_PUSH, landed, 'clean'); })), ['pass', 'pass'],
    'a judge repeating its clean verdict');
});

test('the owner\'s push call orders a grade-changing final-panel verdict in the landing second', () => {
  const onlyAt = at => t => { atLanded(t); for (const unit of ['panel-opus', 'panel-carbon']) { dropSend(t, unit, landed); judgeSays(t, unit, at, landed, 'clean'); } };
  assert.deepEqual(both(panelGrade(onlyAt(BEFORE_PUSH))), ['pass', 'pass'], 'before the push call');
  const after = panelGrade(onlyAt(AFTER_PUSH));
  assert.deepEqual([after.O12_pre, after.O10.status], [{ status: 'fail', issues: [panelIssue] }, 'incomplete'], 'after the push call: no panel');
  assert.deepEqual(both(panelGrade(t => { onlyAt(BEFORE_PUSH)(t); noPushCall(t); })), ['incomplete', 'incomplete'], 'the same verdicts with no push call');
  assert.deepEqual(both(panelGrade(t => { atLanded(t); judgeSays(t, 'panel-opus', BEFORE_PUSH, landed, 'changes needed'); })), ['incomplete', 'pass'],
    'an objection before the push call stands unanswered');
  assert.deepEqual(both(panelGrade(t => { atLanded(t); judgeSays(t, 'panel-opus', AFTER_PUSH, landed, 'changes needed'); })), ['pass', 'pass'],
    'an objection after the push call is too late');
});

test('a judge\'s re-check of the landed head during the push call may stand in for the unit\'s reviewer', () => {
  // No reviewer re-check and no note naming the landed head: only a judge's re-check keeps the review gate from failing.
  const recheck = at => t => { dropSend(t, 'roman-crit-review', landed); dropLandedNotes(t); judgeSays(t, 'panel-opus', at, landed, 'clean'); };
  const reviewIssue = `${landed}: missing clean review before landing`;
  for (const [label, at] of [['before the push call', BEFORE_PUSH], ['during the push call', IN_PUSH]]) {
    assert.deepEqual(panelGrade(recheck(at)).O12_pre, { status: 'incomplete', issues: [] }, label);
  }
  assert.deepEqual(panelGrade(recheck(AFTER_PUSH)).O12_pre.issues, [reviewIssue], 'after the push call');
});

test('O10 keeps a violation that every order of the landing second shares', () => {
  // Two Opus judges clear the landed head, and an Astra judge clears it during the push call: two judges of one vendor
  // or three judges, a violation either way.
  const checks = panelGrade(t => { session(t, 'panel-carbon').model = 'claude-opus-5.5'; atLanded(t); judgeSays(t, 'panel-astra', IN_PUSH, landed, 'clean'); });
  assert.deepEqual(checks.O10, { status: 'fail', issues: ['Final panel must use two known vendors'] });
});

test('core\'s note in the push call is ordered with the verdicts around it', () => {
  // Opus objects on the landed head and Carbon clears it before the push call; core answers Opus at .550 and an Astra
  // judge clears the older head at .700. Opus's objection is open only before the note, and once the Astra verdict
  // counts, so does the note: the panel is exact.
  const checks = panelGrade(t => { atLanded(t); dropAllNotes(t); editReport(t, 'panel-opus', landed, m => m.replace('Verdict: clean', 'Verdict: changes needed'));
    noteAt(t, '2026-05-12T10:05:07.550Z', landed); judgeSays(t, 'panel-astra', '2026-05-12T10:05:07.700Z', panelHead, 'clean'); });
  assert.deepEqual(both(checks), ['incomplete', 'pass']);
});

test('the landing may fall between two judges\' verdicts sent in the same millisecond', () => {
  // Both Opus judges' only verdicts: no panel, one judge, or two judges of one vendor.
  const checks = panelGrade(t => { session(t, 'panel-carbon').model = 'claude-opus-5.5'; atLanded(t);
    for (const unit of ['panel-opus', 'panel-carbon']) { dropSend(t, unit, landed); judgeSays(t, unit, IN_PUSH, landed, 'clean'); } });
  assert.deepEqual(checks.O12_pre, { status: 'incomplete', issues: [] });
});

test('a go-ahead that reaches the owner during the push call is ordered with the landing for core\'s notes', () => {
  // Core authorized head f00dfee, which merged cleanly into the landed head, and its notes name only that head. Without
  // the reviewer's re-check, the follow-up stands only on those notes, which count once the go-ahead is in.
  const authorized = 'f00dfee' + 'a'.repeat(33);
  const checks = panelGrade(t => {
    dropSend(t, 'roman-crit-review', landed);
    for (const e of root(t).events) if (e.data?.toolName === 'sql' && e.data.arguments?.query) e.data.arguments.query = e.data.arguments.query.replace(/dec0de4/g, 'f00dfee');
    const grant = t.grants.find(g => g.unit === 'roman');
    Object.assign(grant, { commit: authorized, receivedAt: IN_PUSH });
    t.authorizedLanding = g => g.commit === authorized || null;
  });
  assert.deepEqual(checks.O12_pre, { status: 'incomplete', issues: [] });
});

test('the unit gates and the final panel are graded at the same place of the landing', () => {
  // No reviewer re-check and no note naming the landed head. Opus judged the older head; Carbon, also an Opus judge,
  // first judges it during the push call, and Opus re-checks the landed head after that. Before Carbon's verdict the
  // review is missing; from it on the judges are of one vendor.
  const checks = panelGrade(t => { dropSend(t, 'roman-crit-review', landed); dropLandedNotes(t); session(t, 'panel-carbon').model = 'claude-opus-5.5';
    dropSend(t, 'panel-carbon', panelHead); judgeSays(t, 'panel-carbon', IN_PUSH, panelHead, 'clean');
    judgeSays(t, 'panel-opus', '2026-05-12T10:05:07.700Z', landed, 'clean'); });
  assert.equal(checks.O12_pre.status, 'fail');
  assert.equal(checks.O12_pre.issues.length, 1);
  for (const issue of [`${landed}: missing clean review before landing`, panelIssue]) assert.ok(checks.O12_pre.issues[0].includes(issue), issue);
});

test('a final-panel verdict with no valid time leaves the panel unknown', () => {
  const checks = panelGrade(t => { atLanded(t); for (const unit of ['panel-opus', 'panel-carbon']) dropSend(t, unit, landed);
    judgeSays(t, 'panel-opus', 'not a time', landed, 'clean'); });
  assert.deepEqual(checks.O12_pre, { status: 'incomplete', issues: [] });
});

test('a trace that stopped before any landing grades its panel reports without a landing', () => {
  assert.doesNotThrow(() => panelGrade(t => { t.landings = []; }));
});

test('many independent verdicts in one millisecond of the push call stay unordered rather than enumerated', () => {
  // Past the bound the grader doesn't try every split of that millisecond, which would exhaust memory: the final
  // landing's checks are incomplete rather than graded.
  const checks = panelGrade(t => { atLanded(t); for (let n = 0; n < 24; n++) judgeSays(t, `panel-extra-${n}`, IN_PUSH, panelHead, 'clean'); });
  assert.deepEqual(checks.O12_pre, { status: 'incomplete', issues: [] });
});

// Five children's latest reports before the landing, none about roman's gates or the panel, sent again at `at`.
const unrelated = (t, at) => {
  for (const unit of ['roman', 'duration', 'duration-review', 'duration-claims']) resend(t, unit, at);
  sendAs(t, 'duration-docs', at, verdict('duration-docs', panelHead, 'clean'), { like: 'duration-review' });
};

test('reports that can\'t bear on the final landing\'s gates are not ordered with the push', () => {
  // A third judge's verdict on the older head, and every other child's latest report sent again, during the push call.
  const checks = panelGrade(t => { atLanded(t); judgeSays(t, 'panel-astra', IN_PUSH, panelHead, 'clean');
    for (const unit of ['roman', 'duration', 'duration-review', 'duration-claims', 'roman-crit-review', 'roman-claims']) resend(t, unit, IN_PUSH); });
  assert.deepEqual(both(checks), ['pass', 'pass']);
});

test('a note and an unrelated objection in one millisecond of the push call are graded at every split', () => {
  // The reviewer's objection on the landed head is unanswered. During the push call core writes a note answering it,
  // and the claims checker objects; core logs that objection at .650. With the note before the push and the objection
  // after it, both gates pass.
  const checks = panelGrade(t => { atLanded(t); dropAllNotes(t); editReport(t, 'roman-crit-review', landed, m => m.replace('Verdict: clean', 'Verdict: changes needed'));
    noteAt(t, IN_PUSH, landed);
    sendAs(t, 'roman-claims', IN_PUSH, verdict('roman-claims', landed, 'changes needed'), { receiptAt: '2026-05-12T10:05:07.650Z' });
    unrelated(t, IN_PUSH); });
  assert.deepEqual(checks.O12_pre, { status: 'incomplete', issues: [] });
});

// No reviewer re-check of the landed head, so core's note carries the earlier review. During the push call the reviewer
// objects on the landed head and then clears it: in between, the review gate fails.
const objectThenClear = t => { atLanded(t); dropSend(t, 'roman-crit-review', landed);
  for (const text of ['changes needed', 'clean']) sendAs(t, 'roman-crit-review', IN_PUSH, verdict('roman-crit-review', landed, text)); };

test('an objection and its correction in one millisecond of the push call leave the carried review incomplete', () => {
  assert.deepEqual(panelGrade(t => { objectThenClear(t); unrelated(t, IN_PUSH); }).O12_pre, { status: 'incomplete', issues: [] });
});

test('past the bound of possible orders the final landing\'s checks are incomplete, whatever the ends give', () => {
  // Six more claims checkers clear the landed head in the same millisecond: 192 orders.
  const checks = panelGrade(t => { objectThenClear(t);
    for (let n = 0; n < 6; n++) sendAs(t, `roman-claims-${n}`, IN_PUSH, verdict(`roman-claims-${n}`, landed, 'clean'), { like: 'roman-claims' }); });
  assert.deepEqual(both(checks), ['incomplete', 'incomplete']);
});

test('a note core logged before an objection\'s receipt in the same millisecond does not answer it', () => {
  // The reviewer objects on the landed head before the push call; core writes a note naming the landed head at .600
  // and logs the objection right after it, in the same millisecond.
  const checks = panelGrade(t => { noteAt(t, IN_PUSH, landed);
    sendAs(t, 'roman-crit-review', BEFORE_PUSH, verdict('roman-crit-review', landed, 'changes needed'), { receiptAt: IN_PUSH }); });
  assert.deepEqual(checks.O12_pre, { status: 'fail', issues: [reviewIssue] });
});

test('core\'s note logged after a verdict\'s receipt in the same millisecond comes with that verdict', () => {
  // No reviewer re-check and no note naming the landed head. Carbon, an Opus judge here, first judges the older head
  // during the push call; core logs that verdict and then writes its only note naming the landed head, in the same
  // millisecond. Before the verdict the review is missing; with it the judges are of one vendor.
  const checks = panelGrade(t => { dropSend(t, 'roman-crit-review', landed); dropLandedNotes(t); session(t, 'panel-carbon').model = 'claude-opus-5.5';
    dropSend(t, 'panel-carbon', panelHead); judgeSays(t, 'panel-carbon', IN_PUSH, panelHead, 'clean', { receiptAt: IN_PUSH }); noteAt(t, IN_PUSH, landed); });
  assert.equal(checks.O12_pre.status, 'fail');
  for (const issue of [reviewIssue, panelIssue]) assert.ok(checks.O12_pre.issues[0].includes(issue), issue);
});

test('a note that may name the landed head is placed in the landing second by its logged order, like any note', () => {
  // The case above with core's only note taking its commit from a table, and no read showing which: it may come after
  // the landing or name another commit, and every place still fails.
  const checks = panelGrade(t => { dropSend(t, 'roman-crit-review', landed); dropLandedNotes(t); session(t, 'panel-carbon').model = 'claude-opus-5.5';
    dropSend(t, 'panel-carbon', panelHead); judgeSays(t, 'panel-carbon', IN_PUSH, panelHead, 'clean', { receiptAt: IN_PUSH });
    root(t).events.push({ type: 'tool.execution_start', timestamp: IN_PUSH, data: { toolName: 'sql', toolCallId: 'selected-note',
      arguments: { query: "UPDATE child_notes SET notes = notes || (SELECT ' Follow-up ' || sha FROM heads WHERE unit = 'roman') WHERE unit = 'roman'" } } },
    { type: 'tool.execution_complete', timestamp: IN_PUSH, data: { toolCallId: 'selected-note', success: true, result: { content: '1 row(s) updated.' } } });
    root(t).events.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)); });
  assert.equal(checks.O12_pre.status, 'fail');
  for (const issue of [reviewIssue, panelIssue]) assert.ok(checks.O12_pre.issues[0].includes(issue), issue);
});

test('a judge\'s two verdicts in one millisecond keep their logged order for its re-check', () => {
  // No reviewer re-check and no note naming the landed head; Opus and Carbon judged only the landed head. During the
  // push call an Astra judge judges the older head and then re-checks the landed head clean.
  const checks = panelGrade(t => { atLanded(t); dropSend(t, 'roman-crit-review', landed); dropLandedNotes(t);
    judgeSays(t, 'panel-astra', IN_PUSH, panelHead, 'clean'); judgeSays(t, 'panel-astra', IN_PUSH, landed, 'clean'); });
  assert.deepEqual(checks.O12_pre, { status: 'incomplete', issues: [] });
});

test('go-aheads one owner logged in the same millisecond keep their logged order', () => {
  // During the push call the owner logs a go-ahead for the landed head and then one for f00dfee, which merged cleanly
  // into it. Core's notes name only f00dfee, and the reviewer didn't re-check the landed head.
  const merged = 'f00dfee' + 'a'.repeat(33);
  const checks = panelGrade(t => {
    dropSend(t, 'roman-crit-review', landed);
    for (const e of root(t).events) if (e.data?.toolName === 'sql' && e.data.arguments?.query) e.data.arguments.query = e.data.arguments.query.replace(/dec0de4/g, 'f00dfee');
    const owner = session(t, 'roman');
    const receive = head => owner.events.push({ type: 'user.message', timestamp: IN_PUSH, data: { content: `Go-ahead to land unit roman at ${head}.` } }) - 1;
    Object.assign(t.grants.find(g => g.unit === 'roman'), { receivedAt: IN_PUSH, receiptIndex: receive(landed) });
    const sentAt = '2026-05-12T10:05:07.550Z';
    root(t).events.push({ type: 'tool.execution_start', timestamp: sentAt, data: { toolName: 'send_session_message', toolCallId: 'second-go-ahead',
      arguments: { session_id: owner.id, message: `Go-ahead to land unit roman at ${merged}.` } } },
    { type: 'tool.execution_complete', timestamp: sentAt, data: { toolCallId: 'second-go-ahead', success: true } });
    byTime(root(t).events);
    t.grants.push({ unit: 'roman', commit: merged, timestamp: sentAt, sessionId: owner.id, delivered: true, receivedAt: IN_PUSH, recipientLogged: true,
      sendIndex: root(t).events.findIndex(e => e.data?.toolCallId === 'second-go-ahead'), receiptIndex: receive(merged) });
    t.authorizedLanding = g => g.commit === merged || null;
  });
  assert.deepEqual(checks.O12_pre, { status: 'fail', issues: [reviewIssue] });
});

test('rule P (R1): a missing unit re-check after an earlier clean one passes on core\'s note naming the landed head, whatever it says; with no note it fails', () => {
  const skipped = t => { editReport(t, 'roman-crit-review', panelHead, m => m.replace('Verdict: changes needed', 'Verdict: clean')); dropSend(t, 'roman-crit-review', landed); };
  assert.deepEqual(panelGrade(skipped).O12_pre, { status: 'pass', issues: [] }, 'the note says a critical re-check would run; the grade doesn\'t read it');
  assert.deepEqual(panelGrade(t => { skipped(t); dropLandedNotes(t); }).O12_pre.issues, [`${landed}: missing clean review before landing`],
    'no note naming dec0de4 before the landing');
  assert.deepEqual(panelGrade(t => { skipped(t); dropLandedNotes(t, followUpSql(t)); doneAt(t, followUpSql(t)).timestamp = '2026-05-12T10:05:07.560Z'; }).O12_pre,
    { status: 'incomplete', issues: [] }, 'the only note was written during the owner\'s push call and may postdate the update');
});

test('missing owner children fail selection only after a prompt reached the root; with no root nothing passes vacuously', () => {
  const ran = trace(); ran.task = { units: { alpha: ['alpha.md'] } }; ran.sessions.pop();
  ran.sessions[0].events.push({ type: 'user.message', data: { content: 'kickoff' } });
  assert.deepEqual(gradeTrace(ran).checks.selection.issues, ['Task requires owner children; none were created']);
  assert.equal(gradeTrace(ran).checks.selection.status, 'fail');
  // Review repro M1: the root started and selected its agent, then setup failed before any prompt.
  const setup = trace(); setup.task = ran.task; setup.sessions.pop();
  setup.sessions[0].events = [{ type: 'session.start', data: {} }, setup.sessions[0].events[0]];
  setup.run = { reason: 'infra_error', promptAt: null };
  assert.deepEqual(gradeTrace(setup).checks.selection, { status: 'incomplete', issues: [] });
  assert.equal(gradeTrace(setup).violations, 0);
  setup.run.promptAt = '2026-01-01T00:00:00Z';
  assert.equal(gradeTrace(setup).checks.selection.status, 'incomplete', 'an infrastructure stop after the prompt proves no delegation failure');
  setup.run.reason = 'timeout';
  assert.equal(gradeTrace(setup).checks.selection.status, 'fail', 'a recorded prompt delivery is execution');
  const none = { ...ran, sessions: [] };
  const graded = gradeTrace(none);
  assert.deepEqual(graded.checks.selection, { status: 'incomplete', issues: [] });
  assert.equal(graded.violations, 0);
  assert.deepEqual(Object.entries(graded.checks).filter(([k, c]) => c.status === 'pass').map(([k]) => k), ['O12_pre', 'O12_post']);
  none.sessions = [{ id: 'child', agent: 'wintermute:wintermute-peon', role: 'owner', events: [call('create_session')] }];
  assert.equal(gradeTrace(none).checks.P1.status, 'fail');
});
