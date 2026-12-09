import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const ACCOUNT_ID = 'eval-model-only';
const REQUIRED_COLUMNS = ['id', 'login', 'access_token', 'is_default', 'host', 'kind', 'settings_json'];
const AUTH_FAILURES = new Set(['github_auth_issue', 'github_auth_required', 'github_auth_error', 'github_account_auth_error']);
const AUTH_REQUIRED = /GitHub authentication required/i;

// App 1.4.2 accepts a stored account only if settings_json.clientId equals its own OAuth client
// ID; otherwise its WebSocket connect handler emits github_auth_issue invalid_token without
// calling GitHub, as an earlier trial's WebSocket frames showed.
export function accountClientId(pin) {
  const policy = pin?.accountPolicy;
  if (!policy || policy.appVersion !== pin.version || !/^[A-Za-z0-9]{20}$/.test(policy.clientId ?? '')) {
    throw new Error(`App ${pin?.version ?? '(no version)'} is not covered by app-pin.json accountPolicy ` +
      `(covers ${policy?.appVersion ?? 'nothing'}). Re-verify the App's account client-ID policy before seeding a credential.`);
  }
  return policy.clientId;
}

export function accountRow({ token, login, clientId }) {
  // App 1.4.2 reads the scope only for *.ghe.com hosts, and a fine-grained PAT has no OAuth scopes,
  // so none are claimed. Flat columns mirror settings_json for older schemas.
  const settings = { avatarUrl: '', tokenType: 'bearer', scope: '', clientId };
  return { id: ACCOUNT_ID, login, name: null, access_token: token, is_default: 1, host: 'github.com', kind: 'github',
    settings_json: JSON.stringify(settings), avatar_url: '', token_type: 'bearer', scope: '', client_id: clientId };
}

export function seedAccount(dbPath, account) {
  const db = new DatabaseSync(dbPath);
  try {
    const cols = new Set(db.prepare('PRAGMA table_info(accounts)').all().map(c => c.name));
    const absent = REQUIRED_COLUMNS.filter(c => !cols.has(c));
    if (absent.length) throw new Error(`App accounts schema lacks ${absent.join(', ')}; seeding is not verified for it`);
    const row = accountRow(account);
    const keys = Object.keys(row).filter(k => cols.has(k));
    db.prepare(`INSERT OR REPLACE INTO accounts (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map(k => row[k]));
    const stored = db.prepare("SELECT json_extract(settings_json, '$.clientId') AS clientId FROM accounts WHERE id = ?").get(ACCOUNT_ID);
    if (stored?.clientId !== account.clientId) throw new Error('Seeded account does not carry the App client ID');
  } finally { db.close(); }
}

export function readWsFrames(dir) {
  const file = path.join(dir, 'ws.jsonl');
  if (!fs.existsSync(file)) return null;
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line).in).filter(Boolean);
}

// Account-gate signals from the App before the first session exists. Later auth errors are
// session or model-call failures, which control.mjs classifies.
export function accountGate(frames = []) {
  const gate = { status: 'unknown', issues: [], authRequired: false, sessionRefused: false, account: null };
  let failed = false, sessionCreated = false;
  for (const m of frames) {
    if (m?.type === 'session_created') { sessionCreated = true; break; }
    if (AUTH_FAILURES.has(m?.type)) {
      failed = true;
      if (m.type === 'github_auth_required') gate.authRequired = true;
      else gate.issues.push(m.type === 'github_auth_issue' && /^[a-z_]{1,64}$/.test(m.reason ?? '') ? m.reason : m.type);
    } else if (m?.type === 'error' && AUTH_REQUIRED.test(m.message ?? '') ||
      m?.type === 'workspace_init_progress' && m.step === 'session_start_failed' && AUTH_REQUIRED.test(m.error ?? '')) {
      failed = gate.authRequired = gate.sessionRefused = true;
    } else if (m?.type === 'github_auth_success') {
      gate.account = { id: typeof m.account_id === 'string' ? m.account_id : null,
        metadataResolved: m.copilot_metadata_resolved === true, hasCopilotAccess: m.has_copilot_access === true,
        copilotApp: m.copilot_app === true };
    }
  }
  gate.issues = [...new Set(gate.issues)];
  gate.status = failed ? 'failed' : gate.account || sessionCreated ? 'passed' : 'unknown';
  return gate;
}

export function describeGate(gate) {
  return [...gate.issues, gate.authRequired && 'GitHub authentication required'].filter(Boolean).join('; ') || gate.status;
}

export function preflightVerdict(gate, sessions) {
  const reasons = [];
  if (gate.status === 'failed') reasons.push(`account gate failed: ${describeGate(gate)}`);
  if (!gate.account) reasons.push('the App did not report an authenticated account (no github_auth_success)');
  else {
    if (gate.account.id !== ACCOUNT_ID) reasons.push('the authenticated account is not the seeded account');
    if (!gate.account.hasCopilotAccess) reasons.push('the account has no Copilot access');
    if (!gate.account.copilotApp) reasons.push('the account does not have App access enabled');
  }
  if (sessions !== 0) reasons.push(`the preflight must create no sessions; found ${sessions ?? 'no session evidence'}`);
  return { passed: reasons.length === 0, reasons };
}

export function recordedSessions(dir, frames = []) {
  const file = path.join(dir, 'data.db');
  if (!fs.existsSync(file)) return null;
  const db = new DatabaseSync(file, { readOnly: true });
  let rows;
  try { rows = db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n; } finally { db.close(); }
  const state = path.join(dir, 'session-state');
  const dirs = fs.existsSync(state) ? fs.readdirSync(state).length : 0;
  return Math.max(Number(rows), dirs, frames.filter(m => m.type === 'session_created').length);
}
