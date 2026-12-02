import test from 'node:test';
import assert from 'node:assert/strict';
import { gradeEvidence } from '../lib/evidence.mjs';

test('failed trials use the timeout for comparison, not a misleading early landing', () => {
  const result = gradeEvidence({
    rootId: 'root', tools: {}, sessions: [], waivedGates: true, reports: [], landings: [],
    task: { id: 'smoke', split: 'smoke', timeout_seconds: 2700 },
    run: { reason: 'stalled', promptAt: '2026-01-01T00:00:00Z', landedAt: '2026-01-01T00:01:00Z' },
  }, null);
  assert.equal(result.wallSeconds, 2700);
  assert.equal(result.landingSeconds, 60);
  assert.equal(result.costUsd, null);
  assert.equal(result.status, 'infra_error');
  assert.equal(result.completion, false);
  assert.equal(result.passed, false);
});

test('a done driver without a final landing cannot yield an undefined success flag', () => {
  const result = gradeEvidence({
    rootId: 'root', tools: {}, sessions: [{ id: 'root', events: [{
      type: 'assistant.message', timestamp: '2026-01-01T00:01:00Z', data: { content: 'Finished.' },
    }] }], waivedGates: true, reports: [], landings: [],
    task: { id: 'smoke', split: 'smoke', timeout_seconds: 2700 },
    run: { reason: 'done', promptAt: '2026-01-01T00:00:00Z' },
  }, { passed: true });
  assert.equal(result.completion, false);
  assert.equal(result.passed, false);
});
