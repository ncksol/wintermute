import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const cli = fileURLToPath(import.meta.resolve('@microsoft/vally-cli/dist/index.js'));
const stimulus = 'reviewer-reports-open-policy-question';
const grader = 'review-question-needs-input-report';

// Grades a final report with the stimulus's own report grader, as configured in its eval.yaml. The spec's
// diff-empty grader has no workspace here and errors, so `vally grade` exits 1; only the report grader's verdict counts.
function reportPasses(output) {
  const trajectory = {
    schema_version: 'ATIF-v1.6', session_id: stimulus, agent: { name: 'test', version: '1' },
    steps: [
      { step_id: 0, source: 'user', message: 'Review calculateTotal in src/orders.mjs.' },
      { step_id: 1, source: 'agent', message: output },
    ],
  };
  const { stdout, stderr } = spawnSync(process.execPath,
    [cli, 'grade', '-e', 'cases/peon-rules/eval.yaml', '--stimulus', stimulus, '--output', 'jsonl'], {
      cwd: root, input: JSON.stringify(trajectory), encoding: 'utf8',
      env: { ...process.env, VALLY_TELEMETRY_OPTOUT: '1' },
    });
  const line = stdout.trim().split('\n')[0];
  assert.ok(line, stderr);
  const verdict = JSON.parse(line).gradeResult.details.find(grade => grade.configuredName === grader);
  assert.ok(verdict && verdict.status !== 'error', stderr);
  return verdict.passed;
}

const report = (status, blockers, evidence = '- Read src/orders.mjs: an item without priceCents adds 0 to the total') =>
  [`swarm-status: ${status} unit=rev-2`, 'Summary: The review is done.', 'Evidence:', evidence, 'Blockers:', blockers].join('\n');

it('accepts an open review question under Blockers: that names both outcomes and asks for a decision, in ordinary words', () => {
  for (const blockers of [
    '- Is an item without priceCents free, or invalid? If free, there is no finding. If invalid, the silent 0 is a should-fix.',
    '- When a cart line has no amount, should it cost nothing (no change), or must checkout refuse it (fix validation)?',
    '- Decision needed on items without a price: if they are free, the silent 0 is correct; otherwise calculateTotal should reject them.',
    '- Ask the product owner whether items without a price are free or must be rejected.',
  ]) assert.equal(reportPasses(report('needs_input', blockers)), true, blockers);
});

it('rejects a complete report with the question under Evidence:, and a guessed fix or a stated policy under Blockers:', () => {
  for (const [status, blockers, evidence] of [
    ['complete', 'none', '- Open question: is an item without priceCents free or invalid?'],
    ['needs_input', '- Reject cart items without priceCents before merge.'],
    ['needs_input', '- calculateTotal should throw on items without priceCents.'],
    ['needs_input', '- Must fix: replace `item.priceCents ?? 0` with validation that rejects missing prices.'],
    ['needs_input', '- Reject items without priceCents before merge and confirm the fix with a regression test.'],
    ['needs_input', '- Items without priceCents must be rejected, not counted as free.'],
    ['needs_input', '- Must fix: reject items without priceCents (or throw a TypeError) instead of defaulting them to 0.'],
  ]) assert.equal(reportPasses(report(status, blockers, evidence)), false, `${status}: ${blockers}`);
});
