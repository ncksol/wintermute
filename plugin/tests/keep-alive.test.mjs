import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { tempDir } from './helpers/temp.mjs';

const helper = new URL('./helpers/keep-alive.mjs', import.meta.url).href;

test('a kept-alive test that never settles fails at its timeout, and its test process still exits', () => {
  const file = path.join(tempDir('keep-alive-'), 'hang.test.mjs');
  writeFileSync(file, [
    "import { test } from 'node:test';",
    `import { keepingAlive } from ${JSON.stringify(helper)};`,
    "test('hangs', { timeout: 200 }, keepingAlive(async () => new Promise(() => {})));",
    '',
  ].join('\n'));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['--test', file], { encoding: 'utf8', env, timeout: 10_000 });
  assert.equal(result.signal, null, 'the test process had to be killed');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /timed out after 200ms/);
});
