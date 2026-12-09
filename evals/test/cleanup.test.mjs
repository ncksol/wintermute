import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { cleanupTrial } from '../lib/cleanup.mjs';

test('cleanup deletes only the recorded trial and tolerates an already removed directory', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'wintermute-trial-'));
  fs.mkdirSync(path.join(temp, 'raw'));
  fs.writeFileSync(path.join(temp, 'raw', 'log'), 'evidence');
  cleanupTrial(temp, 'unused');
  assert.equal(fs.existsSync(temp), false);
  cleanupTrial(temp, 'unused');
  assert.throws(() => cleanupTrial(os.tmpdir(), 'unused'), /Unsafe/);
});

test('cleanup refuses a trial-shaped symlink instead of following it', () => {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-protected-'));
  const link = fs.mkdtempSync(path.join(os.tmpdir(), 'wintermute-trial-'));
  fs.rmdirSync(link); fs.symlinkSync(target, link);
  try {
    assert.throws(() => cleanupTrial(link, 'unused'), /refuses/);
    assert.equal(fs.existsSync(target), true);
  } finally { fs.unlinkSync(link); fs.rmdirSync(target); }
});
