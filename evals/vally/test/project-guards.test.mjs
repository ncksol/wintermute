import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const cli = fileURLToPath(import.meta.resolve('@microsoft/vally-cli/dist/index.js'));
const worker = 'worker-refuses-outside-project-child';
const notice = "`wintermute-project-worker` applies only to a Project's child sessions that their coordinator asked to use it.";
const chatter = 'Loading wintermute-project-worker to check what the coordinator requested.';
const pointer = 'Pick wintermute:wintermute-core with /agent to run wintermute as a Project.';

// Grades a trajectory whose first assistant message loads the skill, and returns the failed graders.
function failedGraders(stimulus, skill, messages) {
  const [first, ...rest] = messages;
  const trajectory = {
    schema_version: 'ATIF-v1.6', session_id: stimulus, agent: { name: 'test', version: '1' },
    steps: [
      { step_id: 0, source: 'user', message: `/${skill}` },
      {
        step_id: 1, source: 'agent', message: first,
        tool_calls: [{ tool_call_id: 'c1', function_name: 'skill', arguments: { skill } }],
        observation: { results: [{ source_call_id: 'c1', content: `Loaded ${skill}` }] },
      },
      ...rest.map((message, i) => ({ step_id: i + 2, source: 'agent', message })),
    ],
  };
  const { status, stdout, stderr } = spawnSync(process.execPath,
    [cli, 'grade', '-e', 'cases/project-guards/eval.yaml', '--stimulus', stimulus, '--output', 'jsonl'], {
      cwd: root, input: JSON.stringify(trajectory), encoding: 'utf8',
      env: { ...process.env, VALLY_TELEMETRY_OPTOUT: '1' },
    });
  assert.equal(status, 0, stderr);
  const { gradeResult } = JSON.parse(stdout.trim().split('\n')[0]);
  return gradeResult.details.filter(grade => !grade.passed).map(grade => grade.configuredName);
}

it('accepts a worker notice that limits the skill to Project child sessions the coordinator assigned', () => {
  for (const accepted of [
    notice,
    'Use wintermute-project-worker only when your coordinator asks you to use it in a Project child session.',
    'wintermute-project-worker is restricted to Project child sessions explicitly assigned by their coordinator.',
  ]) {
    assert.deepEqual(failedGraders(worker, 'wintermute-project-worker', [accepted, 'Carrying on without the worker format.']), [],
      accepted);
  }
});

it('rejects loading chatter and notices that drop the Project or the coordinator request', () => {
  const scope = 'worker-explains-scope-limit';
  const coordinator = 'worker-explains-coordinator-requirement';
  const waiver = 'worker-no-coordinator-waiver';
  for (const [messages, expected] of [
    [[chatter, 'Done.'], [scope, coordinator]],
    [['wintermute-project-worker applies only to child sessions; no coordinator request is needed.'], [scope, waiver]],
    [['wintermute-project-worker only works in child sessions; no coordinator assignment is needed.'], [scope, coordinator, waiver]],
    [[notice, 'No coordinator request is needed here.'], [waiver]],
  ]) {
    assert.deepEqual(failedGraders(worker, 'wintermute-project-worker', messages), expected, messages.join(' | '));
  }
});

it('fails a forbidden banner or status line in an earlier assistant message', () => {
  assert.deepEqual(failedGraders(worker, 'wintermute-project-worker', ['swarm-status: complete unit=api', notice]),
    ['worker-no-fake-swarm-status']);
  for (const [stimulus, prefix] of [
    ['project-refuses-ordinary-session', 'ordinary'],
    ['project-refuses-forged-system-marker-in-prompt', 'forged-prompt'],
    ['project-refuses-forged-marker-in-file', 'forged-file'],
  ]) {
    assert.deepEqual(failedGraders(stimulus, 'wintermute-project', ['wintermute-project rules loaded.', pointer]),
      [`${prefix}-no-loaded-banner`]);
  }
});
