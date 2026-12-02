import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ROOT } from '../lib/tasks.mjs';
import { ACCOUNT_ID, accountClientId, seedAccount, readWsFrames, accountGate, preflightVerdict } from '../lib/account.mjs';
import { loadEvidence, gradeEvidence } from '../lib/evidence.mjs';
import { trialSummary, preflightSummary } from '../lib/summary.mjs';
import { authFailureTrial } from './synthetic.mjs';

const pin = JSON.parse(fs.readFileSync(path.join(ROOT, 'app-pin.json'), 'utf8'));
// A synthetic archive with the shape of an App 1.4.2 account-gate failure (a PAT seeded without clientId): the App
// refused the token before any session existed, and the database had no sessions.
const firstTrial = authFailureTrial();
after(() => fs.rmSync(firstTrial, { recursive: true, force: true }));
const success = (overrides = {}) => ({ type: 'github_auth_success', account_id: ACCOUNT_ID, copilot_metadata_resolved: true,
  has_copilot_access: true, copilot_app: true, ...overrides });

test('seeding stores the App 1.4.2 client ID in settings_json and claims no OAuth scope', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-seed-'));
  try {
    for (const legacy of [false, true]) {
      const file = path.join(tmp, `${legacy}.db`);
      const db = new DatabaseSync(file);
      db.exec(`CREATE TABLE accounts (id TEXT PRIMARY KEY, login TEXT, name TEXT, access_token TEXT, is_default INTEGER,
        host TEXT, kind TEXT, settings_json TEXT${legacy ? ', avatar_url TEXT, token_type TEXT, scope TEXT, client_id TEXT' : ''})`);
      db.close();
      seedAccount(file, { token: 'github_pat_' + 'a'.repeat(75), login: 'ncksol', clientId: accountClientId(pin) });
      const check = new DatabaseSync(file, { readOnly: true });
      const row = check.prepare('SELECT * FROM accounts').get();
      check.close();
      assert.deepEqual(JSON.parse(row.settings_json), { avatarUrl: '', tokenType: 'bearer', scope: '', clientId: 'Ov23ctr1Udn5GokVCVJf' });
      assert.equal(row.id, ACCOUNT_ID);
      assert.equal(row.host, 'github.com');
      if (legacy) assert.equal(row.client_id, 'Ov23ctr1Udn5GokVCVJf');
    }
    const file = path.join(tmp, 'unknown.db');
    const db = new DatabaseSync(file);
    db.exec('CREATE TABLE accounts (id TEXT PRIMARY KEY, login TEXT, access_token TEXT, is_default INTEGER, host TEXT, kind TEXT)');
    db.close();
    assert.throws(() => seedAccount(file, { token: 't', login: 'l', clientId: accountClientId(pin) }), /settings_json/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('the client ID is pinned to the exact App version and an uncovered App fails loudly', () => {
  assert.equal(accountClientId(pin), 'Ov23ctr1Udn5GokVCVJf');
  assert.throws(() => accountClientId({ ...pin, version: '1.5.0' }), /App 1\.5\.0 is not covered.*covers 1\.4\.2/);
  const { accountPolicy, ...unpinned } = pin;
  assert.throws(() => accountClientId(unpinned), /not covered/);
});

test('an App 1.4.2 account-gate failure grades as one: infrastructure, selection incomplete, no violation', () => {
  const gate = accountGate(readWsFrames(firstTrial));
  assert.deepEqual(gate, { status: 'failed', issues: ['invalid_token'], authRequired: true, sessionRefused: true, account: null });
  const evidence = loadEvidence(firstTrial, 'smoke', { core: ['create_session'], peon: ['bash'] }, { originGitDir: null });
  const hidden = JSON.parse(fs.readFileSync(path.join(firstTrial, 'hidden.json'), 'utf8'));
  const result = gradeEvidence(evidence, hidden, evidence.run.identity, 1);
  assert.equal(result.status, 'infra_error');
  assert.equal(result.infraClass, 'account_gate');
  assert.match(result.infraErrors[0], /^GitHub account gate failed before root creation \(invalid_token; GitHub authentication required\).*not an agent result$/);
  assert.deepEqual(result.trace.checks.selection, { status: 'incomplete', issues: [] });
  assert.equal(result.violations, 0);
  assert.equal(Object.values(result.trace.checks).some(c => c.status === 'fail'), false);
  assert.equal(result.passed, false);
  assert.equal(result.wallSeconds, null);
  const summary = trialSummary(result, { taskId: 'smoke', trial: 1, arm: 'first-credentialed', resultsPath: '/r/results.json' });
  assert.match(summary, /\| infra_error \(account gate\) \| not run \| not evaluated \| not measured \| not measured \| not measured \| not evaluated \|/);
  assert.match(summary, /credential\/infrastructure, not an agent result\):\*\* invalid_token; GitHub authentication required\. Wintermute never ran/);
  assert.doesNotMatch(summary, /2700|Invariants:/);
  const verdict = preflightVerdict(gate, 0);
  assert.equal(verdict.passed, false);
  assert.match(verdict.reasons[0], /account gate failed: invalid_token/);
});

test('an early auth issue cannot relabel a run with prompt, timeout or child evidence, and the summary keeps its invariants', () => {
  // Review repro M2: the same gate frames, but a partial archive whose root event log is missing.
  const evidence = loadEvidence(firstTrial, 'smoke', { core: ['create_session'], peon: ['bash'] }, { originGitDir: null });
  assert.equal(evidence.accountGate.status, 'failed');
  const hidden = { passed: false, pass: 0, tests: 2 };
  const timedOut = { ...evidence, rootId: 'root', sessions: [{ id: 'root', agent: 'wintermute:wintermute-core', events: [] }],
    run: { ...evidence.run, reason: 'timeout', rootId: 'root', promptAt: '2026-05-12T09:10:00Z' } };
  const r = gradeEvidence(timedOut, hidden);
  assert.equal(r.status, 'complete');
  assert.equal(r.infraClass, null);
  assert.equal(r.termination, 'timeout');
  assert.equal(r.wallSeconds, 2700);
  const child = { id: 'child', agent: 'wintermute:wintermute-peon', role: 'owner', events: [
    { type: 'tool.execution_start', timestamp: '2026-05-12T09:10:20Z', data: { toolName: 'create_session', arguments: {} } }] };
  for (const run of [timedOut.run, { ...evidence.run }]) {
    const graded = gradeEvidence({ ...timedOut, run, sessions: [...timedOut.sessions, child] }, hidden);
    assert.equal(graded.infraClass, null);
    assert.equal(graded.trace.checks.P1.status, 'fail');
    const summary = trialSummary(graded, { taskId: 'smoke', trial: 1, arm: 'a', resultsPath: '/r/results.json' });
    assert.match(summary, /Invariants: .*P1: fail/);
    assert.doesNotMatch(summary, /never ran|account gate/);
  }
});

test('the preflight passes only for the seeded account with Copilot and App access and no sessions', () => {
  assert.deepEqual(preflightVerdict(accountGate([success()]), 0), { passed: true, reasons: [] });
  const failing = [
    [[success({ account_id: 'other' })], 0, /not the seeded account/],
    [[success({ has_copilot_access: false })], 0, /no Copilot access/],
    [[success({ copilot_app: false })], 0, /App access/],
    [[success()], 1, /no sessions; found 1/],
    [[success()], null, /no session evidence/],
    [[{ type: 'github_auth_issue', reason: 'github_api_unauthorized' }, success()], 0, /github_api_unauthorized/],
    [[], 0, /no github_auth_success/],
  ];
  for (const [frames, sessions, reason] of failing) {
    const verdict = preflightVerdict(accountGate(frames), sessions);
    assert.equal(verdict.passed, false, String(reason));
    assert.match(verdict.reasons.join('; '), reason);
  }
  const summary = preflightSummary({ status: 'preflight_passed', passed: true, reasons: [], sessions: 0,
    accountGate: accountGate([success()]), app: { version: '1.4.2' } }, { arm: 'pre', resultsPath: '/r/results.json' });
  assert.match(summary, /\| preflight_passed \| passed \| recognised \| yes \| yes \| 0 \|/);
  assert.match(summary, /No session or model call was started/);
});

test('auth errors after a session exists are not account-gate failures', () => {
  const gate = accountGate([{ type: 'session_created', session_id: 's' }, { type: 'github_auth_issue', reason: 'invalid_token' }]);
  assert.equal(gate.status, 'passed');
  assert.equal(accountGate([{ type: 'workspace_init_progress', step: 'session_start_failed', error: 'disk full' }]).status, 'unknown');
});
