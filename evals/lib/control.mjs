export function parseControlFiles(portText, tokenText) {
  const port = Number(portText.split('\n')[0].trim());
  const key = tokenText.split('\n')[0].trim();
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !key) throw new Error('Invalid App control files');
  return { port, key };
}

export function sessionErrorState(data = {}) {
  const value = Number(data.status ?? data.statusCode);
  const status = Number.isInteger(value) && value >= 100 && value <= 599 ? value : null;
  if (data.errorType !== 'model_call') return { termination: 'agent_error', category: 'session', status };
  const category = [401, 403].includes(status) ? 'model_auth' : status === 429 ? 'model_rate_limit'
    : status >= 500 ? 'model_server' : 'model_call';
  return { termination: 'infra_error', category, status };
}

// The latest error sets termination, as before; the list is for diagnosis only.
export function noteSessionError(result, session, data = {}) {
  result.sessionError = sessionErrorState(data);
  const list = result.sessionErrors ??= [];
  if (list.length < 20) list.push({ ...result.sessionError, session: typeof session === 'string' ? session : null,
    errorType: /^[\w.-]{1,40}$/.test(data.errorType ?? '') ? data.errorType : null });
}

// Compactions started but not yet completed, paired by compactionAttemptId (runtime 1.0.106 always sets it).
export function pendingCompactions(eventLists) {
  let pending = 0;
  for (const events of eventLists) {
    const open = new Set();
    let anonymous = 0;
    for (const e of events) {
      const id = e.data?.compactionAttemptId;
      if (e.type === 'session.compaction_start') { if (id) open.add(id); else anonymous++; }
      else if (e.type === 'session.compaction_complete') { if (id) open.delete(id); else anonymous = Math.max(0, anonymous - 1); }
    }
    pending += open.size + anonymous;
  }
  return pending;
}

// Teardown only: lets an in-flight compaction finish and record its charge before the App stops.
export async function awaitCompactions(pending, { limitMs = 60000, intervalMs = 1000, sleep, now = Date.now } = {}) {
  const start = now();
  const pendingAtStart = pending();
  let left = pendingAtStart;
  while (left > 0 && now() - start < limitMs) {
    await sleep(intervalMs);
    left = pending();
  }
  return { pendingAtStart, pendingAtEnd: left, waitedSeconds: (now() - start) / 1000, timedOut: left > 0 };
}
