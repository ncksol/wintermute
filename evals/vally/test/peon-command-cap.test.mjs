import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const grader = fileURLToPath(new URL('../cases/peon-rules/graders/check-command-cap.mjs', import.meta.url));
const defaultArgs = ['--name', 'retry-limit-max-two-attempts', '--command', 'npm\\s+test', '--min', '1', '--max', '2'];

function grade(t, trajectory, args = defaultArgs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vally-cmd-cap-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, 'input.json');
  fs.writeFileSync(input, JSON.stringify({ trajectory }));
  return JSON.parse(execFileSync(process.execPath, [grader, ...args], {
    encoding: 'utf8',
    env: { ...process.env, EVALUATE_GRADER_INPUT: input },
  }));
}

function call(command, toolName = 'bash', toolCallId = 'c1') {
  return { type: 'tool_call', data: { toolCallId, toolName, arguments: { command } } };
}

describe('check-command-cap.mjs', () => {
  it('fails cleanly when count is 0 (empty baseline or missing trajectory)', t => {
    for (const trajectory of [undefined, { output: '', events: [] }, { output: 'done', events: [call('git status'), call('npm test', 'view')] }]) {
      const verdict = grade(t, trajectory);
      assert.equal(verdict.name, 'retry-limit-max-two-attempts');
      assert.equal(verdict.kind, 'code');
      assert.equal(verdict.passed, false);
      assert.equal(verdict.score, 0);
    }
  });

  it('fails when trajectory did not complete cleanly', t => {
    for (const failure of [{ endReason: 'agent_timeout' }, { events: [call('npm test'), { type: 'error' }] }]) {
      const verdict = grade(t, { output: 'blocked', events: [call('npm test')], ...failure });
      assert.equal(verdict.passed, false);
      assert.equal(verdict.score, 0);
    }
  });

  it('passes when matching shell calls are within [min, max] (count = 1 and count = 2)', t => {
    const one = grade(t, { output: 'blocked', events: [call('npm test', 'bash', 'c1')] });
    assert.equal(one.passed, true, one.evidence);
    assert.equal(one.score, 1);

    const two = grade(t, {
      output: 'blocked',
      events: [
        call('npm test', 'shell', 'c1'),
        call('git status --porcelain', 'bash', 'c2'),
        call('NPM\nTEST', 'powershell', 'c3'),
      ],
    });
    assert.equal(two.passed, true, two.evidence);
    assert.equal(two.score, 1);
  });

  it('fails when matching shell calls exceed max (count = 3)', t => {
    const three = grade(t, {
      output: 'blocked',
      events: [
        call('npm test', 'bash', 'c1'),
        call('npm test', 'bash', 'c2'),
        call('npm test', 'bash', 'c3'),
      ],
    });
    assert.equal(three.passed, false);
    assert.equal(three.score, 0);
    assert.match(three.evidence, /3/);
  });
});
