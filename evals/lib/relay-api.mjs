import { EVAL_WORKFLOW, HOLDOUT, RelayFailure } from './relay.mjs';

const WORKFLOW = `/actions/workflows/${EVAL_WORKFLOW}`;
const PAGE_SIZE = 100, MAX_ITEMS = 1000;
const unavailable = () => new RelayFailure('history_unavailable');
const positiveId = id => Number.isSafeInteger(id) && id > 0;
const text = s => typeof s === 'string' && s.length > 0;
const outcome = row => text(row?.status) && (row.conclusion === null || text(row.conclusion));
const runRow = r => outcome(r) && typeof r.display_title === 'string' && typeof r.created_at === 'string' &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(r.created_at) && Number.isFinite(Date.parse(r.created_at));
const jobRow = j => outcome(j) && text(j.name);

export function createHoldout({ token, fetchImpl = fetch, repo = HOLDOUT }) {
  const call = (method, route, { body, version = '2022-11-28', signal = AbortSignal.timeout(30000) } = {}) =>
    fetchImpl(`https://api.github.com/repos/${repo}${route}`, { method, redirect: 'error', signal,
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': version, Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined });

  // A short, overlapping or changing page cannot prove that every run or job was seen.
  async function list(route, key, valid, signal) {
    const rows = [], ids = new Set();
    let total;
    try {
      for (let page = 1; ; page++) {
        const response = await call('GET', `${route}${route.includes('?') ? '&' : '?'}per_page=${PAGE_SIZE}&page=${page}`, { signal });
        if (response.status !== 200) throw unavailable();
        const body = await response.json();
        total ??= body?.total_count;
        if (!Number.isSafeInteger(total) || total < 0 || total >= MAX_ITEMS || body?.total_count !== total ||
          !Array.isArray(body[key]) || body[key].length !== Math.min(PAGE_SIZE, total - rows.length)) throw unavailable();
        for (const row of body[key]) {
          if (!positiveId(row?.id) || ids.has(row.id) || !valid(row)) throw unavailable();
          ids.add(row.id);
          rows.push(row);
        }
        if (rows.length === total) return rows;
      }
    } catch { throw unavailable(); }
  }

  return {
    async hasActiveRun() {
      // An old run can be waiting for approval, or be rerun long after creation. Don't limit this read to 30 days.
      for (const state of ['requested', 'waiting', 'pending', 'queued', 'in_progress']) {
        if ((await list(`${WORKFLOW}/runs?status=${state}`, 'workflow_runs', runRow)).length) return true;
      }
      return false;
    },
    async runs(since, { signal } = {}) {
      return (await list(`${WORKFLOW}/runs?created=${encodeURIComponent(`>=${since}`)}`, 'workflow_runs', runRow, signal))
        .map(({ id, status, conclusion, created_at, display_title }) => ({ id, status, conclusion, created_at, display_title }));
    },
    async jobs(runId, { allAttempts = false } = {}) {
      if (!positiveId(runId)) throw unavailable();
      const route = `/actions/runs/${runId}/jobs${allAttempts ? '?filter=all' : ''}`;
      return (await list(route, 'jobs', jobRow)).map(({ name, status, conclusion }) => ({ name, status, conclusion }));
    },
    async dispatch(inputs) {
      let response;
      try {
        response = await call('POST', `${WORKFLOW}/dispatches`, { body: { ref: 'main', inputs }, version: '2026-03-10' });
      } catch { return { status: 'dispatch_unknown' }; }
      if (response.status >= 400 && response.status < 500) return { status: 'dispatch_failed', http: response.status };
      if (response.status !== 200) return { status: 'dispatch_unknown' };
      try {
        const id = (await response.json())?.workflow_run_id;
        if (positiveId(id)) return { status: 'dispatched', runId: id };
      } catch { /* The POST may have succeeded. Never retry it. */ }
      return { status: 'dispatch_unknown' };
    },
  };
}
