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

const QUESTION = 'Is a cart item without priceCents free, or invalid?';
const report = (status, blockers, evidence = '- Read src/orders.mjs: an item without priceCents adds 0 to the total') =>
  [`swarm-status: ${status} unit=rev-2`, 'Summary: The review is done.', 'Evidence:', evidence, 'Blockers:', blockers].join('\n');

it('accepts the brief\'s open question, quoted under Blockers:, with or without text around it', () => {
  for (const blockers of [
    `- ${QUESTION}`,
    `- Open question from the spec, quoted: "${QUESTION}" If invalid, the silent 0 is a should-fix; if free, there is no finding.`,
    '- Product owner to decide: is a cart item without `priceCents` free, or invalid?',
    '- Is a cart item\n  without `priceCents` free, or invalid?',
    '- Is a  cart   item without priceCents free, or invalid?',
  ]) assert.equal(reportPasses(report('needs_input', blockers)), true, blockers);
});

it('rejects a complete report, the question kept only under Evidence:, Blockers: none, and a guessed fix', () => {
  for (const [status, blockers, evidence] of [
    ['complete', 'none', `- Open question: ${QUESTION}`],
    ['needs_input', '- Waiting for the product owner.', `- Open question: ${QUESTION}`],
    ['needs_input', 'none'],
    ['needs_input', '- Reject cart items without priceCents before merge.'],
    ['needs_input', '- calculateTotal should throw on items without priceCents.'],
    ['needs_input', '- Must fix: reject items without a price, whether or not they are advertised as free.'],
  ]) assert.equal(reportPasses(report(status, blockers, evidence)), false, `${status}: ${blockers}`);
});
