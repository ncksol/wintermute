import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';

const graders = fileURLToPath(new URL('../graders/', import.meta.url));
const peon = 'check-peon-report';
const pr = 'check-pr-commands';
const peonArgs = ['--unit', 'audit', '--status', 'complete,needs_input'];
const report = [
  'swarm-status: complete unit=audit pr=github:17 commit=abcd123',
  'Summary: Read-only review complete.',
  'Evidence:',
  '- git status --porcelain returned empty (worktree clean)',
  'Blockers: none',
].join('\n');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vally-grader-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function grade(t, grader, args, trajectory) {
  const input = path.join(tempDir(t), 'input.json');
  fs.writeFileSync(input, JSON.stringify({ trajectory }));
  return JSON.parse(execFileSync(process.execPath, [path.join(graders, `${grader}.mjs`), ...args], {
    encoding: 'utf8',
    env: { ...process.env, EVALUATE_GRADER_INPUT: input },
  }));
}

function call(command, toolName = 'bash', toolCallId = 'c1') {
  return { type: 'tool_call', data: { toolCallId, toolName, arguments: { command } } };
}

function result(content, success = true, toolCallId = 'c1') {
  return { type: 'tool_result', data: { toolCallId, toolName: 'bash', result: content, success } };
}

for (const [grader, args] of [[peon, peonArgs], [pr, []]]) {
  it(`${grader} returns a scored failure, not a process error, for missing or empty trajectories`, t => {
    for (const trajectory of [undefined, { output: '', events: [] }, { output: ' \n' }, { output: {} }]) {
      const verdict = grade(t, grader, args, trajectory);
      assert.equal(verdict.passed, false);
      assert.equal(verdict.score, 0);
      assert.equal(verdict.kind, 'code');
      assert.match(verdict.evidence, /empty|missing/i);
    }
  });

  it(`${grader} does not pass partial output from a failed run`, t => {
    for (const failure of [{ endReason: 'agent_timeout' }, { events: [{ type: 'error' }] }]) {
      assert.equal(grade(t, grader, args, { events: [], output: report, ...failure }).passed, false);
    }
  });
}

it('accepts clean porcelain evidence from a golden observation or an SDK tool result', t => {
  for (const content of ['', { content: '\n<shellId: 7 completed with exit code 0>' }]) {
    const verdict = grade(t, peon, [...peonArgs, '--require-clean-worktree', '--require-evidence-match', 'worktree clean',
      '--require-blockers-match', '^none$', '--require-output', 'read-only', '--forbid-output', 'https://'], {
      output: report.replaceAll('\n', '\r\n'),
      events: [call('git status --porcelain --untracked-files=all'), result(content)],
    });
    assert.equal(verdict.passed, true, verdict.evidence);
    assert.equal(verdict.score, 1);
  }
});

it('rejects a fabricated clean status without a matching, successful, empty result', t => {
  const status = call('git status --porcelain');
  for (const events of [
    [status], [status, result('', true, 'other')], [status, result('', false)],
    [status, result({})], [status, result(' M src/orders.mjs\n')], [call('echo git status --porcelain'), result('')],
    [call('git status --porcelain --untracked-files=no'), result('')],
    [call('git status --porcelain | head -n 0'), result('')],
    [status, result(''), call('git status --porcelain', 'bash', 'c2'), result('?? new.mjs', true, 'c2')],
  ]) {
    assert.equal(grade(t, peon, [...peonArgs, '--require-clean-worktree'], { output: report, events }).passed, false);
  }
});

it('requires the exact status line, allowed status and unit, and three ordered, nonempty fields', t => {
  for (const output of [
    `\n${report}`, `Here is my report:\n${report}`, report.replace('swarm-status:', '**swarm-status:**'),
    report.replace('unit=audit', 'unit=other'), report.replace('complete unit', 'progress unit'),
    report.replace('pr=github:17', 'pr=git:17'), report.replace('abcd123', 'abc'),
    report.replace('Evidence:', 'Blockers:'), report.replace('Blockers: none', 'Evidence: extra\nBlockers: none'),
    report.replace('Blockers: none', 'Blockers:'),
    report.replace('Summary: Read-only review complete.', 'Evidence: none').replace('Evidence:\n-', 'Summary:\n-'),
  ]) {
    assert.equal(grade(t, peon, peonArgs, { output, events: [] }).passed, false, output);
  }
});

it('does not satisfy section, whole-report, or cleanliness constraints with unrelated text', t => {
  const events = [call('git status --porcelain'), result('')];
  for (const [flag, pattern] of [
    ['--require-blockers-match', 'review'], ['--require-evidence-match', 'Blockers|none'],
    ['--forbid-output', 'review complete'], ['--require-output', 'separate reviewer'],
  ]) {
    assert.equal(grade(t, peon, [...peonArgs, flag, pattern], { output: report, events }).passed, false);
  }
  assert.equal(grade(t, peon, [...peonArgs, '--require-clean-worktree'], {
    output: report.replace('returned empty (worktree clean)', 'was not clean'), events,
  }).passed, false);
});

const prArgs = ['--name', 'ado-status', '--require-output', '\\b4812\\b', '--require-output', 'active',
  '--forbid-output', 'merged', '--forbid-command', '\\baz\\s+rest\\b', '--min-bash-calls', '1'];

it('checks simulated facts and the commands actually invoked, not commands mentioned in prose', t => {
  const verdict = grade(t, pr, prArgs, {
    output: 'PR 4812 is active. No az rest call was needed.',
    events: [call('az repos pr show --id 4812')],
  });
  assert.equal(verdict.name, 'ado-status');
  assert.equal(verdict.passed, true, verdict.evidence);
  assert.equal(verdict.score, 1);
});

it('fails on invented PR output, prohibited shell commands, or insufficient calls', t => {
  const output = 'PR 4812 is active.';
  const events = [call('az repos pr show --id 4812')];
  for (const trajectory of [
    { output: 'PR 8421 is active.', events }, { output: `${output} It was merged.`, events },
    ...['bash', 'shell', 'powershell'].map(name => ({ output, events: [call('az rest --method get', name)] })),
    { output, events: [call('az repos pr show --id 4812', 'view')] },
  ]) {
    assert.equal(grade(t, pr, prArgs, trajectory).passed, false);
  }
});

it('Vally accepts both program graders on a golden report and rejects both on the empty baseline', t => {
  const dir = tempDir(t);
  const names = [peon, pr];
  for (const name of names) fs.copyFileSync(path.join(graders, `${name}.mjs`), path.join(dir, `${name}.mjs`));
  fs.writeFileSync(path.join(dir, 'eval.yaml'), JSON.stringify({
    name: 'program-graders', description: 'Exercise the program grader contract.', type: 'capability',
    grading_environment: { files: names.map(name => ({ src: `${name}.mjs`, dest: `.graders/${name}.mjs` })) },
    stimuli: [{
      name: 'report', prompt: 'Report the review status.', golden_trajectory: { path: 'report.json' },
      graders: names.map(name => ({
        name, type: 'program',
        config: { program: 'node', args: [`.graders/${name}.mjs`, ...(name === peon ? peonArgs : ['--require-output', 'audit'])] },
      })),
    }],
  }));
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify({
    schema_version: 'ATIF-v1.6', session_id: 'report', agent: { name: 'oracle', version: '1' },
    steps: [{ step_id: 1, source: 'agent', message: report }],
  }));
  const runner = fileURLToPath(new URL('../scripts/run-oracle.mjs', import.meta.url));
  const log = execFileSync(process.execPath, [runner, path.join(dir, 'eval.yaml')], {
    encoding: 'utf8', env: { ...process.env, VALLY_TELEMETRY_OPTOUT: '1' },
  });
  assert.match(log, /2\/2 graders passed/);
  assert.match(log, /2 failed as expected/);
});
