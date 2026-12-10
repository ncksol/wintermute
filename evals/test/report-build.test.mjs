import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { artifactName, check, environment, gate, marker, record, runId, scratch, tasks } from './fixtures/report/synthetic.mjs';
import { buildReport, selectRecords } from '../lib/report-build.mjs';
import { postComment, renderComment } from '../lib/report-comment.mjs';

const noGit = () => { throw Error('unexpected results lookup'); };
function build(f, g = gate(), candidate = noGit) {
  return buildReport({ ...f, env: environment(g), candidateBytes: candidate });
}
const json = (f, name) => JSON.parse(fs.readFileSync(path.join(f.out, name)));
const comment = run => renderComment(run, { status: 'results_push_failed', commit: null }, environment());

test('complete trial and check records produce only the requested public rows', t => {
  const f = scratch(t);
  tasks.forEach(task => f.put(record(task)));
  build(f);
  const run = json(f, 'run.json'), text = comment(run);
  assert.equal(run.outcome, 'complete');
  assert.equal(run.records.valid, 2);
  assert.match(text, /\| smoke \| 1 \| complete \| yes \| 0 \| 812 \| 3.41 \| 1 \|/);
  assert.match(text, /results_push_failed/);
  assert.match(text, new RegExp(`https://github.com/alan-purring/wintermute-holdout/actions/runs/${runId}/attempts/2`));
  assert.doesNotMatch(text, /headless|claude-opus|RootModel/);
  f.put(check());
  build(f, gate({ mode: 'check' }));
  const checked = json(f, 'run.json');
  assert.equal(checked.outcome, 'check_passed');
  assert.match(comment(checked), /\| image_pull \| pass \|/);
  assert.match(comment(checked), /\| oracle:roman-duration \| pass \|/);
  assert.equal(checked.records.ignored, 2);
});

function *stringPaths(obj, prefix = []) {
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string') yield [...prefix, k];
    else if (v !== null && typeof v === 'object') yield *stringPaths(v, [...prefix, k]);
  }
}
function set(obj, keys, value) { keys.slice(0, -1).reduce((p, k) => p[k], obj)[keys.at(-1)] = value; }
test('markers in each string, private raw-result field or dynamic key never reach any report surface', t => {
  for (const [r, g] of [[record(), gate()], [check(), gate({ mode: 'check' })]]) {
    const f = scratch(t);
    fs.writeFileSync(path.join(f.out, 'published.json'), '{"status":"results_push_failed","commit":null}');
    const fields = [...stringPaths(r), ['unexpected']];
    if (r.attempts) {
      for (const name of ['driver', 'infraErrors', 'evidenceNotes', 'sessionDetails', 'accountGate'])
        fields.push(['attempts', 0, name]);
      for (const [parent, name] of [['hidden', 'output'], ['attempt', 'retryDecision'], ['attempt', 'previous']])
        fields.push(['attempts', 0, parent, name]);
      fields.push(['attempts', 0, 'trace', 'checks', 'example', 'issues'], ['attempts', 0, 'trace', 'checks', 'example', 'notes']);
    }
    const cases = fields.map(keys => { const changed = structuredClone(r); set(changed, keys, marker); return changed; });
    if (r.attempts) {
      const changed = structuredClone(r);
      changed.attempts[0].trace.checks[marker] = { status: 'pass' };
      cases.push(changed, { ...r, attempts: [{ ...r.attempts[0], driverFailure: { reason: marker } }] });
    } else cases.push({ ...r, oracle: { ...r.oracle, [marker]: 'pass' } });
    for (const changed of cases) {
      f.put(changed, artifactName(r));
      build(f, g);
      const run = json(f, 'run.json');
      assert.equal(run.records.invalid, 1);
      postComment({ out: f.out, env: environment(g) }); // No token, so no gh call.
      for (const name of ['run.json', 'comment.md', 'summary.md'])
        assert.ok(!fs.readFileSync(path.join(f.out, name), 'utf8').includes('WM_MARKER_7f3a'));
    }
  }
});

test('malformed artifacts, wrong provenance, future attempts and inconsistent rows fail closed', t => {
  const g = gate({ selected: ['smoke'] }), r = record();
  for (const mutate of [
    (f, file) => fs.symlinkSync(file, `${file}.extra`),
    (f, file) => fs.linkSync(file, `${f.out}/hardlink`),
    (f, file) => { fs.renameSync(file, `${f.out}/real`); fs.symlinkSync(`${f.out}/real`, file); },
    (f, file) => { const dir = path.dirname(file); fs.renameSync(dir, `${f.out}/dir`); fs.symlinkSync(`${f.out}/dir`, dir); },
    (f, file) => fs.writeFileSync(file, ' '.repeat(256 * 1024 + 1)),
    (f, file) => fs.writeFileSync(file, '{'),
    ...[
      ['runId', '2'], ['runAttempt', '1'], ['key', 'abc_1'], ['inputSha', 'f'.repeat(40)],
      ['pinSha', 'e'.repeat(40)], ['holdoutSha', 'd'.repeat(40)], ['baseline', true], ['outcome', 'missing'],
      ['attempts.0.task', 'roman-duration'], ['attempts.0.trial', 2], ['attempts.0.attempt.number', 2],
      ['attempts.0.attempt.final', false], ['attempts.0.status', 'failed'], ['attempts.0.wallSeconds', -1],
      ['attempts.0.violations', 2.5], ['disk.afterTrialBytes', Number.MAX_SAFE_INTEGER + 1], ['attempts.0.passed', 'yes'],
      ['attempts.0.source.arm', 'candidate\n'], ['attempts.0.trace.checks.example.unknown', 0],
    ].map(([field, value]) => f => { const changed = structuredClone(r); set(changed, field.split('.'), value); f.put(changed, artifactName(r)); }),
  ]) {
    const f = scratch(t);
    const file = f.put(r);
    mutate(f, file);
    build(f, g);
    assert.equal(json(f, 'run.json').trials[0].outcome, 'record_invalid');
  }
  const f = scratch(t);
  f.put({ ...r, runAttempt: 3 });
  build(f, g);
  assert.equal(json(f, 'run.json').trials[0].outcome, 'record_invalid');
});

test('attempt history and setup failures remain visible without inventing a grade', t => {
  const f = scratch(t), first = record(), second = record('roman-duration');
  const final = structuredClone(first.attempts[0]);
  first.attempts[0].status = 'infra_error';
  first.attempts[0].attempt.final = false; final.attempt.number = 2; first.attempts.push(final);
  f.put(first); f.put(second); build(f);
  assert.match(comment(json(f, 'run.json')), /\| smoke \| 1 \| complete \| yes \| 0 \| 812 \| 3.41 \| 2 \|/);
  second.outcome = 'network_check_failed'; second.attempts = []; f.put(second); build(f);
  assert.equal(json(f, 'run.json').outcome, 'network_check_failed');
  first.attempts = [final];
  final.attempt.number = 1; first.outcome = final.termination = final.status = 'credential_missing';
  final.passed = false; final.identity.credentialType = 'absent';
  f.put(first); build(f);
  assert.equal(json(f, 'run.json').outcome, 'credential_missing');
});

test('reruns select the newest attempt even if invalid; duplicate winners, mixed provenance and missing keys are not complete', t => {
  const f = scratch(t), first = record(), newer = record('smoke', 2);
  newer.attempts[0].wallSeconds = 12;
  f.put(first); f.put(newer); f.put(record('other'));
  build(f);
  let run = json(f, 'run.json');
  assert.equal(run.trials[0].record.attempts[0].wallSeconds, 12);
  assert.deepEqual(run.records, { valid: 1, invalid: 0, missing: 1, ignored: 1 });
  const different = record('roman-duration');
  different.hiddenDigest = `sha256:${'1'.repeat(64)}`;
  f.put(different);
  build(f);
  run = json(f, 'run.json');
  assert.equal(run.trials[1].outcome, 'record_invalid');
  assert.equal(run.hiddenDigest, null);
  f.put({ ...newer, pinSha: '0'.repeat(40) });
  build(f);
  assert.equal(json(f, 'run.json').trials[0].outcome, 'record_invalid');
  const entries = [first, newer, newer].map(r => ({ key: r.key, attempt: r.runAttempt, record: r }));
  assert.equal(selectRecords(gate().keys, entries).get('smoke_1').outcome, 'record_invalid');
});

test('check status must agree with checks; oracle keys and outcomes cover the requested tasks', t => {
  const g = gate({ mode: 'check' }), f = scratch(t);
  for (const edit of [r => { r.checks.markers = 'fail'; }, r => { delete r.oracle.smoke; },
    r => { r.oracle.fake = 'pass'; }, r => { r.checks.disk = 1; }, r => { r.memory.hostOom = 'false'; }]) {
    const r = check(); edit(r); f.put(r); build(f, g);
    assert.equal(json(f, 'run.json').records.invalid, 1);
    assert.equal(json(f, 'run.json').outcome, 'check_failed');
  }
});

test('baseline requires every dispatched sample, both main proofs, grading and a credential', t => {
  const g = gate({ baseline: true });
  for (const edit of [
    rows => rows.pop(),
    rows => { rows[1].attempts[0].violations = null; }, rows => { rows[1].attempts[0].hidden = null; },
    rows => { rows[1].attempts[0].scorer = null; }, rows => { rows[1].attempts[0].identity.credentialType = 'absent'; },
    rows => { rows[1].outcome = rows[1].attempts[0].status = 'failed'; },
    (_, g) => { g.sha.onMain = false; }, (_, g) => { g.pin.onMain = false; },
  ]) {
    const f = scratch(t), changed = structuredClone(g), rows = tasks.map(task => record(task, 2, true));
    edit(rows, changed);
    rows.forEach(r => f.put(r)); build(f, changed);
    assert.equal(json(f, 'run.json').baseline, 'baseline_incomplete');
    assert.ok(!fs.existsSync(path.join(f.out, 'candidate.json')));
  }
  const f = scratch(t);
  tasks.forEach(task => f.put(record(task, 2, true))); build(f, g);
  assert.equal(json(f, 'run.json').baseline, 'candidate_written');
  const read = () => fs.readFileSync(path.join(f.out, 'candidate.json'), 'utf8');
  const candidate = read();
  assert.equal(JSON.parse(candidate).rows.length, 2);
  build(f, g); assert.equal(read(), candidate);
  fs.unlinkSync(path.join(f.records, artifactName(record('smoke', 2)), 'record.json'));
  build(f, g); assert.ok(!fs.existsSync(path.join(f.out, 'candidate.json')));
});

test('baseline requires a graded record from the current run attempt for every requested trial', t => {
  const f = scratch(t), g = gate({ baseline: true });
  f.put(record('smoke', 2, true));
  f.put(record('roman-duration', 1, true));
  build(f, g);
  assert.equal(json(f, 'run.json').outcome, 'complete');
  assert.equal(json(f, 'run.json').baseline, 'baseline_incomplete');
  assert.ok(!fs.existsSync(path.join(f.out, 'candidate.json')));
  f.put(record('roman-duration', 2, true));
  build(f, g);
  assert.equal(json(f, 'run.json').baseline, 'candidate_written');
  assert.equal(json(f, 'candidate.json').rows.length, 2);
});

test('comparison verifies the newest numeric promotion byte-for-byte before using compare()', t => {
  const f = scratch(t), g = gate({ baseline: true });
  tasks.forEach(task => f.put(record(task, 2, true))); build(f, g);
  assert.equal(json(f, 'run.json').comparison.code, 'not_run');
  const candidate = fs.readFileSync(path.join(f.out, 'candidate.json'));
  const name = `${runId}-2.json`, dir = path.join(f.holdout, 'baselines');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, '99-9.json'), 'old');
  fs.writeFileSync(path.join(dir, `${BigInt(runId) - 1n}-20.json`), 'old');
  fs.writeFileSync(path.join(dir, name), Buffer.concat([candidate, Buffer.from(' ')]));
  const original = (_holdout, id) => { assert.equal(id, name); return candidate; };
  build(f, g, original);
  assert.equal(json(f, 'run.json').comparison.code, 'baseline_mismatch');
  const sameLength = Buffer.from(candidate);
  sameLength[sameLength.length - 1] = 0x20; // Replace the final newline with a space; the JSON value is unchanged.
  fs.writeFileSync(path.join(dir, name), sameLength);
  build(f, g, original);
  assert.equal(json(f, 'run.json').comparison.code, 'baseline_mismatch');
  const invalid = Buffer.from(JSON.stringify({ ...JSON.parse(candidate), notes: marker }));
  fs.writeFileSync(path.join(dir, name), invalid);
  build(f, g, () => invalid);
  assert.equal(json(f, 'run.json').comparison.code, 'baseline_mismatch');
  fs.writeFileSync(path.join(dir, name), candidate);
  build(f, g, original);
  let comparison = json(f, 'run.json').comparison;
  assert.equal(comparison.code, 'inconclusive');
  assert.equal(comparison.reason, 'insufficient_task_clusters');
  assert.equal(comparison.decision.pairs, 2);
  assert.match(comment(json(f, 'run.json')), /1\.000/);
  fs.unlinkSync(path.join(f.records, artifactName(record('smoke', 2)), 'record.json'));
  build(f, g, original);
  assert.equal(json(f, 'run.json').comparison.reason, 'invalid_rows');
  const partial = JSON.parse(candidate);
  partial.tasks = ['smoke']; partial.rows.pop();
  const bytes = Buffer.from(JSON.stringify(partial));
  fs.writeFileSync(path.join(dir, name), bytes);
  build(f, g, () => bytes);
  comparison = json(f, 'run.json').comparison;
  assert.equal(comparison.code, 'not_comparable');
  assert.equal(comparison.reason, 'keys_mismatch');
});

test('the run record carries the branch, the request and the kit comparison; a branch run is never a baseline', t => {
  const f = scratch(t);
  tasks.forEach(task => f.put(record(task, 2, true)));
  const g = gate({ branch: 'feature/x', requestId: 'req-0001-abc', baseline: true });
  // Even with every main proof, a named branch other than main is not a baseline.
  g.sha = { onMain: true, pr: null, branch: 'feature/x' };
  buildReport({ ...f, env: { ...environment(g), EVAL_KIT: 'differs' }, candidateBytes: noGit });
  const run = json(f, 'run.json');
  assert.equal(run.schema, 'wintermute-eval/run@2');
  assert.equal(run.kit, 'differs');
  assert.equal(run.baseline, 'baseline_incomplete');
  assert.equal(run.gate.inputs.branch, 'feature/x');
  const text = comment(run);
  assert.match(text, new RegExp(`^<!-- wintermute-eval run=${runId} attempt=2 request=req-0001-abc -->$`, 'm'));
  assert.match(text, /\| Branch \| `feature\/x` \|/);
  assert.match(text, /\| Request \| `req-0001-abc` \|/);
  assert.match(text, /\| Kit \| `differs`: this run used the pin's eval kit and tasks, not the tested commit's \|/);
  for (const value of [undefined, '', 'bogus', 'same\n']) {
    buildReport({ ...f, env: { ...environment(gate()), EVAL_KIT: value }, candidateBytes: noGit });
    const plain = json(f, 'run.json');
    assert.equal(plain.kit, 'unknown', JSON.stringify(value));
    assert.match(comment(plain), / request=- -->/);
    assert.match(comment(plain), /\| Kit \| `unknown` \|/);
    // No branch is `-`: `n/a` is a legal branch name.
    assert.match(comment(plain), /\| Branch \| `-` \|/);
    assert.match(comment(plain), /\| PR \| `n\/a` \|/);
  }
  buildReport({ ...f, env: environment(gate({ branch: 'n/a' })), candidateBytes: noGit });
  assert.match(comment(json(f, 'run.json')), /\| Branch \| `n\/a` \|/);
});
