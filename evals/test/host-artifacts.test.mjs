import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { importTrialOutput } from '../lib/host-artifacts.mjs';

const withTmp = check => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'eval-import-')));
  try { return check(tmp); } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
};
const MiB = 1024 ** 2;
const budgetError = error => error.code === 'IMPORT_BUDGET' && /import budget/.test(error.message);

test('the import copies every byte even when the file system takes each write in small pieces', () => withTmp(tmp => {
  const raw = path.join(tmp, 'raw'), dest = path.join(tmp, 'dest');
  fs.mkdirSync(path.join(raw, 'notes'), { recursive: true });
  fs.writeFileSync(path.join(raw, 'run-result.json'), '{"reason":"done","sessions":[]}');
  fs.writeFileSync(path.join(raw, 'notes/a.txt'), 'abcdefghijklmnopqrstuvwxyz');
  const writeSync = fs.writeSync;
  fs.writeSync = (fd, buffer, offset, length, ...rest) => writeSync(fd, buffer, offset, Math.min(length, 3), ...rest);
  try { importTrialOutput(raw, dest); } finally { fs.writeSync = writeSync; }
  assert.equal(fs.readFileSync(path.join(dest, 'run-result.json'), 'utf8'), '{"reason":"done","sessions":[]}');
  assert.equal(fs.readFileSync(path.join(dest, 'notes/a.txt'), 'utf8'), 'abcdefghijklmnopqrstuvwxyz');
}));

test('a write that makes no progress fails the import rather than keeping a short copy', () => withTmp(tmp => {
  const raw = path.join(tmp, 'raw'), dest = path.join(tmp, 'dest');
  fs.mkdirSync(raw);
  fs.writeFileSync(path.join(raw, 'a.txt'), 'abc');
  const writeSync = fs.writeSync;
  fs.writeSync = () => 0;
  try { assert.throws(() => importTrialOutput(raw, dest), /no progress/); } finally { fs.writeSync = writeSync; }
  assert.equal(fs.existsSync(dest), false);
}));

test('output over the byte budget fails the import before a sparse file is copied densely', () => withTmp(tmp => {
  const raw = path.join(tmp, 'raw'), dest = path.join(tmp, 'dest');
  fs.mkdirSync(path.join(raw, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(raw, 'run-result.json'), '{}');
  fs.writeFileSync(path.join(raw, 'logs/big.log'), '');
  fs.truncateSync(path.join(raw, 'logs/big.log'), 8 * MiB);
  assert.throws(() => importTrialOutput(raw, dest, {}, { bytes: MiB, entries: 100 }), budgetError);
  assert.equal(fs.existsSync(dest), false);
}));

test('quarantined Git exports count against the byte budget and are removed when it is exceeded', () => withTmp(tmp => {
  const raw = path.join(tmp, 'raw'), dest = path.join(tmp, 'dest'), bundle = path.join(tmp, 'origin.bundle');
  fs.mkdirSync(raw);
  fs.writeFileSync(path.join(raw, 'origin.bundle'), Buffer.alloc(600 * 1024, 1));
  fs.writeFileSync(path.join(raw, 'z.log'), Buffer.alloc(600 * 1024, 2));
  assert.throws(() => importTrialOutput(raw, dest, { 'origin.bundle': bundle }, { bytes: MiB, entries: 100 }), budgetError);
  assert.equal(fs.existsSync(dest), false);
  assert.equal(fs.existsSync(bundle), false, 'the quarantined copy was left behind');
}));

test('output with more entries than the budget fails the import', () => withTmp(tmp => {
  const raw = path.join(tmp, 'raw'), dest = path.join(tmp, 'dest');
  fs.mkdirSync(path.join(raw, 'many'), { recursive: true });
  for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(raw, 'many', `${i}.txt`), '');
  assert.throws(() => importTrialOutput(raw, dest, {}, { bytes: MiB, entries: 10 }), budgetError);
  assert.equal(fs.existsSync(dest), false);
  importTrialOutput(raw, dest, {}, { bytes: MiB, entries: 21 });
  assert.equal(fs.readdirSync(path.join(dest, 'many')).length, 20);
}));
