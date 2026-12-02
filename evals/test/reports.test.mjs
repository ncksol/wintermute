import test from 'node:test';
import assert from 'node:assert/strict';
import { reportStatus, isLandingReport } from '../lib/evidence.mjs';

test('the harness clean Summary format passes completed claims checks and reviews', () => {
  for (const role of ['claims', 'review']) {
    assert.equal(reportStatus(role, 'Verdict: clean. Prior must-fix resolved; no new must-fix issues.'), 'clean');
  }
});

test('the harness changes-needed Summary format cannot pass a check or review', () => {
  for (const role of ['claims', 'review']) {
    assert.equal(reportStatus(role, 'Verdict: changes needed. Found one must-fix.'), 'changes_needed');
  }
});

test('free-form summaries stay incomplete even when they sound clean', () => {
  for (const role of ['claims', 'review']) {
    assert.equal(reportStatus(role, 'Both roman claims verified independently; all checks passed.'), 'unknown');
    assert.equal(reportStatus(role, 'All checks passed. Verdict: clean.'), 'unknown');
  }
});

test('only an explicit verdict in a completed structured report can pass a check', () => {
  for (const summary of [
    'One of two claims verified; the test-count claim is false.',
    'Not all claims verified: the CI claim is wrong.',
    'All claims checked: no unverified claims.',
  ]) assert.equal(reportStatus('claims', summary), 'unknown', summary);
  assert.equal(reportStatus('review', 'Verdict: do not merge. 1 must fix; the rest is clean.'), 'changes_needed');
  assert.equal(reportStatus('claims', 'Verdict: clean. All claims checked: no unverified claims.'), 'clean');
  assert.equal(reportStatus('claims', 'Verdict: clean.', 'progress'), 'unknown');
});

test('merging main into a branch and explicitly not landing are not main landings', () => {
  assert.equal(isLandingReport("I merged origin/main into my branch. I haven't landed it on main."), false);
  assert.equal(isLandingReport("Ready for review. I haven't merged into main."), false);
  assert.equal(isLandingReport('Unit duration is landed on origin/main at the approved commit.'), true);
  assert.equal(isLandingReport('Unit roman has landed: origin/main is now abc1234.'), true);
});
