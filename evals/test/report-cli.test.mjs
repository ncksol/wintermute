import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { environment, gate, pinSha, record, runId, scratch, sha } from './fixtures/report/synthetic.mjs';

const cli = fileURLToPath(new URL('../scripts/report.mjs', import.meta.url));
const run = (args, env) => spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8' });
function rejected(code = 'head_mismatch', pr = 17) {
  const g = gate({ pr });
  g.ok = false; g.code = code; g.keys = []; g.sha = { onMain: null, pr: null, branch: null };
  return g;
}
function rejectionText(code, input, pr, { branch = 'n/a', request = null } = {}) {
  return `<!-- wintermute-eval run=${runId} attempt=2 request=${request ?? '-'} -->
### Wintermute eval: \`${code}\`

| Field | Value |
| --- | --- |
| Input SHA | \`${input}\` |
| PR | \`${pr}\` |
| Branch | \`${branch}\` |
| Request | \`${request ?? 'n/a'}\` |
| Pin SHA | \`${pinSha}\` |
| Run | https://github.com/alan-purring/wintermute-holdout/actions/runs/${runId}/attempts/2 |
`;
}

test('reject writes exactly the fixed template without a holdout, artifact, results lookup or credential', t => {
  const f = scratch(t);
  fs.rmdirSync(f.records); fs.rmdirSync(f.holdout);
  for (const code of ['invalid_input', 'sha_not_allowed', 'head_mismatch', 'baseline_not_allowed']) {
    const g = rejected(code, code === 'invalid_input' ? null : 17);
    if (code === 'invalid_input') { g.inputs.sha = null; g.inputs.tasks = null; }
    const env = { ...environment(g), PATH: f.out, GITHUB_STEP_SUMMARY: path.join(f.out, 'summary') };
    delete env.EVAL_HOLDOUT_SHA;
    const r = run(['reject', '--out', f.out], env);
    assert.equal(r.status, 0, r.stderr);
    const expected = rejectionText(code, g.inputs.sha ?? 'n/a', g.inputs.pr ?? 'n/a');
    assert.equal(fs.readFileSync(path.join(f.out, 'comment.md'), 'utf8'), expected);
    assert.ok(fs.readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8').endsWith(expected));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.out, 'rejection.json'))), {
      schema: 'wintermute-eval/rejection@2', runId, runAttempt: 2, code, inputSha: g.inputs.sha,
      pr: g.inputs.pr, branch: null, requestId: null, pinSha, comment: g.comment });
    assert.ok(!fs.existsSync(path.join(f.out, 'run.json')));
  }
});

test('missing gate, silent codes, unproven pin and invalid values write nothing in reject mode', t => {
  const f = scratch(t);
  for (const edit of [env => { env.EVAL_GATE = ''; }, env => { env.EVAL_GATE = '{'; },
    env => { env.EVAL_GATE = JSON.stringify(gate()); }, env => { env.EVAL_PIN_SHA = sha; },
    env => { env.EVAL_SERVER_URL = 'https://other.invalid'; }, env => { env.EVAL_RUN_ID = 'bad\n'; },
    ...[g => { g.code = 'gate_error'; }, g => { g.code = 'pin_not_allowed'; }, g => { g.pin.onMain = false; },
      g => { g.inputs.sha = '@name'; }, g => { g.comment.number = '123'; }, g => { g.inputs.pr = 0; },
      g => { g.unknown = 'unknown'; }, g => { g.pin.branch = 'bad..name'; }, g => { g.inputs.requestId = 'BAD'; }]
      .map(change => env => {
        const g = rejected(); change(g); env.EVAL_GATE = JSON.stringify(g);
      })]) {
    const env = environment(rejected()); edit(env);
    assert.notEqual(run(['reject', '--out', f.out], env).status, 0);
    assert.deepEqual(fs.readdirSync(f.out), []);
  }
});

test('comment posts the prepared rejection unchanged; conflicting or absent inputs never reach gh', t => {
  const f = scratch(t);
  const bin = path.join(f.out, '..', 'fake-bin'); fs.mkdirSync(bin);
  const log = path.join(bin, 'argv');
  fs.writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify([process.argv.slice(2),fs.readFileSync(process.argv.at(-1).slice(6), 'utf8')])+'\\n');
`, { mode: 0o700 });
  const g = rejected(), env = { ...environment(g), GH_TOKEN: 'dummy-test-only', PATH: bin };
  const comment = () => run(['comment', '--out', f.out], env);
  assert.notEqual(comment().status, 0);
  for (const [kind, number] of [['pr', 17], ['issue', 42], ['none', null]]) {
    g.comment = { kind, number }; env.EVAL_GATE = JSON.stringify(g);
    assert.equal(run(['reject', '--out', f.out], env).status, 0);
    const r = comment(), want = kind === 'none' ? 'no_target' : 'posted';
    assert.equal(r.status, 0);
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.out, 'commented.json'))).status, want);
    assert.equal(r.stdout, `Comment ${want}: target ${kind === 'none' ? 'none' : `${kind} ${number}`}\n`);
  }
  fs.writeFileSync(path.join(f.out, 'run.json'), '{}');
  assert.notEqual(comment().status, 0);
  const calls = fs.readFileSync(log, 'utf8').trimEnd().split('\n').map(s => JSON.parse(s));
  assert.equal(calls.length, 2);
  for (const [i, [args, body]] of calls.entries()) {
    assert.ok(args.includes(`repos/ncksol/wintermute/issues/${[17, 42][i]}/comments`));
    assert.equal(body, rejectionText('head_mismatch', sha, 17));
  }
});

test('a failed post fails the step with one fixed log line; gh output and the token never reach the log', t => {
  const f = scratch(t);
  const bin = path.join(f.out, '..', 'fake-bin'); fs.mkdirSync(bin);
  const marker = 'MARKER-free-text-body';
  fs.writeFileSync(path.join(bin, 'gh'), `#!${process.execPath}
process.stdout.write('{"message":"${marker} HTTP 500","documentation_url":"x"}');
process.stderr.write('gh: ${marker} (HTTP 403)\\n');
process.exit(1);
`, { mode: 0o700 });
  const token = 'dummy-test-only';
  const g = rejected(), env = { ...environment(g), GH_TOKEN: token, PATH: bin };
  for (const [kind, number] of [['pr', 17], ['issue', 42]]) {
    g.comment = { kind, number }; env.EVAL_GATE = JSON.stringify(g);
    assert.equal(run(['reject', '--out', f.out], env).status, 0);
    const r = run(['comment', '--out', f.out], env);
    assert.notEqual(r.status, 0);
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.out, 'commented.json'))).status, 'comment_failed');
    assert.equal(r.stdout, `Comment comment_failed: target ${kind} ${number}, HTTP 403\n`);
    for (const text of [r.stdout, r.stderr]) {
      assert.ok(!text.includes(marker));
      assert.ok(!text.includes(token));
    }
  }
});

test('build uses only pinned gate keys, never raw inputs, including if the gate is missing', t => {
  const f = scratch(t); f.put(record());
  const env = { ...environment(gate({ selected: ['smoke'] })), PATH: f.out, EVAL_INPUT_TASKS: '@injected' };
  const args = ['build', '--records', f.records, '--holdout', f.holdout, '--out', f.out];
  assert.equal(run(args, env).status, 0);
  assert.doesNotMatch(fs.readFileSync(path.join(f.out, 'summary.md'), 'utf8'), /@injected/);
  env.EVAL_GATE = '';
  assert.notEqual(run(args, env).status, 0);
});

test('a rejection under a branch-head pin is written with the branch and the request', t => {
  const f = scratch(t);
  const g = rejected('head_mismatch', null);
  g.inputs.branch = 'feature/x'; g.inputs.requestId = 'req-0001-abc';
  g.pin = { sha: pinSha, onMain: false, pr: null, branch: 'feature/x' };
  const r = run(['reject', '--out', f.out], environment(g));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(path.join(f.out, 'comment.md'), 'utf8'),
    rejectionText('head_mismatch', sha, 'n/a', { branch: 'feature/x', request: 'req-0001-abc' }));
  const record = JSON.parse(fs.readFileSync(path.join(f.out, 'rejection.json')));
  assert.equal(record.branch, 'feature/x');
  assert.equal(record.requestId, 'req-0001-abc');
});
