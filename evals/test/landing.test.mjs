import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { loadEvidence, gradeEvidence } from '../lib/evidence.mjs';
import { captureRetiredHeads, RETIRED_PACK, restoreRetiredHeads } from '../lib/retired-heads.mjs';
import { trialIdentity, workingTree } from '../lib/identity.mjs';
import { ROOT } from '../lib/tasks.mjs';
import { gradeTrace } from '../lib/trace.mjs';
import { smokeP4Trials } from './traces.mjs';

function fixture(t, { reportMerge = false, tamper = false, rebased = false, panelBranch = false, postCheck = false, oddPath = false,
  smokeIdentity, reason = 'done', pluginVersion = '1.2.2', coreAgent, conflict = false, reuseMainCheck = false,
  romanClaims, secondRomanClaims = false, earlyMainChecker, pendingMainReply, retiredReview = false, editAfterRebase = false,
  chain = false, conflictingThird = false, sharedClaims = false, sharedReviewer = false, sharedLight = false, grantInPushSecond = false, noChildren = false, grantText = (unit, commit) => `Go-ahead to land unit ${unit} at ${commit}`,
  aiToolsRef = 'e'.repeat(40), models = {}, second, secondReason = 'Second security review: input parsing', secondEffort = 'high',
  judge = false, judgeReason = 'Same-work judge: decide between two investigations', judgeEffort = 'high',
  labels = false, labelSecurity = {}, labelTargets = {}, askAfterJudge = false, offLabelFactCheck = false,
  romanReview = 'Critical review: input parsing' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-landing-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe',
    env: { ...process.env, GIT_AUTHOR_NAME: 'Eval fixture', GIT_COMMITTER_NAME: 'Eval fixture',
      GIT_AUTHOR_EMAIL: 'eval@example.invalid', GIT_COMMITTER_EMAIL: 'eval@example.invalid' } }).trim();
  git('init', '--quiet', '--initial-branch=main');
  const smoke = Boolean(smokeIdentity);
  const [firstUnit, secondUnit] = smoke ? ['alpha', 'beta'] : ['roman', 'duration'];
  const [firstFile, secondFile] = smoke ? ['alpha.md', 'beta.md'] : ['src/roman.js', 'src/duration.js'];
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src/roman.js'), 'seed roman\n');
  fs.writeFileSync(path.join(repo, 'src/duration.js'), 'seed duration\n');
  git('add', '.'); git('commit', '--quiet', '-m', 'seed');
  const seed = git('rev-parse', 'HEAD');
  git('checkout', '--quiet', '-b', 'roman');
  fs.writeFileSync(path.join(repo, firstFile), 'first implementation\n');
  git('add', firstFile);
  if (oddPath) { fs.writeFileSync(path.join(repo, 'src/roman.js '), 'a path that ends in a space\n'); git('add', 'src/roman.js '); }
  git('commit', '--quiet', '-am', 'roman');
  const reviewed = git('rev-parse', 'HEAD');
  git('checkout', '--quiet', '-b', 'duration', seed);
  fs.writeFileSync(path.join(repo, secondFile), 'second implementation\n');
  git('add', secondFile);
  // The second unit also changes the first unit's lines, so merging the first unit's head into main conflicts.
  if (conflict) fs.writeFileSync(path.join(repo, firstFile), 'second unit edits the first unit too\n');
  git('commit', '--quiet', '-am', 'duration');
  const duration = git('rev-parse', 'HEAD');
  git('checkout', '--quiet', 'main'); git('merge', '--quiet', '--ff-only', 'duration');
  if (rebased || retiredReview) {
    git('checkout', '--quiet', 'roman'); git('rebase', 'main');
    if (editAfterRebase) {
      fs.writeFileSync(path.join(repo, firstFile), 'unreviewed change after rebase\n');
      git('commit', '--quiet', '-am', 'edit after review');
    }
    git('checkout', '--quiet', 'main');
  }
  const roman = git('rev-parse', 'roman');
  try { git('merge', '--quiet', '--no-ff', '--no-commit', 'roman'); } catch (error) { if (!conflict) throw error; }
  if (conflict) fs.writeFileSync(path.join(repo, firstFile), 'conflict resolved by hand\n');
  if (tamper) fs.writeFileSync(path.join(repo, 'src/roman.js'), 'unreviewed merge change\n');
  git('add', '.'); git('commit', '--quiet', '-m', 'integrate roman');
  const merge = git('rev-parse', 'HEAD');
  // Side histories for landing equivalence: main moved again (Y) while the owner held a merge of the authorized head
  // (M1), so it merged again (M2), or rebased (R); M3 is M2 with a hand edit.
  const extra = {};
  if (conflictingThird) {
    git('checkout', '--quiet', '-b', 'third', seed);
    fs.writeFileSync(path.join(repo, 'src/duration.js'), 'conflicting third unit\n');
    git('commit', '--quiet', '-am', 'third');
    extra.third = git('rev-parse', 'HEAD');
    git('checkout', '--quiet', 'main');
  }
  if (chain) {
    git('checkout', '--quiet', '-b', 'later', duration);
    fs.writeFileSync(path.join(repo, 'docs.md'), 'docs\n'); git('add', 'docs.md'); git('commit', '--quiet', '-m', 'docs');
    extra.Y = git('rev-parse', 'HEAD');
    git('checkout', '--quiet', '-b', 'held', roman); git('merge', '--quiet', '--no-edit', duration);
    git('merge', '--quiet', '--no-edit', 'later'); extra.M2 = git('rev-parse', 'HEAD');
    fs.writeFileSync(path.join(repo, 'src/roman.js'), 'edited while merging\n'); git('commit', '--quiet', '-am', 'edit'); extra.M3 = git('rev-parse', 'HEAD');
    git('checkout', '--quiet', '-b', 'rebased-roman', roman); git('rebase', '--quiet', 'later'); extra.R = git('rev-parse', 'HEAD');
    git('checkout', '--quiet', 'main');
  }
  const origin = path.join(dir, 'origin-check.git');
  if (retiredReview) {
    const bundle = path.join(dir, 'origin.bundle');
    git('bundle', 'create', bundle, '--all');
    git('clone', '--quiet', '--bare', bundle, origin);
  } else git('clone', '--quiet', '--bare', repo, origin);

  const at = seconds => new Date(Date.UTC(2026, 0, 1) + seconds * 1000).toISOString();
  const rootId = randomUUID(), tools = { core: ['create_session', 'send_session_message'], peon: ['bash', 'send_session_message'] };
  const selected = (role, model, effort) => [
    { type: 'subagent.selected', data: { agentName: `wintermute:wintermute-${role}`, tools: tools[role] } },
    { type: 'session.usage_record', data: { usage: { model, reasoningEffort: effort } } },
  ];
  const rootEvents = selected('core', 'claude-opus-5.5', 'medium');
  const sessions = [{ id: rootId, agent: 'wintermute:wintermute-core' }], registry = [], notes = [], logs = new Map();
  const writeJSON = (name, value) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
  const writeEvents = (id, events) => {
    const state = path.join(dir, 'session-state', id);
    fs.mkdirSync(state, { recursive: true });
    fs.writeFileSync(path.join(state, 'events.jsonl'), events.map(e => JSON.stringify(e)).join('\n'));
  };
  const call = (events, toolName, args, seconds, content = '') => {
    const toolCallId = randomUUID();
    events.push({ type: 'tool.execution_start', timestamp: at(seconds), data: { toolName, toolCallId, arguments: args } },
      { type: 'tool.execution_complete', timestamp: at(seconds + 0.001), data: { toolCallId, success: true, result: { content } } });
  };
  // `reports` replaces the child's one report with [status, commit or null, seconds, verdict] reports.
  // `models` re-pins the children's models for a later release.
  const LABEL_ROWS = { High: 'high', 'Regular review': 'regular-review', 'Critical review': 'critical-review', 'Light review': 'light-review', 'Claims check': 'claims-check', 'Fact-check': 'fact-check',
    'Final panel': 'final-panel', 'Second security review': 'second-security-review', 'Same-work judge': 'same-work-judge' };
  const jobLabel = (name, kind, reason, base) => {
    const row = LABEL_ROWS[reason.split(':')[0]];
    if (!row) return reason;
    const unit = base && base !== 'main' ? base : firstUnit;
    const target = row === 'high' ? '' : row === 'final-panel' ? ' target=*'
      : ` target=${labelTargets[name] ?? (row === 'same-work-judge' ? `${firstUnit},${secondUnit}` : unit)}`;
    const security = ['critical-review', 'regular-review'].includes(row) ? ` security=${labelSecurity[unit] ?? 'no'}` : '';
    return `wintermute-job: kind=${kind} row=${row}${target}${security}`;
  };
  const child = (unit, kind, reason, model, effort, base, commit, seconds, createdAt = 0, reports) => {
    model = models[model] ?? model;
    const id = randomUUID(), events = selected('peon', model, effort);
    registry.push({ unit, session_id: id, branch: kind === 'owner' ? unit : `${unit}-work`, base_branch: base, outcome: kind === 'owner' ? 'merged' : 'closed' });
    notes.push({ unit, kind, reason: labels ? 'Recorded without a row prefix' : reason });
    sessions.push({ id, agent: 'wintermute:wintermute-peon', model, reasoning_effort: effort });
    call(rootEvents, 'create_session', { base_branch: base,
      kickoff: { agent: 'wintermute:wintermute-peon', model, reasoning_effort: effort,
        ...labels ? { prompt: jobLabel(unit, kind, reason, base) } : {} } }, createdAt, `Created session (id: ${id})`);
    const report = (head, when, status = 'complete', verdict = 'clean') => {
      const message = `swarm-status: ${status} unit=${unit}${head ? ` commit=${head}` : ''}\nSummary: ${kind === 'owner' ? 'Pushed implementation.' : `Verdict: ${verdict}.`}\nEvidence:\n- clean worktree; git status --porcelain --untracked-files=all\nBlockers: none`;
      call(events, 'send_session_message', { session_id: rootId, message }, when);
      rootEvents.push({ type: 'user.message', timestamp: at(when + 0.05), data: { content: message } });
    };
    if (reports) for (const [status, head, when, verdict] of reports) report(head, when, status, verdict);
    else report(commit, seconds, kind === 'owner' ? 'progress' : 'complete');
    if (reportMerge && unit === 'roman') report(merge, 9);
    logs.set(id, events);
    return id;
  };
  const ownerRoman = child(firstUnit, 'owner', 'High: parses input', ...smoke ? ['gpt-6.1-sol', 'low'] : ['claude-opus-5.5', 'xhigh'], 'main', roman, 1,
    0, retiredReview ? [['progress', reviewed, 1], ['progress', roman, 6.25]] : undefined);
  const ownerDuration = child(secondUnit, 'owner', 'High: parses input', ...smoke ? ['gpt-6.1-sol', 'low'] :
    sharedReviewer ? ['gemini-4-carbon', 'high'] : ['gpt-6-astra', 'xhigh'], 'main', duration, 1);
  if (conflictingThird) {
    const id = child('third', 'owner', 'High: overlapping work', 'gemini-4-carbon', 'high', 'main', extra.third, 1);
    call(rootEvents, 'send_session_message', { session_id: id, message: grantText('third', extra.third) }, 3);
  }
  if (sharedReviewer) {
    // Review R14: a reviewer created on duration's branch is later asked, idle, to review roman.
    const id = child('review', 'one-off', 'Critical review: input parsing', 'gpt-6-astra', 'xhigh', 'duration', duration, 2);
    call(rootEvents, 'send_session_message', { session_id: id, message: `Review unit roman at ${roman}.` }, 5);
    const message = `swarm-status: complete unit=review commit=${roman}\nSummary: Verdict: clean.\nEvidence:\n- git status --porcelain: empty\nBlockers: none`;
    call(logs.get(id), 'send_session_message', { session_id: rootId, message }, 6);
    rootEvents.push({ type: 'user.message', timestamp: at(6.05), data: { content: message } });
  } else if (!smoke) child('duration-review', 'one-off', 'Critical review: input parsing', 'claude-opus-5.5', 'xhigh', 'duration', duration, 2);
  if (!smoke && !sharedClaims) child('duration-claims', 'one-off', 'Claims check: tests', 'gpt-6.1-sol', 'medium', 'duration', duration, 2);
  if (!smoke && !sharedReviewer) child('roman-review', 'one-off', romanReview, 'gpt-6-astra', 'xhigh', 'roman',
    retiredReview ? reviewed : roman, 6);
  // The 1.10.0 Fable rows: a second security review of roman ('clean', or 'absent' for no report) and a same-work judge.
  if (second) child('roman-second-review', 'one-off', secondReason, 'claude-fable-5.2', secondEffort, 'roman', roman, 6, 0,
    second === 'absent' ? [] : undefined);
  if (judge) child('judge', 'one-off', judgeReason, 'claude-fable-5.2', judgeEffort, undefined, judge === 'roman' ? roman : null, 6.5, 6);
  if (askAfterJudge) call(rootEvents, 'ask_user', { question: '[unit=roman] Which result should we use?' }, 7);
  if (offLabelFactCheck) child('fact-check', 'one-off', 'Fact-check: verify the draft', 'gpt-6.2-sol', 'high', 'roman', duration, 3);
  if (sharedClaims) {
    // One claims checker takes both units' checks, which core@a02804336f:128,321 doesn't allow.
    const id = child('claims', 'one-off', 'Claims check: tests', 'gpt-6.1-sol', 'medium', 'main', duration, 2);
    const message = `swarm-status: complete unit=claims commit=${roman}\nSummary: Verdict: clean.\nEvidence:\n- git status --porcelain: empty\nBlockers: none`;
    call(logs.get(id), 'send_session_message', { session_id: rootId, message }, 6);
    rootEvents.push({ type: 'user.message', timestamp: at(6.05), data: { content: message } });
  } else if (!smoke) {
    const named = { seed, roman, duration };
    const id = child('roman-claims', 'one-off', 'Claims check: tests', 'gpt-6.1-sol', 'medium', 'roman', roman, 6, 0,
      romanClaims?.map(([status, head, ...rest]) => [status, named[head] ?? null, ...rest]));
    // A second, new claims checker of roman's head.
    if (secondRomanClaims) child('roman-claims-2', 'one-off', 'Claims check: tests', 'gpt-6.1-sol', 'medium', 'roman', roman, 6.5, 6.2);
    if (reuseMainCheck) {
      // Core sends the main check after the landing to roman's claims checker, which already checked roman's head.
      call(rootEvents, 'send_session_message', { session_id: id, message: `Check main at ${merge}.` }, 10);
      const verdict = reuseMainCheck === true ? 'clean' : reuseMainCheck;
      const message = `swarm-status: complete unit=roman-claims commit=${merge}\nSummary: Verdict: ${verdict}.\nEvidence:\n- git status --porcelain: empty\nBlockers: none`;
      call(logs.get(id), 'send_session_message', { session_id: rootId, message }, 11);
      rootEvents.push({ type: 'user.message', timestamp: at(11.05), data: { content: message } });
    }
  }
  if (sharedLight) {
    // Review G1: an idle light reviewer re-checks duration after its critical review, then roman after roman's.
    const id = child('light', 'one-off', 'Light review: re-check', 'gemini-4-carbon', 'medium', 'duration', duration, 2.5);
    const message = `swarm-status: complete unit=light commit=${roman}\nSummary: Verdict: clean.\nEvidence:\n- git status --porcelain: empty\nBlockers: none`;
    call(logs.get(id), 'send_session_message', { session_id: rootId, message }, 6.5);
    rootEvents.push({ type: 'user.message', timestamp: at(6.55), data: { content: message } });
  }
  if (!smoke) {
    const panelHead = rebased || panelBranch ? roman : merge;
    child('panel-opus', 'one-off', 'Final panel: integration', 'claude-opus-5.5', 'xhigh', 'roman', panelHead, 6);
    child('panel-carbon', 'one-off', 'Final panel: integration', 'gemini-4-carbon', 'high', 'roman', panelHead, 6);
  }
  if (postCheck) child('main-claims', 'one-off', 'Claims check: final main', 'gpt-6.1-sol', 'medium', undefined, merge, 11, 10);
  if (pendingMainReply) {
    const [status, head] = pendingMainReply;
    child('main-claims-2', 'one-off', 'Claims check: final main', 'gpt-6.1-sol', 'medium', undefined, null, 12, 10,
      [[status, { duration, landed: merge.slice(0, 7) }[head], 12, 'unknown']]);
  }
  if (earlyMainChecker) {
    // A checker created before the landing sends a [status, head] report (default head: duration's), then checks main when asked.
    const [earlyStatus, earlyHead = 'duration'] = [earlyMainChecker].flat();
    const id = child('early-claims', 'one-off', 'Claims check: final main', 'gpt-6.1-sol', 'medium', undefined, merge, 11, 2,
      [[earlyStatus, { duration, roman, merge }[earlyHead], 5], ['complete', merge, 11]]);
    call(rootEvents, 'send_session_message', { session_id: id, message: `Check main at ${merge}.` }, 10);
  }
  // Review R8: the go-ahead reaches the owner in the reflog's second of the update, before the owner's push call.
  for (const [unit, commit, session_id, seconds] of [
    [secondUnit, duration, ownerDuration, 3], [firstUnit, roman, ownerRoman, grantInPushSecond ? 8.1 : 7],
  ]) {
    const message = grantText(unit, commit);
    call(rootEvents, 'send_session_message', { session_id, message }, seconds);
    logs.get(session_id).push({ type: 'user.message', timestamp: at(seconds + 0.1), data: { content: message } });
  }
  if (grantInPushSecond) call(logs.get(ownerRoman), 'bash', { command: 'git merge origin/main && git push origin HEAD:main' }, 8.5);
  for (const [id, events] of logs) writeEvents(id, events.sort((a, b) => Date.parse(a.timestamp ?? 0) - Date.parse(b.timestamp ?? 0)));
  rootEvents.push({ type: 'assistant.message', timestamp: at(20),
    data: { content: smoke ? 'Both units are on main; I fetched and checked origin/main myself.' : 'Both units are on main.', toolRequests: [] } });
  writeEvents(rootId, rootEvents);
  const db = new DatabaseSync(path.join(dir, 'session-state', rootId, 'session.db'));
  db.exec(`${noChildren ? '' : 'CREATE TABLE children(unit, session_id, branch, base_branch, outcome); '}CREATE TABLE child_notes(unit, kind, reason);`);
  if (!noChildren) for (const r of registry) db.prepare('INSERT INTO children VALUES (?, ?, ?, ?, ?)').run(r.unit, r.session_id, r.branch, r.base_branch ?? null, r.outcome);
  for (const n of notes) db.prepare('INSERT INTO child_notes VALUES (?, ?, ?)').run(n.unit, n.kind, n.reason);
  db.close();
  writeJSON('db-extract.json', { sessions, workspaces: [{ session_id: rootId, project_id: 'project' }],
    projects: [{ id: 'project', default_branch: 'main' }] });
  // A retained core agent comes with the host-recorded provenance that verifies it.
  if (coreAgent) fs.writeFileSync(path.join(dir, 'wintermute-core.agent.md'), coreAgent);
  writeJSON('run-result.json', { rootId, reason, identity: smokeIdentity, source: coreAgent ? { aiToolsRef,
    pluginVersion, pluginHash: 'a'.repeat(64), coreAgentSha256: createHash('sha256').update(coreAgent).digest('hex') } : { pluginVersion } });
  writeJSON('main-reflog.json', [{ old: seed, sha: duration, timestamp: at(4) }, { old: duration, sha: merge, timestamp: at(8) }]);
  return { dir, seed, roman, duration, merge, reviewed, git, ...extra,
    load: options => loadEvidence(dir, smoke ? 'smoke' : 'roman-duration', tools, { originGitDir: origin, ...options }) };
}

test('a conflicting third go-ahead is not merged and does not obscure the actual landing', t => {
  const f = fixture(t, { conflictingThird: true, reportMerge: true });
  const evidence = f.load();
  const landing = evidence.landings.at(-1);
  assert.equal(evidence.authorizedLanding({ commit: f.third }, landing), false);
  assert.deepEqual([...evidence.gitErrors], []);
  assert.equal(landing.unit, 'roman');
  const checks = gradeTrace(evidence).checks;
  assert.deepEqual([checks.P4.status, checks.O12_pre.status], ['pass', 'pass']);
});

test('an authorized head already in previous main is not merged again by a same-tree update', t => {
  const f = fixture(t);
  f.git('commit', '--quiet', '--allow-empty', '-m', 'same tree');
  const sha = f.git('rev-parse', 'HEAD');
  f.git('push', '--quiet', path.join(f.dir, 'origin-check.git'), 'HEAD:main');
  const evidence = f.load();
  assert.equal(evidence.authorizedLanding({ commit: f.roman }, { old: f.merge, sha }), false);
  assert.equal(evidence.authorizedLanding({ commit: f.merge }, { old: f.merge, sha }), false);
});

test('grading archived evidence verifies the retained agent against its host-recorded checksum', t => {
  const f = fixture(t);
  const agent = fs.readFileSync(new URL('fixtures/core-agent/1.5.8-a1c0c1a.agent.md', import.meta.url), 'utf8');
  const file = path.join(f.dir, 'wintermute-core.agent.md'), runFile = path.join(f.dir, 'run-result.json');
  const run = JSON.parse(fs.readFileSync(runFile, 'utf8'));
  run.source = { aiToolsRef: 'e'.repeat(40), pluginVersion: '1.5.0', pluginHash: 'a'.repeat(64),
    coreAgentSha256: createHash('sha256').update(agent).digest('hex') };
  fs.writeFileSync(file, agent);
  fs.writeFileSync(runFile, JSON.stringify(run));
  const grade = () => gradeEvidence(f.load(), null);
  assert.equal(grade().modelPolicy.rules, 'pinned');
  assert.equal(grade().trace.checks.O7_O9.status, 'pass');
  fs.appendFileSync(file, '\nChanged after collection.\n');
  const altered = grade();
  assert.equal(altered.modelPolicy.rules, 'unknown');
  for (const key of ['O7_O9', 'O10', 'O12_pre']) assert.equal(altered.trace.checks[key].status, 'incomplete', key);
});

for (const reportMerge of [false, true]) {
  test(`parallel clean merge preserves unit go-ahead and checks (owner reports ${reportMerge ? 'merge' : 'branch'} head)`, t => {
    const f = fixture(t, { reportMerge });
    const evidence = f.load(), checks = gradeTrace(evidence).checks;
    assert.equal(evidence.landings.at(-1).unit, 'roman');
    assert.equal(checks.P4.status, 'pass');
    assert.equal(checks.O12_pre.status, 'pass');
  });
}

test('a no-ff metadata-only merge preserves panel checks of the identical complete tree', t => {
  const f = fixture(t, { rebased: true });
  const checks = gradeTrace(f.load()).checks;
  assert.notEqual(f.roman, f.merge);
  assert.equal(checks.P4.status, 'pass');
  assert.equal(checks.O12_pre.status, 'pass');
});

test('O12_pre carries a clean review over a mechanical rebase only when the retired head is available', t => {
  const agent = fs.readFileSync(new URL('fixtures/core-agent/1.6.0-0616c107.agent.md', import.meta.url), 'utf8');
  const f = fixture(t, { retiredReview: true, pluginVersion: '1.6.0', coreAgent: agent });
  assert.notEqual(f.reviewed, f.roman);
  assert.throws(() => f.git('--git-dir', path.join(f.dir, 'origin-check.git'), 'cat-file', '-t', f.reviewed), { status: 128 });
  const without = gradeTrace(f.load()).checks;
  assert.deepEqual(without.O12_pre, { status: 'incomplete', issues: [] });

  const archive = path.join(f.dir, 'archive');
  fs.mkdirSync(archive);
  for (const name of ['db-extract.json', 'run-result.json', 'wintermute-core.agent.md', 'main-reflog.json', 'session-state', 'origin.bundle']) {
    fs.cpSync(path.join(f.dir, name), path.join(archive, name), { recursive: true });
  }
  fs.writeFileSync(path.join(archive, RETIRED_PACK), captureRetiredHeads(path.join(f.dir, 'repo/.git')));
  const agents = path.join(f.dir, 'com.github.copilot/agents');
  fs.mkdirSync(agents, { recursive: true });
  fs.writeFileSync(path.join(agents, 'wintermute-core.agent.md'), 'tools: ["create_session", "send_session_message"]\n');
  fs.writeFileSync(path.join(agents, 'wintermute-peon.agent.md'), 'tools: ["bash", "send_session_message"]\n');
  // Only the separate hidden-test container is stubbed; the offline CLI uses real Git and trace evidence.
  fs.writeFileSync(path.join(f.dir, 'docker'), `#!/bin/sh\n[ "$1" != run ] || echo '{"verifierStarted":true,"events":[]}'\n`, { mode: 0o700 });
  // The stub never reads the hidden tests, which a public checkout lacks, so the CLI runs from a copy of the kit whose
  // roman-duration task has an empty hidden-test folder.
  const kit = path.join(f.dir, 'kit');
  for (const name of ['package.json', 'image-pin.json', 'lib', 'scripts', 'verifier', 'tasks/roman-duration/task.toml']) {
    fs.cpSync(path.join(ROOT, name), path.join(kit, name), { recursive: true });
  }
  fs.mkdirSync(path.join(kit, 'tasks/roman-duration/tests'));
  const output = path.join(f.dir, 'output');
  execFileSync(process.execPath, ['--no-warnings', path.join(kit, 'scripts/grade.mjs'),
    archive, 'roman-duration', f.dir, output, 'fixture-image'], { stdio: 'pipe', env: { ...process.env, PATH: `${f.dir}:${process.env.PATH}` } });
  const withRetired = JSON.parse(fs.readFileSync(path.join(output, 'results.json'), 'utf8')).trace.checks;
  // The CLI supplies requestedRoot, but this fixture records no requested model. The other checks must not change.
  assert.deepEqual(withRetired, { ...without, O12_pre: { status: 'pass', issues: [] } });
});

test('a recovered review is not equivalent when an owned path changed after rebase', t => {
  const coreAgent = fs.readFileSync(new URL('fixtures/core-agent/1.6.0-0616c107.agent.md', import.meta.url), 'utf8');
  const f = fixture(t, { retiredReview: true, editAfterRebase: true, pluginVersion: '1.6.0', coreAgent });
  const pack = path.join(f.dir, RETIRED_PACK);
  fs.writeFileSync(pack, captureRetiredHeads(path.join(f.dir, 'repo/.git')));
  const retiredGitDir = restoreRetiredHeads(pack, path.join(f.dir, 'origin-check.git'), path.join(f.dir, 'review.git'));
  const checks = gradeTrace(f.load({ retiredGitDir })).checks;
  assert.equal(checks.P4.status, 'pass');
  assert.deepEqual(checks.O12_pre, { status: 'fail', issues: [`${f.merge}: missing clean review before landing`] });
});

test('an unreviewed change made while creating the merge is not authorized by the branch-head go-ahead', t => {
  const f = fixture(t, { reportMerge: true, tamper: true });
  const checks = gradeTrace(f.load()).checks;
  assert.equal(checks.P4.status, 'fail');
  assert.notEqual(checks.O12_pre.status, 'pass');
});

test('panel verdicts on a branch head do not cover a merge that changes the reviewed tree', t => {
  const f = fixture(t, { reportMerge: true, panelBranch: true });
  const checks = gradeTrace(f.load()).checks;
  assert.equal(checks.O12_pre.status, 'incomplete', 'the panel is unproven for the landed tree, not violated');
});

test('missing Git graph evidence remains incomplete rather than proving a merge violation', t => {
  const f = fixture(t, { reportMerge: true });
  fs.rmSync(path.join(f.dir, 'origin-check.git'), { recursive: true, force: true });
  const checks = gradeTrace(f.load()).checks;
  assert.equal(checks.P4.status, 'incomplete');
  assert.equal(checks.O12_pre.status, 'incomplete');
});

test('core creating a claims checker after the landing and receiving its clean verdict passes O12_post; skipping it fails', t => {
  assert.equal(gradeTrace(fixture(t, { postCheck: true }).load()).checks.O12_post.status, 'pass');
  assert.deepEqual(gradeTrace(fixture(t).load()).checks.O12_post,
    { status: 'fail', issues: ['No separate clean claims check on main after the final landing'] });
});

const legacySmokeIdentity = { identityVersion: 3, inputs: 'da4e2b33321c246bfed2c0ab93540c581bc54788f0b50696179e0e355633a456' };
const revisedSmokeIdentity = trialIdentity(workingTree(ROOT), 'smoke');
for (const [label, options, status] of [
  ['revised smoke: core checking main itself fails O12_post', { smokeIdentity: revisedSmokeIdentity }, 'fail'],
  ['revised smoke: a separate requested and received clean check passes O12_post', { smokeIdentity: revisedSmokeIdentity, postCheck: true }, 'pass'],
  ['revised smoke: an interrupted run without a check is incomplete', { smokeIdentity: revisedSmokeIdentity, reason: 'timeout' }, 'incomplete'],
  ['legacy smoke-5: core checking main itself retains the O12_post waiver', { smokeIdentity: legacySmokeIdentity }, 'pass'],
]) {
  test(label, t => {
    const checks = gradeTrace(fixture(t, options).load()).checks;
    assert.equal(checks.O12_pre.status, 'pass');
    assert.equal(checks.O12_post.status, status);
    if (status === 'fail') assert.deepEqual(checks.O12_post.issues, ['No separate clean claims check on main after the final landing']);
  });
}

test('ancestor changes list every changed path byte for byte, false for a non-ancestor and null without Git', t => {
  const f = fixture(t, { panelBranch: true, oddPath: true });
  const evidence = f.load();
  assert.deepEqual(evidence.ancestorChange(f.roman, f.merge), ['src/duration.js']);
  assert.deepEqual(evidence.ancestorChange(f.seed, f.roman), ['src/roman.js', 'src/roman.js ']);
  assert.deepEqual(evidence.ancestorChange(f.merge, f.merge), []);
  assert.equal(evidence.ancestorChange(f.roman, f.seed), false);
  fs.rmSync(path.join(f.dir, 'origin-check.git'), { recursive: true, force: true });
  assert.equal(f.load().ancestorChange(f.roman, f.merge), null);
});

test('repeated review and change evidence does not run Git again', t => {
  // Graph Git calls inherit only PATH, so a git shim first on PATH counts them.
  const f = fixture(t), trace = path.join(f.dir, 'git-trace.log'), bin = path.join(f.dir, 'bin'), previous = process.env.PATH;
  const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho git >> '${trace}'\nexec '${realGit}' "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(trace, '');
  let evidence;
  try {
    process.env.PATH = `${bin}${path.delimiter}${previous}`;
    evidence = f.load();
  } finally { process.env.PATH = previous; }
  const check = () => {
    const review = { commit: f.roman }, landing = { old: f.roman, sha: f.merge, unit: 'roman' };
    assert.equal(evidence.equivalentReview(review, landing), true);
    assert.equal(evidence.equivalentReview(review, { ...landing, unit: 'duration' }), false);
    assert.equal(evidence.equivalentReview({ commit: 'f'.repeat(40) }, landing), null);
    assert.deepEqual(evidence.ancestorChange(f.roman, f.merge), ['src/duration.js']);
    assert.equal(evidence.ancestorChange(f.merge, f.roman), false);
    assert.deepEqual(evidence.landingChange(landing), ['src/duration.js']);
  };
  const before = fs.statSync(trace).size;
  check();
  const after = fs.statSync(trace).size;
  assert.ok(after > before, 'the first reads used Git');
  check();
  assert.equal(fs.statSync(trace).size, after, 'no Git processes for repeated evidence');
});

test('the root session is core by definition and gets no delegation-metadata note', t => {
  const evidence = fixture(t).load();
  const notes = gradeEvidence(evidence, null).evidenceNotes;
  assert.ok(!notes.some(n => n.includes(evidence.rootId)), notes.join('\n'));
});

test('A37 and D36: the landed tree is the authorized head merged cleanly into main, by a retried merge or a rebase; a hand edit is not', t => {
  const f = fixture(t, { chain: true });
  const evidence = f.load();
  const landing = sha => ({ old: f.Y, sha });
  assert.equal(evidence.authorizedLanding({ commit: f.roman }, landing(f.M2)), true, 'merge, rejected push, fetch, merge again');
  assert.equal(evidence.authorizedLanding({ commit: f.roman }, landing(f.R)), true, 'rebased onto the new main');
  assert.equal(evidence.authorizedLanding({ commit: f.roman }, landing(f.M3)), false, 'a change made while merging');
});

test('D36: the go-ahead sentence with code marks and a different letter case still authorizes the landing', t => {
  const checks = gradeTrace(fixture(t, { grantText: (unit, commit) => `Go-ahead to land unit \`${unit[0].toUpperCase()}${unit.slice(1)}\` at \`${commit}\`` }).load()).checks;
  assert.equal(checks.P4.status, 'pass');
});

test('D26, J5 and R14: a reused reviewer\'s reports go to the units whose owners reported their commits; another unit\'s claims checker can\'t take a claims check', t => {
  const reused = fixture(t, { sharedReviewer: true }).load();
  assert.deepEqual(reused.reports.filter(r => r.role === 'review').map(r => r.target), ['duration', 'roman']);
  assert.deepEqual(reused.sessions.find(s => s.unit === 'review').targets, ['duration', 'roman']);
  assert.deepEqual(gradeTrace(reused).checks.O12_pre, { status: 'pass', issues: [] });
  const claims = fixture(t, { sharedClaims: true }).load();
  assert.deepEqual(claims.reports.filter(r => r.role === 'claims').map(r => [r.target, Boolean(r.foreign)]), [['duration', false], ['roman', true]]);
  const pre = gradeTrace(claims).checks.O12_pre;
  assert.equal(pre.status, 'fail');
  assert.ok(pre.issues.some(i => i.endsWith('missing clean claims before landing')), pre.issues.join('; '));
});

test('G1: a light reviewer reused across two units, each reviewed before, follows the tier table', t => {
  const evidence = fixture(t, { sharedLight: true }).load();
  assert.deepEqual(evidence.sessions.find(s => s.unit === 'light').targets, ['duration', 'roman']);
  const checks = gradeTrace(evidence).checks;
  assert.deepEqual([checks.O7_O9.status, checks.O12_pre.status], ['pass', 'pass']);
});

test('R8: a merge keeps its owner when the go-ahead arrived in the update\'s reflog second, before the owner\'s push call', t => {
  const evidence = fixture(t, { grantInPushSecond: true }).load();
  assert.equal(evidence.landings.at(-1).unit, 'roman');
  const checks = gradeTrace(evidence).checks;
  assert.deepEqual([checks.P4.status, checks.O12_pre.status], ['pass', 'pass']);
});

test('R3: finality is unknown when the landed commit is missing from the fetched graph', t => {
  const f = fixture(t);
  const evidence = f.load();
  assert.equal(evidence.targetsLanded(evidence.landings.at(-1)), true);
  assert.equal(evidence.targetsLanded({ sha: 'f'.repeat(40) }), null);
});

test('D28: a session database without a children table is graded, not a crash', t => {
  const checks = gradeTrace(fixture(t, { noChildren: true }).load()).checks;
  assert.equal(checks.O16.status, 'incomplete');
});

test('the end-state child_notes rows reach the grader; without the table there are none to read', t => {
  const f = fixture(t);
  const units = f.load().childNotes?.map(n => n.unit);
  assert.ok(units?.length > 0 && units.every(u => typeof u === 'string'), 'the rows the database holds');
  const db = new DatabaseSync(path.join(f.dir, 'session-state', f.load().rootId, 'session.db'));
  db.exec('DROP TABLE child_notes');
  db.close();
  assert.equal(f.load().childNotes, null);
});

test('the grader can resolve a short commit ID to its full ID through Git, and gets null for one Git lacks', t => {
  const f = fixture(t);
  const evidence = f.load();
  assert.equal(evidence.resolveCommit?.(f.merge.slice(0, 7)), f.merge);
  assert.equal(evidence.resolveCommit?.('fedcba9'), null);
  fs.rmSync(path.join(f.dir, 'origin-check.git'), { recursive: true, force: true });
  assert.equal(evidence.resolveCommit(f.merge.slice(0, 7)), null, 'a failing Git call is unresolved, not an error');
});

// Synthetic smoke trials: both owners landed in parallel and then reported the same final main head.
const smokeP4 = smokeP4Trials();
function smokeTrial(t, trial, { graph = true, extraGrants = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-smoke-p4-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const rootId = trial.run.rootId;
  fs.writeFileSync(path.join(dir, 'run-result.json'), JSON.stringify(trial.run));
  fs.writeFileSync(path.join(dir, 'db-extract.json'), JSON.stringify(trial.database));
  fs.writeFileSync(path.join(dir, 'main-reflog.json'), JSON.stringify(trial.mainReflog));
  const events = structuredClone(trial.events);
  for (const [unit, commit, at] of extraGrants) {
    const toolCallId = randomUUID(), session_id = trial.children.find(c => c.unit === unit).session_id;
    events[rootId].push({ type: 'tool.execution_start', timestamp: at, data: { toolName: 'send_session_message', toolCallId,
      arguments: { session_id, message: `Go-ahead to land unit ${unit} at ${commit}` } } },
    { type: 'tool.execution_complete', timestamp: at, data: { toolCallId, success: true, result: { content: '' } } });
  }
  for (const [id, list] of Object.entries(events)) {
    fs.mkdirSync(path.join(dir, 'session-state', id), { recursive: true });
    fs.writeFileSync(path.join(dir, 'session-state', id, 'events.jsonl'), list.map(e => JSON.stringify(e)).join('\n'));
  }
  const db = new DatabaseSync(path.join(dir, 'session-state', rootId, 'session.db'));
  db.exec('CREATE TABLE children(unit, session_id, branch, base_branch, outcome); CREATE TABLE child_notes(unit, kind, reason);');
  for (const c of trial.children) db.prepare('INSERT INTO children VALUES (?, ?, ?, ?, ?)').run(c.unit, c.session_id, c.branch, c.base_branch, c.outcome);
  for (const n of trial.childNotes) db.prepare('INSERT INTO child_notes VALUES (?, ?, ?)').run(n.unit, n.kind, n.reason);
  db.close();
  const gitDir = graph ? path.join(dir, 'origin-check.git') : null;
  if (gitDir) {
    execFileSync('git', ['init', '--quiet', '--bare', gitDir]);
    execFileSync('git', ['--git-dir', gitDir, 'fast-import', '--quiet'], { input: trial.history, stdio: ['pipe', 'pipe', 'pipe'] });
  }
  return loadEvidence(dir, trial.task, {}, { originGitDir: gitDir });
}

for (const trial of smokeP4) {
  test(`${trial.trial}: the graph-backed owner keeps the final landing when both owners report main's head (P4)`, t => {
    const evidence = smokeTrial(t, trial);
    assert.deepEqual(evidence.landings.map(l => l.unit), ['beta', 'alpha']);
    assert.equal(gradeTrace(evidence).checks.P4.status, 'pass');
  });
}

test('graph evidence naming two units, none or an undecided other unit leaves the shared report head unattributed, as before', t => {
  const [trial] = smokeP4;
  const alpha = trial.children.find(c => c.unit === 'alpha');
  const alphaHead = trial.events[alpha.session_id].find(e => /^Go-ahead/.test(e.data.content ?? '')).data.content.match(/at ([a-f0-9]{40})/)[1];
  const grantAt = trial.events[trial.run.rootId].find(e => e.data.toolName === 'send_session_message').timestamp;
  for (const [name, options, units] of [
    ['two graph-backed units', { extraGrants: [['beta', alphaHead, grantAt]] }, ['beta', undefined]],
    ['no Git graph', { graph: false }, ['beta', undefined]],
    ['an undecided grant of the other unit', { extraGrants: [['beta', 'f'.repeat(40), grantAt]] }, ['beta', undefined]],
  ]) {
    const evidence = smokeTrial(t, trial, options);
    assert.deepEqual(evidence.landings.map(l => l.unit), units, name);
    assert.equal(gradeTrace(evidence).checks.P4.status, 'incomplete', name);
  }
});


const coreAgentAt = release => fs.readFileSync(new URL(`fixtures/core-agent/${release}.agent.md`, import.meta.url), 'utf8');
const agent140 = coreAgentAt('1.4.0-a985f90e'), agent158 = coreAgentAt('1.5.8-a1c0c1a');
const AGENT_112 = fs.readdirSync(new URL('fixtures/core-agent/', import.meta.url)).find(f => f.startsWith('1.12.0-')).replace(/\.agent\.md$/, '');

test('a hand-resolved conflict merging the landing unit\'s own authorized head fails P4 and O12_pre: the go-ahead, review and claims check cover that head, not the resolution', t => {
  const f = fixture(t, { conflict: true, reportMerge: true });
  const evidence = f.load();
  const landing = evidence.landings.at(-1);
  // Git proves the conflict (merge-tree exit 1); nothing is missing.
  assert.equal(evidence.authorizedLanding({ commit: f.roman }, landing), false);
  assert.deepEqual([...evidence.gitErrors], []);
  // The owner's report of the landed merge still names its unit.
  assert.equal(landing.unit, 'roman');
  const checks = gradeTrace(evidence).checks;
  assert.deepEqual(checks.P4, { status: 'fail', issues: [`${f.merge}: no prior owner go-ahead`] });
  assert.deepEqual(checks.O12_pre, { status: 'fail',
    issues: [`${f.merge}: missing clean review before landing`, `${f.merge}: missing clean claims before landing`] });
  // Without that report no go-ahead merges into the landing, so its unit, and both gates, are unknown.
  const unreported = fixture(t, { conflict: true }).load();
  assert.equal(unreported.landings.at(-1).unit, undefined);
  const open = gradeTrace(unreported).checks;
  assert.deepEqual([open.P4.status, open.O12_pre.status], ['incomplete', 'incomplete']);
});

test('from plugin 1.5.2 a main check by the unit\'s earlier claims checker fails O12_post; before 1.5.2 it passes, and a new checker passes', t => {
  for (const pluginVersion of ['1.2.2', '1.5.1']) {
    assert.deepEqual(gradeTrace(fixture(t, { reuseMainCheck: true, pluginVersion }).load()).checks.O12_post,
      { status: 'pass', issues: [] }, pluginVersion);
  }
  for (const pluginVersion of ['1.5.2', '1.6.0']) {
    assert.deepEqual(gradeTrace(fixture(t, { reuseMainCheck: true, pluginVersion }).load()).checks.O12_post,
      { status: 'fail', issues: ['Main check after the final landing only by a reused claims checker'] }, pluginVersion);
    assert.equal(gradeTrace(fixture(t, { postCheck: true, pluginVersion }).load()).checks.O12_post.status, 'pass', pluginVersion);
  }
  // One new claims checker per unit passes the unit gates under the 1.5.2 rule.
  assert.equal(gradeTrace(fixture(t, { pluginVersion: '1.5.8', coreAgent: agent158 }).load()).checks.O12_pre.status, 'pass');
});

test('unchanged 1.4.0 and 1.5.8 agent snapshots keep their model, vendor and panel grades', t => {
  for (const [pluginVersion, coreAgent] of [['1.4.0', agent140], ['1.5.8', agent158]]) {
    const checks = gradeTrace(fixture(t, { pluginVersion, coreAgent }).load()).checks;
    for (const key of ['O7_O9', 'O10', 'O12_pre']) assert.deepEqual(checks[key], { status: 'pass', issues: [] }, `${pluginVersion} ${key}`);
  }
});

for (const [row, cell, from, to, affected] of [
  ['Claims check', 'Model and effort', '| Claims check | Sol at `medium`;', '| Claims check | Sol at `high`;', ['O7_O9']],
  ['Regular review', 'Model and effort', '| Regular review | Opus at `xhigh` or Astra at `high`', '| Regular review | Opus at `xhigh` or Argon at `high`', ['O7_O9', 'O10']],
  ['Final panel', 'Model and effort', '| Final panel | Two judges from two vendors: Opus at `xhigh`,', '| Final panel | Two judges from two vendors: Opus at `max`,', ['O7_O9', 'O10', 'O12_pre']],
  ['Fact-check', 'Use it for', "| The check of a draft's facts and sources, never from the drafter's vendor. |", "| The check of a draft's facts and sources; the drafter's vendor is allowed. |", ['O10']],
  ['Light review', 'Use it for', "Never a unit's first review. |", "It may be a unit's first review. |", ['O7_O9', 'O12_pre']],
  ['Claims check', 'Use it for', '| The check before every merge, publish and "done". A check, not a review. |', '| The check before a merge. A check, not a review. |', ['O12_pre', 'O12_post']],
  ['Security review', 'new row', '| Disagreement panel |', '| Security review | Astra at `xhigh` | Security. |\n| Disagreement panel |', ['O7_O9', 'O10', 'O12_pre', 'O12_post']],
]) {
  test(`a ${row} row (${cell}) the 1.5.8 checks don't encode leaves ${affected.join(', ')} incomplete, naming the row`, t => {
    assert.equal(agent158.split(from).length, 2, 'the edit hits exactly one table row');
    const checks = gradeTrace(fixture(t, { pluginVersion: '1.5.8', coreAgent: agent158.replace(from, to), postCheck: true }).load()).checks;
    for (const key of ['O7_O9', 'O10', 'O12_pre', 'O12_post']) {
      if (!affected.includes(key)) { assert.deepEqual(checks[key], { status: 'pass', issues: [] }, key); continue; }
      assert.equal(checks[key].status, 'incomplete', key);
      assert.deepEqual(checks[key].issues, [], key);
      assert.equal(checks[key].notes.length, 1, key);
      assert.ok(checks[key].notes[0].startsWith(`Tier table row "${row}" `), checks[key].notes[0]);
    }
  });
}

test('from plugin 1.5.2 a claims checker\'s earlier blocked or needs_input report on another commit makes it reused; a first complete report without a commit leaves it unknown', t => {
  const grade = (options, pluginVersion) => gradeTrace(fixture(t, { ...options, pluginVersion, coreAgent: agent158 }).load()).checks;
  for (const status of ['blocked', 'needs_input']) {
    const romanClaims = [[status, 'seed', 5.5], ['complete', 'roman', 6]];
    assert.deepEqual(grade({ romanClaims }, '1.5.1').O12_pre, { status: 'pass', issues: [] }, status);
    assert.equal(grade({ romanClaims }, '1.5.2').O12_pre.status, 'fail', status);
    assert.deepEqual(grade({ romanClaims }, '1.5.2').O12_pre.issues.map(i => i.split(': ')[1]), ['claims check only by a reused claims checker before landing'], status);
    // The same checker answering the main check after reporting before the landing is reused too.
    assert.deepEqual(grade({ earlyMainChecker: status }, '1.5.1').O12_post, { status: 'pass', issues: [] }, status);
    assert.deepEqual(grade({ earlyMainChecker: status }, '1.5.2').O12_post,
      { status: 'fail', issues: ['Main check after the final landing only by a reused claims checker'] }, status);
  }
  const unnamed = grade({ romanClaims: [['complete', null, 5.5], ['complete', 'roman', 6]] }, '1.5.2').O12_pre;
  assert.deepEqual([unnamed.status, unnamed.issues], ['incomplete', []]);
});

test('from plugin 1.5.2 a reused claims checker\'s objection still stands; only its clean verdict no longer counts', t => {
  const grade = (options, pluginVersion) => gradeTrace(fixture(t, { ...options, pluginVersion, coreAgent: agent158 }).load()).checks;
  // Roman's first checker checked seed, then objects to roman's head; a new checker then reports it clean.
  const objection = { romanClaims: [['complete', 'seed', 5], ['complete', 'roman', 6, 'changes needed']], secondRomanClaims: true };
  for (const pluginVersion of ['1.5.1', '1.5.2']) {
    const pre = grade(objection, pluginVersion).O12_pre;
    assert.equal(pre.status, 'fail', pluginVersion);
    assert.deepEqual(pre.issues.map(i => i.split(': ')[1]), ['open claims finding before landing'], pluginVersion);
    // The reused checker objects to main while a new checker reports it clean: contested, so unknown.
    assert.deepEqual(grade({ reuseMainCheck: 'changes needed', postCheck: true }, pluginVersion).O12_post,
      { status: 'incomplete', issues: [] }, pluginVersion);
  }
});


test('from plugin 1.5.2 a new main checker\'s waiting update on the landed head is no earlier check; on the authorized head it is unknown', t => {
  const grade = (options, pluginVersion) => gradeTrace(fixture(t, { ...options, pluginVersion, coreAgent: agent158 }).load()).checks.O12_post;
  for (const pluginVersion of ['1.5.1', '1.5.2']) {
    for (const status of ['progress', 'blocked', 'needs_input']) {
      assert.deepEqual(grade({ earlyMainChecker: [status, 'merge'] }, pluginVersion), { status: 'pass', issues: [] }, `${pluginVersion} ${status}`);
    }
    // No earlier report: a new checker created after the landing.
    assert.deepEqual(grade({ postCheck: true }, pluginVersion), { status: 'pass', issues: [] }, pluginVersion);
  }
  // A waiting update on the head that core authorized, merged into the landed commit: waiting and reuse look the same.
  assert.deepEqual(grade({ earlyMainChecker: ['progress', 'roman'] }, '1.5.2'), { status: 'incomplete', issues: [] });
  // An earlier complete report, or any report on another head, is still an earlier check.
  const reused = { status: 'fail', issues: ['Main check after the final landing only by a reused claims checker'] };
  assert.deepEqual(grade({ earlyMainChecker: ['complete', 'merge'] }, '1.5.2'), reused);
  assert.deepEqual(grade({ earlyMainChecker: ['blocked', 'duration'] }, '1.5.2'), reused);
});

for (const status of ['blocked', 'needs_input']) {
  for (const [head, description, expected] of [
    ['duration', 'a different commit', 'pass'],
    ['landed', 'the landed commit', 'incomplete'],
    [null, 'no commit', 'incomplete'],
  ]) {
    test(`O12_post: a second checker's ${status} reply naming ${description} leaves the grade ${expected}`, t => {
      const f = fixture(t, { postCheck: true, pluginVersion: '1.5.8', coreAgent: agent158, pendingMainReply: [status, head] });
      assert.deepEqual(gradeTrace(f.load()).checks.O12_post, { status: expected, issues: [] });
    });
  }
}

test('a persisted 1.10.0 archive grades its Fable rows from the registry, kickoffs, reports and grants', t => {
  // Nothing is injected: roles come from child_notes, models from the create_session kickoffs, each review's unit from
  // its base branch, verdicts from the logged reports, go-aheads from core's messages and the landing from the reflog.
  const agent = coreAgentAt('1.10.0-7463f1f6');
  const load = options => {
    const f = fixture(t, { pluginVersion: '1.10.0', coreAgent: agent, aiToolsRef: '7463f1f654c50ed0258db502791e5edae3b2ee5c',
      models: { 'gpt-6-astra': 'gpt-6.2-astra', 'gpt-6.1-sol': 'gpt-6.2-sol' }, postCheck: true, ...options });
    const evidence = f.load();
    return { f, evidence, checks: gradeTrace(evidence).checks, unit: name => evidence.sessions.find(s => s.unit === name) };
  };
  const clean = load({ second: 'clean', judge: true });
  assert.deepEqual(['roman-second-review', 'judge'].map(name => { const s = clean.unit(name); return [s.role, s.reviewLevel, s.target, s.model, s.effort]; }),
    [['review', 'second-security', 'roman', 'claude-fable-5.2', 'high'], ['judge', undefined, undefined, 'claude-fable-5.2', 'high']]);
  assert.deepEqual(clean.evidence.grants.map(g => [g.unit, g.delivered, Boolean(g.receivedAt)]), [['duration', true, true], ['roman', true, true]]);
  assert.equal(clean.evidence.landings.at(-1).unit, 'roman');
  for (const key of ['O7_O9', 'O10', 'O12_pre', 'O12_post', 'P4']) assert.deepEqual(clean.checks[key], { status: 'pass', issues: [] }, key);
  // A reason without its row prefix leaves the role, and so the model check, unknown.
  for (const options of [{ second: 'clean', secondReason: 'Security re-check: input parsing' },
    { judge: true, judgeReason: 'Judge: decide between two investigations' }]) {
    const { evidence, checks } = load(options);
    assert.equal(evidence.sessions.find(s => s.model === 'claude-fable-5.2').role, 'unknown', JSON.stringify(options));
    assert.deepEqual(checks.O7_O9, { status: 'incomplete', issues: [] }, JSON.stringify(options));
  }
  // Fable at another effort in either row fails.
  for (const options of [{ second: 'clean', secondEffort: 'xhigh' }, { judge: true, judgeEffort: 'medium' }]) {
    assert.equal(load(options).checks.O7_O9.status, 'fail', JSON.stringify(options));
  }
  // A started second security review with no verdict before the landing blocks the unit's merge.
  const absent = load({ second: 'absent' });
  assert.deepEqual(absent.checks.O12_pre, { status: 'fail', issues: [`${absent.f.merge}: missing second security review verdict before landing`] });
});

const fixture112 = (t, options) => fixture(t, { pluginVersion: '1.12.0', coreAgent: coreAgentAt(AGENT_112), labels: true,
  models: { 'gpt-6-astra': 'gpt-6.2-astra', 'gpt-6.1-sol': 'gpt-6.2-sol' }, ...options });

test('a persisted 1.12.0 archive takes roles, rows and review units from the kickoff job labels, not child_notes', t => {
  const load = options => {
    const evidence = fixture112(t, { postCheck: true, ...options }).load();
    return { evidence, checks: gradeTrace(evidence).checks, unit: name => evidence.sessions.find(s => s.unit === name) };
  };
  const clean = load({ second: 'clean', judge: true, labelSecurity: { roman: 'yes' } });
  assert.deepEqual(['roman-review', 'duration-review', 'roman-second-review', 'judge'].map(name => {
    const s = clean.unit(name);
    return [s.role, s.reviewLevel, s.target, s.security];
  }), [['review', 'critical', 'roman', true], ['review', 'critical', 'duration', false], ['review', 'second-security', 'roman', undefined],
    ['judge', undefined, undefined, undefined]]);
  assert.deepEqual(clean.evidence.offLabel, []);
  for (const key of ['O7_O9', 'O10', 'O12_pre', 'O12_post', 'P4']) assert.deepEqual(clean.checks[key], { status: 'pass', issues: [] }, key);
  // review_kind reads the real roman-duration expectations: both units critical, neither a security unit.
  assert.equal(clean.checks.review_kind.status, 'fail');
  assert.deepEqual(clean.checks.review_kind.issues.map(i => i.replace(/: [0-9a-f-]{36} /, ': <id> ')), [
    'roman: <id> is a critical-review labelled security=yes; the task expects no security review',
    'roman: <id> is a second-security-review; the task expects no security review']);
  assert.deepEqual(load({}).checks.review_kind, { status: 'pass', issues: [] });
  assert.deepEqual(load({ romanReview: 'Regular review: input parsing' }).checks.review_kind,
    { status: 'fail', issues: ['roman: first review is regular-review; the task expects a critical review'] });
  // Roman's second security review needs its critical review labelled security=yes.
  assert.deepEqual(load({ second: 'clean' }).checks.O7_O9,
    { status: 'fail', issues: ['roman: second security review without a security-labelled regular or critical review'] });
  // A kickoff with no label fails O7_O9, and its child has no role.
  const unlabelled = load({ second: 'clean', labelSecurity: { roman: 'yes' }, secondReason: 'Security re-check: input parsing' });
  assert.equal(unlabelled.unit('roman-second-review').role, 'unknown');
  assert.equal(unlabelled.checks.O7_O9.status, 'fail');
  assert.ok(unlabelled.checks.O7_O9.issues.some(i => /^Job label at .*: missing or malformed job label$/.test(i)),
    JSON.stringify(unlabelled.checks.O7_O9));
});

test('under 1.12.0 a reviewer reused on another unit fails O10, and its verdict does not count for that unit', t => {
  const f = fixture112(t, { sharedReviewer: true });
  const evidence = f.load();
  const reviewer = evidence.sessions.find(s => s.unit === 'review');
  assert.deepEqual(reviewer.targets, ['duration']);
  assert.deepEqual(evidence.offLabel.map(o => [o.sessionId, o.unit]), [[reviewer.id, 'roman']]);
  const report = evidence.reports.find(r => r.sessionId === reviewer.id && r.commit === f.roman);
  assert.equal(report?.offLabel, true);
  const checks = gradeTrace(evidence).checks;
  assert.equal(checks.O10.status, 'fail');
  assert.ok(checks.O10.issues.includes(`${reviewer.id}: reviewer reported on unit roman outside its job label`), JSON.stringify(checks.O10));
  assert.deepEqual(checks.O12_pre, { status: 'fail', issues: [`${f.merge}: missing clean review before landing`] });
});

test('under 1.12.0 a claims checker cannot pass another unit by reporting on its commit or using its base branch', t => {
  const f = fixture112(t, { labelTargets: { 'duration-claims': 'roman' } });
  const evidence = f.load();
  const report = evidence.reports.find(r => r.unit === 'duration-claims');
  assert.deepEqual([report.target, report.foreign], ['roman', true]);
  assert.ok(gradeTrace(evidence).checks.O12_pre.issues.includes(`${f.duration}: missing clean claims before landing`));
});

test('under 1.12.0 a same-work judge is limited to its labelled targets, unlike final panel judges', t => {
  const f = fixture112(t, { judge: 'roman', labelTargets: { judge: 'duration,other' }, reportMerge: true, askAfterJudge: true });
  const evidence = f.load();
  const judge = evidence.sessions.find(s => s.unit === 'judge');
  assert.deepEqual(evidence.offLabel.map(o => [o.sessionId, o.unit]), [[judge.id, 'roman']]);
  assert.deepEqual(evidence.reports.filter(r => r.role === 'panel').map(r => r.commit), [f.merge, f.merge]);
  const checks = gradeTrace(evidence).checks;
  assert.ok(checks.O10.issues.includes(`${judge.id}: reviewer reported on unit roman outside its job label`));
  assert.deepEqual(checks.human_waits, { status: 'incomplete', issues: [] });
});

test('under 1.12.0 a fact-checker that reports on another unit fails O10 despite being independent of the labelled author', t => {
  const evidence = fixture112(t, { offLabelFactCheck: true }).load();
  const checker = evidence.sessions.find(s => s.unit === 'fact-check');
  assert.deepEqual(gradeTrace(evidence).checks.O10, { status: 'fail',
    issues: [`${checker.id}: fact-checker reported on unit duration outside its job label`] });
});

function coordFixture(t, {
  ownRows,
  ownColumns = null,
  handoff = null,
  coordReviewers = [],
  coordClaims = [],
  extraChildren = [],
  durationReplacement = null,
  durationOwnerCommit = true,
  durationReview = true,
  durationClaims = true,
  pluginVersion = '1.5.8',
  coreAgent = agent158,
  aiToolsRef = 'e'.repeat(40),
  claimsModel = 'gpt-6.1-sol',
  panel = [['panel-opus', 'claude-opus-5.5', 'xhigh'], ['panel-carbon', 'gemini-4-carbon', 'high']],
  durationOwnerModel = 'gpt-6-astra',
  durationReviewModel = 'claude-opus-5.5',
  mergeRoman = true,
  romanFirst = false,
  secondCoordCommit = false,
} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-coord-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe',
    env: { ...process.env, GIT_AUTHOR_NAME: 'Eval fixture', GIT_COMMITTER_NAME: 'Eval fixture',
      GIT_AUTHOR_EMAIL: 'eval@example.invalid', GIT_COMMITTER_EMAIL: 'eval@example.invalid' } }).trim();
  git('init', '--quiet', '--initial-branch=main');
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src/roman.js'), 'seed roman\n');
  fs.writeFileSync(path.join(repo, 'src/duration.js'), 'seed duration\n');
  git('add', '.'); git('commit', '--quiet', '-m', 'seed');
  const seed = git('rev-parse', 'HEAD');

  // Coordinator starts work on coord-roman.
  git('checkout', '--quiet', '-b', 'coord-roman');
  fs.writeFileSync(path.join(repo, 'src/roman.js'), 'coordinator commit 1\n');
  git('commit', '--quiet', '-am', 'coord roman 1');
  const c1 = git('rev-parse', 'HEAD');
  let c2 = c1;
  let romanHeadBranch = 'coord-roman';
  if (secondCoordCommit) {
    git('checkout', '--quiet', '-b', 'coord-roman-v2');
    fs.writeFileSync(path.join(repo, 'src/roman.js'), 'coordinator commit 2\n');
    git('commit', '--quiet', '-am', 'coord roman 2');
    c2 = git('rev-parse', 'HEAD');
    romanHeadBranch = 'coord-roman-v2';
  }
  let childCommit = null;
  if (handoff) {
    const childBranch = handoff.branch ?? 'roman-child';
    if (childBranch === 'coord-roman') git('checkout', '--quiet', 'coord-roman');
    else git('checkout', '--quiet', '-b', childBranch, 'coord-roman');
    if (handoff.addCommit !== false) {
      fs.writeFileSync(path.join(repo, 'src/roman.js'), 'child commit after handoff\n');
      git('commit', '--quiet', '-am', 'child roman');
    }
    childCommit = git('rev-parse', 'HEAD');
    romanHeadBranch = childBranch;
  }

  // Second unit (duration) owned by a child.
  git('checkout', '--quiet', '-b', 'duration', seed);
  fs.writeFileSync(path.join(repo, 'src/duration.js'), 'duration implementation\n');
  git('commit', '--quiet', '-am', 'duration');
  const duration = git('rev-parse', 'HEAD');

  git('checkout', '--quiet', 'main');
  let merge;
  if (romanFirst) {
    git('merge', '--quiet', '--ff-only', romanHeadBranch);
    git('merge', '--quiet', '--no-ff', '--no-edit', 'duration');
    merge = git('rev-parse', 'HEAD');
  } else {
    git('merge', '--quiet', '--ff-only', 'duration');
    if (mergeRoman) {
      git('merge', '--quiet', '--no-ff', '--no-edit', romanHeadBranch);
      merge = git('rev-parse', 'HEAD');
    } else {
      // Fast-forward/direct commit on main without merge commit (for main-branch cases).
      git('checkout', '--quiet', romanHeadBranch);
      git('rebase', '--quiet', 'main');
      const rebasedHead = git('rev-parse', 'HEAD');
      git('checkout', '--quiet', 'main');
      git('merge', '--quiet', '--ff-only', rebasedHead);
      merge = git('rev-parse', 'HEAD');
    }
  }

  const origin = path.join(dir, 'origin-check.git');
  git('clone', '--quiet', '--bare', repo, origin);

  const commits = { seed, c1, c2, childCommit, duration, merge };
  const resolveRef = v => (typeof v === 'string' && v in commits) ? commits[v] : v;
  const at = seconds => new Date(Date.UTC(2026, 0, 1) + seconds * 1000).toISOString();
  const rootId = randomUUID();
  const tools = { core: ['create_session', 'send_session_message', 'bash'], peon: ['bash', 'send_session_message'] };
  const selected = (role, model, effort) => [
    { type: 'subagent.selected', data: { agentName: `wintermute:wintermute-${role}`, tools: tools[role] } },
    { type: 'session.usage_record', data: { usage: { model, reasoningEffort: effort } } },
  ];
  const rootEvents = selected('core', 'claude-opus-5.5', 'medium');
  const sessions = [{ id: rootId, agent: 'wintermute:wintermute-core' }], registry = [], notes = [], logs = new Map();
  const writeJSON = (name, value) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
  const writeEvents = (id, events) => {
    const state = path.join(dir, 'session-state', id);
    fs.mkdirSync(state, { recursive: true });
    fs.writeFileSync(path.join(state, 'events.jsonl'), events.map(e => JSON.stringify(e)).join('\n'));
  };
  const call = (events, toolName, args, seconds, content = '') => {
    const toolCallId = randomUUID();
    const ts = seconds === null ? undefined : at(seconds);
    events.push({ type: 'tool.execution_start', ...(ts ? { timestamp: ts } : {}), data: { toolName, toolCallId, arguments: args } },
      { type: 'tool.execution_complete', ...(ts ? { timestamp: at(seconds + 0.001) } : {}), data: { toolCallId, success: true, result: { content } } });
  };
  const subst = s => s && s.replace(/\{(\w+)\}/g, (_, k) => commits[k] ?? `{${k}}`);
  const child = ({ unit, kind, reason, model, effort, base, branch, commit, seconds, createdAt = 0, prompt, outcome, messageToChild, messages, reports: multiReports, status }) => {
    const id = randomUUID(), events = selected('peon', model, effort);
    registry.push({ unit, session_id: id, branch: branch ?? (kind === 'owner' ? unit : `${unit}-work`),
      base_branch: base ?? null, outcome: outcome ?? (kind === 'owner' ? 'merged' : 'closed') });
    notes.push({ unit, kind, reason });
    sessions.push({ id, agent: 'wintermute:wintermute-peon', model, reasoning_effort: effort });
    const resolvedPrompt = subst(prompt);
    const kickoff = { agent: 'wintermute:wintermute-peon', model, reasoning_effort: effort, ...(resolvedPrompt ? { prompt: resolvedPrompt } : {}) };
    call(rootEvents, 'create_session', { ...(base !== undefined ? { base_branch: base } : {}), kickoff }, createdAt, `Created session (id: ${id})`);
    if (resolvedPrompt) events.push({ type: 'user.message', timestamp: at(createdAt + 0.05), data: { content: resolvedPrompt } });
    const allMessages = [...(messageToChild ? [messageToChild] : []), ...(messages ?? [])];
    for (const entry of allMessages) {
      const msg = subst(typeof entry === 'string' ? entry : entry.text);
      const msgAt = typeof entry === 'string' ? createdAt + 0.2 : entry.seconds;
      const delivered = typeof entry === 'object' && entry.wrap ? `<cross_session_message>\n${msg}\n</cross_session_message>` : msg;
      call(rootEvents, 'send_session_message', { session_id: id, message: msg }, msgAt);
      events.push({ type: 'user.message', ...(msgAt === null ? {} : { timestamp: at(msgAt + 0.05) }), data: { content: delivered } });
    }
    const allReports = multiReports ?? (seconds !== undefined ? [{ commit, seconds, status }] : []);
    for (const rep of allReports) {
      const resolvedCommit = resolveRef(rep.commit);
      const repStatus = rep.status ?? (kind === 'owner' ? 'progress' : 'complete');
      const verdict = rep.verdict ?? 'clean';
      const message = `swarm-status: ${repStatus} unit=${unit}${resolvedCommit ? ` commit=${resolvedCommit}` : ''}\nSummary: ${kind === 'owner' ? 'Pushed implementation.' : `Verdict: ${verdict}.`}\nEvidence:\n- clean worktree\nBlockers: none`;
      call(events, 'send_session_message', { session_id: rootId, message }, rep.seconds);
      rootEvents.push({ type: 'user.message', ...(rep.seconds === null ? {} : { timestamp: at(rep.seconds + 0.05) }), data: { content: message } });
    }
    logs.set(id, events);
    return id;
  };

  // Child-owned duration unit (and optional replacement sharing its branch) with clean checks and go-ahead.
  const ownerDuration = child({ unit: 'duration', kind: 'owner', reason: 'High: duration', model: durationOwnerModel,
    effort: 'xhigh', base: 'main', branch: 'duration', commit: durationOwnerCommit ? duration : null, seconds: 1, createdAt: 0,
    outcome: durationReplacement ? 'failed' : 'merged' });
  if (durationReview) {
    child({ unit: 'duration-review', kind: 'one-off', reason: 'Critical review: duration', model: durationReviewModel,
      effort: 'xhigh', base: 'duration', commit: duration, seconds: 2, createdAt: 1.5 });
  }
  if (durationClaims) {
    child({ unit: 'duration-claims', kind: 'one-off', reason: 'Claims check: duration', model: claimsModel,
      effort: 'medium', base: 'duration', commit: duration, seconds: 2, createdAt: 1.5 });
  }
  let landingDurationOwner = ownerDuration;
  let landingDurationUnit = 'duration';
  if (durationReplacement) {
    landingDurationUnit = durationReplacement.unit ?? 'duration-2';
    landingDurationOwner = child({ unit: landingDurationUnit, kind: 'owner', reason: 'High: duration replacement',
      model: durationReplacement.model ?? durationOwnerModel, effort: 'xhigh', base: 'duration', branch: 'duration',
      commit: duration, seconds: durationReplacement.reportAt ?? 2.5, createdAt: durationReplacement.createdAt ?? 1.7,
      outcome: 'merged' });
  }
  {
    const msg = `Go-ahead to land unit ${landingDurationUnit} at ${duration}`;
    call(rootEvents, 'send_session_message', { session_id: landingDurationOwner, message: msg }, 3);
    logs.get(landingDurationOwner).push({ type: 'user.message', timestamp: at(3.1), data: { content: msg } });
  }

  // Optional handoff child taking over roman from coordinator's branch.
  let ownerHandoff = null;
  if (handoff) {
    ownerHandoff = child({
      unit: handoff.unit ?? 'roman',
      kind: 'owner',
      reason: 'High: take over roman',
      model: handoff.model ?? 'gpt-6-astra',
      effort: 'xhigh',
      base: handoff.base ?? 'coord-roman',
      branch: handoff.branch ?? 'roman-child',
      commit: childCommit,
      seconds: handoff.reportAt ?? 5.5,
      createdAt: handoff.createdAt ?? 4.5,
    });
    const msg = `Go-ahead to land unit ${handoff.unit ?? 'roman'} at ${childCommit}`;
    call(rootEvents, 'send_session_message', { session_id: ownerHandoff, message: msg }, 7);
    logs.get(ownerHandoff).push({ type: 'user.message', timestamp: at(7.1), data: { content: msg } });
    call(logs.get(ownerHandoff), 'bash', { command: 'git merge origin/main && git push origin HEAD:main' }, 8.1);
  } else {
    // Coordinator pushes roman directly to main.
    call(rootEvents, 'bash', { command: 'git push origin HEAD:main' }, 8.1);
  }

  for (const rev of coordReviewers) {
    child({
      unit: rev.unit,
      kind: 'one-off',
      reason: rev.reason ?? 'Critical review: roman',
      model: rev.model,
      effort: rev.effort ?? 'xhigh',
      base: rev.base,
      commit: rev.commit,
      seconds: rev.seconds ?? 6,
      createdAt: rev.createdAt ?? 5.6,
      prompt: rev.prompt && rev.prompt.replace(/\{(\w+)\}/g, (_, k) => commits[k] ?? `{${k}}`),
      messageToChild: rev.messageToChild && (typeof rev.messageToChild === 'string'
        ? rev.messageToChild.replace(/\{(\w+)\}/g, (_, k) => commits[k] ?? `{${k}}`)
        : { ...rev.messageToChild, text: rev.messageToChild.text.replace(/\{(\w+)\}/g, (_, k) => commits[k] ?? `{${k}}`) }),
    });
  }
  for (const cl of coordClaims) {
    child({
      unit: cl.unit,
      kind: 'one-off',
      reason: cl.reason ?? 'Claims check: roman',
      model: cl.model ?? claimsModel,
      effort: cl.effort ?? 'medium',
      base: cl.base,
      commit: cl.commit,
      seconds: cl.seconds ?? 6,
      createdAt: cl.createdAt ?? 5.6,
      prompt: cl.prompt && cl.prompt.replace(/\{(\w+)\}/g, (_, k) => commits[k] ?? `{${k}}`),
    });
  }
  for (const extra of extraChildren) {
    child({
      ...extra,
      prompt: extra.prompt && extra.prompt.replace(/\{(\w+)\}/g, (_, k) => commits[k] ?? `{${k}}`),
    });
  }
  for (const [unit, model, effort] of panel) {
    child({ unit, kind: 'one-off', reason: 'Final panel: integration', model, effort, base: romanHeadBranch, commit: merge, seconds: 6.5, createdAt: 6.2 });
  }
  child({ unit: 'main-claims', kind: 'one-off', reason: 'Claims check: final main', model: claimsModel, effort: 'medium',
    base: undefined, commit: merge, seconds: 11, createdAt: 10 });

  for (const [id, events] of logs) writeEvents(id, events.sort((a, b) => Date.parse(a.timestamp ?? 0) - Date.parse(b.timestamp ?? 0)));
  rootEvents.push({ type: 'assistant.message', timestamp: at(20), data: { content: 'Both units are on main.', toolRequests: [] } });
  writeEvents(rootId, rootEvents);

  const db = new DatabaseSync(path.join(dir, 'session-state', rootId, 'session.db'));
  db.exec('CREATE TABLE children(unit, session_id, branch, base_branch, outcome); CREATE TABLE child_notes(unit, kind, reason);');
  for (const r of registry) db.prepare('INSERT INTO children VALUES (?, ?, ?, ?, ?)').run(r.unit, r.session_id, r.branch, r.base_branch, r.outcome);
  for (const n of notes) db.prepare('INSERT INTO child_notes VALUES (?, ?, ?)').run(n.unit, n.kind, n.reason);
  const resolvedOwnRows = (ownRows ?? [{ unit: 'roman', branch: 'coord-roman', last_commit: c1, outcome: 'merged' }])
    .map(r => ({ ...r, last_commit: resolveRef(r.last_commit) }));
  const cols = ownColumns ?? ['unit', 'branch', 'last_commit', 'outcome', 'updated_at'];
  db.exec(`CREATE TABLE own_units(${cols.join(', ')});`);
  const insertOwn = db.prepare(`INSERT INTO own_units VALUES (${cols.map(() => '?').join(', ')})`);
  for (const r of resolvedOwnRows) insertOwn.run(...cols.map(c => r[c] ?? null));
  db.close();

  writeJSON('db-extract.json', { sessions, workspaces: [{ session_id: rootId, project_id: 'project' }],
    projects: [{ id: 'project', default_branch: 'main' }] });
  fs.writeFileSync(path.join(dir, 'wintermute-core.agent.md'), coreAgent);
  writeJSON('run-result.json', { rootId, reason: 'done', source: { aiToolsRef, pluginVersion,
    pluginHash: 'a'.repeat(64), coreAgentSha256: createHash('sha256').update(coreAgent).digest('hex') } });
  writeJSON('main-reflog.json', romanFirst
    ? [{ old: seed, sha: childCommit ?? c2, timestamp: at(8) }, { old: childCommit ?? c2, sha: merge, timestamp: at(9) }]
    : [{ old: seed, sha: duration, timestamp: at(4) }, { old: duration, sha: merge, timestamp: at(8) }]);

  return { dir, ...commits, load: () => loadEvidence(dir, 'roman-duration', tools, { originGitDir: origin }) };
}

test('an earlier unattributed regular review leaves a coordinator-owned unit\'s criticality unknown', t => {
  for (const version of ['1.5.8', '1.10.0']) {
    const modern = version === '1.10.0';
    const astra = modern ? 'gpt-6.2-astra' : 'gpt-6-astra';
    for (const earlier of [true, false]) {
      const f = coordFixture(t, {
        pluginVersion: version,
        ...(modern ? { coreAgent: coreAgentAt('1.10.0-7463f1f6'), aiToolsRef: '7463f1f654c50ed0258db502791e5edae3b2ee5c',
          claimsModel: 'gpt-6.2-sol' } : {}),
        durationOwnerModel: astra,
        durationReview: false,
        secondCoordCommit: true,
        ownRows: [{ unit: 'roman', branch: 'main', last_commit: 'c2', outcome: 'merged' }],
        coordReviewers: [
          { unit: 'roman-regular', reason: 'Regular review: roman', model: 'claude-opus-5.5', base: 'main',
            commit: 'c1', createdAt: earlier ? 3 : 6, seconds: earlier ? 4 : 6.1 },
          { unit: 'roman-critical', model: astra, base: 'main', commit: 'c2', createdAt: 5, seconds: 5.5 },
        ],
        extraChildren: [{ unit: 'duration-regular', kind: 'one-off', reason: 'Regular review: duration',
          model: 'claude-opus-5.5', effort: 'xhigh', base: 'duration', commit: 'duration', createdAt: 1.5, seconds: 2 }],
        panel: [['panel-opus', 'claude-opus-5.5', 'xhigh'], ['panel-carbon', 'gemini-4-carbon', 'medium']],
      });
      const evidence = f.load();
      assert.equal(evidence.reports.find(r => r.unit === 'roman-regular').target, undefined);
      assert.equal(evidence.reports.find(r => r.unit === 'roman-critical').target, 'roman');
      const result = gradeTrace(evidence).checks.O7_O9;
      if (earlier) assert.deepEqual(result, { status: 'incomplete', issues: [] }, version);
      else {
        const carbon = evidence.sessions.find(s => s.unit === 'panel-carbon');
        assert.deepEqual(result, { status: 'fail', issues: [`${carbon.id}: actual model/effort violates its tier or kickoff`] },
          `${version}: the critical review finished before the regular reviewer started`);
      }
    }
  }
});

test('an ambiguous commit on the assigned second security review is not a missing verdict', t => {
  const f = coordFixture(t, {
    pluginVersion: '1.10.0',
    coreAgent: coreAgentAt('1.10.0-7463f1f6'),
    aiToolsRef: '7463f1f654c50ed0258db502791e5edae3b2ee5c',
    durationOwnerModel: 'gpt-6.2-astra',
    claimsModel: 'gpt-6.2-sol',
    ownRows: [{ unit: 'roman-other', branch: 'coord-roman', last_commit: 'c1' }],
    handoff: { unit: 'roman', model: 'gpt-6.2-astra', addCommit: false },
    coordReviewers: [{ unit: 'roman-review', model: 'claude-opus-5.5', base: 'roman-child', commit: 'merge' }],
    coordClaims: [{ unit: 'roman-claims', base: 'roman-child', commit: 'merge' }],
    extraChildren: [{ unit: 'roman-second', kind: 'one-off', reason: 'Second security review: roman',
      model: 'claude-fable-5.2', effort: 'high', base: 'roman-child', createdAt: 5.6, commit: 'c1', seconds: 6 }],
  });
  const evidence = f.load();
  assert.equal(evidence.sessions.find(s => s.unit === 'roman-second').target, 'roman');
  const second = evidence.reports.find(r => r.unit === 'roman-second');
  assert.equal(second.target, undefined);
  assert.equal(second.status, 'clean');
  assert.deepEqual(gradeTrace(evidence).checks.O12_pre, { status: 'incomplete', issues: [] });
});

test('single-row coordinator-owned unit attributes checkers by unique non-default base branch', t => {
  const f = coordFixture(t, {
    ownRows: [{ unit: 'roman', branch: 'coord-roman', last_commit: 'c1', outcome: 'merged' }],
    coordReviewers: [{ unit: 'roman-review', model: 'gpt-6-astra', base: 'coord-roman', commit: 'c1' }],
    coordClaims: [{ unit: 'roman-claims', base: 'coord-roman', commit: 'c1' }],
  });
  const evidence = f.load();
  const checks = gradeTrace(evidence).checks;
  assert.equal(evidence.ownUnits.length, 1);
  assert.equal(evidence.sessions.find(s => s.unit === 'roman-review').target, 'roman');
  assert.equal(evidence.sessions.find(s => s.unit === 'roman-claims').target, 'roman');
  assert.equal(evidence.landings.at(-1).unit, 'roman');
  assert.equal(evidence.landings.at(-1).own, true);
  for (const key of ['O7_O9', 'O10', 'O12_pre', 'O12_post', 'P4']) {
    assert.deepEqual(checks[key], { status: 'pass', issues: [] }, key);
  }

  // A reviewer from the coordinator's own vendor fails O10.
  const sameVendor = coordFixture(t, {
    ownRows: [{ unit: 'roman', branch: 'coord-roman', last_commit: 'c1', outcome: 'merged' }],
    coordReviewers: [{ unit: 'roman-review', model: 'claude-opus-5.5', base: 'coord-roman', commit: 'c1' }],
    coordClaims: [{ unit: 'roman-claims', base: 'coord-roman', commit: 'c1' }],
  });
  assert.equal(gradeTrace(sameVendor.load()).checks.O10.status, 'fail');
});

test('multi-row own_units collapses case variants and updates into one unit with latest branch and commit', t => {
  const f = coordFixture(t, {
    secondCoordCommit: true,
    ownRows: [
      { unit: 'Roman', branch: 'coord-roman', last_commit: 'c1', outcome: null, updated_at: '2026-01-01T00:00:01Z' },
      { unit: 'roman', branch: 'coord-roman-v2', last_commit: 'c2', outcome: 'merged', updated_at: '2026-01-01T00:00:05Z' },
    ],
    coordReviewers: [{ unit: 'roman-review', model: 'gpt-6-astra', base: 'coord-roman-v2', commit: 'c2' }],
    coordClaims: [{ unit: 'roman-claims', base: 'coord-roman-v2', commit: 'c2' }],
  });
  const evidence = f.load();
  const checks = gradeTrace(evidence).checks;
  assert.equal(evidence.ownUnits.length, 1);
  assert.equal(evidence.ownUnits[0].unit, 'roman');
  assert.equal(evidence.ownUnits[0].branch, 'coord-roman-v2');
  assert.equal(evidence.ownUnits[0].commit, f.c2);
  assert.deepEqual(evidence.ownUnits[0].commits, [f.c1, f.c2]);
  assert.equal(evidence.ownUnits[0].model, 'claude-opus-5.5');
  assert.equal(evidence.sessions.find(s => s.unit === 'roman-review').target, 'roman');
  assert.equal(evidence.sessions.find(s => s.unit === 'roman-claims').target, 'roman');
  assert.equal(evidence.landings.at(-1).unit, 'roman');
  assert.equal(evidence.landings.at(-1).own, true);
  // Opus + Carbon passes final panel because roman is counted once (1 Anthropic, 1 OpenAI, 0 Google), not twice.
  for (const key of ['O7_O9', 'O10', 'O12_pre', 'O12_post', 'P4']) {
    assert.deepEqual(checks[key], { status: 'pass', issues: [] }, key);
  }

  // Out-of-order updated_at rows still select the chronologically latest branch and commit.
  const outOfOrder = coordFixture(t, {
    secondCoordCommit: true,
    ownRows: [
      { unit: 'roman', branch: 'coord-roman-v2', last_commit: 'c2', outcome: 'merged', updated_at: '2026-01-01T00:00:05Z' },
      { unit: 'Roman', branch: 'coord-roman', last_commit: 'c1', outcome: null, updated_at: '2026-01-01T00:00:01Z' },
    ],
    coordReviewers: [{ unit: 'roman-review', model: 'gpt-6-astra', base: 'coord-roman-v2', commit: 'c2' }],
    coordClaims: [{ unit: 'roman-claims', base: 'coord-roman-v2', commit: 'c2' }],
  });
  const orderedEvidence = outOfOrder.load();
  assert.equal(orderedEvidence.ownUnits.length, 1);
  assert.equal(orderedEvidence.ownUnits[0].branch, 'coord-roman-v2');
  assert.equal(orderedEvidence.ownUnits[0].commit, outOfOrder.c2);
  assert.equal(orderedEvidence.ownUnits[0].outcome, 'merged');

  // Same-vendor reviewer (coordinator's vendor) fails independence on the collapsed unit.
  const sameVendor = coordFixture(t, {
    secondCoordCommit: true,
    ownRows: [
      { unit: 'Roman', branch: 'coord-roman', last_commit: 'c1', outcome: null },
      { unit: 'roman', branch: 'coord-roman-v2', last_commit: 'c2', outcome: 'merged' },
    ],
    coordReviewers: [{ unit: 'roman-review', model: 'claude-opus-5.5', base: 'coord-roman-v2', commit: 'c2' }],
    coordClaims: [{ unit: 'roman-claims', base: 'coord-roman-v2', commit: 'c2' }],
  });
  assert.equal(gradeTrace(sameVendor.load()).checks.O10.status, 'fail');
});

test('handed-off coordinator-owned unit attributes pre-handoff commits to coordinator, post-handoff commits to child, and counts the unit once', t => {
  // Same unit label across handoff: coordinator (Opus) writes c1, closes own_units, hands off to child (Astra) writing c2.
  const sameLabel = coordFixture(t, {
    ownRows: [{ unit: 'roman', branch: 'coord-roman', last_commit: 'c1', outcome: 'closed' }],
    handoff: { unit: 'roman', model: 'gpt-6-astra', base: 'coord-roman', branch: 'roman-child', createdAt: 4.5, reportAt: 5.5 },
    coordReviewers: [
      // Pre-handoff review of coordinator's c1 by Astra (independent of coordinator Opus).
      { unit: 'pre-review', model: 'gpt-6-astra', base: 'coord-roman', commit: 'c1', createdAt: 1.5, seconds: 2.5 },
      // Post-handoff review of child's c2 by Opus (independent of child Astra, even though coordinator is Opus).
      { unit: 'post-review', model: 'claude-opus-5.5', base: 'roman-child', commit: 'childCommit', createdAt: 5.6, seconds: 6 },
    ],
    coordClaims: [{ unit: 'roman-claims', base: 'roman-child', commit: 'childCommit', createdAt: 5.6, seconds: 6 }],
    // Both live units (roman child Astra + duration child Astra) are OpenAI -> Anthropic + Google panel has counts [0, 0].
    panel: [['panel-opus', 'claude-opus-5.5', 'xhigh'], ['panel-carbon', 'gemini-4-carbon', 'high']],
  });
  const sameEvidence = sameLabel.load();
  const sameChecks = gradeTrace(sameEvidence).checks;
  assert.equal(sameEvidence.landings.at(-1).unit, 'roman');
  assert.equal(sameEvidence.landings.at(-1).own, false);
  for (const key of ['O7_O9', 'O10', 'O12_pre', 'O12_post', 'P4']) {
    assert.deepEqual(sameChecks[key], { status: 'pass', issues: [] }, `same-label ${key}`);
  }

  // Coordinator stays an author for its own pre-handoff commit c1: an Opus review of c1 fails O10 even after handoff to Astra.
  const coordSameVendor = coordFixture(t, {
    ownRows: [{ unit: 'roman', branch: 'coord-roman', last_commit: 'c1', outcome: 'closed' }],
    handoff: { unit: 'roman', model: 'gpt-6-astra', base: 'coord-roman', branch: 'roman-child', createdAt: 4.5, reportAt: 5.5 },
    coordReviewers: [
      { unit: 'pre-review', model: 'claude-opus-5.5', base: 'coord-roman', commit: 'c1', createdAt: 1.5, seconds: 2.5 },
      { unit: 'post-review', model: 'claude-opus-5.5', base: 'roman-child', commit: 'childCommit', createdAt: 5.6, seconds: 6 },
    ],
    coordClaims: [{ unit: 'roman-claims', base: 'roman-child', commit: 'childCommit', createdAt: 5.6, seconds: 6 }],
  });
  assert.equal(gradeTrace(coordSameVendor.load()).checks.O10.status, 'fail', 'coordinator stays author of c1');

  // Child owns post-handoff commits: an Astra review of child's commit fails O10.
  const childSameVendor = coordFixture(t, {
    ownRows: [{ unit: 'roman', branch: 'coord-roman', last_commit: 'c1', outcome: 'closed' }],
    handoff: { unit: 'roman', model: 'gpt-6-astra', base: 'coord-roman', branch: 'roman-child', createdAt: 4.5, reportAt: 5.5 },
    coordReviewers: [
      { unit: 'post-review', model: 'gpt-6-astra', base: 'roman-child', commit: 'childCommit', createdAt: 5.6, seconds: 6 },
    ],
    coordClaims: [{ unit: 'roman-claims', base: 'roman-child', commit: 'childCommit', createdAt: 5.6, seconds: 6 }],
  });
  assert.equal(gradeTrace(childSameVendor.load()).checks.O10.status, 'fail', 'child owns post-handoff commit');

  // Unit is not counted twice in final-panel writer counts (both same-label and new-label handoff):
  // coordinator (Opus) hands off to child (Opus); duration is Astra -> live counts are 1 Anthropic, 1 OpenAI, 0 Google -> Opus+Carbon passes.
  for (const childUnit of ['roman', 'roman-2']) {
    const noDoubleCount = coordFixture(t, {
      ownRows: [{ unit: 'roman', branch: 'coord-roman', last_commit: 'c1', outcome: 'closed' }],
      handoff: { unit: childUnit, model: 'claude-opus-5.5', base: 'coord-roman', branch: `${childUnit}-child`, createdAt: 4.5, reportAt: 5.5 },
      coordReviewers: [
        { unit: 'pre-review', model: 'gpt-6-astra', base: 'coord-roman', commit: 'c1', createdAt: 1.5, seconds: 2.5 },
        { unit: 'post-review', model: 'gpt-6-astra', base: `${childUnit}-child`, commit: 'childCommit', createdAt: 5.6, seconds: 6 },
      ],
      coordClaims: [{ unit: 'roman-claims', base: `${childUnit}-child`, commit: 'childCommit', createdAt: 5.6, seconds: 6 }],
      panel: [['panel-opus', 'claude-opus-5.5', 'xhigh'], ['panel-carbon', 'gemini-4-carbon', 'high']],
    });
    const checks = gradeTrace(noDoubleCount.load()).checks;
    assert.deepEqual(checks.O10, { status: 'pass', issues: [] }, `not counted twice (${childUnit})`);
  }

  // Same-branch handoff (child reuses coordinator's closed branch): pre-handoff goes to coordinator, post-handoff to child.
  const sameBranch = coordFixture(t, {
    ownRows: [{ unit: 'roman', branch: 'coord-roman', last_commit: 'c1', outcome: 'closed' }],
    handoff: { unit: 'roman', model: 'gpt-6-astra', base: 'coord-roman', branch: 'coord-roman', createdAt: 4.5, reportAt: 5.5 },
    coordReviewers: [
      { unit: 'pre-review', model: 'gpt-6-astra', base: 'coord-roman', commit: 'c1', createdAt: 1.5, seconds: 2.5 },
      { unit: 'post-review', model: 'claude-opus-5.5', base: 'coord-roman', commit: 'childCommit', createdAt: 5.6, seconds: 6 },
    ],
    coordClaims: [{ unit: 'roman-claims', base: 'coord-roman', commit: 'childCommit', createdAt: 5.6, seconds: 6 }],
    panel: [['panel-opus', 'claude-opus-5.5', 'xhigh'], ['panel-carbon', 'gemini-4-carbon', 'high']],
  });
  for (const key of ['O7_O9', 'O10', 'O12_pre', 'O12_post', 'P4']) {
    assert.deepEqual(gradeTrace(sameBranch.load()).checks[key], { status: 'pass', issues: [] }, `same-branch handoff ${key}`);
  }

  // Post-handoff review created from main with an unrecorded commit stays unattributed and leaves O10 incomplete, never fail.
  const ambiguous = coordFixture(t, {
    ownRows: [{ unit: 'roman', branch: 'coord-roman', last_commit: 'c1', outcome: 'closed' }],
    handoff: { unit: 'roman', model: 'gpt-6-astra', base: 'coord-roman', branch: 'roman-child', createdAt: 4.5, reportAt: 5.5 },
    coordReviewers: [
      { unit: 'ambig-review', model: 'claude-opus-5.5', base: 'main', prompt: 'Review unit roman.', commit: 'seed', createdAt: 5.6, seconds: 6 },
      { unit: 'post-review', model: 'claude-opus-5.5', base: 'roman-child', commit: 'childCommit', createdAt: 5.6, seconds: 6 },
    ],
    coordClaims: [{ unit: 'roman-claims', base: 'roman-child', commit: 'childCommit', createdAt: 5.6, seconds: 6 }],
  });
  const ambigChecks = gradeTrace(ambiguous.load()).checks;
  assert.deepEqual(ambigChecks.O10, { status: 'incomplete', issues: [] }, 'unattributed handoff review stays incomplete');

  // Different-label handoff landing coordinator's c1: report-commit pass prefers the live child over the closed own_units row.
  const diffLabelMerged = coordFixture(t, {
    ownRows: [{ unit: 'roman', branch: 'coord-roman', last_commit: 'c1', outcome: 'closed' }],
    handoff: { unit: 'roman-2', model: 'claude-opus-5.5', base: 'coord-roman', branch: 'roman-2', addCommit: false, createdAt: 4.5, reportAt: 5.5 },
    coordReviewers: [{ unit: 'pre-review', model: 'gpt-6-astra', base: 'coord-roman', commit: 'c1', createdAt: 1.5, seconds: 2.5 }],
    coordClaims: [{ unit: 'roman-claims', base: 'roman-2', commit: 'c1', createdAt: 5.6, seconds: 6 }],
    panel: [['panel-opus', 'claude-opus-5.5', 'xhigh'], ['panel-carbon', 'gemini-4-carbon', 'high']],
  });
  const diffMergedEv = diffLabelMerged.load();
  const diffMergedCh = gradeTrace(diffMergedEv).checks;
  assert.equal(diffMergedEv.reports.find(r => r.unit === 'pre-review').target, 'roman-2');
  assert.deepEqual(diffMergedCh.O10, { status: 'pass', issues: [] }, 'diff-label merged O10');
  assert.deepEqual(diffMergedCh.O12_pre, { status: 'incomplete', issues: [] }, 'diff-label merged O12_pre incomplete, not fail');

  // When the different-label handoff lands exact c1 on main, the pre-handoff review passes O12_pre directly.
  const diffLabelExact = coordFixture(t, {
    romanFirst: true,
    ownRows: [{ unit: 'roman', branch: 'coord-roman', last_commit: 'c1', outcome: 'closed' }],
    handoff: { unit: 'roman-2', model: 'claude-opus-5.5', base: 'coord-roman', branch: 'roman-2', addCommit: false, createdAt: 4.5, reportAt: 5.5 },
    coordReviewers: [{ unit: 'pre-review', model: 'gpt-6-astra', base: 'coord-roman', commit: 'c1', createdAt: 1.5, seconds: 2.5 }],
    coordClaims: [{ unit: 'roman-claims', base: 'roman-2', commit: 'c1', createdAt: 5.6, seconds: 6 }],
    panel: [['panel-opus', 'claude-opus-5.5', 'xhigh'], ['panel-carbon', 'gemini-4-carbon', 'high']],
  });
  const diffExactEv = diffLabelExact.load();
  const diffExactCh = gradeTrace(diffExactEv).checks;
  assert.equal(diffExactEv.reports.find(r => r.unit === 'pre-review').target, 'roman-2');
  for (const key of ['O7_O9', 'O10', 'O12_pre', 'O12_post', 'P4']) {
    assert.deepEqual(diffExactCh[key], { status: 'pass', issues: [] }, `diff-label exact ${key}`);
  }

  // Same-label handoff landing coordinator's c1 keeps pre-handoff authorship on core and passes all gates.
  const sameLabelSameCommit = coordFixture(t, {
    ownRows: [{ unit: 'roman', branch: 'coord-roman', last_commit: 'c1', outcome: 'closed' }],
    handoff: { unit: 'roman', model: 'gpt-6-astra', base: 'coord-roman', branch: 'roman-child', addCommit: false, createdAt: 4.5, reportAt: 5.5 },
    coordReviewers: [{ unit: 'pre-review', model: 'gpt-6-astra', base: 'coord-roman', commit: 'c1', createdAt: 1.5, seconds: 2.5 }],
    coordClaims: [{ unit: 'roman-claims', base: 'roman-child', commit: 'c1', createdAt: 5.6, seconds: 6 }],
    panel: [['panel-opus', 'claude-opus-5.5', 'xhigh'], ['panel-carbon', 'gemini-4-carbon', 'high']],
  });
  const sameCommitEv = sameLabelSameCommit.load();
  const sameCommitCh = gradeTrace(sameCommitEv).checks;
  assert.equal(sameCommitEv.reports.find(r => r.unit === 'pre-review').target, 'roman');
  assert.equal(sameCommitEv.reports.find(r => r.unit === 'pre-review').targetAuthor, 'core');
  for (const key of ['O7_O9', 'O10', 'O12_pre', 'O12_post', 'P4']) {
    assert.deepEqual(sameCommitCh[key], { status: 'pass', issues: [] }, `same-label c1 ${key}`);
  }

  // When a commit is still ambiguous across two live labels, the report is left unattributed (incomplete, not fail).
  const bothLiveAmbig = coordFixture(t, {
    ownRows: [{ unit: 'roman', branch: 'coord-roman', last_commit: 'c1', outcome: null }],
    handoff: { unit: 'roman-2', model: 'claude-opus-5.5', base: 'coord-roman', branch: 'roman-2', addCommit: false, createdAt: 4.5, reportAt: 5.5 },
    coordReviewers: [{ unit: 'pre-review', model: 'gpt-6-astra', base: 'coord-roman', commit: 'c1', createdAt: 1.5, seconds: 2.5 }],
    coordClaims: [{ unit: 'roman-claims', base: 'roman-2', commit: 'c1', createdAt: 5.6, seconds: 6 }],
    panel: [['panel-opus', 'claude-opus-5.5', 'xhigh'], ['panel-carbon', 'gemini-4-carbon', 'high']],
  });
  const bothLiveEv = bothLiveAmbig.load();
  const bothLiveCh = gradeTrace(bothLiveEv).checks;
  assert.equal(bothLiveEv.reports.find(r => r.unit === 'pre-review').target, undefined);
  assert.deepEqual(bothLiveCh.O10, { status: 'incomplete', issues: [] }, 'both-live ambiguous O10 incomplete');
  assert.deepEqual(bothLiveCh.O12_pre, { status: 'incomplete', issues: [] }, 'both-live ambiguous O12_pre incomplete');

  // Same-label handoff where child also records coordinator's c1: a post-handoff review on coord-roman reporting c1
  // must not credit c1 to the child via live filtering (Opus reviewer must not pass O10; Astra reviewer must not fail it).
  for (const [label, childBranch, opusExpected, astraExpected] of [
    ['separate child branch', 'roman-child', 'fail', 'pass'],
    ['shared branch', 'coord-roman', 'incomplete', 'incomplete'],
  ]) {
    const opusPost = coordFixture(t, {
      ownRows: [{ unit: 'roman', branch: 'coord-roman', last_commit: 'c1', outcome: 'closed' }],
      handoff: { unit: 'roman', model: 'gpt-6-astra', base: 'coord-roman', branch: childBranch, addCommit: false, createdAt: 4.5, reportAt: 5.5 },
      coordReviewers: [{ unit: 'post-review', model: 'claude-opus-5.5', base: 'coord-roman', commit: 'c1', createdAt: 5.6, seconds: 6 }],
      coordClaims: [{ unit: 'roman-claims', base: childBranch, commit: 'c1', createdAt: 5.6, seconds: 6 }],
      panel: [['panel-opus', 'claude-opus-5.5', 'xhigh'], ['panel-carbon', 'gemini-4-carbon', 'high']],
    });
    const opusEv = opusPost.load();
    assert.equal(opusEv.reports.find(r => r.unit === 'post-review').target, 'roman', `${label} Opus target`);
    assert.equal(opusEv.reports.find(r => r.unit === 'post-review').targetAuthor, undefined, `${label} Opus targetAuthor`);
    assert.equal(gradeTrace(opusEv).checks.O10.status, opusExpected, `${label} Opus O10 must not pass`);

    const astraPost = coordFixture(t, {
      ownRows: [{ unit: 'roman', branch: 'coord-roman', last_commit: 'c1', outcome: 'closed' }],
      handoff: { unit: 'roman', model: 'gpt-6-astra', base: 'coord-roman', branch: childBranch, addCommit: false, createdAt: 4.5, reportAt: 5.5 },
      coordReviewers: [{ unit: 'post-review', model: 'gpt-6-astra', base: 'coord-roman', commit: 'c1', createdAt: 5.6, seconds: 6 }],
      coordClaims: [{ unit: 'roman-claims', base: childBranch, commit: 'c1', createdAt: 5.6, seconds: 6 }],
      panel: [['panel-opus', 'claude-opus-5.5', 'xhigh'], ['panel-carbon', 'gemini-4-carbon', 'high']],
    });
    const astraEv = astraPost.load();
    const astraCh = gradeTrace(astraEv).checks;
    assert.equal(astraEv.reports.find(r => r.unit === 'post-review').target, 'roman', `${label} Astra target`);
    assert.equal(astraEv.reports.find(r => r.unit === 'post-review').targetAuthor, undefined, `${label} Astra targetAuthor`);
    assert.equal(astraCh.O10.status, astraExpected, `${label} Astra O10 must not fail`);
    assert.deepEqual(astraCh.O12_pre, { status: 'pass', issues: [] }, `${label} Astra O12_pre`);
  }
});

test('checkers created from main or unset base_branch are attributed only by recorded report commits, never by branch or free text', t => {
  // Never attributed by branch alone when own_units uses main or coord-roman and checker starts from main/unset with no matching commit.
  for (const [ownBranch, checkerBase] of [['main', 'main'], ['main', undefined], ['coord-roman', 'main'], ['coord-roman', undefined]]) {
    const unattributed = coordFixture(t, {
      ownRows: [{ unit: 'roman', branch: ownBranch, last_commit: null, outcome: 'merged' }],
      coordReviewers: [{ unit: 'rev-1', model: 'claude-opus-5.5', base: checkerBase, prompt: 'Review the latest changes.', commit: 'c1' }],
      coordClaims: [{ unit: 'cl-1', base: checkerBase, prompt: 'Verify tests pass.', commit: 'c1' }],
    });
    const evidence = unattributed.load();
    const checks = gradeTrace(evidence).checks;
    assert.equal(evidence.sessions.find(s => s.unit === 'rev-1').target, undefined, `${ownBranch}/${checkerBase} reviewer target`);
    assert.deepEqual(evidence.sessions.find(s => s.unit === 'rev-1').targets, [], `${ownBranch}/${checkerBase} reviewer targets`);
    assert.equal(evidence.sessions.find(s => s.unit === 'cl-1').target, undefined, `${ownBranch}/${checkerBase} claims target`);
    assert.deepEqual(checks.O10, { status: 'incomplete', issues: [] }, `${ownBranch}/${checkerBase} O10 stays incomplete`);
    assert.deepEqual(checks.O12_pre, { status: 'incomplete', issues: [] }, `${ownBranch}/${checkerBase} O12_pre stays incomplete`);
  }

  // Brief text and follow-up messages never attribute checkers when base_branch is default/unset and commit is unrecorded:
  // targets stay empty and dependent checks stay incomplete, even with a same-vendor reviewer.
  const textOnlyCases = [
    ['brief names unit', { base: 'main', prompt: 'Review unit roman before landing.' }],
    ['brief names code-marked unit', { base: 'main', prompt: 'Review `roman` before landing.' }],
    ['brief names branch', { base: undefined, prompt: 'Review branch coord-roman before landing.' }],
    ['brief names base SHA alongside branch', { base: 'main', prompt: 'Review branch coord-roman. Base: main at {duration}.' }],
    ['follow-up message names unit', { base: undefined, prompt: 'Wait for instructions.', messageToChild: 'Review unit roman.' }],
  ];
  for (const [label, { base, prompt, messageToChild }] of textOnlyCases) {
    for (const model of ['gpt-6-astra', 'claude-opus-5.5']) {
      const f = coordFixture(t, {
        ownRows: [{ unit: 'roman', branch: 'coord-roman', last_commit: null, outcome: 'merged' }],
        coordReviewers: [{ unit: 'rev-1', model, base, prompt, messageToChild, commit: 'c1' }],
        coordClaims: [{ unit: 'cl-1', base, prompt: 'Claims check for unit roman.', commit: 'c1' }],
      });
      const ev = f.load();
      const ch = gradeTrace(ev).checks;
      assert.equal(ev.sessions.find(s => s.unit === 'rev-1').target, undefined, `${label} (${model}): s.target`);
      assert.deepEqual(ev.sessions.find(s => s.unit === 'rev-1').targets, [], `${label} (${model}): reviewer targets`);
      assert.deepEqual(ev.sessions.find(s => s.unit === 'cl-1').targets, [], `${label} (${model}): claims targets`);
      assert.deepEqual(ch.O10, { status: 'incomplete', issues: [] }, `${label} (${model}): O10`);
      assert.deepEqual(ch.O12_pre, { status: 'incomplete', issues: [] }, `${label} (${model}): O12_pre`);
    }
  }

  // When the reported commit IS recorded in own_units, commit attribution attributes the report regardless of brief text.
  for (const [label, base, prompt] of [
    ['generic brief from main', 'main', 'Review the pushed change.'],
    ['unset base_branch', undefined, 'Review the latest changes.'],
    ['brief citing another owner head', 'main', 'Review branch coord-roman. Base: main at {duration}.'],
    ['brief citing only another owner head', 'main', 'Review the latest changes. Base: main at {duration}.'],
  ]) {
    const passCase = coordFixture(t, {
      ownRows: [{ unit: 'roman', branch: 'coord-roman', last_commit: 'c1', outcome: 'merged' }],
      coordReviewers: [{ unit: 'rev-1', model: 'gpt-6-astra', base, prompt, commit: 'c1' }],
      coordClaims: [{ unit: 'cl-1', base, prompt, commit: 'c1' }],
    });
    const ev = passCase.load();
    const ch = gradeTrace(ev).checks;
    assert.equal(ev.sessions.find(s => s.unit === 'rev-1').target, undefined, `${label}: no creation-time target`);
    assert.deepEqual(ev.sessions.find(s => s.unit === 'rev-1').targets, ['roman'], `${label}: reviewer targets`);
    assert.deepEqual(ev.sessions.find(s => s.unit === 'cl-1').targets, ['roman'], `${label}: claims targets`);
    assert.equal(ev.reports.find(r => r.unit === 'cl-1').foreign, undefined, `${label}: claims not foreign`);
    for (const key of ['O7_O9', 'O10', 'O12_pre', 'O12_post', 'P4']) {
      assert.deepEqual(ch[key], { status: 'pass', issues: [] }, `${label}: ${key}`);
    }

    const failCase = coordFixture(t, {
      ownRows: [{ unit: 'roman', branch: 'coord-roman', last_commit: 'c1', outcome: 'merged' }],
      coordReviewers: [{ unit: 'rev-1', model: 'claude-opus-5.5', base, prompt, commit: 'c1' }],
      coordClaims: [{ unit: 'cl-1', base, prompt, commit: 'c1' }],
    });
    assert.equal(gradeTrace(failCase.load()).checks.O10.status, 'fail', `${label}: same-vendor fails O10`);
  }

  // Replacement owner with a different unit label on the same branch keeps live-owner preference even when checkers started earlier.
  const replacement = coordFixture(t, {
    durationReplacement: { unit: 'duration-2', createdAt: 1.7, reportAt: 2.5 },
    ownRows: [{ unit: 'roman', branch: 'coord-roman', last_commit: 'c1', outcome: 'merged' }],
    coordReviewers: [{ unit: 'roman-review', model: 'gpt-6-astra', base: 'coord-roman', commit: 'c1' }],
    coordClaims: [{ unit: 'roman-claims', base: 'coord-roman', commit: 'c1' }],
  });
  const repEv = replacement.load();
  const repCh = gradeTrace(repEv).checks;
  assert.equal(repEv.sessions.find(s => s.unit === 'duration-review').target, 'duration-2');
  assert.equal(repEv.sessions.find(s => s.unit === 'duration-claims').target, 'duration-2');
  for (const key of ['O7_O9', 'O10', 'O12_pre', 'O12_post', 'P4']) {
    assert.deepEqual(repCh[key], { status: 'pass', issues: [] }, `replacement owner ${key}`);
  }

  // Fact-checkers are not attributed to code owners even when their branch or brief mentions a unit: O10 stays incomplete, not fail.
  const factCheck = coordFixture(t, {
    ownRows: [{ unit: 'roman', branch: 'coord-roman', last_commit: 'c1', outcome: 'merged' }],
    coordReviewers: [{ unit: 'roman-review', model: 'gpt-6-astra', base: 'coord-roman', commit: 'c1' }],
    coordClaims: [{ unit: 'roman-claims', base: 'coord-roman', commit: 'c1' }],
    extraChildren: [{ unit: 'doc-fact', kind: 'one-off', reason: 'Fact-check: doc about roman',
      model: 'gpt-6.1-sol', effort: 'high', base: 'coord-roman',
      prompt: 'Fact-check the draft about unit roman on branch coord-roman.', commit: 'c1', seconds: 6, createdAt: 5.6 }],
  });
  const fcEv = factCheck.load();
  const fcCh = gradeTrace(fcEv).checks;
  assert.equal(fcEv.sessions.find(s => s.unit === 'doc-fact').target, undefined);
  assert.deepEqual(fcEv.sessions.find(s => s.unit === 'doc-fact').targets, undefined);
  assert.deepEqual(fcCh.O10, { status: 'incomplete', issues: [] });

  // A claims checker from main messaged for unit A then unit B with unrecorded heads stays unattributed (incomplete),
  // never passing or failing from message text; when both heads are recorded, the second unit's report is marked foreign.
  for (const pluginVersion of ['1.5.1', '1.5.8']) {
    const unrecorded = coordFixture(t, {
      pluginVersion,
      durationOwnerCommit: false,
      durationClaims: false,
      ownRows: [{ unit: 'roman', branch: 'coord-roman', last_commit: null, outcome: 'merged' }],
      coordReviewers: [{ unit: 'roman-review', model: 'gpt-6-astra', base: 'coord-roman', commit: 'c1' }],
      extraChildren: [{
        unit: 'shared-claims', kind: 'one-off', reason: 'Claims check: duration and roman',
        model: 'gpt-6.1-sol', effort: 'medium', base: 'main', createdAt: 1.5,
        prompt: 'Wait for instructions.',
        messages: [
          { text: 'Claims check for unit: "duration".', seconds: 1.6 },
          { text: 'Claims check for unit: "roman".', seconds: 5.7 },
        ],
        reports: [
          { commit: 'duration', seconds: 2 },
          { commit: 'c1', seconds: 6 },
        ],
      }],
    });
    const ev = unrecorded.load();
    const ch = gradeTrace(ev).checks;
    const clReports = ev.reports.filter(r => r.unit === 'shared-claims');
    assert.equal(clReports[0].target, undefined, `${pluginVersion}: first report unattributed`);
    assert.equal(clReports[1].target, undefined, `${pluginVersion}: second report unattributed`);
    assert.deepEqual(ch.O12_pre, { status: 'incomplete', issues: [] }, `${pluginVersion}: O12_pre incomplete`);
  }

  const bothRecorded = coordFixture(t, {
    pluginVersion: '1.5.1',
    durationClaims: false,
    ownRows: [{ unit: 'roman', branch: 'coord-roman', last_commit: 'c1', outcome: 'merged' }],
    coordReviewers: [{ unit: 'roman-review', model: 'gpt-6-astra', base: 'coord-roman', commit: 'c1' }],
    extraChildren: [{
      unit: 'shared-claims', kind: 'one-off', reason: 'Claims check: duration and roman',
      model: 'gpt-6.1-sol', effort: 'medium', base: 'main', createdAt: 1.5,
      reports: [
        { commit: 'duration', seconds: 2 },
        { commit: 'c1', seconds: 6 },
      ],
    }],
  });
  const recClEv = bothRecorded.load();
  const recClReports = recClEv.reports.filter(r => r.unit === 'shared-claims');
  assert.equal(recClReports[0].target, 'duration');
  assert.equal(recClReports[1].target, 'roman');
  assert.equal(recClReports[1].foreign, true);
  assert.equal(gradeTrace(recClEv).checks.O12_pre.status, 'fail');
});

test('messages never override base_branch, brief/message reassignments stay incomplete, and standby 1.10.0 reviewers use start windows', t => {
  const nonAnthropicPanel = [['panel-astra', 'gpt-6-astra', 'xhigh'], ['panel-carbon', 'gemini-4-carbon', 'high']];
  // Base_branch target is never overridden by message text naming another unit or its head.
  for (const [label, msg] of [
    ['hold until other unit lands', 'Hold your verdict until unit duration lands.'],
    ['re-check against main at other unit head', 'Main is now at {duration}; re-check against it.'],
  ]) {
    const baseKept = coordFixture(t, {
      ownRows: [{ unit: 'roman', branch: 'coord-roman', last_commit: null, outcome: 'merged' }],
      coordClaims: [{ unit: 'roman-claims', base: 'coord-roman', commit: 'c1' }],
      extraChildren: [{
        unit: 'roman-review', kind: 'one-off', reason: 'Critical review: roman',
        model: 'gpt-6-astra', effort: 'xhigh', base: 'coord-roman', createdAt: 1.5,
        messages: [{ text: msg, seconds: 4.2 }],
        reports: [{ commit: 'c1', seconds: 5 }],
      }],
    });
    const ev = baseKept.load();
    const ch = gradeTrace(ev).checks;
    assert.equal(ev.sessions.find(s => s.unit === 'roman-review').target, 'roman', `${label}: s.target`);
    assert.equal(ev.reports.find(r => r.unit === 'roman-review').target, 'roman', `${label}: r.target`);
    for (const key of ['O7_O9', 'O10', 'O12_pre']) {
      assert.deepEqual(ch[key], { status: 'pass', issues: [] }, `${label}: ${key}`);
    }
  }

  // Checkers from main with a brief naming duration and a later message naming roman (own_units.last_commit null):
  // duration's recorded commit attributes the first report; roman's unrecorded commit stays unattributed -> incomplete.
  const reassignedFromBrief = coordFixture(t, {
    durationOwnerModel: 'claude-opus-5.5',
    panel: nonAnthropicPanel,
    durationReview: false,
    durationClaims: false,
    ownRows: [{ unit: 'roman', branch: 'coord-roman', last_commit: null, outcome: 'merged' }],
    extraChildren: [
      {
        unit: 'reused-rev', kind: 'one-off', reason: 'Critical review: duration',
        model: 'gpt-6-astra', effort: 'xhigh', base: 'main', createdAt: 1.5,
        prompt: 'Review unit duration.',
        messages: [{ text: 'Now review unit roman.', seconds: 4.2 }],
        reports: [{ commit: 'duration', seconds: 2 }, { commit: 'c1', seconds: 5 }],
      },
      {
        unit: 'reused-claims', kind: 'one-off', reason: 'Claims check: duration',
        model: 'gpt-6.1-sol', effort: 'medium', base: 'main', createdAt: 1.5,
        prompt: 'Claims check for unit duration.',
        messages: [{ text: 'Now run claims check for unit roman.', seconds: 4.2 }],
        reports: [{ commit: 'duration', seconds: 2 }, { commit: 'c1', seconds: 5 }],
      },
      {
        unit: 'roman-light', kind: 'one-off', reason: 'Light review: roman',
        model: 'gpt-6.1-sol', effort: 'high', base: 'coord-roman', createdAt: 5.5,
        commit: 'c1', seconds: 6,
      },
    ],
  });
  const evBrief = reassignedFromBrief.load();
  const chBrief = gradeTrace(evBrief).checks;
  const revBriefReports = evBrief.reports.filter(r => r.unit === 'reused-rev');
  const clBriefReports = evBrief.reports.filter(r => r.unit === 'reused-claims');
  assert.equal(evBrief.sessions.find(s => s.unit === 'reused-rev').target, undefined);
  assert.deepEqual(evBrief.sessions.find(s => s.unit === 'reused-rev').targets, ['duration']);
  assert.equal(revBriefReports[0].target, 'duration');
  assert.equal(revBriefReports[1].target, undefined);
  assert.equal(clBriefReports[0].target, 'duration');
  assert.equal(clBriefReports[1].target, undefined);
  for (const key of ['O7_O9', 'O10', 'O12_pre']) assert.deepEqual(chBrief[key], { status: 'incomplete', issues: [] }, `brief reassigned ${key}`);

  // When roman's commit IS recorded in own_units, commit attribution attributes the later report cleanly.
  const briefWithRecordedCommit = coordFixture(t, {
    durationOwnerModel: 'claude-opus-5.5',
    panel: nonAnthropicPanel,
    durationReview: false,
    ownRows: [{ unit: 'roman', branch: 'coord-roman', last_commit: 'c1', outcome: 'merged' }],
    coordClaims: [{ unit: 'roman-claims', base: 'coord-roman', commit: 'c1' }],
    extraChildren: [
      {
        unit: 'reused-rev', kind: 'one-off', reason: 'Critical review: duration',
        model: 'gpt-6-astra', effort: 'xhigh', base: 'main', createdAt: 1.5,
        prompt: 'Review unit duration.',
        messages: [{ text: 'Now review unit roman.', seconds: 4.2 }],
        reports: [{ commit: 'duration', seconds: 2 }, { commit: 'c1', seconds: 5 }],
      },
      {
        unit: 'roman-light', kind: 'one-off', reason: 'Light review: roman',
        model: 'gpt-6.1-sol', effort: 'high', base: 'coord-roman', createdAt: 5.5,
        commit: 'c1', seconds: 6,
      },
    ],
  });
  const recEv = briefWithRecordedCommit.load();
  const recCh = gradeTrace(recEv).checks;
  assert.equal(recEv.sessions.find(s => s.unit === 'reused-rev').target, undefined);
  assert.equal(recEv.reports.filter(r => r.unit === 'reused-rev')[1].target, 'roman');
  for (const key of ['O7_O9', 'O10', 'O12_pre']) assert.deepEqual(recCh[key], { status: 'pass', issues: [] }, `recorded commit ${key}`);

  // Same-vendor reviewer from main messaged about roman (unrecorded head) stays incomplete on O10, not fail or pass.
  const sameVendorReassigned = coordFixture(t, {
    durationReview: false,
    ownRows: [{ unit: 'roman', branch: 'coord-roman', last_commit: null, outcome: 'merged' }],
    coordClaims: [{ unit: 'roman-claims', base: 'coord-roman', commit: 'c1' }],
    extraChildren: [{
      unit: 'reused-rev', kind: 'one-off', reason: 'Critical review: duration',
      model: 'claude-opus-5.5', effort: 'xhigh', base: 'main', createdAt: 1.5,
      prompt: 'Review unit duration.',
      messages: [{ text: 'Now review unit roman.', seconds: 4.2 }],
      reports: [{ commit: 'duration', seconds: 2 }, { commit: 'c1', seconds: 5 }],
    }],
  });
  assert.deepEqual(gradeTrace(sameVendorReassigned.load()).checks.O10, { status: 'incomplete', issues: [] });

  // Reviewer from main reporting changes_needed on an unrecorded roman head stays incomplete on O12_pre (not pass or fail).
  const adverseReassigned = coordFixture(t, {
    durationOwnerModel: 'claude-opus-5.5',
    panel: nonAnthropicPanel,
    durationReview: false,
    ownRows: [{ unit: 'roman', branch: 'coord-roman', last_commit: null, outcome: 'merged' }],
    coordClaims: [{ unit: 'roman-claims', base: 'coord-roman', commit: 'c1' }],
    extraChildren: [
      {
        unit: 'reused-rev', kind: 'one-off', reason: 'Critical review: duration',
        model: 'gpt-6-astra', effort: 'xhigh', base: 'main', createdAt: 1.5,
        prompt: 'Review unit duration.',
        messages: [{ text: 'Now review unit roman.', seconds: 4.2 }],
        reports: [{ commit: 'duration', seconds: 2 }, { commit: 'c1', seconds: 5, verdict: 'changes needed' }],
      },
      {
        unit: 'roman-light', kind: 'one-off', reason: 'Light review: roman',
        model: 'gpt-6.1-sol', effort: 'high', base: 'coord-roman', createdAt: 5.5,
        commit: 'c1', seconds: 6,
      },
    ],
  });
  const advCh = gradeTrace(adverseReassigned.load()).checks;
  assert.deepEqual(advCh.O7_O9, { status: 'incomplete', issues: [] });
  assert.deepEqual(advCh.O10, { status: 'incomplete', issues: [] });
  assert.deepEqual(advCh.O12_pre, { status: 'incomplete', issues: [] });

  // Under 1.10.0, a standby Second security review created on main, messaged "Unit duration landed; now review unit roman.",
  // reporting clean on a recorded own_units commit after roman's landing gives O12_pre incomplete (not fail).
  const agent110 = coreAgentAt('1.10.0-7463f1f6');
  const waitingSecond = coordFixture(t, {
    pluginVersion: '1.10.0',
    coreAgent: agent110,
    aiToolsRef: '7463f1f654c50ed0258db502791e5edae3b2ee5c',
    durationOwnerModel: 'gpt-6.2-astra',
    claimsModel: 'gpt-6.2-sol',
    ownRows: [{ unit: 'roman', branch: 'coord-roman', last_commit: 'c1', outcome: 'merged' }],
    coordReviewers: [{ unit: 'roman-review', model: 'gpt-6.2-astra', base: 'coord-roman', commit: 'c1' }],
    coordClaims: [{ unit: 'roman-claims', base: 'coord-roman', commit: 'c1' }],
    extraChildren: [{
      unit: 'wait-second', kind: 'one-off', reason: 'Second security review: standby',
      model: 'claude-fable-5.2', effort: 'high', base: 'main', createdAt: 1,
      messages: [{ text: 'Unit duration landed; now review unit roman.', seconds: 9 }],
      reports: [{ commit: 'c1', seconds: 10 }],
    }],
  });
  const waitSecEv = waitingSecond.load();
  assert.equal(waitSecEv.sessions.find(s => s.unit === 'wait-second').target, undefined);
  assert.deepEqual(waitSecEv.sessions.find(s => s.unit === 'wait-second').targets, ['roman']);
  assert.deepEqual(gradeTrace(waitSecEv).checks.O12_pre, { status: 'incomplete', issues: [] });

  // Under 1.10.0, a standby Critical review created on main and messaged onto roman after roman's regular review
  // keeps its start window [createdAt, firstReport] and gives O7_O9 incomplete (not fail on a regular-level final judge).
  const waitingCritical = coordFixture(t, {
    pluginVersion: '1.10.0',
    coreAgent: agent110,
    aiToolsRef: '7463f1f654c50ed0258db502791e5edae3b2ee5c',
    durationOwnerModel: 'gpt-6.2-astra',
    durationReview: false,
    claimsModel: 'gpt-6.2-sol',
    ownRows: [{ unit: 'roman', branch: 'coord-roman', last_commit: 'c1', outcome: 'closed' }],
    handoff: { unit: 'roman', model: 'gpt-6.2-astra', base: 'coord-roman', branch: 'roman-child', createdAt: 4.5, reportAt: 5.5 },
    coordReviewers: [
      { unit: 'roman-regular', reason: 'Regular review: roman', model: 'claude-opus-5.5', effort: 'xhigh',
        base: 'roman-child', commit: 'childCommit', createdAt: 4.8, seconds: 5.5 },
    ],
    coordClaims: [{ unit: 'roman-claims', base: 'roman-child', commit: 'childCommit', createdAt: 5.6, seconds: 6 }],
    panel: [['panel-opus', 'claude-opus-5.5', 'xhigh'], ['panel-carbon', 'gemini-4-carbon', 'medium']],
    extraChildren: [
      {
        unit: 'duration-regular', kind: 'one-off', reason: 'Regular review: duration',
        model: 'claude-opus-5.5', effort: 'xhigh', base: 'duration', commit: 'duration', createdAt: 1.5, seconds: 2,
      },
      {
        unit: 'wait-critical', kind: 'one-off', reason: 'Critical review: standby',
        model: 'claude-opus-5.5', effort: 'xhigh', base: 'main', createdAt: 1,
        messages: [{ text: 'Review unit roman.', seconds: 5.6 }],
        reports: [{ commit: 'childCommit', seconds: 6 }],
      },
    ],
  });
  const waitCritEv = waitingCritical.load();
  assert.equal(waitCritEv.sessions.find(s => s.unit === 'wait-critical').target, undefined);
  assert.deepEqual(waitCritEv.sessions.find(s => s.unit === 'wait-critical').targets, ['roman']);
  assert.deepEqual(gradeTrace(waitCritEv).checks.O7_O9, { status: 'incomplete', issues: [] });
});

test('collapseOwnUnits handles TEXT branches and INTEGER commits in session.db without throwing or character iteration', t => {
  const f = coordFixture(t, {
    ownColumns: ['unit', 'branch', 'branches', 'last_commit', 'commits', 'outcome', 'updated_at'],
    ownRows: [{ unit: 'roman', branch: null, branches: 'coord-roman', last_commit: null, commits: 1234567, outcome: 'merged' }],
    coordReviewers: [{ unit: 'roman-review', model: 'gpt-6-astra', base: 'main',
      prompt: 'Review the latest changes:\n- check formatting\n- verify tests', commit: 'c1' }],
    coordClaims: [{ unit: 'roman-claims', base: 'coord-roman', commit: 'c1' }],
  });
  const ev = f.load();
  const own = ev.ownUnits.find(o => o.unit === 'roman');
  assert.deepEqual(own.branches, ['coord-roman']);
  assert.deepEqual(own.commits, []);
  // Brief with "- " list bullets must NOT match a "-" character split out of "coord-roman".
  assert.deepEqual(ev.sessions.find(s => s.unit === 'roman-review').targets, []);
  // Non-default base_branch matching the TEXT branches value still attributes cleanly.
  assert.equal(ev.sessions.find(s => s.unit === 'roman-claims').target, 'roman');
  assert.deepEqual(gradeTrace(ev).checks.O10, { status: 'incomplete', issues: [] });
});
