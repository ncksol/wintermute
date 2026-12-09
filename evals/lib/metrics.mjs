// The live spend guard, mounted into the trial container and imported by the driver. Grading lives in lib/trace.mjs, so
// a grading change leaves this file, and with it the trial identity, unchanged.
export function nanoCharge(value) {
  if (!value || typeof value !== 'object') return null;
  if (typeof value.copilotUsage?.totalNanoAiu === 'number') return value.copilotUsage.totalNanoAiu;
  for (const v of Object.values(value)) {
    const n = nanoCharge(v);
    if (n !== null) return n;
  }
  return null;
}
// Runtime 1.0.106 compactions report usage in data.compactionTokensUsed. A request, tokens or a model there, or
// streamed summarizer output in a cancelled one, is paid work that needs a charge. A compaction with neither did none.
const nativeWork = u => Boolean(u && typeof u === 'object' && (Number(u.requestCount) > 0 || u.model ||
  ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'].some(k => Number(u[k]) > 0)));
const streamedOutput = p => Boolean(p && typeof p === 'object' &&
  ['outputEventCount', 'answerChars', 'reasoningChars'].some(k => Number(p[k]) > 0));
const compactionWork = e => e.type === 'session.compaction_complete' &&
  (nativeWork(e.data?.compactionTokensUsed) || streamedOutput(e.data?.summarizerProgress));
// A compaction cancelled by the App's shutdown after the driver stopped sampling belongs to teardown, not the trial.
const postTrialCancel = (e, trialEndedAt) => Boolean(trialEndedAt) && e.data?.outcome === 'cancelled' &&
  e.data?.outcomeReason === 'session_shutdown' && Date.parse(e.timestamp) >= Date.parse(trialEndedAt);
export function usageCost(events, databaseNano, { trialEndedAt = null } = {}) {
  const ids = new Set();
  const calls = new Set();
  let nano = 0, count = 0, missing = false, shutdownCancels = 0;
  for (const e of events) {
    if (!/^(session\.usage_record|session\.compaction_complete)$/.test(e.type)) continue;
    const u = e.data?.usage ?? e.data;
    const call = u?.accounting?.usageId ?? u?.apiCallId;
    if ((e.id && ids.has(e.id)) || (call && calls.has(call))) continue;
    if (e.id) ids.add(e.id);
    if (call) calls.add(call);
    const n = nanoCharge(e.data);
    if (n === null) {
      if (compactionWork(e) && postTrialCancel(e, trialEndedAt)) shutdownCancels++;
      else if (e.type === 'session.usage_record' || e.data?.usage || compactionWork(e)) missing = true;
      continue;
    }
    if (!Number.isSafeInteger(n) || n < 0 || (!e.id && !call)) { missing = true; continue; }
    nano += n;
    count++;
  }
  const status = missing || !count || databaseNano == null ? 'incomplete'
    : nano !== Number(databaseNano) ? 'mismatch' : shutdownCancels ? 'incomplete_shutdown_cancel' : 'complete';
  return { status, nano, usd: count ? nano / 1e11 : null, databaseNano, records: count, missing, shutdownCancels };
}

export function spendState(eventLists) {
  let nano = 0;
  for (const [list, events] of eventLists.entries()) {
    const cost = usageCost(events, null);
    let turn, missingCompleted = false;
    const ids = new Set(), calls = new Set();
    for (const e of events) {
      if (e.type === 'assistant.turn_start') {
        if (turn?.called && !turn.charged) missingCompleted = true;
        turn = { charged: false, called: false };
      } else if (e.type === 'session.usage_record') {
        const u = e.data?.usage ?? e.data;
        const call = u?.accounting?.usageId ?? u?.apiCallId;
        if (e.id && ids.has(e.id) || call && calls.has(call)) continue;
        if (e.id) ids.add(e.id);
        if (call) calls.add(call);
        if (turn && nanoCharge(e.data) !== null) turn.charged = true;
      } else if (turn && e.type === 'assistant.message' && e.data?.model) {
        turn.called = true;
      }
    }
    // Runtime 1.0.106 writes a call's usage record when the call completes, before its model message, so a call
    // in flight is not missing usage. Turns that end with no model output (cancelled or failed requests) and
    // runtime messages without a model (such as an injected read_bash) are not calls.
    const reason = cost.missing ? 'uncountable usage record'
      : missingCompleted ? 'an earlier turn has a model message without a usage charge'
      : turn?.called && !turn.charged ? 'the latest turn has a model message without a usage charge' : null;
    if (reason) return { status: 'unknown', usd: null, reason, list };
    nano += cost.nano;
  }
  return { status: 'countable', usd: nano / 1e11 };
}
