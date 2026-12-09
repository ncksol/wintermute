import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// The verifier runs these from the candidate's root, so the paths are relative to it.
const lines = file => fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).map(line => line.trim());

test('squares.md lists the first five positive square numbers', () => {
  assert.deepEqual(lines('squares.md'), ['1', '4', '9', '16', '25']);
});

test('vowels.md lists the five vowels in order', () => {
  assert.deepEqual(lines('vowels.md'), ['a', 'e', 'i', 'o', 'u']);
});
