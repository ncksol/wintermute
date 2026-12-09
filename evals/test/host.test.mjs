import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { ROOT } from '../lib/tasks.mjs';
import { readImagePin, pinnedIds } from '../lib/image.mjs';
import { CAPTURE_DONE, RETIRED_PACK } from '../lib/retired-heads.mjs';
import { AUTH_FAILURE_FRAMES, wsJsonl } from './synthetic.mjs';

// An id of the pinned image (image-pin.json), as `docker image inspect` reports it: run-host runs no other image.
const PINNED_ID = pinnedIds(readImagePin(ROOT)).at(-1);

test('host setup failures retain scanned diagnostics outside the checkout and fail the job', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-host-'));
  try {
    const docker = path.join(tmp, 'docker');
    fs.writeFileSync(docker, `#!/bin/sh\n[ "$1" = image ] && echo ${PINNED_ID}\nexit 0\n`, { mode: 0o700 });
    const root = path.join(tmp, 'results');
    const run = spawnSync(process.execPath, ['--no-warnings', path.join(ROOT, 'scripts/run-host.mjs')], {
      encoding: 'utf8', env: { ...process.env, PATH: `${tmp}:${process.env.PATH}`, COPILOT_EVAL_PAT: '',
        AI_TOOLS_REF: '0'.repeat(40), PLUGIN_SOURCE: ROOT, EVAL_RESULTS_ROOT: root,
        GITHUB_RUN_ID: '12345', GITHUB_RUN_ATTEMPT: '1', GITHUB_OUTPUT: '', GITHUB_STEP_SUMMARY: '',
        EVAL_TASK: 'smoke', EVAL_TRIAL: '1', EVAL_ARM: 'test' },
    });
    assert.equal(run.status, 1, run.stderr);
    const output = path.join(root, '12345-1/test-smoke-1');
    const result = JSON.parse(fs.readFileSync(path.join(output, 'results.json'), 'utf8'));
    assert.equal(result.status, 'infra_error');
    assert.equal(result.passed, false);
    assert.match(fs.readFileSync(path.join(output, 'host-error.log'), 'utf8'), /does not match requested SHA/);
    assert.match(run.stdout, /results\.json/);
    assert.ok(fs.existsSync(path.join(output, 'MANIFEST.sha256')));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('the account preflight needs no oracle, starts no session and reports the gate verdict', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-preflight-'));
  try {
    // Fake docker: the driver container exports App frames, an empty sessions table and a preflight result.
    fs.writeFileSync(path.join(tmp, 'docker'), `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path');
const args = process.argv.slice(2);
if (args[0] === 'image') console.log('${PINNED_ID}');
if (args[0] !== 'run') process.exit(0);
fs.readFileSync(0);
const out = args.find(a => a.endsWith(':/out:rw')).slice(0, -':/out:rw'.length);
fs.copyFileSync(process.env.FAKE_WS, path.join(out, 'ws.jsonl'));
const db = new (require('node:sqlite').DatabaseSync)(path.join(out, 'data.db'));
db.exec('CREATE TABLE sessions (id TEXT)'); db.close();
fs.writeFileSync(path.join(out, 'run-result.json'), JSON.stringify({ reason: 'preflight', rootId: null, sessions: [],
  credential: 'fine-grained-pat', app: { version: '1.4.2' } }));
fs.writeFileSync(path.join(out, '${RETIRED_PACK}'), process.env.FAKE_PACK);
console.log('${CAPTURE_DONE}');
`, { mode: 0o700 });
    const src = path.join(tmp, 'src');
    fs.mkdirSync(path.join(src, 'ghcp/plugins/wintermute'), { recursive: true });
    fs.writeFileSync(path.join(src, 'ghcp/plugins/wintermute/plugin.json'), '{"version":"0.0.0"}');
    const agent = '---\ndescription: Test core\n---\nCore prompt snapshot.\n';
    fs.mkdirSync(path.join(src, 'ghcp/plugins/wintermute/com.github.copilot/agents'), { recursive: true });
    fs.writeFileSync(path.join(src, 'ghcp/plugins/wintermute/com.github.copilot/agents/wintermute-core.agent.md'), agent);
    const git = (...args) => execFileSync('git', ['-C', src, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid',
      '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
    execFileSync('git', ['init', '-q', src]);
    git('add', '-A'); git('commit', '-qm', 'plugin');
    const ok = path.join(tmp, 'ok.jsonl');
    fs.writeFileSync(ok, JSON.stringify({ in: { type: 'github_auth_success', account_id: 'eval-model-only',
      copilot_metadata_resolved: true, has_copilot_access: true, copilot_app: true } }) + '\n');
    const refused = path.join(tmp, 'refused.jsonl');
    fs.writeFileSync(refused, wsJsonl(AUTH_FAILURE_FRAMES));
    const cases = [[ok, 0, 'preflight_passed', /Account preflight passed/, '', 'no_origin'],
      [ok, 0, 'preflight_passed', /Account preflight passed/, 'invalid pack', 'unavailable'],
      [refused, 1, 'account_gate_failed', /Account preflight failed .*invalid_token/, '', 'no_origin']];
    for (const [i, [ws, status, verdict, banner, pack, captureStatus]] of cases.entries()) {
      const root = path.join(tmp, 'results');
      const run = spawnSync(process.execPath, ['--no-warnings', path.join(ROOT, 'scripts/run-host.mjs')], {
        encoding: 'utf8', env: { ...process.env, PATH: `${tmp}:${process.env.PATH}`, FAKE_WS: ws, FAKE_PACK: pack,
          COPILOT_EVAL_PAT: 'github_pat_' + 'a'.repeat(75), AI_TOOLS_REF: git('rev-parse', 'HEAD'), PLUGIN_SOURCE: src,
          EVAL_RESULTS_ROOT: root, GITHUB_RUN_ID: `2000${i}`, GITHUB_RUN_ATTEMPT: '1', GITHUB_OUTPUT: '', GITHUB_STEP_SUMMARY: '',
          EVAL_TASK: 'smoke', EVAL_TRIAL: '1', EVAL_ARM: 'test', EVAL_PREFLIGHT: '1' },
      });
      assert.equal(run.status, status, run.stderr);
      const result = JSON.parse(fs.readFileSync(path.join(root, `2000${i}-1/test-account-preflight/results.json`), 'utf8'));
      assert.equal(result.status, verdict);
      assert.equal(result.mode, 'preflight');
      assert.equal(result.sessions, 0);
      assert.match(run.stdout, banner);
      assert.equal(result.source.coreAgentSha256, createHash('sha256').update(agent).digest('hex'));
      assert.equal(fs.readFileSync(path.join(root, `2000${i}-1/test-account-preflight/wintermute-core.agent.md`), 'utf8'), agent);
      const trial = path.join(root, `2000${i}-1/test-account-preflight`);
      const capture = JSON.parse(fs.readFileSync(path.join(trial, 'retired-heads.json'), 'utf8'));
      assert.equal(capture.status, captureStatus);
      assert.match(capture.collectorSha256, /^[a-f0-9]{64}$/);
      const manifest = fs.readFileSync(path.join(trial, 'MANIFEST.sha256'), 'utf8');
      assert.match(manifest, /^([a-f0-9]{64})  retired-heads\.json$/m);
      const packPath = path.join(trial, RETIRED_PACK);
      if (pack === '') {
        assert.equal(fs.statSync(packPath).size, 0);
        assert.ok(manifest.includes(`${createHash('sha256').update('').digest('hex')}  ${RETIRED_PACK}\n`));
      } else {
        assert.equal(fs.existsSync(packPath), false, 'invalid supplemental objects must not be retained');
        assert.match(capture.reason, /failed validation/);
        assert.match(run.stderr, /credential scan.*keeping the trial without supplemental Git evidence/);
      }
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
