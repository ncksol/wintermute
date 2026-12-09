import path from 'node:path';

// Session ids come from the trial's own export (data.db rows, run-result.json, ws.jsonl), so they are untrusted. Only a
// plain folder name directly under the export's session-state folder may become a path.
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export const isSessionId = id => typeof id === 'string' && SESSION_ID.test(id);

export function sessionStateDir(dir, id) {
  const state = path.resolve(dir, 'session-state');
  const folder = isSessionId(id) ? path.resolve(state, id) : null;
  if (!folder || path.dirname(folder) !== state) throw new Error('Invalid session id in trial evidence');
  return folder;
}
