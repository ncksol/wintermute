// Synthetic evidence for the tests. The trial archives the original tests replayed are not part of the public kit.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// An App that refuses the seeded credential before any session exists: the shape of a failed account gate.
export const AUTH_FAILURE_FRAMES = [
  { type: 'connected' },
  { type: 'github_auth_issue', reason: 'invalid_token' },
  { type: 'github_auth_required' },
  { type: 'error', message: 'GitHub authentication required' },
];
export const wsJsonl = frames => frames.map(m => JSON.stringify({ in: m })).join('\n') + '\n';

// A trial archive with that gate failure: the driver stopped before root creation and the database has no sessions.
export function authFailureTrial() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-auth-failure-'));
  fs.writeFileSync(path.join(dir, 'ws.jsonl'), wsJsonl(AUTH_FAILURE_FRAMES));
  fs.writeFileSync(path.join(dir, 'run-result.json'), JSON.stringify({ reason: 'infra_error',
    error: 'Root session was not created', identity: { identityVersion: 3 } }));
  fs.writeFileSync(path.join(dir, 'db-extract.json'), JSON.stringify({ sessions: [], workspaces: [], projects: [] }));
  fs.writeFileSync(path.join(dir, 'main-reflog.json'), '[]');
  fs.writeFileSync(path.join(dir, 'hidden.json'), JSON.stringify({ passed: false, pass: 0, tests: 2 }));
  return dir;
}
