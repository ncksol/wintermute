import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanArtifacts, validateCredential, sanitizedEnv } from '../lib/security.mjs';

test('only a fine-grained PAT is accepted and errors never include it', () => {
  const fine = 'github_pat_' + 'a'.repeat(75);
  assert.equal(validateCredential(fine), fine);
  const broad = 'gho_' + 'b'.repeat(36);
  assert.throws(() => validateCredential(broad), e => !e.message.includes(broad));
  assert.equal(validateCredential(''), null);
});

test('binary, nested and linked artifacts are checked before any publication', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-secrets-'));
  try {
    fs.writeFileSync(path.join(dir, 'data.db'), Buffer.concat([Buffer.from([0]), Buffer.from('github_pat_' + 'a'.repeat(75))]));
    assert.throws(() => scanArtifacts(dir), /credential/i);
    fs.unlinkSync(path.join(dir, 'data.db'));
    fs.symlinkSync('/etc/hosts', path.join(dir, 'escape'));
    assert.throws(() => scanArtifacts(dir), /link/i);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('child processes cannot inherit host model or repository credentials', () => {
  const env = sanitizedEnv({ HOME: '/tmp/host', GH_TOKEN: 'secret', COPILOT_EVAL_PAT: 'secret',
    NODE_OPTIONS: '--require bad', PATH: '/usr/bin', COPILOT_API_KEY: 'secret' }, '/run/eval');
  assert.equal(env.GH_TOKEN, undefined);
  assert.equal(env.COPILOT_EVAL_PAT, undefined);
  assert.equal(env.NODE_OPTIONS, undefined);
  assert.equal(env.COPILOT_API_KEY, undefined);
  assert.equal(env.HOME, '/run/eval/home');
});
