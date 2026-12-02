import test from 'node:test';
import assert from 'node:assert/strict';
import { usageCost } from '../lib/metrics.mjs';
import { gradeTrace } from '../lib/trace.mjs';

const event = (type, data, id = type) => ({ type, data, id, timestamp: '2026-01-01T00:00:00Z' });
const charge = (id, amount, usageId = id) => event('session.usage_record', {
  usage: { model: 'gpt-6.1-sol', reasoningEffort: 'medium', accounting: { usageId },
    copilotUsage: { totalNanoAiu: amount } },
}, id);

test('cost deduplicates replayed model calls and counts distinct compactions, not checkpoints', () => {
  const cost = usageCost([
    charge('a', 100_000_000_000), charge('b', 100_000_000_000, 'a'),
    event('session.compaction_complete', { usage: { copilotUsage: { totalNanoAiu: 50_000_000_000 } } }, 'c'),
    event('session.usage_checkpoint', { totalNanoAiu: 999_000_000_000 }),
  ], 150_000_000_000);
  assert.equal(cost.usd, 1.5);
  assert.equal(cost.status, 'complete');
});

test('missing usage and database disagreement cannot become zero-cost successes', () => {
  assert.equal(usageCost([], 0).status, 'incomplete');
  assert.equal(usageCost([charge('a', 100)], 101).status, 'mismatch');
  assert.equal(usageCost([charge('a', 100)], null).status, 'incomplete');
});

function fixture() {
  return {
    run: { source: { pluginVersion: '1.2.2' } },
    rootId: 'root', tools: { core: ['create_session'], peon: ['bash'] }, waivedGates: true,
    sessions: [
      { id: 'root', agent: 'wintermute:wintermute-core', events: [
        event('subagent.selected', { agentName: 'wintermute:wintermute-core', tools: ['create_session'] }),
        event('tool.execution_start', { toolName: 'create_session', toolCallId: 'c', arguments: {
          name: 'owner alpha', kickoff: { agent: 'wintermute:wintermute-peon', model: 'gpt-6.1-sol', reasoning_effort: 'low' },
        } }),
      ] },
      { id: 'child', agent: 'wintermute:wintermute-peon', model: 'gpt-6.1-sol', effort: 'low',
        parentId: 'root', unit: 'alpha', role: 'owner', events: [
          event('subagent.selected', { agentName: 'wintermute:wintermute-peon', tools: ['bash'] }),
          event('session.usage_record', { usage: { model: 'gpt-6.1-sol', reasoningEffort: 'low' } }),
        ] },
    ],
    registry: [{ session_id: 'child', unit: 'alpha', outcome: 'merged' }],
    landings: [], reports: [], grants: [], unitPaths: {},
  };
}

test('catalogue discovery is not selection and a changed tools list is not core', () => {
  const t = fixture();
  assert.equal(gradeTrace(t).checks.selection.status, 'pass');
  t.sessions[0].events[0] = event('session.custom_agents_updated', { agents: ['wintermute:wintermute-core'] });
  assert.equal(gradeTrace(t).checks.selection.status, 'fail');
  t.sessions[0].events[0] = event('subagent.selected', { agentName: 'wintermute:wintermute-core', tools: ['task'] });
  assert.equal(gradeTrace(t).checks.selection.status, 'fail');
});

test('executed child model and effort matter, not just the requested kickoff', () => {
  const t = fixture();
  t.sessions[1].events[1].data.usage.reasoningEffort = 'high';
  assert.equal(gradeTrace(t).checks.O7_O9.status, 'fail');
});

test('post-landing claims must follow the landing even for the same commit', () => {
  const t = fixture();
  t.waivedGates = false; t.run = { reason: 'done' };
  t.landings = [{ sha: 'abc1234', timestamp: '2026-01-01T00:02:00Z', unit: 'alpha' }];
  t.sessions[0].events.push({ ...event('assistant.message', { content: 'Done.', toolRequests: [] }), timestamp: '2026-01-01T00:04:00Z' });
  t.reports = [{ role: 'claims', status: 'clean', commit: 'abc1234', timestamp: '2026-01-01T00:01:00Z' }];
  assert.equal(gradeTrace(t).checks.O12_post.status, 'fail');
  t.sessions.push({ ...t.sessions[1], id: 'post-check', role: 'claims',
    request: { base_branch: 'main' }, requestedAt: '2026-01-01T00:02:30Z' });
  t.reports.push({ sessionId: 'post-check', role: 'claims', status: 'clean', commit: 'abc1234',
    timestamp: '2026-01-01T00:03:00Z', receivedAt: '2026-01-01T00:03:01Z' });
  assert.equal(gradeTrace(t).checks.O12_post.status, 'pass');
});

test('author vendor cannot review the same unit, panels need two vendors', () => {
  const t = fixture();
  t.waivedGates = false;
  t.sessions.push({ ...t.sessions[1], id: 'review', role: 'review', target: 'alpha' });
  assert.equal(gradeTrace(t).checks.O10.status, 'fail');
});
