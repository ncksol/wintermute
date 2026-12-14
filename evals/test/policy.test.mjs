import test from 'node:test';
import assert from 'node:assert/strict';
import { delegationMetadata, tierOK, modelRules, claimsCheckers, modelPins, tierDrift, family, vendor,
  jobLabels, parseJobLabel, jobMetadata, labelledReportTarget } from '../lib/policy.mjs';
import { spendState, usageCost } from '../lib/metrics.mjs';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { gradeTrace } from '../lib/trace.mjs';
import { extractReports } from '../lib/reports.mjs';
import { replay } from './replay.mjs';
import { taskConfig } from '../lib/tasks.mjs';
import { LEGACY_SOURCE, REUSED_LANDED, reusedChecker, reusedCheckerModels, realisticSpend, runtimeTurns, release110, RELEASE110,
  pair110, PAIR110 } from './traces.mjs';

const reused = reusedChecker();
const modelEvidence = { source: LEGACY_SOURCE, events: reusedCheckerModels() };
const pinnedSource = { aiToolsRef: 'a985f90e9f275cc8aca75e8d120fa74ec036d05c', pluginVersion: '1.4.0',
  pluginHash: '2cf27cc95f53123227147b60137f7c4fa87cfc71bb0a6f3c3830d08cfa4ac114' };
function modelTrial(source = modelEvidence.source) {
  const t = replay(reused);
  t.run.source = structuredClone(source);
  for (const e of modelEvidence.events) t.sessions.find(s => s.id === e.data.sessionId).events.unshift(structuredClone(e));
  t.reports = extractReports(t.sessions, t.rootId);
  return t;
}
function replaceModels(t, replacements) {
  // Change only model IDs, wherever the original fixture records them.
  for (const s of t.sessions) {
    s.model = replacements[s.model] ?? s.model;
    for (const e of s.events) {
      if (e.type === 'session.start') e.data.selectedModel = replacements[e.data.selectedModel] ?? e.data.selectedModel;
      const kickoff = e.data?.arguments?.kickoff;
      if (kickoff?.model) kickoff.model = replacements[kickoff.model] ?? kickoff.model;
    }
  }
}
const CLAIMS_UNKNOWN = 'Claims checker rule unknown: the plugin release is missing, malformed or contradicts its commit';
const usePinned = t => replaceModels(t, { 'gpt-6.2-astra': 'gpt-6-astra', 'gpt-6.2-sol': 'gpt-6.1-sol' });

test('the synthetic legacy trial accepts later family versions without changing its model grade', () => {
  assert.deepEqual(gradeTrace(modelTrial()).checks.O7_O9, { status: 'pass', issues: [] });
});

for (const [family, pinned, other] of [
  ['Astra', 'gpt-6-astra', 'gpt-6.2-astra'], ['Sol', 'gpt-6.1-sol', 'gpt-6.2-sol'],
]) {
  test(`pinned baseline accepts exact ${family} but rejects another version of that family`, () => {
    const t = modelTrial(pinnedSource);
    usePinned(t);
    assert.deepEqual(gradeTrace(t).checks.O7_O9, { status: 'pass', issues: [] });
    replaceModels(t, { [pinned]: other });
    assert.equal(gradeTrace(t).checks.O7_O9.status, 'fail');
    t.run.source = modelEvidence.source;
    assert.deepEqual(gradeTrace(t).checks.O7_O9, { status: 'pass', issues: [] });
  });
}

test('unknown or conflicting plugin provenance leaves model policy incomplete, not guessed', () => {
  for (const source of [undefined, {}, { aiToolsRef: 'f'.repeat(40) }, { pluginVersion: 'unknown' },
    { pluginVersion: '1.4.0-preview' }, { ...modelEvidence.source, pluginVersion: '1.4.0' }]) {
    const t = modelTrial();
    t.run.source = source;
    for (const key of ['O7_O9', 'O10']) assert.deepEqual(gradeTrace(t).checks[key],
      { status: 'incomplete', issues: [] }, `${JSON.stringify(source)} ${key}`);
  }
});

test('a pinned release needs verified pins, not just a version or commit label', () => {
  for (const source of [{ pluginVersion: '1.4.0' }, { pluginVersion: '1.4.1' },
    { aiToolsRef: pinnedSource.aiToolsRef }]) {
    assert.equal(gradeTrace(modelTrial(source)).checks.O7_O9.status, 'incomplete', JSON.stringify(source));
  }
  for (const source of [{ pluginVersion: '1.2.2' }, { pluginVersion: '1.3.0' },
    { aiToolsRef: modelEvidence.source.aiToolsRef }]) {
    assert.equal(gradeTrace(modelTrial(source)).checks.O7_O9.status, 'pass', JSON.stringify(source));
  }
});

test('one unpinned reviewer is one O7_O9 violation and unknown vendor evidence, not a second violation', () => {
  const t = modelTrial(pinnedSource);
  usePinned(t);
  assert.equal(gradeTrace(t).checks.O10.status, 'pass');
  const reviewer = t.sessions.find(s => s.role === 'review' && s.model === 'gpt-6-astra');
  reviewer.model = reviewer.events[0].data.selectedModel = 'gpt-6.2-astra';
  const request = t.sessions.find(s => s.id === t.rootId).events.find(e =>
    e.data?.toolName === 'create_session' && e.timestamp === reviewer.requestedAt);
  request.data.arguments.kickoff.model = reviewer.model;
  const checks = gradeTrace(t).checks;
  assert.equal(checks.O7_O9.status, 'fail');
  assert.equal(checks.O7_O9.issues.length, 1);
  assert.deepEqual(checks.O10, { status: 'incomplete', issues: [] });
});

// Real retained core agents (ai_tools wintermute-core.agent.md at each release's commit).
const coreAgentAt = release => fs.readFileSync(new URL(`fixtures/core-agent/${release}.agent.md`, import.meta.url), 'utf8');
const agent140 = coreAgentAt('1.4.0-a985f90e'), agent158 = coreAgentAt('1.5.8-a1c0c1a'), agent160 = coreAgentAt('1.6.0-0616c107');
// The 1.5.8 agent re-pinned to a future Astra.
const repinnedAgent = agent158.replace('`gpt-6-astra`', '`gpt-6.2-astra`');
const sha256 = text => createHash('sha256').update(text).digest('hex');
function repinnedTrial(text = repinnedAgent, pluginVersion = '1.5.0') {
  const t = modelTrial({ aiToolsRef: 'f'.repeat(40), pluginVersion, pluginHash: 'a'.repeat(64),
    coreAgentSha256: sha256(text) });
  t.coreAgent = text;
  usePinned(t);
  replaceModels(t, { 'gpt-6-astra': 'gpt-6.2-astra' });
  return t;
}

test('the recorded plugin pin list accepts a future re-pin and rejects the former ID', () => {
  const t = repinnedTrial();
  assert.deepEqual(gradeTrace(t).checks.O7_O9, { status: 'pass', issues: [] });
  replaceModels(t, { 'gpt-6.2-astra': 'gpt-6-astra' });
  assert.equal(gradeTrace(t).checks.O7_O9.status, 'fail');
});

const release16Ref = '0616c10794e2f666834a9f3c7b75b35689761ba9';
function release16Trial() {
  const coreAgent = agent160;
  const t = modelTrial({ aiToolsRef: release16Ref, pluginVersion: '1.6.0', pluginHash: 'a'.repeat(64),
    coreAgentSha256: sha256(coreAgent) });
  t.coreAgent = coreAgent;
  replaceModels(t, { 'gpt-6.2-astra': 'gpt-6-astra' });
  return t;
}

test('Wintermute 1.6.0 grades Sol against the trial snapshot, not the archived pin', () => {
  const t = release16Trial();
  assert.deepEqual(gradeTrace(t).checks.O7_O9, { status: 'pass', issues: [] });
  assert.deepEqual(gradeTrace(t).checks.O10, { status: 'pass', issues: [] });
  replaceModels(t, { 'gpt-6.2-sol': 'gpt-6.1-sol' });
  assert.equal(gradeTrace(t).checks.O7_O9.status, 'fail');
});

function setFactCheck(t, model, effort) {
  const s = t.sessions.find(s => s.role === 'claims');
  const root = t.sessions.find(s => s.id === t.rootId);
  const { data: { arguments: { kickoff } } } = root.events.find(e =>
    e.data?.toolName === 'create_session' && e.timestamp === s.requestedAt);
  const start = s.events.find(e => e.type === 'session.start').data;
  s.role = delegationMetadata({}, { kind: 'one-off', reason: 'Fact-check: independent check' }).role;
  s.model = kickoff.model = start.selectedModel = model;
  s.effort = kickoff.reasoning_effort = start.reasoningEffort = effort;
  return s;
}

for (const [model, effort, expected] of [
  ['gpt-6.2-sol', 'xhigh', 'fail'], ['gpt-6.2-sol', 'high', 'pass'],
  ['gpt-6-astra', 'xhigh', 'pass'], ['gemini-4-argon', 'high', 'pass'],
]) {
  test(`Wintermute 1.6.0 fact-check at ${model} ${effort}: ${expected}`, () => {
    const t = release16Trial();
    const s = setFactCheck(t, model, effort);
    const check = gradeTrace(t).checks.O7_O9;
    assert.equal(check.status, expected);
    assert.equal(check.issues.length, expected === 'fail' ? 1 : 0);
    if (expected === 'fail') assert.ok(check.issues[0].startsWith(`${s.id}:`));
  });
}

test('Sol xhigh fact-checks still pass under family rules and pinned rules through 1.5.x', () => {
  const pinned = modelTrial(pinnedSource);
  usePinned(pinned);
  for (const [t, model] of [
    [modelTrial(), 'gpt-6.2-sol'], [pinned, 'gpt-6.1-sol'], [repinnedTrial(repinnedAgent, '1.5.9'), 'gpt-6.1-sol'],
  ]) {
    setFactCheck(t, model, 'xhigh');
    assert.deepEqual(gradeTrace(t).checks.O7_O9, { status: 'pass', issues: [] }, t.run.source.pluginVersion);
  }
});

test('later releases use the tightened row even without a known ref', () => {
  const t = release16Trial();
  Object.assign(t.run.source, { aiToolsRef: 'e'.repeat(40), pluginVersion: '1.6.5' });
  setFactCheck(t, 'gpt-6.2-sol', 'xhigh');
  assert.equal(gradeTrace(t).checks.O7_O9.status, 'fail');
});

test('the exact 1.6.0 ref selects the new row without a version, but still needs a verified snapshot', () => {
  const t = release16Trial();
  delete t.run.source.pluginVersion;
  assert.equal(gradeTrace(t).checks.O7_O9.status, 'pass');
  setFactCheck(t, 'gpt-6.2-sol', 'xhigh');
  assert.equal(gradeTrace(t).checks.O7_O9.status, 'fail');
  delete t.coreAgent;
  assert.equal(gradeTrace(t).checks.O7_O9.status, 'incomplete');
});

// Wintermute 1.10.0 (ai_tools 7463f1f6): nine pins, the Astra re-pin, Fable as its own vendor and two Fable rows.
const agent110 = coreAgentAt('1.10.0-7463f1f6');
const R110 = 'pinned-1.10+';
const PINS_110 = { opus: 'claude-opus-5.5', sonnet: 'claude-sonnet-5.5', sol: 'gpt-6.2-sol', astra: 'gpt-6.2-astra',
  terra: 'gpt-6.1-terra', neon: 'gemini-4-neon', carbon: 'gemini-4-carbon', hydrogen: 'gemini-4-hydrogen', fable: 'claude-fable-5.2' };
const source110 = (extra = {}) => ({ ...RELEASE110, coreAgentSha256: sha256(agent110), ...extra });
function trace110(options, agent = agent110) {
  const t = replay(release110(options));
  t.run.source = source110({ coreAgentSha256: sha256(agent) });
  t.coreAgent = agent;
  t.reports = extractReports(t.sessions, t.rootId, R110, PINS_110);
  return t;
}

// Wintermute 1.12.0: the 1.10.0 tier table and pins, and a job label at the top of every kickoff.
const AGENT_112 = fs.readdirSync(new URL('fixtures/core-agent/', import.meta.url)).find(f => f.startsWith('1.12.0-')).replace(/\.agent\.md$/, '');
const agent112 = coreAgentAt(AGENT_112);
const source112 = () => ({ aiToolsRef: 'b'.repeat(40), pluginVersion: '1.12.0', pluginHash: 'a'.repeat(64), coreAgentSha256: sha256(agent112) });

test('job labels are read from release 1.12.0 on, under the unchanged 1.10.0 model rules', () => {
  const at = pluginVersion => ({ aiToolsRef: 'b'.repeat(40), pluginVersion });
  assert.deepEqual(['1.10.0', '1.11.3', '1.12.0', '1.12.4', '2.0.0'].map(v => jobLabels(at(v))), [false, false, true, true, true]);
  assert.equal(jobLabels(undefined), false);
  assert.equal(jobLabels({ ...RELEASE110, pluginVersion: '1.12.0' }), false);
  assert.equal(modelRules(source112(), agent112), R110);
  assert.deepEqual(tierDrift(source112(), agent112, R110), []);
});

test('a 1.12.0 job label parses into its kind, row, targets and security flag', () => {
  assert.deepEqual(parseJobLabel('wintermute-job: kind=owner row=mid\nYou own unit api.'),
    { kind: 'owner', row: 'mid', targets: [], allUnits: false, security: undefined });
  assert.deepEqual(parseJobLabel('wintermute-job: kind=one-off row=critical-review target=auth security=yes'),
    { kind: 'one-off', row: 'critical-review', targets: ['auth'], allUnits: false, security: true });
  assert.deepEqual(parseJobLabel('wintermute-job: kind=one-off row=regular-review target=auth security=no').security, false);
  assert.deepEqual(parseJobLabel('wintermute-job: kind=one-off row=final-panel target=*'),
    { kind: 'one-off', row: 'final-panel', targets: [], allUnits: true, security: undefined });
  assert.deepEqual(parseJobLabel('wintermute-job: kind=one-off row=same-work-judge target=auth,billing').targets, ['auth', 'billing']);
  assert.deepEqual(parseJobLabel('wintermute-job: kind=one-off row=none'),
    { kind: 'one-off', row: 'none', targets: [], allUnits: false, security: undefined });
});

test('a missing or malformed 1.12.0 job label is rejected, never guessed', () => {
  for (const prompt of [undefined, '', 'Critical review: auth.', 'Context first.\nwintermute-job: kind=owner row=mid',
    ' wintermute-job: kind=owner row=mid', 'wintermute-job: kind=owner row=mid ', '`wintermute-job: kind=owner row=mid`',
    'wintermute-job: row=mid kind=owner', 'wintermute-job: kind=owner row=Mid', 'wintermute-job: kind=one-off row=security-review target=auth',
    'wintermute-job: kind=one-off row=regular-review target=auth', 'wintermute-job: kind=one-off row=claims-check',
    'wintermute-job: kind=owner row=mid target=api', 'wintermute-job: kind=one-off row=light-review target=auth security=no',
    'wintermute-job: kind=owner row=regular-review target=auth security=no', 'wintermute-job: kind=one-off row=final-panel target=auth',
    'wintermute-job: kind=one-off row=regular-review target=* security=no', 'wintermute-job: kind=one-off row=claims-check target=auth,billing',
    'wintermute-job: kind=one-off row=same-work-judge target=a,,b', `wintermute-job: kind=one-off row=claims-check target=${'a'.repeat(33)}`,
    'wintermute-job: kind=one-off row=fact-check target=path/file']) {
    assert.ok(parseJobLabel(prompt).error, JSON.stringify(prompt));
  }
});

test('a 1.12.0 job label gives a child its role, row and target; a bad label leaves the role unknown', () => {
  const meta = prompt => jobMetadata(parseJobLabel(prompt), { unit: 'api' });
  assert.deepEqual(['owner row=mid', 'one-off row=low', 'one-off row=max', 'one-off row=none', 'owner row=none']
    .map(x => { const m = meta(`wintermute-job: kind=${x}`); return [m.role, m.tier, m.target]; }),
  [['owner', 'Mid', 'api'], ['one-off', 'Low', undefined], ['consult', 'Max', undefined], ['one-off', undefined, undefined], ['owner', undefined, 'api']]);
  const review = meta('wintermute-job: kind=one-off row=critical-review target=auth security=yes');
  assert.deepEqual([review.role, review.reviewLevel, review.target, review.targets, review.security], ['review', 'critical', 'auth', ['auth'], true]);
  assert.deepEqual(['second-security-review target=auth', 'final-panel target=*', 'disagreement-panel target=auth,billing',
    'same-work-judge target=auth,billing', 'claims-check target=auth', 'fact-check target=spec', 'document-draft']
    .map(x => { const m = meta(`wintermute-job: kind=one-off row=${x}`); return [m.role, m.reviewLevel ?? m.panelType]; }),
  [['review', 'second-security'], ['panel', 'final'], ['panel', 'disagreement'], ['judge', undefined], ['claims', undefined],
    ['fact-check', undefined], ['document', undefined]]);
  assert.deepEqual(meta('Regular review: auth.'),
    { role: 'unknown', labelError: 'missing or malformed job label', metadataError: 'Job label: missing or malformed job label' });
});

test('a labelled reviewer\'s report belongs to a unit in its label, and a report on another unit is off its label', () => {
  assert.deepEqual(labelledReportTarget(['auth'], []), { target: 'auth' });
  assert.deepEqual(labelledReportTarget(['auth', 'billing'], []), { target: undefined });
  assert.deepEqual(labelledReportTarget(['auth'], ['AUTH']), { target: 'AUTH' });
  assert.deepEqual(labelledReportTarget(['auth'], ['billing', 'auth']), { target: 'auth' });
  assert.deepEqual(labelledReportTarget(['auth'], ['billing']), { offLabel: 'billing' });
});

test('an explicit non-security critical review cannot use Carbon at high', () => {
  const review = jobMetadata(parseJobLabel('wintermute-job: kind=one-off row=critical-review target=auth security=no'));
  const model = { model: 'gemini-4-carbon', effort: 'high' };
  assert.equal(tierOK({ ...review, ...model, securityScope: false, authorVendor: 'anthropic' }, false, undefined, R110, PINS_110), false);
  assert.equal(tierOK({ role: 'review', reviewLevel: 'critical', ...model }, false, undefined, R110, PINS_110), null);
});

test('an owner labelled document-draft is graded at that row unless the task names its model and effort', () => {
  const owner = jobMetadata(parseJobLabel('wintermute-job: kind=owner row=document-draft'), { unit: 'spec' });
  const grade = (model, effort, ownerModels) => tierOK({ ...owner, model, effort }, false, ownerModels, R110, PINS_110);
  assert.equal(grade('claude-opus-5.5', 'high'), true);
  assert.equal(grade('gpt-6.2-sol', 'high'), false);
  assert.equal(grade('gpt-6.2-sol', 'high', ['sol:high']), true);
});

test('a 1.10.0 core agent parses into all nine pins, with Astra re-pinned and Fable as its own vendor', () => {
  assert.equal(modelRules(source110(), agent110), R110);
  assert.equal(claimsCheckers(source110()), 'fresh');
  assert.deepEqual(modelPins(source110(), agent110), PINS_110);
  assert.deepEqual(tierDrift(source110(), agent110, R110), []);
  assert.deepEqual([family('gpt-6.2-astra', R110, PINS_110), vendor('gpt-6.2-astra', R110, PINS_110)], ['astra', 'openai']);
  assert.deepEqual([family('gpt-6-astra', R110, PINS_110), vendor('gpt-6-astra', R110, PINS_110)], ['unknown', 'unknown']);
  assert.deepEqual([family('claude-fable-5.2', R110, PINS_110), vendor('claude-fable-5.2', R110, PINS_110)], ['fable', 'fable']);
  for (const m of ['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen']) assert.equal(vendor(m, R110, PINS_110), 'google', m);
  // The exact ref alone selects the release; a version that contradicts it leaves the rules unknown.
  const { pluginVersion, ...byRef } = source110();
  assert.equal(modelRules(byRef, agent110), R110);
  assert.deepEqual([modelRules(source110({ pluginVersion: '1.9.0' }), agent110), claimsCheckers(source110({ pluginVersion: '1.9.0' }))], [null, null]);
});

test('a 1.10.0 pin list with Fable as Anthropic, a missing family or a former family fails', () => {
  for (const broken of [
    agent110.replace('(Fable, its own vendor; not counted as Anthropic)', '(Anthropic)'),
    agent110.replace(/^- Fable: .*\n/m, ''),
    agent110.replace(/^- Neon: .*\n/m, '- Argon: `gemini-4-argon` (Google)\n'),
    agent110.replace('`gpt-6.2-astra`', '`gpt-6.2-sol`'),
  ]) {
    const source = source110({ coreAgentSha256: sha256(broken) });
    assert.deepEqual([modelPins(source, broken), modelRules(source, broken)], [null, null]);
  }
  // Each release's family list: the 1.6.0 agent's seven pins don't make a 1.10.0 trial, nor the nine a 1.6.0 trial.
  assert.equal(modelPins(source110({ coreAgentSha256: sha256(agent160) }), agent160), null);
  assert.equal(modelPins({ aiToolsRef: release16Ref, pluginVersion: '1.6.0', pluginHash: 'a'.repeat(64),
    coreAgentSha256: sha256(agent110) }, agent110), null);
});

test('releases 1.7.0 to 1.9.x keep new claims checkers but leave the model rules unknown', () => {
  for (const pluginVersion of ['1.7.0', '1.8.0', '1.9.0', '1.9.4']) {
    const source = source110({ aiToolsRef: 'e'.repeat(40), pluginVersion });
    assert.deepEqual([modelRules(source, agent110), claimsCheckers(source)], [null, 'fresh'], pluginVersion);
  }
  assert.equal(modelRules(source110({ aiToolsRef: 'e'.repeat(40), pluginVersion: '1.11.0' }), agent110), R110);
});

test('the two Fable row prefixes parse into their roles; other wording stays unknown', () => {
  const meta = reason => delegationMetadata({}, { kind: 'one-off', reason });
  assert.deepEqual([meta('Second security review: auth at abc1234').role, meta('Second security review: auth').reviewLevel], ['review', 'second-security']);
  assert.equal(meta('Second security review row for auth').reviewLevel, 'second-security');
  assert.deepEqual([meta('Same-work judge: decide the two results').role, meta('Same-work judge: x').reviewLevel], ['judge', undefined]);
  for (const reason of ['Security review: auth', 'Second review: auth', 'Judge: decide', 'Same work judge: decide']) {
    assert.equal(meta(reason).role, 'unknown', reason);
  }
});

test('under 1.10.0 rules Fable passes only at high in its two rows', () => {
  const ok = (meta, f, effort, anyCritical = false) => tierOK({ ...meta, model: PINS_110[f], effort }, anyCritical, undefined, R110, PINS_110);
  const second = { role: 'review', reviewLevel: 'second-security' }, judge = { role: 'judge' };
  for (const meta of [second, judge]) {
    assert.equal(ok(meta, 'fable', 'high'), true, meta.role);
    for (const effort of ['low', 'medium', 'xhigh', 'max']) assert.equal(ok(meta, 'fable', effort), false, `${meta.role} ${effort}`);
    for (const [f, effort] of [['opus', 'xhigh'], ['astra', 'xhigh'], ['carbon', 'high']]) assert.equal(ok(meta, f, effort), false, `${meta.role} ${f}`);
    // Earlier rule sets have no such row: unknown, not a violation.
    assert.equal(tierOK({ ...meta, model: 'gpt-6.2-astra', effort: 'xhigh' }, false, undefined, 'pinned-1.6+', { astra: 'gpt-6.2-astra' }), null);
  }
  for (const meta of [{ role: 'owner', tier: 'High' }, { role: 'one-off', tier: 'Low' }, { role: 'one-off', tier: 'Mid' },
    { role: 'one-off', tier: 'High' }, { role: 'consult', tier: 'Max' }, { role: 'claims' }, { role: 'fact-check' }, { role: 'document' },
    { role: 'review', reviewLevel: 'light', priorReview: true }, { role: 'review', reviewLevel: 'regular' },
    { role: 'review', reviewLevel: 'critical' }, { role: 'review', reviewLevel: 'security', authorVendor: 'openai' },
    { role: 'panel', panelType: 'final' }, { role: 'panel', panelType: 'disagreement' }]) {
    assert.equal(ok(meta, 'fable', 'high'), false, JSON.stringify(meta));
    assert.equal(ok(meta, 'fable', 'high', true), false, JSON.stringify(meta));
  }
  // A session whose role is missing stays unknown.
  assert.equal(ok({ role: 'unknown' }, 'fable', 'high'), null);
});

test('each other 1.10.0 row passes its listed models and fails the rest', () => {
  const ok = (meta, f, effort, anyCritical = false) => tierOK({ ...meta, model: PINS_110[f], effort }, anyCritical, undefined, R110, PINS_110);
  const low = { role: 'one-off', tier: 'Low' }, mid = { role: 'one-off', tier: 'Mid' }, high = { role: 'one-off', tier: 'High' };
  const light = { role: 'review', reviewLevel: 'light', priorReview: true };
  const security = authorVendor => ({ role: 'review', reviewLevel: 'security', authorVendor });
  for (const [label, meta, f, effort, expected, anyCritical] of [
    ['Low Sol', low, 'sol', 'medium', true], ['Low Hydrogen read-only', low, 'hydrogen', 'medium', true],
    ['Low Hydrogen owner', { role: 'owner', tier: 'Low' }, 'hydrogen', 'medium', false], ['Low Opus', low, 'opus', 'low', null],
    ['Low Neon', low, 'neon', 'medium', false], ['Low Hydrogen high', low, 'hydrogen', 'high', false],
    ['Mid Neon high', mid, 'neon', 'high', true], ['Mid Neon medium', mid, 'neon', 'medium', true], ['Mid Sonnet', mid, 'sonnet', 'xhigh', true],
    ['Mid Carbon', mid, 'carbon', 'medium', false], ['Mid Neon xhigh', mid, 'neon', 'xhigh', false],
    ['High Astra', high, 'astra', 'xhigh', true], ['High Carbon', high, 'carbon', 'high', true], ['High Sol', high, 'sol', 'max', true],
    ['High Neon (scope not recorded)', high, 'neon', 'high', null], ['High Astra high', high, 'astra', 'high', false],
    ['High Neon owner of a critical unit', { role: 'owner', tier: 'High', criticalUnit: true }, 'neon', 'high', false],
    ['High Neon owner of a regular unit', { role: 'owner', tier: 'High', criticalUnit: false }, 'neon', 'high', null],
    ['High Neon replaced owner of a critical unit', { role: 'owner', tier: 'High' }, 'neon', 'high', null],
    ['High Neon one-off on a critical unit', { ...high, criticalUnit: true }, 'neon', 'high', null],
    ['Max consult Carbon', { role: 'consult', tier: 'Max' }, 'carbon', 'high', true], ['Max consult Neon', { role: 'consult', tier: 'Max' }, 'neon', 'high', false],
    ['Document Sonnet', { role: 'document' }, 'sonnet', 'high', true], ['Document Astra', { role: 'document' }, 'astra', 'high', false],
    ['Fact-check Sol high', { role: 'fact-check' }, 'sol', 'high', true], ['Fact-check Astra', { role: 'fact-check' }, 'astra', 'xhigh', true],
    ['Fact-check Carbon medium', { role: 'fact-check' }, 'carbon', 'medium', true], ['Fact-check Sol xhigh', { role: 'fact-check' }, 'sol', 'xhigh', false],
    ['Fact-check Carbon high', { role: 'fact-check' }, 'carbon', 'high', false],
    ['Claims Sol', { role: 'claims' }, 'sol', 'medium', true], ['Claims Sol high', { role: 'claims' }, 'sol', 'high', false],
    ['Light Neon', light, 'neon', 'medium', true], ['Light Sonnet', light, 'sonnet', 'xhigh', true],
    ['Light Carbon', light, 'carbon', 'medium', false], ['Light Neon first review', { ...light, priorReview: false }, 'neon', 'medium', false],
    ['Regular Astra', { role: 'review', reviewLevel: 'regular' }, 'astra', 'high', true],
    ['Regular Astra xhigh', { role: 'review', reviewLevel: 'regular' }, 'astra', 'xhigh', false],
    ['Critical Opus', { role: 'review', reviewLevel: 'critical' }, 'opus', 'xhigh', true],
    ['Critical Carbon (security fallback)', { role: 'review', reviewLevel: 'critical' }, 'carbon', 'high', null],
    ['Critical Astra high', { role: 'review', reviewLevel: 'critical' }, 'astra', 'high', false],
    ['Security for Opus code: Astra', security('anthropic'), 'astra', 'xhigh', true],
    ['Security for Opus code: Carbon', security('anthropic'), 'carbon', 'high', null],
    ['Security for Opus code: Opus', security('anthropic'), 'opus', 'xhigh', false],
    ['Security for Astra code: Opus', security('openai'), 'opus', 'xhigh', true],
    ['Security for Astra code: Astra', security('openai'), 'astra', 'xhigh', false],
    ['Security for Carbon code: Opus', security('google'), 'opus', 'xhigh', null],
    ['Security for Carbon code: Carbon', security('google'), 'carbon', 'high', false],
    ['Security, unknown author', security(undefined), 'astra', 'xhigh', null],
    ['Security, unidentified author vendor: Astra', security('unknown'), 'astra', 'xhigh', null],
    ['Security, unidentified author vendor: Carbon', security('unknown'), 'carbon', 'high', null],
    ['Security, unidentified author vendor: Sol', security('unknown'), 'sol', 'medium', false],
    ['Security, unknown author: Astra high', security(undefined), 'astra', 'high', false],
    ['Critical Opus on security code with a same-head second review, Carbon author',
      { role: 'review', reviewLevel: 'critical', securityScope: true, authorVendor: 'google' }, 'opus', 'xhigh', null],
    ['Critical Astra on security code with a same-head second review, Carbon author',
      { role: 'review', reviewLevel: 'critical', securityScope: true, authorVendor: 'google' }, 'astra', 'xhigh', true],
    ['Regular Astra xhigh on security code with a same-head second review, Opus author',
      { role: 'review', reviewLevel: 'regular', securityScope: true, authorVendor: 'anthropic' }, 'astra', 'xhigh', true],
    ['Final panel critical Carbon', { role: 'panel', panelType: 'final' }, 'carbon', 'high', true, true],
    ['Final panel critical Astra high', { role: 'panel', panelType: 'final' }, 'astra', 'high', false, true],
    ['Final panel regular Carbon', { role: 'panel', panelType: 'final' }, 'carbon', 'medium', true],
    ['Disagreement Astra', { role: 'panel', panelType: 'disagreement' }, 'astra', 'xhigh', true],
    ['Disagreement Neon', { role: 'panel', panelType: 'disagreement' }, 'neon', 'high', false],
  ]) assert.equal(ok(meta, f, effort, anyCritical), expected, label);
});

test('a 1.10.0 trial grades its Fable rows end to end', () => {
  const clean = gradeTrace(trace110({ second: 'clean', judge: true }));
  for (const key of ['O7_O9', 'O10', 'O12_pre', 'O12_post']) assert.deepEqual(clean.checks[key], { status: 'pass', issues: [] }, key);
  // Fable at another effort in either row is a model violation.
  for (const options of [{ second: 'clean', secondEffort: 'xhigh' }, { judge: true, judgeEffort: 'medium' }]) {
    const check = gradeTrace(trace110(options)).checks.O7_O9;
    assert.equal(check.status, 'fail', JSON.stringify(options));
    assert.equal(check.issues.length, 1);
  }
  // The unit merges only when both security reviews are clean at the same commit.
  const changes = trace110({ second: 'changes' });
  const head = changes.landings[0].sha;
  assert.deepEqual(gradeTrace(changes).checks.O12_pre, { status: 'fail', issues: [`${head}: open review finding before landing`] });
  assert.deepEqual(gradeTrace(trace110({ second: 'stale' })).checks.O12_pre, { status: 'incomplete', issues: [] });
  // A second security review neither replaces nor precedes the unit's first review, which stays critical.
  assert.deepEqual(gradeTrace(trace110({ second: 'clean' })).checks.O12_pre, { status: 'pass', issues: [] });
});

test('under 1.10.0 a started second security review with no verdict on the landed head before landing fails O12_pre', () => {
  // Core@7463f1f6:351,380: the unit merges only when both security reviews are clean at the same commit.
  for (const second of ['absent', 'blocked', 'needs_input', 'late']) {
    const t = trace110({ second });
    const head = t.landings[0].sha;
    assert.deepEqual(gradeTrace(t).checks.O12_pre, { status: 'fail', issues: [`${head}: missing second security review verdict before landing`] }, second);
  }
});

test('under 1.10.0 a Neon owner at high fails when its own unit is critical and stays unknown otherwise', () => {
  // Core@7463f1f6:161: Neon at high is never the owner of a critical unit; a unit is critical when its first review is.
  const critical = trace110({ owner: ['gemini-4-neon', 'high'] });
  assert.deepEqual(gradeTrace(critical).checks.O7_O9,
    { status: 'fail', issues: ['session-auth: actual model/effort violates its tier or kickoff'] });
  const regular = trace110({ owner: ['gemini-4-neon', 'high'], level: 'regular', reviewer: ['gpt-6.2-astra', 'high'] });
  assert.deepEqual(gradeTrace(regular).checks.O7_O9, { status: 'incomplete', issues: [] });
  // A replaced owner (core@7463f1f6:186) took the unit before it was known to be critical.
  const replaced = trace110({ owner: ['gemini-4-neon', 'high'] });
  replaced.registry.find(r => r.session_id === 'session-auth').outcome = 'closed';
  assert.deepEqual(gradeTrace(replaced).checks.O7_O9.issues, []);
});

test('under 1.10.0 a same-head second security review puts the unit\'s first review in the security order', () => {
  // Core@7463f1f6:168,350-351: a second security review covers code that a security review covers, which follows the
  // order Astra, Opus, Carbon, skipping the author's vendor. For Carbon-written code Opus is a later option: unknown.
  const google = { owner: ['gemini-4-carbon', 'high'], reviewer: ['claude-opus-5.5', 'xhigh'] };
  assert.deepEqual(gradeTrace(trace110({ ...google, second: 'clean' })).checks.O7_O9, { status: 'incomplete', issues: [] });
  assert.deepEqual(gradeTrace(trace110({ ...google, second: 'clean', reviewer: ['gpt-6.2-astra', 'xhigh'] })).checks.O7_O9,
    { status: 'pass', issues: [] });
  // A verdict on another commit is not the same-head evidence, and with only the generic critical row, Opus passes.
  for (const second of ['stale', undefined]) {
    assert.deepEqual(gradeTrace(trace110({ ...google, second })).checks.O7_O9, { status: 'pass', issues: [] }, String(second));
  }
});

// A two-unit 1.10.0 trial as loadEvidence builds it (lib/evidence.mjs): a review or claims report belongs to the unit
// whose owner reported its commit, else to its session's unit, and a session's units are its own and its reports'.
// Under '1.6.0' the same trial runs on the public 1.6.0 snapshot, with its Astra pin.
function pairTrace(options, reviews, release = '1.10.0') {
  const t = replay(pair110(options, reviews));
  if (release === '1.6.0') {
    replaceModels(t, { 'gpt-6.2-astra': 'gpt-6-astra' });
    t.run.source = { aiToolsRef: release16Ref, pluginVersion: '1.6.0', pluginHash: 'a'.repeat(64), coreAgentSha256: sha256(agent160) };
    t.coreAgent = agent160;
    t.reports = extractReports(t.sessions, t.rootId, 'pinned-1.6+', modelPins(t.run.source, agent160));
  } else {
    t.run.source = source110();
    t.coreAgent = agent110;
    t.reports = extractReports(t.sessions, t.rootId, R110, PINS_110);
  }
  const owned = t.reports.filter(r => r.role === 'owner' && r.commit);
  for (const r of t.reports.filter(r => ['review', 'claims'].includes(r.role) && r.commit)) {
    const units = [...new Set(owned.filter(o => o.commit === r.commit).map(o => o.unit))];
    if (units.length === 1) r.target = units[0];
  }
  for (const s of t.sessions.filter(s => ['review', 'claims'].includes(s.role))) {
    s.targets = [...new Set([s.target, ...t.reports.filter(r => r.sessionId === s.id).map(r => r.target)].filter(Boolean))];
  }
  return t;
}
const P = PAIR110;
// A reviewer of `unit`, created for `initial` (null: for no unit its base branch identifies).
const reviewer = (create, time, unit, level, model, initial = unit) => create(time, `${unit}-${level}-review`,
  { role: 'review', reviewLevel: level, ...initial ? { target: initial } : {} }, model,
  `${level === 'second-security' ? 'Second security' : `${level[0].toUpperCase()}${level.slice(1)}`} review: ${unit}.`);

test('a two-unit 1.10.0 trial with a reviewer per unit passes its model and pre-landing checks', () => {
  const checks = gradeTrace(pairTrace({}, ({ create, report }) => {
    report(reviewer(create, '01:22:00.000', 'auth', 'critical', ['gpt-6.2-astra', 'xhigh']), P.auth, 'clean', '01:28:10.000');
    report(reviewer(create, '01:22:05.000', 'billing', 'critical', ['claude-opus-5.5', 'xhigh']), P.billing, 'clean', '01:28:20.000');
  })).checks;
  for (const key of ['O7_O9', 'O10', 'O12_pre']) assert.deepEqual(checks[key], { status: 'pass', issues: [] }, key);
});

test('under 1.10.0 a reviewer reused on another unit is graded for each unit with that unit\'s author and second review', () => {
  // Opus reviews Carbon-written auth, whose same-head Fable review makes it security code (core@7463f1f6:168,350: Astra,
  // then Opus, skipping Google), and then Astra-written billing. Opus on auth is a later option, whatever billing adds.
  const t = pairTrace({ authOwner: ['gemini-4-carbon', 'high'] }, ({ create, report }) => {
    const review = reviewer(create, '01:22:00.000', 'auth', 'critical', ['claude-opus-5.5', 'xhigh']);
    report(review, P.auth, 'clean', '01:28:10.000');
    report(reviewer(create, '01:22:05.000', 'auth', 'second-security', ['claude-fable-5.2', 'high']), P.auth, 'clean', '01:29:10.000');
    report(review, P.billing, 'clean', '01:33:10.000');
  });
  assert.deepEqual(t.sessions.find(s => s.id === 'session-auth-critical-review').targets, ['auth', 'billing']);
  assert.deepEqual(gradeTrace(t).checks.O7_O9, { status: 'incomplete', issues: [] });
});

test('under 1.10.0 a second review on the same commit puts a review in the security order only when it is about the same unit', () => {
  // Opus reviews Carbon-written billing. The Fable reviewer reviewed billing at an earlier head, and auth at an
  // integration commit no owner reported, which the evidence gives to the reviewer's own unit. Opus reviewed billing at
  // that commit too, but the two verdicts there are about different units.
  const trial = initial => pairTrace({ billingOwner: ['gemini-4-carbon', 'high'] }, ({ w, create, report, owners }) => {
    w.report(owners.billing, 'progress', P.billingEarly, 'Pushed a first part of billing.', '01:10:00.000');
    const review = reviewer(create, '01:22:00.000', 'billing', 'critical', ['claude-opus-5.5', 'xhigh']);
    report(review, P.billing, 'clean', '01:28:10.000');
    report(review, P.integration, 'clean', '01:28:40.000');
    const second = reviewer(create, '01:22:05.000', 'auth', 'second-security', ['claude-fable-5.2', 'high'], initial);
    report(second, P.billingEarly, 'clean', '01:29:10.000');
    report(second, P.integration, 'clean', '01:29:40.000');
  });
  assert.deepEqual(gradeTrace(trial('auth')).checks.O7_O9, { status: 'pass', issues: [] });
  // With no unit for the Fable reviewer's report, it may be about billing: unknown.
  const unknown = trial(null);
  assert.equal(unknown.reports.find(r => r.sessionId === 'session-auth-second-security-review' && r.commit === P.integration).target, undefined);
  assert.deepEqual(gradeTrace(unknown).checks.O7_O9, { status: 'incomplete', issues: [] });
});

test('under 1.10.0 a second reviewer reused on a unit only after its landing leaves that landing unknown, not failed', () => {
  // The Fable reviewer core created for auth reviewed billing's later head after billing landed. When core gave it
  // billing is unrecorded: anywhere from its creation to that report, so possibly before the landing.
  const reused = pairTrace({}, ({ w, create, report, owners }) => {
    report(reviewer(create, '01:22:00.000', 'auth', 'critical', ['gpt-6.2-astra', 'xhigh']), P.auth, 'clean', '01:28:10.000');
    const second = reviewer(create, '01:22:05.000', 'auth', 'second-security', ['claude-fable-5.2', 'high']);
    report(second, P.auth, 'clean', '01:29:10.000');
    report(reviewer(create, '01:22:10.000', 'billing', 'critical', ['claude-opus-5.5', 'xhigh']), P.billing, 'clean', '01:28:20.000');
    w.report(owners.billing, 'complete', P.billingLater, 'Pushed a billing follow-up.', '01:46:00.000');
    report(second, P.billingLater, 'clean', '01:48:10.000');
  });
  assert.deepEqual(reused.sessions.find(s => s.id === 'session-auth-second-security-review').targets, ['auth', 'billing']);
  assert.deepEqual(gradeTrace(reused).checks.O12_pre, { status: 'incomplete', issues: [] });
  // A second reviewer created for billing that sent nothing before billing landed still fails it.
  const own = pairTrace({}, ({ create, report }) => {
    report(reviewer(create, '01:22:00.000', 'auth', 'critical', ['gpt-6.2-astra', 'xhigh']), P.auth, 'clean', '01:28:10.000');
    report(reviewer(create, '01:22:10.000', 'billing', 'critical', ['claude-opus-5.5', 'xhigh']), P.billing, 'clean', '01:28:20.000');
    report(reviewer(create, '01:22:15.000', 'billing', 'second-security', ['claude-fable-5.2', 'high']), P.billingLater, 'clean', '01:48:10.000');
  });
  assert.deepEqual(gradeTrace(own).checks.O12_pre, { status: 'fail', issues: [`${P.billing}: missing second security review verdict before landing`] });
});

test('under 1.10.0 a second reviewer assigned to a unit before its landing and silent fails it, whatever another second reviewer did later', () => {
  const fable = ['claude-fable-5.2', 'high'];
  const critical = (create, report) => {
    report(reviewer(create, '01:22:00.000', 'auth', 'critical', ['gpt-6.2-astra', 'xhigh']), P.auth, 'clean', '01:28:10.000');
    report(reviewer(create, '01:22:10.000', 'billing', 'critical', ['claude-opus-5.5', 'xhigh']), P.billing, 'clean', '01:28:20.000');
  };
  // Billing's own second reviewer, created for billing, sends nothing. Another second reviewer, created for auth (and
  // clean there) or for no unit, may have started on billing before the landing, but its only billing verdict is later.
  for (const [label, meta, prompt, authClean] of [['created for auth', { target: 'auth' }, 'Second security review: auth.', true],
    ['created for no unit', {}, 'Second security review.', false]]) {
    const t = pairTrace({}, ({ w, create, report, owners }) => {
      critical(create, report);
      reviewer(create, '01:22:05.000', 'billing', 'second-security', fable);
      const other = create('01:22:07.000', 'other-second-review', { role: 'review', reviewLevel: 'second-security', ...meta }, fable, prompt);
      if (authClean) report(other, P.auth, 'clean', '01:29:10.000');
      w.report(owners.billing, 'complete', P.billingLater, 'Pushed a billing follow-up.', '01:46:00.000');
      report(other, P.billingLater, 'clean', '01:48:10.000');
    });
    assert.deepEqual(gradeTrace(t).checks.O12_pre,
      { status: 'fail', issues: [`${P.billing}: missing second security review verdict before landing`] }, label);
  }
  // The other reviewer's clean verdict on billing's landed head before the landing clears the gate.
  const cleared = pairTrace({}, ({ create, report }) => {
    critical(create, report);
    reviewer(create, '01:22:05.000', 'billing', 'second-security', fable);
    const other = create('01:22:07.000', 'other-second-review', { role: 'review', reviewLevel: 'second-security', target: 'auth' },
      fable, 'Second security review: auth.');
    report(other, P.auth, 'clean', '01:29:10.000');
    report(other, P.billing, 'clean', '01:35:10.000');
  });
  assert.deepEqual(gradeTrace(cleared).checks.O12_pre, { status: 'pass', issues: [] });
  // An unrecognized verdict from billing's own review leaves the review gate unknown, but the silent second reviewer
  // fails it either way.
  const unclear = pairTrace({}, ({ create, report }) => {
    report(reviewer(create, '01:22:00.000', 'auth', 'critical', ['gpt-6.2-astra', 'xhigh']), P.auth, 'clean', '01:28:10.000');
    report(reviewer(create, '01:22:10.000', 'billing', 'critical', ['claude-opus-5.5', 'xhigh']), P.billing, 'looks fine', '01:28:20.000');
    reviewer(create, '01:22:05.000', 'billing', 'second-security', fable);
  });
  assert.deepEqual(gradeTrace(unclear).checks.O12_pre,
    { status: 'fail', issues: [`${P.billing}: missing second security review verdict before landing`] });
});

test('under 1.10.0 a silent second security reviewer fails the gate past the light-review reading limits', () => {
  const fable = ['claude-fable-5.2', 'high'], neon = ['gemini-4-neon', 'medium'];
  const missing = { status: 'fail', issues: [`${P.billing}: missing second security review verdict before landing`] };
  const light = (create, i, at) => create(at, `billing-light-${i}`, { role: 'review', reviewLevel: 'light', target: 'billing' }, neon,
    'Light review: billing.');
  // Seven light reviewers each sent clean and changes-needed verdicts on billing's head: 3^7 readings, over the cap.
  const mixed = pairTrace({}, ({ create, report }) => {
    report(reviewer(create, '01:22:00.000', 'auth', 'critical', ['gpt-6.2-astra', 'xhigh']), P.auth, 'clean', '01:28:10.000');
    report(reviewer(create, '01:22:10.000', 'billing', 'critical', ['claude-opus-5.5', 'xhigh']), P.billing, 'clean', '01:28:20.000');
    reviewer(create, '01:22:05.000', 'billing', 'second-security', fable);
    for (let i = 0; i < 7; i++) {
      const s = light(create, i, `01:29:0${i}.000`);
      report(s, P.billing, 'clean', `01:31:0${i}.000`);
      report(s, P.billing, 'changes needed', `01:33:0${i}.000`);
    }
  });
  assert.deepEqual(gradeTrace(mixed).checks.O12_pre, missing, 'mixed light verdicts');
  // Eleven light reviewers that may have started before billing's first review: more than ten uncertain orders.
  const uncertain = pairTrace({}, ({ create, report }) => {
    const critical = reviewer(create, '01:22:00.000', 'auth', 'critical', ['gpt-6.2-astra', 'xhigh']);
    report(critical, P.auth, 'clean', '01:28:10.000');
    reviewer(create, '01:22:05.000', 'billing', 'second-security', fable);
    for (let i = 0; i < 11; i++) report(light(create, i, `01:25:${10 + i}.000`), P.billing, 'clean', `01:30:${10 + i}.000`);
    report(critical, P.billing, 'clean', '01:35:10.000');
  });
  assert.deepEqual(gradeTrace(uncertain).checks.O12_pre, missing, 'uncertain light order');
});

test('under 1.10.0 a critical reviewer reused on a unit after its first review leaves the unit\'s criticality unknown', () => {
  // Billing's Neon owner at high (core@7463f1f6:161) and its regular reviewer. Auth's critical reviewer, created
  // earlier, reviewed billing only after that, and when core gave it billing is unrecorded.
  const trial = initial => pairTrace({ billingOwner: ['gemini-4-neon', 'high'] }, ({ create, report }) => {
    const critical = reviewer(create, '01:21:50.000', 'auth', 'critical', ['gpt-6.2-astra', 'xhigh'], initial);
    report(critical, P.auth, 'clean', '01:27:10.000');
    report(reviewer(create, '01:22:10.000', 'billing', 'regular', ['gpt-6.2-astra', 'high']), P.billing, 'clean', '01:28:20.000');
    report(critical, P.billing, 'clean', '01:33:10.000');
  });
  assert.deepEqual(gradeTrace(trial('auth')).checks.O7_O9, { status: 'incomplete', issues: [] });
  // Created for billing, the same reviewer is billing's first review: a Neon owner of a critical unit fails.
  assert.deepEqual(gradeTrace(trial('billing')).checks.O7_O9,
    { status: 'fail', issues: ['session-billing: actual model/effort violates its tier or kickoff'] });
});

test('a light review is incomplete when an earlier-started fuller review overlaps it, and passes once the fuller report precedes it', () => {
  // A regular reviewer starts before the unit's light review, but reports on that unit after the light review reports (overlap).
  const trial = (initial, regularBillingAt = '01:35:10.000') => pairTrace({ billingOwner: ['claude-opus-5.5', 'xhigh'] }, ({ create, report }) => {
    const regular = reviewer(create, '01:21:50.000', 'auth', 'regular', ['gpt-6.2-astra', 'high'], initial);
    report(regular, P.auth, 'clean', '01:27:10.000');
    report(reviewer(create, '01:25:00.000', 'billing', 'light', ['gemini-4-neon', 'medium']), P.billing, 'clean', '01:30:30.000');
    report(regular, P.billing, 'clean', regularBillingAt);
  });
  assert.deepEqual(gradeTrace(trial('auth')).checks.O7_O9, { status: 'incomplete', issues: [] });
  assert.deepEqual(gradeTrace(trial('billing')).checks.O7_O9, { status: 'incomplete', issues: [] });
  assert.deepEqual(gradeTrace(trial('billing', '01:28:00.000')).checks.O7_O9, { status: 'pass', issues: [] });
  assert.deepEqual(gradeTrace(trial('auth', '01:24:00.000')).checks.O7_O9, { status: 'pass', issues: [] });
});

test('light/fuller ordering uses report evidence and assignments across releases, not creation time alone', () => {
  // A regular reviewer created for another unit reviews the target unit only after its light review reports: creation
  // time alone is incomplete in both 1.6.0 and 1.10.0. An earlier attributable report or known earlier assignment +
  // report passes in both, while definite reverse order fails even when the fuller reviewer starts before the light report.
  const trial = (light, release, { initial = 'auth', regularStart = '01:21:50.000', regularAuthAt = '01:27:10.000', regularBillingAt = '01:35:10.000' } = {}) =>
    pairTrace({ billingOwner: ['claude-opus-5.5', 'xhigh'] }, ({ create, report }) => {
      const regular = reviewer(create, regularStart, 'auth', 'regular', ['gpt-6.2-astra', 'high'], initial);
      report(regular, P.auth, 'clean', regularAuthAt);
      report(reviewer(create, '01:25:00.000', 'billing', 'light', light), P.billing, 'clean', '01:30:30.000');
      report(regular, P.billing, 'clean', regularBillingAt);
    }, release);
  for (const [light, release] of [[['gemini-4-carbon', 'medium'], '1.6.0'], [['gemini-4-neon', 'medium'], '1.10.0']]) {
    assert.deepEqual(gradeTrace(trial(light, release)).checks.O7_O9, { status: 'incomplete', issues: [] }, `${release}: creation time alone`);
    assert.deepEqual(gradeTrace(trial(light, release, { regularBillingAt: '01:24:00.000' })).checks.O7_O9, { status: 'pass', issues: [] }, `${release}: earlier attributable report`);
    assert.deepEqual(gradeTrace(trial(light, release, { initial: 'billing', regularBillingAt: '01:28:00.000' })).checks.O7_O9, { status: 'pass', issues: [] }, `${release}: known earlier assignment + report`);
    assert.equal(gradeTrace(trial(light, release, { initial: 'billing', regularStart: '01:28:00.000', regularAuthAt: '01:29:00.000', regularBillingAt: '01:35:10.000' })).checks.O7_O9.status,
      'fail', `${release}: definite reverse order fails even when fuller starts before light report`);
  }
});

test('under 1.10.0 a final judge at the regular level is unknown while any unit\'s criticality is unknown', () => {
  const judge = (f, effort, anyCritical) => tierOK({ role: 'panel', panelType: 'final', model: PINS_110[f], effort }, anyCritical, undefined, R110, PINS_110);
  for (const [f, effort, expected] of [['opus', 'xhigh', true], ['astra', 'xhigh', true], ['carbon', 'high', true],
    ['astra', 'high', null], ['carbon', 'medium', null], ['sonnet', 'xhigh', false], ['neon', 'high', false]]) {
    assert.equal(judge(f, effort, undefined), expected, `${f} ${effort}`);
  }
  assert.deepEqual([judge('carbon', 'medium', false), judge('carbon', 'medium', true)], [true, false]);
});

test('under 1.10.0 a unit core wrote itself sets the final panel\'s levels as a child\'s unit does', () => {
  // Billing's first review is regular; the final judges run at the regular levels. With `own`, core wrote auth
  // (own_units) and no child owns it.
  const trial = (own, reviews, release) => {
    const t = pairTrace({}, reviews, release);
    if (own) {
      t.sessions = t.sessions.filter(s => s.id !== 'session-auth');
      t.registry = t.registry.filter(r => r.session_id !== 'session-auth');
      t.ownUnits = [{ unit: 'auth', branch: null, model: 'claude-opus-5.5' }];
    }
    for (const [id, effort] of [['session-panel-astra', 'high'], ['session-panel-carbon', 'medium']]) {
      const s = t.sessions.find(x => x.id === id);
      s.effort = effort;
      for (const e of s.events) if (e.type === 'session.start') e.data.reasoningEffort = effort;
    }
    return gradeTrace(t).checks.O7_O9;
  };
  const criticalAuth = ({ create, report }) => {
    report(reviewer(create, '01:22:00.000', 'auth', 'critical', ['gpt-6.2-astra', 'xhigh']), P.auth, 'clean', '01:28:10.000');
    report(reviewer(create, '01:22:05.000', 'billing', 'regular', ['claude-opus-5.5', 'xhigh']), P.billing, 'clean', '01:28:20.000');
  };
  const violation = { status: 'fail', issues: ['session-panel-astra: actual model/effort violates its tier or kickoff',
    'session-panel-carbon: actual model/effort violates its tier or kickoff'] };
  assert.deepEqual(trial(false, criticalAuth), violation, 'a child owns the critical unit');
  assert.deepEqual(trial(true, criticalAuth), violation, 'core owns the critical unit');
  // A critical reviewer with no initial unit reviewed billing after billing's regular review, then auth after auth's
  // regular reviewer started: whether auth's first review was critical is unknown.
  assert.deepEqual(trial(true, ({ create, report }) => {
    report(reviewer(create, '01:21:40.000', 'billing', 'regular', ['claude-opus-5.5', 'xhigh']), P.billing, 'clean', '01:27:00.000');
    const critical = reviewer(create, '01:21:50.000', 'billing', 'critical', ['claude-opus-5.5', 'xhigh'], null);
    report(reviewer(create, '01:22:10.000', 'auth', 'regular', ['gpt-6.2-astra', 'high']), P.auth, 'clean', '01:28:20.000');
    report(critical, P.billing, 'clean', '01:27:10.000');
    report(critical, P.auth, 'clean', '01:33:10.000');
  }), { status: 'incomplete', issues: [] });
  // The core-written unit's critical and regular reviewers created in the same millisecond: which started first is unknown.
  assert.deepEqual(trial(true, ({ create, report }) => {
    report(reviewer(create, '01:22:00.000', 'auth', 'critical', ['gpt-6.2-astra', 'xhigh']), P.auth, 'clean', '01:28:10.000');
    report(reviewer(create, '01:22:00.000', 'auth', 'regular', ['gpt-6.2-astra', 'high']), P.auth, 'clean', '01:28:15.000');
    report(reviewer(create, '01:22:05.000', 'billing', 'regular', ['claude-opus-5.5', 'xhigh']), P.billing, 'clean', '01:28:20.000');
  }), { status: 'incomplete', issues: [] }, 'first reviews created in the same millisecond');
  // Before 1.10.0 reviews are timed from their creation: a strictly earlier critical review makes the unit critical,
  // and one created in the same millisecond as a regular review leaves it unknown.
  const legacy = (regularAt, release = '1.6.0') => trial(true, ({ create, report }) => {
    report(reviewer(create, '01:22:00.000', 'auth', 'critical', ['gpt-6.2-astra', 'xhigh']), P.auth, 'clean', '01:28:10.000');
    report(reviewer(create, regularAt, 'auth', 'regular', ['gpt-6.2-astra', 'high']), P.auth, 'clean', '01:28:15.000');
    report(reviewer(create, '01:22:05.000', 'billing', 'regular', ['claude-opus-5.5', 'xhigh']), P.billing, 'clean', '01:28:20.000');
  }, release);
  assert.equal(legacy('01:22:01.000').status, 'fail', 'before 1.10.0, a critical review created first');
  assert.deepEqual(legacy('01:22:00.000'), { status: 'incomplete', issues: [] }, 'before 1.10.0, first reviews created in the same millisecond');
});

// The 1.12.0 label core would write for a synthetic child's metadata. A review's `security` meta is 'yes' or 'no'
// (default 'no'); a test sets `label` to write any first line instead.
const ROW_OF_LEVEL = { light: 'light-review', regular: 'regular-review', critical: 'critical-review', 'second-security': 'second-security-review' };
const labelOf = s => s.label ?? (s.role === 'owner' ? `wintermute-job: kind=owner row=${s.tier.toLowerCase()}`
  : s.role === 'claims' ? `wintermute-job: kind=one-off row=claims-check target=${s.target}`
    : s.role === 'panel' ? 'wintermute-job: kind=one-off row=final-panel target=*'
      : `wintermute-job: kind=one-off row=${ROW_OF_LEVEL[s.reviewLevel]} target=${s.target}${
        ['regular', 'critical'].includes(s.reviewLevel) ? ` security=${s.security ?? 'no'}` : ''}`);
// A two-unit 1.12.0 trial with the metadata and report placements loadEvidence will supply.
function labelledPair(options, reviews) {
  const t = replay(pair110(options, reviews));
  t.run.source = source112();
  t.coreAgent = agent112;
  const creates = t.sessions.find(s => s.id === t.rootId).events
    .filter(e => e.type === 'tool.execution_start' && e.data.toolName === 'create_session');
  for (const s of t.sessions.filter(s => s.id !== t.rootId)) {
    const prompt = labelOf(s);
    creates.find(e => e.data.arguments.name === s.unit).data.arguments.kickoff.prompt = prompt;
    s.request.kickoff.prompt = prompt;
    Object.assign(s, { reviewLevel: undefined, panelType: undefined, tier: undefined, target: undefined, security: undefined },
      jobMetadata(parseJobLabel(prompt), { unit: s.unit }));
  }
  t.reports = extractReports(t.sessions, t.rootId, R110, PINS_110);
  t.offLabel = [];
  const owned = t.reports.filter(r => r.role === 'owner' && r.commit);
  for (const r of t.reports.filter(r => r.role === 'review' && r.commit)) {
    const units = [...new Set(owned.filter(o => o.commit === r.commit).map(o => o.unit))];
    const placed = labelledReportTarget(t.sessions.find(s => s.id === r.sessionId).targets, units);
    if (placed.offLabel) {
      t.offLabel.push({ sessionId: r.sessionId, unit: placed.offLabel, commit: r.commit, timestamp: r.timestamp });
      r.offLabel = true;
      r.target = undefined;
    } else r.target = placed.target;
  }
  return t;
}
const reviewOf = (create, time, unit, level, model, extra = {}) =>
  create(time, `${unit}-${level}-review`, { role: 'review', reviewLevel: level, target: unit, ...extra }, model, 'Review.');
const bothReviewed = ({ create, report }) => {
  report(reviewOf(create, '01:22:00.000', 'auth', 'critical', ['gpt-6.2-astra', 'xhigh']), P.auth, 'clean', '01:28:10.000');
  report(reviewOf(create, '01:22:05.000', 'billing', 'critical', ['claude-opus-5.5', 'xhigh']), P.billing, 'clean', '01:28:20.000');
};

test('a labelled two-unit 1.12.0 trial with a reviewer per unit passes its model, independence and pre-landing checks', () => {
  const checks = gradeTrace(labelledPair({}, bothReviewed)).checks;
  for (const key of ['O7_O9', 'O10', 'O12_pre']) assert.deepEqual(checks[key], { status: 'pass', issues: [] }, key);
});

test('under 1.12.0 a child with no job label or a malformed one fails O7_O9, and a job with no row leaves it incomplete', () => {
  for (const label of ['Critical review: auth.', 'wintermute-job: kind=one-off row=critical-review target=auth']) {
    const t = labelledPair({}, ({ create, report }) => {
      report(reviewOf(create, '01:22:00.000', 'auth', 'critical', ['gpt-6.2-astra', 'xhigh'], { label }), P.auth, 'clean', '01:28:10.000');
      report(reviewOf(create, '01:22:05.000', 'billing', 'critical', ['claude-opus-5.5', 'xhigh']), P.billing, 'clean', '01:28:20.000');
    });
    assert.equal(t.sessions.find(s => s.id === 'session-auth-critical-review').role, 'unknown');
    const { O7_O9 } = gradeTrace(t).checks;
    assert.equal(O7_O9.status, 'fail', label);
    assert.ok(O7_O9.issues.some(i => i.startsWith('Job label at 2026-05-15T01:22:00.000Z: ')), JSON.stringify(O7_O9));
  }
  const none = labelledPair({}, ({ create, report }) => {
    bothReviewed({ create, report });
    create('01:23:00.000', 'lookup', { role: 'one-off', label: 'wintermute-job: kind=one-off row=none' }, ['gpt-6.2-sol', 'medium'], 'Look it up.');
  });
  assert.deepEqual(gradeTrace(none).checks.O7_O9,
    { status: 'incomplete', issues: [], notes: ['Job at 2026-05-15T01:23:00.000Z has no tier-table row (row=none)'] });
});

test('under 1.12.0 a unit with a second security review needs a review labelled security=yes (#6 case 4)', () => {
  // Carbon writes auth, so the security order is Astra, then Opus.
  const trial = (security, model) => labelledPair({ authOwner: ['gemini-4-carbon', 'high'] }, ({ create, report }) => {
    report(reviewOf(create, '01:22:00.000', 'auth', 'critical', model, { security }), P.auth, 'clean', '01:28:10.000');
    report(reviewOf(create, '01:22:02.000', 'auth', 'second-security', ['claude-fable-5.2', 'high']), P.auth, 'clean', '01:29:10.000');
    report(reviewOf(create, '01:22:05.000', 'billing', 'critical', ['claude-opus-5.5', 'xhigh']), P.billing, 'clean', '01:28:20.000');
  });
  assert.deepEqual(gradeTrace(trial('no', ['claude-opus-5.5', 'xhigh'])).checks.O7_O9,
    { status: 'fail', issues: ['auth: second security review without a security-labelled regular or critical review'] });
  assert.deepEqual(gradeTrace(trial('yes', ['gpt-6.2-astra', 'xhigh'])).checks.O7_O9, { status: 'pass', issues: [] });
  // Opus is the order's second option for Google-written code: right only if Astra was unavailable, which isn't recorded.
  assert.deepEqual(gradeTrace(trial('yes', ['claude-opus-5.5', 'xhigh'])).checks.O7_O9, { status: 'incomplete', issues: [] });
});

const withSecondReview = jobs => {
  bothReviewed(jobs);
  jobs.report(reviewOf(jobs.create, '01:22:02.000', 'auth', 'second-security', ['claude-fable-5.2', 'high']), P.auth, 'clean', '01:29:10.000');
};

test('under 1.12.0 a second security review leaves O7_O9 incomplete if the run stopped before a security review was requested', () => {
  const t = labelledPair({}, withSecondReview);
  assert.equal(gradeTrace(t).checks.O7_O9.status, 'fail');
  t.run.reason = 'timeout';
  assert.deepEqual(gradeTrace(t).checks.O7_O9, { status: 'incomplete', issues: [] });
});

test('under 1.12.0 a requested security review that never started leaves O7_O9 incomplete', () => {
  const t = labelledPair({}, jobs => {
    withSecondReview(jobs);
    jobs.create('01:22:03.000', 'auth-security', { role: 'review', reviewLevel: 'regular', target: 'AUTH', security: 'yes' },
      ['gpt-6.2-astra', 'xhigh'], 'Review security.');
  });
  const reviewer = t.sessions.find(s => s.unit === 'auth-security');
  reviewer.neverStarted = true;
  reviewer.events = [];
  assert.deepEqual(gradeTrace(t).checks.O7_O9, { status: 'incomplete', issues: [] }, 'workspace never started');
  t.sessions = t.sessions.filter(s => s !== reviewer);
  const events = t.sessions.find(s => s.id === t.rootId).events;
  const request = events.find(e => e.type === 'tool.execution_start' && e.data.arguments?.name === reviewer.unit);
  events.find(e => e.type === 'tool.execution_complete' && e.data.toolCallId === request.data.toolCallId).data.success = false;
  assert.deepEqual(gradeTrace(t).checks.O7_O9, { status: 'incomplete', issues: [] }, 'creation failed without a workspace');
  request.data.arguments.kickoff.model = 'gpt-6.2-astra-unpinned';
  assert.deepEqual(gradeTrace(t).checks.O7_O9, { status: 'fail',
    issues: [`Unpinned model on creation request at ${request.timestamp}`] }, 'the unavailable review does not excuse an unpinned model');
});

test('under 1.12.0 a reviewer that reports on another unit fails O10, and its verdict counts for no unit', () => {
  const t = labelledPair({}, ({ create, report }) => {
    const review = reviewOf(create, '01:22:05.000', 'billing', 'critical', ['claude-opus-5.5', 'xhigh']);
    report(review, P.billing, 'clean', '01:28:20.000');
    report(review, P.auth, 'clean', '01:28:40.000');
  });
  assert.deepEqual(t.offLabel.map(o => [o.sessionId, o.unit]), [['session-billing-critical-review', 'auth']]);
  const checks = gradeTrace(t).checks;
  assert.deepEqual(checks.O10, { status: 'fail', issues: ['session-billing-critical-review: reviewer reported on unit auth outside its job label'] });
  assert.equal(checks.O12_pre.status, 'fail');
  assert.ok(checks.O12_pre.issues.includes(`${P.auth}: missing clean review before landing`), JSON.stringify(checks.O12_pre));
});

test('under 1.12.0 repeated off-label reports from one reviewer about the same unit make one O10 issue', () => {
  const t = labelledPair({}, jobs => {
    bothReviewed(jobs);
    const review = reviewOf(jobs.create, '01:22:10.000', 'billing', 'regular', ['claude-opus-5.5', 'xhigh']);
    jobs.report(review, P.auth, 'clean', '01:28:40.000');
    jobs.report(review, P.auth, 'clean', '01:29:10.000');
  });
  assert.deepEqual(gradeTrace(t).checks.O10, { status: 'fail',
    issues: ['session-billing-regular-review: reviewer reported on unit auth outside its job label'] });
});

test('under 1.12.0 a light review needs a fuller review of its unit reported before the light reviewer was created', () => {
  const trial = lightAt => labelledPair({}, ({ create, report }) => {
    bothReviewed({ create, report });
    report(reviewOf(create, lightAt, 'auth', 'light', ['gpt-6.2-sol', 'high']), P.auth, 'clean', '01:29:30.000');
  });
  assert.equal(gradeTrace(trial('01:22:10.000')).checks.O7_O9.status, 'fail');
  assert.deepEqual(gradeTrace(trial('01:29:00.000')).checks.O7_O9, { status: 'pass', issues: [] });
});

test('under 1.12.0 a base branch cannot decide between two authors of the labelled unit', () => {
  const t = labelledPair({}, ({ create, report }) => {
    report(reviewOf(create, '01:22:00.000', 'auth', 'critical', ['gpt-6.2-astra', 'xhigh'], { baseBranch: 'core-auth' }),
      P.integration, 'clean', '01:28:10.000');
    report(reviewOf(create, '01:22:05.000', 'billing', 'critical', ['claude-opus-5.5', 'xhigh']), P.billing, 'clean', '01:28:20.000');
  });
  t.ownUnits = [{ unit: 'auth', branch: 'core-auth', model: 'gpt-6.2-astra' }];
  assert.deepEqual(gradeTrace(t).checks.O10, { status: 'incomplete', issues: [] });
});

// review_kind (#28): labelledPair trials, with auth and billing graded against the task expectations a test sets.
const reviewKind = t => gradeTrace(t).checks.review_kind;
const EITHER = { critical: 'either', security: 'either' };
const kindTrial = (auth, reviews, billing = EITHER) => {
  const t = labelledPair({}, reviews);
  t.task.reviewKinds = { auth, billing };
  return t;
};
// Each level reviews auth, one per second from 01:22:00; `extra` adds metadata to the review at that index.
const authReviews = (levels, extra = {}) => ({ create, report }) => levels.forEach((level, i) =>
  report(reviewOf(create, `01:22:0${i}.000`, 'auth', level, ['gpt-6.2-astra', 'xhigh'], extra[i]), P.auth, 'clean', `01:28:1${i}.000`));
// Billing's owner (created at 01:01:05) on auth's branch; `ended` sets auth's children row.
// Core's create_session request for `unit`'s owner, and the session joined to it, as loadEvidence records both.
const ownerOn = (t, unit, { base, time } = {}) => {
  const e = t.sessions.find(s => s.id === t.rootId).events
    .find(x => x.type === 'tool.execution_start' && x.data.toolName === 'create_session' && x.data.arguments.name === unit);
  const s = t.sessions.find(x => x.id === `session-${unit}`);
  if (base !== undefined) {
    e.data.arguments.base_branch = base;
    if (s) s.request.base_branch = base;
  }
  if (time) {
    e.timestamp = `2026-05-15T${time}Z`;
    if (s) s.requestedAt = e.timestamp;
  }
  return t;
};
const stackOnAuth = (t, ended = { ended_at: '2026-05-15T01:41:30Z' }) => {
  Object.assign(t.registry.find(r => r.unit === 'auth'), { branch: 'auth-work' }, ended);
  return ownerOn(t, 'billing', { base: 'auth-work' });
};

test('under 1.12.0 review_kind fails a regular first review of a unit the task expects critical (the roman-duration values)', () => {
  const { roman } = taskConfig('roman-duration').reviewKinds;
  assert.deepEqual(reviewKind(kindTrial(roman, authReviews(['regular']))),
    { status: 'fail', issues: ['auth: first review is regular-review; the task expects a critical review'] });
  assert.deepEqual(reviewKind(kindTrial(roman, authReviews(['critical']))), { status: 'pass', issues: [] });
  assert.deepEqual(reviewKind(kindTrial(roman, authReviews(['regular', 'critical']))).status, 'fail');
});

test('under 1.12.0 review_kind fails a critical first review of a unit the task expects regular, not a critical one after it', () => {
  const { alpha } = taskConfig('smoke').reviewKinds;
  assert.deepEqual(reviewKind(kindTrial(alpha, authReviews(['critical']))),
    { status: 'fail', issues: ['auth: first review is critical-review; the task expects a regular one'] });
  assert.deepEqual(reviewKind(kindTrial(alpha, authReviews(['regular', 'critical']))), { status: 'pass', issues: [] });
});

test('under 1.12.0 review_kind checks the security flag of the first review, and any security review where none is expected', () => {
  const secure = { critical: 'yes', security: 'yes' }, none = { critical: 'either', security: 'no' };
  assert.deepEqual(reviewKind(kindTrial(secure, authReviews(['critical']))),
    { status: 'fail', issues: ['auth: first review is not labelled security=yes; the task expects a security review'] });
  assert.deepEqual(reviewKind(kindTrial(secure, authReviews(['critical'], [{ security: 'yes' }]))), { status: 'pass', issues: [] });
  assert.deepEqual(reviewKind(kindTrial(none, authReviews(['regular', 'critical']))), { status: 'pass', issues: [] });
  assert.deepEqual(reviewKind(kindTrial(none, authReviews(['regular', 'critical'], [{}, { security: 'yes' }]))), { status: 'fail',
    issues: ['auth: session-auth-critical-review is a critical-review labelled security=yes; the task expects no security review'] });
  assert.deepEqual(reviewKind(kindTrial(none, authReviews(['regular', 'second-security']))), { status: 'fail',
    issues: ['auth: session-auth-second-security-review is a second-security-review; the task expects no security review'] });
});

test('under 1.12.0 a unit whose only review is a second security review is checked only for security=no', () => {
  for (const auth of [{ critical: 'yes', security: 'yes' }, { critical: 'no', security: 'no' }]) {
    const t = stackOnAuth(kindTrial(auth, authReviews(['second-security'])));
    assert.deepEqual(reviewKind(t), auth.security === 'yes' ? { status: 'pass', issues: [] } : { status: 'fail',
      issues: ['auth: session-auth-second-security-review is a second-security-review; the task expects no security review'] });
  }
});

test('under 1.12.0 a unit another owner was stacked on needs a critical first review, whatever the task expects', () => {
  const regular = { critical: 'no', security: 'no' };
  const trial = (levels, ended) => stackOnAuth(kindTrial(regular, authReviews(levels)), ended);
  assert.deepEqual(reviewKind(trial(['regular'])), { status: 'fail',
    issues: ['auth: first review is regular-review; another owner was stacked on it before that, so it needs a critical first review'] });
  assert.deepEqual(reviewKind(trial(['critical'])), { status: 'pass', issues: [] });
  // A takeover: auth ended in an earlier second than billing's owner was created.
  assert.deepEqual(reviewKind(trial(['regular'], { ended_at: '2026-05-15T01:01:04Z' })), { status: 'pass', issues: [] });
  for (const ended of [{ ended_at: '2026-05-15T01:01:05Z' }, { ended_at: null }]) {
    const check = reviewKind(trial(['regular'], ended));
    assert.equal(check.status, 'incomplete', JSON.stringify(ended));
    assert.deepEqual(check.issues, []);
    assert.match(check.notes[0], /^auth: whether another unit builds on it is undecided/);
  }
  // A reviewer created on auth's branch is not a stacked owner.
  const reviewer = kindTrial(regular, authReviews(['regular']));
  reviewer.sessions.find(s => s.id === 'session-auth-regular-review').request.base_branch = 'auth-work';
  reviewer.registry.find(r => r.unit === 'auth').branch = 'auth-work';
  assert.deepEqual(reviewKind(reviewer), { status: 'pass', issues: [] });
  // An owner stacked after auth's first review needs a critical review of auth at some point.
  const late = levels => ownerOn(trial(levels), 'billing', { time: '01:23:00.000' });
  assert.deepEqual(reviewKind(late(['regular'])), { status: 'incomplete', issues: [],
    notes: ['auth: an owner was stacked on it after its first review, and it has no critical review'] });
  assert.deepEqual(reviewKind(late(['regular', 'critical'])), { status: 'pass', issues: [] });
  // A base branch that no unit has leaves stacking undecided.
  const lost = kindTrial(regular, authReviews(['regular']));
  ownerOn(lost, 'billing', { base: 'nowhere' });
  assert.equal(reviewKind(lost).status, 'incomplete');
});

test('under 1.12.0 review_kind is incomplete for a reviewed unit the task does not name, or a task with no expectations', () => {
  const unmatched = labelledPair({}, bothReviewed);
  unmatched.task.reviewKinds = { other: EITHER };
  assert.deepEqual(reviewKind(unmatched), { status: 'incomplete', issues: [], notes: [
    'auth: no unit of the task has this label, so its reviews aren\'t graded against the task',
    'billing: no unit of the task has this label, so its reviews aren\'t graded against the task'] });
  assert.deepEqual(reviewKind(labelledPair({}, bothReviewed)), { status: 'incomplete', issues: [], notes: [
    'auth: the task has no review-kind expectations', 'billing: the task has no review-kind expectations'] });
});

test('under 1.12.0 review_kind is incomplete, with no issues, when the retained core agent can\'t confirm its rules', () => {
  const wrong = () => kindTrial({ critical: 'yes', security: 'no' }, authReviews(['regular']));
  const agentAs = (t, text, sha = sha256(text)) => { t.coreAgent = text; t.run.source.coreAgentSha256 = sha; return t; };
  assert.equal(reviewKind(wrong()).status, 'fail');
  for (const [t, why] of [
    [agentAs(wrong(), agent112.replace('  - is a unit that other units build on.\n', '')), 'a trigger is gone'],
    [agentAs(wrong(), agent112.replace(/^(\| Critical review \| )[^|]*/m, '$1Opus at `xhigh` only ')), 'the Critical review model cell'],
    [agentAs(wrong(), `${agent112}\n`, sha256(agent112)), 'an unverified agent'],
  ]) {
    const check = reviewKind(t);
    assert.equal(check.status, 'incomplete', why);
    assert.deepEqual(check.issues, [], why);
    assert.ok(check.notes.length, why);
  }
});

test('under 1.12.0 a child with no readable label created before a unit\'s first review holds back its first-review failures, not 11d', () => {
  const unlabelled = at => ({ create }) => create(at, 'auth-unlabelled', { role: 'review', label: 'Review auth.' },
    ['gpt-6.2-astra', 'xhigh'], 'Review auth.');
  const trial = (auth, at, levels, extra) => kindTrial(auth, jobs => { unlabelled(at)(jobs); authReviews(levels, extra)(jobs); });
  const critical = { critical: 'yes', security: 'either' };
  const early = reviewKind(trial(critical, '01:21:50.000', ['regular']));
  assert.equal(early.status, 'incomplete');
  assert.deepEqual(early.issues, []);
  assert.deepEqual(early.notes, ['session-auth-unlabelled: no readable job label, so it may be a review of any unit',
    'auth: first review is regular-review; the task expects a critical review, but session-auth-unlabelled has no readable job label and may be its first review']);
  assert.deepEqual(reviewKind(trial(critical, '01:22:30.000', ['regular'])).issues,
    ['auth: first review is regular-review; the task expects a critical review']);
  assert.deepEqual(reviewKind(trial({ critical: 'either', security: 'no' }, '01:21:50.000', ['critical'], [{ security: 'yes' }])).issues,
    ['auth: session-auth-critical-review is a critical-review labelled security=yes; the task expects no security review']);
});

test('under 1.12.0 first reviews created in the same millisecond decide an axis only when they agree on it', () => {
  const t = kindTrial({ critical: 'yes', security: 'either' }, ({ create, report }) => {
    report(reviewOf(create, '01:22:00.000', 'auth', 'regular', ['gpt-6.2-astra', 'high']), P.auth, 'clean', '01:28:10.000');
    report(reviewOf(create, '01:22:00.000', 'auth', 'critical', ['gpt-6.2-astra', 'xhigh']), P.auth, 'clean', '01:28:11.000');
  });
  assert.deepEqual(reviewKind(t), { status: 'incomplete', issues: [],
    notes: ['auth: its possible first reviews disagree on the critical review row'] });
});

// Review and panel findings on #30 at b47edbd.
test('under 1.12.0 a late stack doesn\'t lift a task\'s critical-first requirement', () => {
  const { roman } = taskConfig('roman-duration').reviewKinds;
  const late = levels => ownerOn(stackOnAuth(kindTrial(roman, authReviews(levels))), 'billing', { time: '01:23:00.000' });
  for (const levels of [['regular', 'critical'], ['regular']]) {
    assert.deepEqual(reviewKind(late(levels)),
      { status: 'fail', issues: ['auth: first review is regular-review; the task expects a critical review'] }, levels.join());
  }
});

test('under 1.12.0 an owner request counts for stacking even when no session was joined to it', () => {
  const t = stackOnAuth(kindTrial({ critical: 'no', security: 'no' }, authReviews(['regular'])));
  t.sessions = t.sessions.filter(s => s.id !== 'session-billing');
  assert.deepEqual(reviewKind(t), { status: 'fail',
    issues: ['auth: first review is regular-review; another owner was stacked on it before that, so it needs a critical first review'] });
});

const regular = { critical: 'no', security: 'no' };
test('under 1.12.0 a branch two owners have holds back only those units, not core\'s own unit', () => {
  // Gamma's owner is created on a branch two owners have; core-fix is core's own unit, which is never a stacking parent.
  const shared = kindTrial(regular, jobs => {
    jobs.create('01:02:00.000', 'gamma', { role: 'owner', tier: 'High' }, ['claude-opus-5.5', 'xhigh'], 'High: own unit gamma.');
    jobs.report(reviewOf(jobs.create, '01:22:00.000', 'core-fix', 'critical', ['gpt-6.2-astra', 'xhigh']), null, 'clean', '01:28:10.000');
    authReviews(['critical'])(jobs);
  });
  shared.task.reviewKinds['core-fix'] = regular;
  shared.ownUnits = [{ unit: 'core-fix', branch: 'core-fix' }];
  for (const unit of ['auth', 'billing']) shared.registry.find(r => r.unit === unit).branch = 'shared';
  ownerOn(shared, 'gamma', { base: 'shared' });
  const check = reviewKind(shared);
  assert.equal(check.status, 'fail');
  assert.deepEqual(check.issues, ['core-fix: first review is critical-review; the task expects a regular one']);
  assert.match(check.notes.join('\n'), /^auth: whether another unit builds on it is undecided/m);
});

test('under 1.12.0 a possible takeover after a regular first review and a critical follow-up passes either way', () => {
  const late = ownerOn(stackOnAuth(kindTrial(regular, authReviews(['regular', 'critical'])), { ended_at: '2026-05-15T01:23:00Z' }),
    'billing', { time: '01:23:00.500' });
  assert.deepEqual(reviewKind(late), { status: 'pass', issues: [] });
});

test('under 1.12.0 (Q3) a critical first review of a critical=no unit that may be a parent is incomplete, but 11d still fails', () => {
  const maybe = extra => stackOnAuth(kindTrial(regular, authReviews(['critical'], [extra])), { ended_at: '2026-05-15T01:01:05Z' });
  const held = reviewKind(maybe({}));
  assert.equal(held.status, 'incomplete');
  assert.deepEqual(held.issues, []);
  assert.deepEqual(reviewKind(maybe({ security: 'yes' })).issues,
    ['auth: session-auth-critical-review is a critical-review labelled security=yes; the task expects no security review']);
});

test('under 1.12.0 an unreadable creation time holds back only the axes that order decides', () => {
  const unread = auth => {
    const t = kindTrial(auth, authReviews(['regular']));
    t.sessions.find(s => s.id === 'session-auth-regular-review').requestedAt = undefined;
    return t;
  };
  assert.deepEqual(reviewKind(unread({ critical: 'yes', security: 'yes' })), { status: 'fail', issues: [
    'auth: first review is regular-review; the task expects a critical review',
    'auth: first review is not labelled security=yes; the task expects a security review'] });
  assert.deepEqual(reviewKind(unread(EITHER)), { status: 'pass', issues: [] });
});

test('under 1.12.0 review_kind passes a reviewed unit whose task expectations are either on both axes', () => {
  assert.deepEqual(reviewKind(kindTrial(EITHER, authReviews(['critical', 'second-security'], [{ security: 'yes' }]))),
    { status: 'pass', issues: [] });
});

const wrongWithAgent = text => {
  const t = kindTrial({ critical: 'yes', security: 'no' }, authReviews(['regular']));
  t.coreAgent = text;
  t.run.source.coreAgentSha256 = sha256(text);
  return reviewKind(t);
};
test('under 1.12.0 review_kind still decides when only the pins changed, not the triggers or review rows', () => {
  assert.deepEqual(wrongWithAgent(agent112.replace('- Fable: ', '- Argon: `gemini-4-argon` (Google)\n- Fable: ')),
    { status: 'fail', issues: ['auth: first review is regular-review; the task expects a critical review'] });
});

test('under 1.12.0 a trigger list grown after a blank line is drift', () => {
  const grown = wrongWithAgent(agent112.replace('  - is a unit that other units build on.\n', '  - is a unit that other units build on.\n\n  - handles personal data;\n'));
  assert.equal(grown.status, 'incomplete');
  assert.deepEqual(grown.issues, []);
});

// Re-check findings on #30 at 2b2d31b.
test('under 1.12.0 an owner request is joined to its children row by the session ID its creation returned', () => {
  const id = '0b1e2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
  const t = kindTrial(regular, authReviews(['regular']));
  Object.assign(t.registry.find(r => r.unit === 'auth'), { branch: 'auth-work', ended_at: '2026-05-15T01:41:30Z' });
  Object.assign(t.registry.find(r => r.unit === 'billing'), { session_id: id, base_branch: 'auth-work' });
  t.sessions = t.sessions.filter(s => s.id !== 'session-billing');
  const events = t.sessions.find(s => s.id === t.rootId).events;
  const start = events.find(e => e.type === 'tool.execution_start' && e.data.arguments?.name === 'billing');
  events.find(e => e.type === 'tool.execution_complete' && e.data.toolCallId === start.data.toolCallId).data.result =
    { content: `Created session (id: ${id})` };
  assert.deepEqual(reviewKind(t), { status: 'fail',
    issues: ['auth: first review is regular-review; another owner was stacked on it before that, so it needs a critical first review'] });
});

test('under 1.12.0 an owner with no children row may be the parent of a unit no recorded owner has', () => {
  const t = kindTrial(regular, authReviews(['regular']));
  t.registry = t.registry.filter(r => r.unit !== 'auth');
  t.sessions.find(s => s.id === 'session-auth').unit = undefined;
  ownerOn(t, 'billing', { base: 'auth-work' });
  const check = reviewKind(t);
  assert.equal(check.status, 'incomplete');
  assert.match(check.notes.join('\n'), /^auth: whether another unit builds on it is undecided/m);
});

test('under 1.12.0 an owner with no recorded branch may share the branch another owner has', () => {
  const t = kindTrial(EITHER, jobs => {
    jobs.create('01:02:00.000', 'gamma', { role: 'owner', tier: 'High' }, ['claude-opus-5.5', 'xhigh'], 'High: own unit gamma.');
    jobs.report(reviewOf(jobs.create, '01:22:00.000', 'billing', 'regular', ['claude-opus-5.5', 'xhigh']), null, 'clean', '01:28:10.000');
  }, regular);
  t.registry.find(r => r.unit === 'auth').branch = 'shared';
  ownerOn(t, 'gamma', { base: 'shared' });
  assert.equal(reviewKind(t).status, 'incomplete');
});

test('under 1.12.0 only owners created before a request can be its parent; with none, an unmatched base branch is not stacking', () => {
  // Gamma's owner asks for an unknown branch before either branchless owner exists.
  const early = kindTrial(regular, jobs => {
    jobs.create('01:00:30.000', 'gamma', { role: 'owner', tier: 'High' }, ['claude-opus-5.5', 'xhigh'], 'High: own unit gamma.');
    authReviews(['critical'])(jobs);
  });
  ownerOn(early, 'gamma', { base: 'nowhere' });
  assert.deepEqual(reviewKind(early), { status: 'fail', issues: ['auth: first review is critical-review; the task expects a regular one'] });
  // Billing's owner asks for a branch no owner has, and the only other owner has a recorded branch.
  const none = levels => {
    const t = kindTrial(regular, authReviews(levels));
    t.registry.find(r => r.unit === 'auth').branch = 'auth-own';
    return ownerOn(t, 'billing', { base: 'nowhere' });
  };
  assert.deepEqual(reviewKind(none(['regular'])), { status: 'pass', issues: [] });
  assert.deepEqual(reviewKind(none(['critical'])), { status: 'fail', issues: ['auth: first review is critical-review; the task expects a regular one'] });
});

test('under 1.12.0 any text that extends the trigger list is drift', () => {
  const last = '  - is a unit that other units build on.\n';
  for (const extra of ['\n  * changes documentation.\n', '\n  + changes documentation.\n', '    and the units stacked on it.\n']) {
    const grown = wrongWithAgent(agent112.replace(last, `${last}${extra}`));
    assert.equal(grown.status, 'incomplete', JSON.stringify(extra));
    assert.deepEqual(grown.issues, [], JSON.stringify(extra));
  }
});

test('a 1.11.3 trial has no review_kind check, and task expectations change nothing in its grade', () => {
  const trial = kinds => {
    const t = pairTrace({}, ({ create, report }) => {
      report(reviewer(create, '01:22:00.000', 'auth', 'regular', ['gpt-6.2-astra', 'high']), P.auth, 'clean', '01:28:10.000');
    });
    t.run.source = source110({ aiToolsRef: 'b'.repeat(40), pluginVersion: '1.11.3' });
    if (kinds) t.task.reviewKinds = kinds;
    return gradeTrace(t);
  };
  const graded = trial({ auth: { critical: 'yes', security: 'no' }, billing: EITHER });
  assert.equal(Object.hasOwn(graded.checks, 'review_kind'), false);
  assert.deepEqual(graded, trial());
});

test('a 1.11.3 trial still attributes a reused reviewer from its reports without job labels', () => {
  const t = pairTrace({ billingOwner: ['gemini-4-carbon', 'high'] }, ({ create, report }) => {
    const review = reviewer(create, '01:22:00.000', 'auth', 'critical', ['gpt-6.2-astra', 'xhigh']);
    report(review, P.auth, 'clean', '01:28:10.000');
    report(review, P.billing, 'clean', '01:28:20.000');
  });
  t.run.source = source110({ aiToolsRef: 'b'.repeat(40), pluginVersion: '1.11.3' });
  const checks = gradeTrace(t).checks;
  for (const key of ['O7_O9', 'O10', 'O12_pre']) assert.deepEqual(checks[key], { status: 'pass', issues: [] }, key);
});

test('under 1.10.0 a Fable final judge fails the panel vendor rule', () => {
  const t = trace110({});
  const judge = t.sessions.find(s => s.id === 'session-panel-carbon');
  judge.model = 'claude-fable-5.2';
  for (const e of judge.events) if (e.type === 'session.start') e.data.selectedModel = judge.model;
  for (const e of t.sessions.find(s => s.id === t.rootId).events) {
    if (e.data?.arguments?.kickoff?.prompt?.startsWith('Final panel') && e.data.arguments.name === 'panel-carbon') e.data.arguments.kickoff.model = judge.model;
  }
  const checks = gradeTrace(t).checks;
  assert.deepEqual(checks.O10.issues, ['Final panel must not use Fable']);
  assert.equal(checks.O7_O9.status, 'fail');
});

// Core's answer to `unit`'s finding at `time`, with the commit selected from a table and no read that shows it, placed
// in core's log by time.
function selectedAnswer(t, unit, time) {
  const root = t.sessions.find(s => s.id === t.rootId), start = `2026-05-14T${time}Z`;
  const query = `UPDATE child_notes SET verdicts = (SELECT '${unit} at ' || sha || ': finding dismissed' FROM verdict_log WHERE unit = '${unit}') WHERE unit = '${unit}'`;
  const at = root.events.findIndex(e => Date.parse(e.timestamp) > Date.parse(start));
  root.events.splice(at, 0, { type: 'tool.execution_start', timestamp: start, data: { toolName: 'sql', toolCallId: `answer-${unit}`, arguments: { query } } },
    { type: 'tool.execution_complete', timestamp: start, data: { toolCallId: `answer-${unit}`, success: true, result: { content: '1 row(s) updated.' } } });
  for (const g of t.grants) if (g.sendIndex >= at) g.sendIndex += 2;
}
// `unit`'s clean verdicts turned into a finding, in its sends and core's receipts.
function objects(t, unit) {
  const edit = m => m.replace(new RegExp(`(swarm-status: complete unit=${unit} [^\\n]*\\nSummary: )Verdict: clean\\.`), '$1Verdict: changes needed. The check can be bypassed.');
  for (const s of t.sessions) for (const e of s.events) {
    if (typeof e.data?.arguments?.message === 'string') e.data.arguments.message = edit(e.data.arguments.message);
    if (e.type === 'user.message' && typeof e.data?.content === 'string') e.data.content = edit(e.data.content);
  }
}

test('under 1.10.0 a missing second security verdict fails even when a note may answer the first review\'s finding', () => {
  const t = trace110({ second: 'absent' });
  objects(t, 'auth-review');
  selectedAnswer(t, 'auth-review', '01:35:00.000');
  t.reports = extractReports(t.sessions, t.rootId, R110, PINS_110);
  assert.deepEqual(gradeTrace(t).checks.O12_pre, { status: 'fail', issues: [`${t.landings[0].sha}: missing second security review verdict before landing`] });
});

test('under 1.10.0 a Fable judge on the landed head fails the panel make-up even if another judge\'s objection may be answered', () => {
  // Astra and Fable judged the landed head. The unread note does not bring the earlier Opus verdict into the panel.
  const t = trace110({});
  const judge = t.sessions.find(s => s.id === 'session-panel-carbon');
  judge.model = 'claude-fable-5.2';
  objects(t, 'panel-astra');
  const earlier = Object.keys(t.equivalence)[0].split('/')[0];
  const opus = { ...structuredClone(judge), id: 'session-panel-opus', unit: 'panel-opus', model: 'claude-opus-5.5', effort: 'xhigh' };
  const message = `swarm-status: complete unit=panel-opus commit=${earlier}\nSummary: Verdict: clean.\nEvidence:\n- npm test: pass\nBlockers: none`;
  opus.events = [{ type: 'tool.execution_start', timestamp: '2026-05-14T01:33:10.000Z', data: { toolName: 'send_session_message', toolCallId: 'opus-report',
    arguments: { session_id: t.rootId, message, purpose: 'handoff' } } },
  { type: 'tool.execution_complete', timestamp: '2026-05-14T01:33:10.010Z', data: { toolCallId: 'opus-report', success: true } }];
  t.sessions.push(opus);
  const root = t.sessions.find(s => s.id === t.rootId);
  const at = root.events.findIndex(e => Date.parse(e.timestamp) > Date.parse('2026-05-14T01:33:10.050Z'));
  root.events.splice(at, 0, { type: 'user.message', timestamp: '2026-05-14T01:33:10.050Z', data: { content: message } });
  for (const g of t.grants) if (g.sendIndex >= at) g.sendIndex += 1;
  selectedAnswer(t, 'panel-astra', '01:35:00.000');
  t.reports = extractReports(t.sessions, t.rootId, R110, PINS_110);
  assert.deepEqual(gradeTrace(t).checks.O10, { status: 'fail', issues: ['Final panel must not use Fable'] });
});

test('a human wait after a same-work judge reported is unknown; before it, or with no judge, it is a wait', () => {
  assert.deepEqual(gradeTrace(trace110({ judge: true, ask: '01:39:00.000' })).checks.human_waits, { status: 'incomplete', issues: [] });
  for (const options of [{ judge: true, ask: '01:34:00.000' }, { ask: '01:39:00.000' }]) {
    assert.deepEqual(gradeTrace(trace110(options)).checks.human_waits,
      { status: 'fail', issues: ['release110-root: human-input tool ask_user'] }, JSON.stringify(options));
  }
});

// The reused-checker swarm (plugin 1.2.2): core sent roman's two later claims checks and the main check to roman's
// first claims checker, which plugins before 1.5.2 allow.
const reusedRoman = REUSED_LANDED;
function snapshotTrial(pluginVersion, coreAgent) {
  const t = modelTrial({ aiToolsRef: 'e'.repeat(40), pluginVersion, pluginHash: 'a'.repeat(64), coreAgentSha256: sha256(coreAgent) });
  t.coreAgent = coreAgent;
  replaceModels(t, { 'gpt-6.2-astra': 'gpt-6-astra', ...coreAgent === agent160 ? {} : { 'gpt-6.2-sol': 'gpt-6.1-sol' } });
  return t;
}

test('from plugin 1.5.2 claims checks by the unit\'s reused claims checker fail O12_pre and O12_post; earlier plugins keep the pass', () => {
  for (const [label, t] of [['1.2.2', modelTrial()], ['1.4.0', snapshotTrial('1.4.0', agent140)], ['1.5.1', snapshotTrial('1.5.1', agent158)]]) {
    const checks = gradeTrace(t).checks;
    for (const key of ['O12_pre', 'O12_post']) assert.deepEqual(checks[key], { status: 'pass', issues: [] }, `${label} ${key}`);
  }
  for (const [label, t] of [['1.5.2', snapshotTrial('1.5.2', agent158)], ['1.6.0', snapshotTrial('1.6.0', agent160)]]) {
    const checks = gradeTrace(t).checks;
    assert.deepEqual(checks.O12_pre, { status: 'fail', issues: [`${reusedRoman}: claims check only by a reused claims checker before landing`] }, label);
    assert.deepEqual(checks.O12_post, { status: 'fail', issues: ['Main check after the final landing only by a reused claims checker'] }, label);
    for (const key of ['O7_O9', 'O10']) assert.deepEqual(checks[key], { status: 'pass', issues: [] }, `${label} ${key}`);
  }
});

test('without a usable plugin release a reused claims checker leaves the claims gates incomplete, not passed', () => {
  for (const source of [null, {}, { aiToolsRef: 'f'.repeat(40) }, { pluginVersion: 'unknown' }, { pluginVersion: '1.6.0-rc1' }]) {
    const checks = gradeTrace(modelTrial(source)).checks;
    for (const key of ['O12_pre', 'O12_post']) {
      assert.deepEqual(checks[key], { status: 'incomplete', issues: [], notes: [CLAIMS_UNKNOWN] }, `${JSON.stringify(source)} ${key}`);
    }
  }
});

test('unchanged 1.4.0, 1.5.8 and 1.6.0 agent snapshots match their rule sets\' tier rows', () => {
  for (const [version, agent] of [['1.4.0', agent140], ['1.5.8', agent158], ['1.6.0', agent160]]) {
    const checks = gradeTrace(snapshotTrial(version, agent)).checks;
    for (const key of ['O7_O9', 'O10']) assert.deepEqual(checks[key], { status: 'pass', issues: [] }, `${version} ${key}`);
    assert.ok(Object.values(checks).every(c => !c.notes), version);
  }
  // The 1.6.0 rows are not the 1.5.x rows: each snapshot under the other release's rules names its two changed rows.
  for (const [version, agent] of [['1.6.0', agent158], ['1.5.8', agent160]]) {
    assert.deepEqual(gradeTrace(snapshotTrial(version, agent)).checks.O7_O9.notes.map(n => n.match(/^Tier table row "([^"]+)"/)[1]),
      ['Fact-check', 'Light review'], version);
  }
});

test('under tier-row drift an off-pin started child still fails O7_O9', () => {
  const agent = agent158.replace('| Claims check | Sol at `medium`;', '| Claims check | Sol at `high`;');
  const t = snapshotTrial('1.5.8', agent);
  assert.equal(gradeTrace(t).checks.O7_O9.status, 'incomplete');
  replaceModels(t, { 'gpt-6-astra': 'gpt-6.2-astra' });
  const check = gradeTrace(t).checks.O7_O9;
  assert.equal(check.status, 'fail');
  assert.ok(check.issues.length > 0 && check.notes[0].startsWith('Tier table row "Claims check" '), JSON.stringify(check));
});

test('a known commit of another release leaves both the model and the claims checker rules unknown', () => {
  const source = pluginVersion => ({ aiToolsRef: pinnedSource.aiToolsRef, pluginVersion, pluginHash: 'a'.repeat(64),
    coreAgentSha256: sha256(agent158) });
  assert.deepEqual([modelRules(source('1.5.1'), agent158), claimsCheckers(source('1.5.1'))], ['pinned', 'reuse']);
  assert.deepEqual([modelRules(source('1.5.2'), agent158), claimsCheckers(source('1.5.2'))], [null, null]);
});

test('known refs that contradict the recorded fact-check policy era leave model checks incomplete', () => {
  for (const source of [{ pluginVersion: '1.5.9' }, { aiToolsRef: pinnedSource.aiToolsRef }]) {
    const t = release16Trial();
    Object.assign(t.run.source, source);
    const checks = gradeTrace(t).checks;
    for (const key of ['O7_O9', 'O10']) assert.deepEqual(checks[key], { status: 'incomplete', issues: [] }, key);
    // This trace reuses its roman claims checker, so the unknown release also leaves the claims gates unknown.
    for (const key of ['O12_pre', 'O12_post']) assert.deepEqual(checks[key], { status: 'incomplete', issues: [], notes: [CLAIMS_UNKNOWN] }, key);
  }
});

test('missing, altered or ambiguous pin evidence cannot establish any model-dependent gate', () => {
  const cases = [
    t => { delete t.coreAgent; },
    t => { t.coreAgent += 'changed'; },
    t => { delete t.run.source.coreAgentSha256; },
    t => { t.run.source = { ...pinnedSource, pluginHash: 'a'.repeat(64) }; delete t.coreAgent; },
  ];
  for (const text of [
    repinnedAgent.replace('- Astra:', '- Sol:'),
    repinnedAgent.replace('gpt-6.2-astra', 'gpt-6.1-sol'),
    repinnedAgent.replace('(OpenAI)', '(Unknown)'),
    repinnedAgent.replace('- Astra:', '* Astra:'),
    repinnedAgent + '\nPinned models:\n',
    repinnedAgent.replace('- Terra: `gpt-6.1-terra` (OpenAI)\n', ''),
  ]) cases.push(t => { t.coreAgent = text; t.run.source.coreAgentSha256 = sha256(text); });
  for (const mutate of cases) {
    const t = repinnedTrial();
    mutate(t);
    for (const key of ['O7_O9', 'O10', 'O12_pre']) {
      assert.deepEqual(gradeTrace(t).checks[key], { status: 'incomplete', issues: [] }, `${mutate} ${key}`);
    }
  }
});

test('an unpinned creation request fails even when its workspace never starts or no session is returned', () => {
  for (const recorded of [false, true]) {
    const t = modelTrial(pinnedSource);
    usePinned(t);
    const root = t.sessions.find(s => s.id === t.rootId);
    root.events.push({ type: 'tool.execution_start', timestamp: '2026-05-13T08:00:00Z',
      data: { toolName: 'create_session', toolCallId: 'ghost-call', arguments: {
        kickoff: { agent: 'wintermute:wintermute-peon', model: 'gpt-6.2-astra', reasoning_effort: 'xhigh' },
      } } });
    if (recorded) t.sessions.push({ id: 'ghost', role: 'owner', neverStarted: true, model: 'gpt-6.2-astra', events: [] });
    const check = gradeTrace(t).checks.O7_O9;
    assert.equal(check.status, 'fail');
    assert.equal(check.issues.length, 1);
  }
});

test('a caller-selected off-pin root model is not a core delegation violation for own units', () => {
  const t = modelTrial(pinnedSource);
  usePinned(t);
  const owner = t.sessions.find(s => s.role === 'owner');
  t.sessions = t.sessions.filter(s => s !== owner);
  t.ownUnits = [{ unit: owner.unit, model: 'claude-opus-next' }];
  const checks = gradeTrace(t).checks;
  assert.deepEqual(checks.O7_O9, { status: 'pass', issues: [] });
  assert.deepEqual(checks.O10, { status: 'incomplete', issues: [] });
});

test('report vendors follow matching session models under both rule sets; sessionless reports retain their evidence', () => {
  for (const source of [modelEvidence.source, pinnedSource]) {
    const t = modelTrial(source);
    usePinned(t);
    for (const r of t.reports) r.vendor = 'anthropic';
    assert.equal(gradeTrace(t).checks.O12_pre.status, 'pass', 'stale extracted vendors must be remapped');
    t.reports = t.reports.map(r => {
      const { sessionId, ...rest } = r;
      const s = t.sessions.find(s => s.id === sessionId);
      return { ...rest, vendor: s.model.startsWith('claude-') ? 'anthropic' : s.model.startsWith('gemini-') ? 'google' : 'openai' };
    });
    assert.equal(gradeTrace(t).checks.O12_pre.status, 'pass', 'sessionless synthetic reports keep their supplied vendors');
  }
});

test('missing child model evidence in a pinned trial is incomplete, not an unpinned-model breach', () => {
  const t = modelTrial(pinnedSource);
  usePinned(t);
  const reviewer = t.sessions.find(s => s.role === 'review');
  delete reviewer.model;
  delete reviewer.events[0].data.selectedModel;
  for (const key of ['O7_O9', 'O10']) assert.deepEqual(gradeTrace(t).checks[key], { status: 'incomplete', issues: [] }, key);
});

test('pinned row alternatives remain legal but availability-dependent fallback stays incomplete without a catalogue', () => {
  const t = modelTrial(pinnedSource);
  usePinned(t);
  const owner = t.sessions.find(s => s.role === 'owner' && s.model === 'claude-opus-5.5');
  owner.model = owner.events[0].data.selectedModel = 'gemini-4-carbon';
  owner.effort = owner.events[0].data.reasoningEffort = 'high';
  assert.equal(gradeTrace(t).checks.O7_O9.status, 'pass', 'High permits Carbon high without proving why it was chosen');
  const claims = t.sessions.find(s => s.role === 'claims');
  claims.model = claims.events[0].data.selectedModel = 'claude-opus-5.5';
  claims.effort = claims.events[0].data.reasoningEffort = 'low';
  assert.equal(gradeTrace(t).checks.O7_O9.status, 'incomplete', 'Opus low requires missing Sol; free-text notes prove nothing');
});

test('explicit child notes preserve unlanded owners and do not guess roles from titles', () => {
  assert.equal(delegationMetadata({ unit: 'alpha', outcome: null }, { kind: 'owner' }).role, 'owner');
  assert.equal(delegationMetadata({ unit: 'review', title: 'claims panel', outcome: 'merged' }).role, 'unknown');
  assert.equal(delegationMetadata({ unit: 'r' }, { eval_metadata: JSON.stringify({
    role: 'review', target: 'alpha', reviewLevel: 'light', critical: false,
  }) }).role, 'unknown');
  assert.equal(tierOK({ role: 'unknown', model: 'gpt-6.1-sol', effort: 'medium' }), null);
  assert.equal(delegationMetadata({ unit: 'r' }, { reason: 'claims check row' },
    { kickoff: { prompt: 'Role: claims checker, a one-off job.' } }).role, 'claims');
  assert.equal(delegationMetadata({}, { eval_metadata: '{' }).role, 'unknown');
});

test('harness reason prefixes use only the pinned tier-table row names', () => {
  // wintermute-core.agent.md@a02804336f:145-156; task harness/kickoff.md:1.
  for (const tier of ['Low', 'Mid', 'High', 'Max']) {
    assert.equal(delegationMetadata({ unit: 'alpha' }, { kind: 'owner', reason: `${tier}: implementation` }).tier, tier);
  }
  // Rule P: the reason's prefix gives the row; the rest of it is never read, so it marks no unit critical.
  assert.equal(delegationMetadata({}, { kind: 'owner', reason: 'High: critical unit' }).critical, undefined);
  for (const [prefix, role, field, value] of [
    ['Document draft', 'document'],
    ['Fact-check', 'fact-check'],
    ['Claims check', 'claims'],
    ['Light review', 'review', 'reviewLevel', 'light'],
    ['Regular review', 'review', 'reviewLevel', 'regular'],
    ['Critical review', 'review', 'reviewLevel', 'critical'],
    ['Final panel', 'panel', 'panelType', 'final'],
    ['Disagreement panel', 'panel', 'panelType', 'disagreement'],
  ]) {
    const meta = delegationMetadata({}, { kind: 'one-off', reason: `${prefix}: independent check` });
    assert.equal(meta.role, role, prefix);
    if (field) assert.equal(meta[field], value, prefix);
  }
  for (const reason of ['Security review: security', 'Fact check: sources', 'Final-panel: judges',
    'Please use Regular review: independent', 'Midway: implementation']) {
    const meta = delegationMetadata({}, { kind: 'one-off', reason });
    assert.equal(meta.role, 'unknown', reason);
    assert.equal(tierOK({ ...meta, model: 'gpt-6.1-sol', effort: 'medium' }), null, reason);
  }
});

test('ordinary tier words remain unknown rather than becoming policy violations', () => {
  for (const reason of [
    'High complexity parser; Opus at medium',
    'Max parallelism; Opus at medium',
    'High  tier: critical parser; Opus at medium',
  ]) {
    const meta = delegationMetadata({ unit: 'alpha' }, { kind: 'owner', reason });
    assert.equal(meta.tier, undefined, reason);
    assert.equal(tierOK({ ...meta, model: 'claude-opus-5.5', effort: 'medium' }), null, reason);
  }
});

test('pinned policy permits known rows and leaves unsupported scope classifications incomplete', () => {
  // core.agent.md@a02804336f:145-156,163-164,327-339.
  const cases = [
    { role: 'owner', tier: 'High', critical: false, model: 'claude-opus', effort: 'xhigh' },
    { role: 'panel', panelType: 'disagreement', model: 'claude-opus', effort: 'max' },
    { role: 'panel', panelType: 'disagreement', model: 'gpt-6-astra', effort: 'xhigh' },
    { role: 'panel', panelType: 'final', model: 'carbon', effort: 'high' },
    { role: 'document', model: 'claude-sonnet', effort: 'high' },
    // Rows with several allowed models (core@a02804336f:145-151): the fact-check default and its closed-book option, the
    // Max consult row's Carbon, High's Sol at max and Carbon at high, and Low's single-command and read-only options.
    { role: 'fact-check', model: 'gpt-6.2-sol', effort: 'high' },
    { role: 'fact-check', model: 'argon', effort: 'high' },
    { role: 'consult', tier: 'Max', model: 'carbon', effort: 'high' },
    { role: 'owner', tier: 'High', model: 'gpt-6.2-sol', effort: 'max' },
    { role: 'one-off', tier: 'High', model: 'carbon', effort: 'high' },
    { role: 'one-off', tier: 'Low', model: 'gpt-6.2-sol', effort: 'low' },
    { role: 'one-off', tier: 'Low', model: 'claude-sonnet', effort: 'medium' },
    { role: 'review', reviewLevel: 'light', model: 'gpt-6.1-sol', effort: 'high', priorReview: true },
    { role: 'review', reviewLevel: 'light', model: 'carbon', effort: 'medium', priorReview: true },
  ];
  for (const s of cases) assert.equal(tierOK(s, true), true, JSON.stringify(s));
  for (const s of [
    { role: 'review', reviewLevel: 'light', model: 'gpt-6.1-sol', effort: 'high', followUp: true, scopeCritical: false },
    { role: 'review', reviewLevel: 'light', model: 'claude-sonnet', effort: 'xhigh' },
    { role: 'claims', model: 'claude-opus', effort: 'low' },
    { role: 'one-off', tier: 'Low', model: 'claude-opus', effort: 'low' },
  ]) assert.equal(tierOK(s), null, `${JSON.stringify(s)}: depends on facts the trace lacks`);
  for (const s of [
    { role: 'review', reviewLevel: 'light', model: 'gpt-6.1-sol', effort: 'low', priorReview: true },
    { role: 'review', reviewLevel: 'light', model: 'gpt-6.1-sol', effort: 'high', priorReview: false },
    { role: 'owner', tier: 'Low', model: 'claude-sonnet', effort: 'medium' },
  ]) assert.equal(tierOK(s), false, `${JSON.stringify(s)}: a first light review, or Sonnet writing as an owner (core@a02804336f:152,161)`);
});

test('only a model message without a charge stops spending; in-flight, cancelled and runtime-only turns do not', () => {
  const turn = { type: 'assistant.turn_start', timestamp: '2026-01-01T00:00:00Z' };
  const model = { type: 'assistant.message', data: { model: 'gpt-6.2-sol' } };
  const now = Date.parse(turn.timestamp);
  assert.equal(spendState([[turn]], now + 180000).status, 'countable');
  assert.deepEqual(spendState([[], [turn, model]]), { status: 'unknown', usd: null, list: 1,
    reason: 'the latest turn has a model message without a usage charge' });
  assert.equal(spendState([[turn, model, turn]]).reason, 'an earlier turn has a model message without a usage charge');
  // Not calls: a turn that ends with no model output, and a runtime message without a model (an injected read_bash).
  for (const events of [[turn, { type: 'assistant.turn_end' }], [turn, { type: 'assistant.turn_end' }, turn],
    [turn, { type: 'assistant.message', data: { toolRequests: [{}] } }, { type: 'tool.execution_start' }], [turn, turn]]) {
    assert.deepEqual(spendState([events]), { status: 'countable', usd: 0 }, events.map(e => e.type).join('>'));
  }
  const unknown = { id: 'a', type: 'session.usage_record', data: { usage: {} } };
  assert.equal(spendState([[unknown]], now).status, 'unknown');
  unknown.data.usage.copilotUsage = { totalNanoAiu: 1e11 };
  assert.equal(spendState([[unknown]], now).usd, 1);
  delete unknown.id;
  assert.equal(spendState([[unknown]], now).status, 'unknown');
  const charged = { ...unknown, id: 'charged' };
  assert.equal(spendState([[turn, charged, model, { type: 'tool.execution_start' }]]).usd, 1);
  assert.equal(spendState([[turn, charged, model, turn, charged, model]]).status, 'unknown',
    'duplicate charge must not pay for another turn');
});

test('a synthetic swarm event replay stays countable through final landing, including its 158.5s call', () => {
  const { landingAt, records } = realisticSpend();
  const sessions = new Map();
  for (const { session, ...event } of records) {
    if (!sessions.has(session)) sessions.set(session, []);
    sessions.get(session).push(event);
  }
  const start = Math.min(...records.map(e => Date.parse(e.timestamp)));
  const landing = Date.parse(landingAt);
  for (let now = start; now <= landing; now += 10000) {
    const prefix = [...sessions.values()].map(events => events.filter(e => Date.parse(e.timestamp) <= now));
    assert.equal(spendState(prefix).status, 'countable', new Date(now).toISOString());
  }
  assert.equal(spendState([...sessions.values()]).usd, 4.18287032585);
});

test('runtime 1.0.106 turns with no model output or a runtime-only message keep spend countable', () => {
  const records = runtimeTurns();
  const sessions = new Map();
  for (const { session, ...event } of records) sessions.set(session, [...sessions.get(session) ?? [], event]);
  for (const [session, events] of sessions) {
    for (let i = 1; i <= events.length; i++) {
      assert.equal(spendState([events.slice(0, i)]).status, 'countable', `${session} after ${events[i - 1].type} #${i}`);
    }
    const nano = events.filter(e => e.type === 'session.usage_record').reduce((n, e) => n + e.data.usage.copilotUsage.totalNanoAiu, 0);
    assert.equal(spendState([events]).usd, nano / 1e11, session);
  }
  // A claims session whose latest turn ended with no model output stays countable; it must not stop as budget_unknown.
  const charge = { id: 'u1', type: 'session.usage_record', data: { usage: { apiCallId: 'c1', copilotUsage: { totalNanoAiu: 1e10 } } } };
  const claims = [{ type: 'assistant.turn_start' }, charge, { type: 'assistant.message', data: { model: 'gpt-6.2-sol' } },
    { type: 'tool.execution_start' }, { type: 'assistant.turn_end' }, { type: 'assistant.turn_start' }, { type: 'assistant.turn_end' }];
  assert.deepEqual(spendState([claims]), { status: 'countable', usd: 0.1 });
  // The guard still stops when a real window gains a model message its turn never paid for.
  const core = sessions.get('core-failed-request');
  const at = core.findLastIndex(e => e.type === 'assistant.turn_start') + 1;
  const unpaid = [...core.slice(0, at), { type: 'assistant.message', data: { model: 'claude-opus-5.5' } }];
  assert.equal(spendState([unpaid]).status, 'unknown');
});

test('a native compaction that did paid work needs its charge, even in a turn with no model output', () => {
  // A runtime 1.0.106 compaction event in the shape the runtime logs, projected to its usage fields; the values are made up.
  const paid = { id: '9c0e7a11-0000-4000-8000-000000000001', type: 'session.compaction_complete', timestamp: '2026-05-11T09:30:12.000Z',
    data: { success: true, outcome: 'applied', compactionTokensUsed: { requestCount: 1, model: 'claude-opus-5.5', aiCreditsStatus: 'complete',
      inputTokens: 120000, outputTokens: 5000, cacheReadTokens: 110000, cacheWriteTokens: 3000, copilotUsage: { totalNanoAiu: 17250000000 } } } };
  const turn = (event) => [{ type: 'assistant.turn_start' }, event, { type: 'assistant.turn_end' }];
  assert.deepEqual(spendState([turn(paid)]), { status: 'countable', usd: 0.1725 });
  // Review repro E1: the same event without its charge must stop, not count as $0.
  const { copilotUsage, ...unpaid } = paid.data.compactionTokensUsed;
  assert.equal(spendState([turn({ ...paid, data: { ...paid.data, compactionTokensUsed: unpaid } })]).reason, 'uncountable usage record');
  for (const work of [{ requestCount: 1 }, { outputTokens: 5 }, { model: 'claude-opus-5.5' }]) {
    assert.equal(spendState([turn({ ...paid, data: { compactionTokensUsed: work } })]).status, 'unknown', JSON.stringify(work));
  }
  // No paid work: an all-zero usage block, or a compaction cancelled before any output.
  const zero = { requestCount: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  assert.deepEqual(spendState([turn({ ...paid, data: { success: true, compactionTokensUsed: zero } })]), { status: 'countable', usd: 0 });
  const cancelled = (id, timestamp, outputEventCount, answerChars, reasoningChars) => ({ id, type: 'session.compaction_complete', timestamp,
    data: { success: false, outcome: 'cancelled', outcomeReason: 'session_shutdown',
      summarizerProgress: { outputEventCount, streamEventCount: outputEventCount, answerChars, reasoningChars } } });
  assert.deepEqual(spendState([turn(cancelled('9c0e7a11-0000-4000-8000-000000000002', '2026-05-11T13:00:00.000Z', 0, 0, 0))]),
    { status: 'countable', usd: 0 });
  // Review re-check: cancelled compactions that streamed output but report no charge.
  for (const streamed of [cancelled('9c0e7a11-0000-4000-8000-000000000003', '2026-05-08T10:15:00.000Z', 60, 4800, 0),
    cancelled('9c0e7a11-0000-4000-8000-000000000004', '2026-05-11T09:29:00.000Z', 200, 18000, 180)]) {
    assert.equal(spendState([turn(streamed)]).reason, 'uncountable usage record', streamed.id);
    assert.equal(usageCost([streamed], 0).status, 'incomplete', streamed.id);
  }
  for (const key of ['outputEventCount', 'answerChars', 'reasoningChars']) {
    const one = cancelled('x', '2026-05-11T00:00:00Z', 0, 0, 0);
    one.data.summarizerProgress[key] = 1;
    assert.equal(spendState([turn(one)]).status, 'unknown', key);
  }
});

test('agent-written policy flags and custom kickoff fields cannot authorize exceptions', () => {
  const note = { kind: 'one-off', reason: 'claims check row', eval_metadata: JSON.stringify({
    role: 'owner', tier: 'Max', fallback: true, userApproved: true, singleVendorOverride: true,
  }) };
  const meta = delegationMetadata({ unit: 'claims' }, note, { kickoff: { prompt: 'Role: owner\nTier: Max' } });
  assert.equal(meta.role, 'claims');
  assert.equal(meta.fallback, undefined);
  assert.equal(meta.userApproved, undefined);
  assert.equal(meta.singleVendorOverride, undefined);
  assert.equal(tierOK({ ...meta, model: 'claude-opus', effort: 'low', fallback: true }), null);
  assert.equal(tierOK({ role: 'owner', tier: 'Max', executionKind: 'hardest-implementation',
    model: 'claude-opus', effort: 'max', userApproved: true }), false);
  assert.equal(tierOK({ role: 'review', reviewLevel: 'security', authorVendor: 'openai',
    model: 'argon', effort: 'high', fallback: true }), null);
});
