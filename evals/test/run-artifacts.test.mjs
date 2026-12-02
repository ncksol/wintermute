import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildReport } from '../lib/report-build.mjs';
import * as synthetic from './fixtures/report/synthetic.mjs';

// eval-run's record hand-off, from the workflow's own text: the run job's build step and record upload, and the report
// job's download. The upload and download rules below are those of the pinned actions:
// - upload-artifact cf430e03 (src/shared/search.ts): one file is stored under its own name; one directory is the
//   archive's root, so the files below it keep their path relative to it;
// - download-artifact 9000827c (src/download-artifact.ts): with merge-multiple, or when exactly one artifact matches,
//   the archive is extracted into `path` itself; otherwise into `path/<artifact name>`.
const WORKFLOW = fs.readFileSync(fileURLToPath(new URL('../../../.github/workflows/eval-run.yml', import.meta.url)), 'utf8');

function step(name) {
  const lines = WORKFLOW.split('\n');
  const start = lines.findIndex(l => l.trim() === `- name: ${name}`);
  assert.ok(start >= 0, `eval-run.yml has no step "${name}"`);
  const indent = lines[start].indexOf('-');
  let end = start + 1;
  while (end < lines.length && !(lines[end].trim() && lines[end].search(/\S/) <= indent)) end++;
  return lines.slice(start, end).join('\n');
}
const field = (block, key) => block.match(new RegExp(`^\\s+${key}: (.+)$`, 'm'))?.[1].trim();

const RUNNER_TEMP = '/runner/temp';
const expand = (text, { runAttempt, key }) => text
  .replaceAll('${{ runner.temp }}', RUNNER_TEMP).replaceAll('$RUNNER_TEMP', RUNNER_TEMP)
  .replaceAll('${{ github.run_id }}', synthetic.runId).replaceAll('${{ github.run_attempt }}', String(runAttempt))
  .replaceAll('${{ matrix.key }}', key)
  .replaceAll('${EVAL_RUN_ID}', synthetic.runId).replaceAll('${EVAL_RUN_ATTEMPT}', String(runAttempt)).replaceAll('${EVAL_KEY}', key);
// The run job's env behind those shell variables.
for (const line of ['EVAL_KEY: ${{ matrix.key }}', 'EVAL_RUN_ID: ${{ github.run_id }}', 'EVAL_RUN_ATTEMPT: ${{ github.run_attempt }}'])
  assert.ok(WORKFLOW.includes(`\n      ${line}\n`), line);

// Where each record lands in the report job's records folder, for the artifacts the run jobs uploaded.
function downloadedPaths(records) {
  const build = step('Build the record'), upload = step('Upload the record'), download = step('Download the run records (untrusted)');
  const out = build.match(/--out "([^"]+)"/)?.[1];
  assert.ok(out, 'the build step names its --out');
  assert.equal(field(download, 'name'), undefined, 'the download matches a pattern, not one name');
  assert.equal(field(download, 'pattern'), 'eval-records_${{ github.run_id }}_*');
  const mergeMultiple = field(download, 'merge-multiple') === 'true';
  return records.map(r => {
    const file = path.posix.join(expand(out, r), 'record.json'), uploaded = expand(field(upload, 'path'), r);
    const root = uploaded === file ? path.posix.dirname(file) : uploaded;
    assert.ok(file.startsWith(`${root}/`), `the upload path ${uploaded} holds ${file}`);
    const name = expand(field(upload, 'name'), r);
    assert.equal(name, synthetic.artifactName(r));
    const into = mergeMultiple || records.length === 1 ? '' : name;
    return path.posix.join(into, path.posix.relative(root, file));
  });
}

function report(t, gate, records) {
  const { records: dir, holdout, out } = synthetic.scratch(t);
  fs.rmSync(dir, { recursive: true });
  // With no match, the download writes nothing.
  downloadedPaths(records).forEach((relative, i) => {
    fs.mkdirSync(path.dirname(path.join(dir, relative)), { recursive: true });
    fs.writeFileSync(path.join(dir, relative), JSON.stringify(records[i]));
  });
  return buildReport({ records: dir, holdout, out, env: synthetic.environment(gate) });
}

test('every uploaded record reaches the report whether zero, one or many artifacts match', t => {
  const trials = synthetic.gate();
  const none = report(t, trials, []);
  assert.deepEqual(none.records, { valid: 0, invalid: 0, missing: 2, ignored: 0 });

  const check = report(t, synthetic.gate({ mode: 'check' }), [synthetic.check()]);
  assert.deepEqual(check.records, { valid: 1, invalid: 0, missing: 0, ignored: 0 });
  assert.equal(check.outcome, 'check_passed');

  const one = report(t, synthetic.gate({ selected: ['smoke'] }), [synthetic.record('smoke', 2)]);
  assert.deepEqual(one.records, { valid: 1, invalid: 0, missing: 0, ignored: 0 });
  assert.equal(one.outcome, 'complete');

  const many = report(t, trials, [synthetic.record('smoke', 1), synthetic.record('smoke', 2), synthetic.record('roman-duration', 2)]);
  assert.deepEqual(many.records, { valid: 2, invalid: 0, missing: 0, ignored: 0 });
  assert.equal(many.outcome, 'complete');
});
