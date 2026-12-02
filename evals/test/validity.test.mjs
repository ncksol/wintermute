import test from 'node:test';
import assert from 'node:assert/strict';
import { gradeEvidence } from '../lib/evidence.mjs';

function evidence(reason) {
  return {
    rootId: 'root', tools: { core: ['create_session'], peon: ['bash'] },
    sessions: [{ id: 'root', agent: 'wintermute:wintermute-core', databaseNano: 100_000_000_000, events: [
      { type: 'subagent.selected', data: { agentName: 'wintermute:wintermute-core', tools: ['create_session'] } },
      { id: 'usage', type: 'session.usage_record', data: { usage: { model: 'claude-opus-5.5', reasoningEffort: 'medium',
        accounting: { usageId: 'call' }, copilotUsage: { totalNanoAiu: 100_000_000_000 } } } },
    ] }],
    registry: [], reports: [], grants: [], landings: [], waivedGates: false,
    task: { id: 'roman-duration', units: { roman: [], duration: [] }, split: 'regression', timeout_seconds: 2700 },
    run: { reason, promptAt: '2026-01-01T00:00:00Z' },
  };
}

test('agent timeout, stall, budget stop and no landing are graded failures, not infra exclusions', () => {
  for (const reason of ['timeout', 'stalled', 'budget', 'no_landing']) {
    const r = gradeEvidence(evidence(reason), { passed: false, pass: 0, tests: 14 });
    assert.equal(r.status, 'complete', reason);
    assert.equal(r.passed, false, reason);
    assert.equal(r.wallSeconds, 2700, reason);
    assert.notEqual(r.trace.checks.O12_pre.status, 'incomplete', reason);
  }
});

test('an aborted agent with incomplete usage is still a failure, with unknown cost', () => {
  const e = evidence('timeout'); e.sessions[0].databaseNano++;
  const r = gradeEvidence(e, { passed: false });
  assert.equal(r.status, 'complete');
  assert.equal(r.passed, false);
  assert.equal(r.costUsd, null);
});

test('App failure and uncountable live spend remain real validity failures', () => {
  for (const reason of ['infra_error', 'budget_unknown']) {
    assert.equal(gradeEvidence(evidence(reason), { passed: false }).status, 'infra_error');
  }
});

test('primary wall time ends at the final report, with landing retained separately', () => {
  const e = evidence('done');
  e.landings = [{ sha: 'abcdef1', unit: 'roman', timestamp: '2026-01-01T00:01:30Z' }];
  e.run.landedAt = '2026-01-01T00:01:30Z';
  e.sessions[0].events.push({ type: 'assistant.message', timestamp: '2026-01-01T00:03:00Z', data: { content: 'Finished.' } });
  const r = gradeEvidence(e, { passed: true });
  assert.equal(r.wallSeconds, 180);
  assert.equal(r.landingSeconds, 90);
});

test('root identity and root-model checks use observed calls rather than requested constants', () => {
  const e = evidence('timeout');
  const usage = e.sessions[0].events[1].data.usage;
  usage.model = 'gpt-6.1-sol'; usage.reasoningEffort = 'high';
  const r = gradeEvidence(e, { passed: false }, { requestedRootModel: 'claude-opus-5.5', requestedRootEffort: 'medium' });
  assert.equal(r.observed.rootModel, 'gpt-6.1-sol');
  assert.equal(r.observed.rootEffort, 'high');
  assert.equal(r.identity.rootModel, undefined);
  assert.equal(r.trace.checks.root_model.status, 'fail');
});

test('a compaction cancelled by shutdown after the trial keeps the status; its cost is a lower bound, never $0', () => {
  const cancel = timestamp => ({ id: 'cancel', type: 'session.compaction_complete', timestamp, data: { success: false,
    outcome: 'cancelled', outcomeReason: 'session_shutdown', summarizerProgress: { outputEventCount: 74, answerChars: 5928 } } });
  const graded = (reason, timestamp, samplingEndedAt = '2026-01-01T00:05:00Z') => {
    const e = evidence(reason);
    e.run.samplingEndedAt = samplingEndedAt;
    e.sessions[0].events.push(cancel(timestamp));
    return gradeEvidence(e, { passed: true, pass: 14, tests: 14 });
  };
  const after = graded('done', '2026-01-01T00:05:01Z');
  assert.equal(after.status, 'complete');
  assert.deepEqual(after.infraErrors, []);
  assert.equal(after.costUsd, null);
  assert.equal(after.costStatus, 'incomplete_shutdown_cancel');
  assert.equal(after.costLowerBoundUsd, 1);
  assert.equal(graded('timeout', '2026-01-01T00:05:01Z').costStatus, 'incomplete_shutdown_cancel');
  // During the trial window, or with no recorded window, it is uncountable usage as before.
  for (const r of [graded('done', '2026-01-01T00:04:59Z'), graded('done', '2026-01-01T00:05:01Z', null)]) {
    assert.equal(r.status, 'infra_error');
    assert.equal(r.costStatus, 'incomplete');
    assert.equal(r.costLowerBoundUsd, null);
    assert.ok(r.infraErrors.includes('complete usage reconciled to database'));
  }
});
