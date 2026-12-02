import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { ROOT } from '../lib/tasks.mjs';
import { readImagePin, verifyPinnedImage, pinnedIds, pinImage, readTarFiles } from '../lib/image.mjs';

// The 1.6.0 baseline's pin (run 45023314517), kept as a fixture so that a new image-pin.json doesn't break these tests:
// the runner's image is index ba9994f2, whose arm64 manifest 1d4575d9 names config e2c5e190; a restore from the backup
// targets the manifest directly.
const BASELINE = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/image-pin-1.6.0.json'), 'utf8'));
const BASELINE_CONFIG = 'sha256:e2c5e190e77ba35437fea99452eca44f1ee7ce746cd93965ce7b5bb23f34fae2';
const INDEX = 'sha256:ba9994f2fbd7f8582ba0c3c37ab454131bf89b0b83ebf221533b25ca3f8bdaee';
const MANIFEST = 'sha256:1d4575d9350667dc28b3addd29331ca508eaf19f9387fa02421ac892685c3059';
// The image of the baselines before 1.6.0 (config acf83fab), as restored on the runner: another image.
const OLDER = 'sha256:0fafd3670b1d4f2526051304589d5d4942c549b992e14cb612c7d3e5fce41677';
const host = id => () => id;

test('the active pin is consistent: its tag names its config and its bytes resolve to it', () => {
  const pin = readImagePin(ROOT);
  const ids = pinnedIds(pin);
  assert.ok(ids.length > 1, 'at least one image target besides the config itself');
  for (const id of ids) assert.deepEqual(verifyPinnedImage(pin, pin.tag, host(id)), { id, config: pin.config });
});

test('the 1.6.0 pin accepts its index, its manifest or the config itself as the image id', () => {
  assert.equal(BASELINE.config, BASELINE_CONFIG);
  assert.equal(BASELINE.tag, 'wintermute-eval-base:config-e2c5e190e77b');
  assert.deepEqual(pinnedIds(BASELINE).sort(), [INDEX, MANIFEST, BASELINE_CONFIG].sort());
  for (const id of [INDEX, MANIFEST, BASELINE_CONFIG]) {
    assert.deepEqual(verifyPinnedImage(BASELINE, BASELINE.tag, host(id)), { id, config: BASELINE_CONFIG });
  }
});

test('any other image, a missing one or a tampered pin is refused', () => {
  const pin = BASELINE;
  assert.throws(() => verifyPinnedImage(pin, pin.tag, host(OLDER)), /is not the pinned eval image/);
  assert.throws(() => verifyPinnedImage(pin, pin.tag, host('')), /is not the pinned eval image/);
  assert.throws(() => verifyPinnedImage(pin, pin.tag, () => { throw new Error('No such image'); }), /is not on this host.*Restore it from/);
  const forged = { ...pin, blobs: { ...pin.blobs, [MANIFEST]: pin.blobs[MANIFEST].replace(BASELINE_CONFIG.slice(7), 'f'.repeat(64)) } };
  assert.throws(() => verifyPinnedImage(forged, pin.tag, host(MANIFEST)), /is not the pinned eval image/, 'bytes that no longer hash to the target');
  assert.throws(() => verifyPinnedImage({ ...pin, config: `sha256:${'f'.repeat(64)}` }, pin.tag, host(INDEX)), /its config is sha256:e2c5e190/);
});

test('run-host refuses a mismatched image before the trial starts', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-image-'));
  const other = `sha256:${'0'.repeat(64)}`;
  try {
    const calls = path.join(tmp, 'calls');
    fs.writeFileSync(path.join(tmp, 'docker'), `#!/bin/sh\necho "$*" >> '${calls}'\n[ "$1" = image ] && echo ${other}\nexit 0\n`, { mode: 0o700 });
    const root = path.join(tmp, 'results');
    const run = spawnSync(process.execPath, ['--no-warnings', path.join(ROOT, 'scripts/run-host.mjs')], {
      encoding: 'utf8', env: { ...process.env, PATH: `${tmp}:${process.env.PATH}`, COPILOT_EVAL_PAT: '', AI_TOOLS_REF: '0'.repeat(40),
        PLUGIN_SOURCE: ROOT, EVAL_RESULTS_ROOT: root, GITHUB_RUN_ID: '1', GITHUB_OUTPUT: '', GITHUB_STEP_SUMMARY: '',
        EVAL_TASK: 'smoke', EVAL_TRIAL: '1', EVAL_ARM: 'test', EVAL_IMAGE: 'wintermute-eval-base:pipeline' },
    });
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /Image wintermute-eval-base:pipeline \(sha256:0{64}\) is not the pinned eval image/);
    assert.equal(fs.readFileSync(calls, 'utf8'), 'image inspect --format {{.Id}} wintermute-eval-base:pipeline\n', 'no container ran');
    assert.equal(fs.existsSync(root), false);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('an offline re-grade runs the hidden tests only in the pinned image unless one is named', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-grade-image-'));
  const other = `sha256:${'0'.repeat(64)}`;
  try {
    const repo = path.join(tmp, 'repo'), archive = path.join(tmp, 'archive'), calls = path.join(tmp, 'calls');
    fs.mkdirSync(archive);
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
    const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid',
      '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe' });
    git('add', '-A'); git('commit', '-qm', 'a'); git('bundle', 'create', path.join(archive, 'origin.bundle'), '--all');
    fs.writeFileSync(path.join(tmp, 'docker'), `#!/bin/sh\necho "$*" >> '${calls}'\n[ "$1" = image ] && echo ${other} && exit 0\nexit 1\n`, { mode: 0o700 });
    const grade = (...image) => spawnSync(process.execPath, ['--no-warnings', path.join(ROOT, 'scripts/grade.mjs'),
      archive, 'fixture', ROOT, path.join(tmp, 'out'), ...image], { encoding: 'utf8', env: { ...process.env, PATH: `${tmp}:${process.env.PATH}` } });
    let run = grade();
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /Image wintermute-eval-base:config-\S+ \(sha256:0{64}\) is not the pinned eval image/);
    assert.equal(fs.readFileSync(calls, 'utf8'), `image inspect --format {{.Id}} ${readImagePin(ROOT).tag}\n`, 'no verifier container ran');
    fs.rmSync(calls);
    run = grade('some/other:image');
    assert.match(fs.readFileSync(calls, 'utf8'), /^run .* some\/other:image /m, 'an explicit image is used as given');
    assert.doesNotMatch(fs.readFileSync(calls, 'utf8'), /^image inspect/m);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

// A `docker save` archive (OCI layout) with the given files, in ustar format.
function tar(files) {
  const blocks = [];
  for (const [name, text] of Object.entries(files)) {
    const body = Buffer.from(text), header = Buffer.alloc(512);
    header.write(name, 0);
    header.write(body.length.toString(8).padStart(11, '0'), 124);
    header.write('0', 156);
    header.write('ustar\u000000', 257);
    blocks.push(header, body, Buffer.alloc((512 - body.length % 512) % 512));
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}
// A Docker host with tags (name -> id). `save --platform` writes the tag's platform manifest (for the 1.6.0 index, its
// arm64 manifest) under the name it was given, as Docker does.
function fakeDocker(tags, calls = []) {
  const manifest = BASELINE.blobs[MANIFEST];
  return (...args) => {
    calls.push(args.join(' '));
    const id = name => { if (!(name in tags)) throw Object.assign(new Error('No such image'), { stderr: `No such image: ${name}` }); return tags[name]; };
    if (args[0] === 'image') return `${id(args.at(-1))}\n`;
    if (args[0] === 'tag') { tags[args[2]] = id(args[1]); return ''; }
    if (args[0] === 'save') {
      const target = id(args[5]) === INDEX ? MANIFEST : id(args[5]);
      fs.writeFileSync(args[4], tar({ 'oci-layout': '{}', 'index.json': JSON.stringify({ manifests: [{ digest: target,
        annotations: { 'io.containerd.image.name': `docker.io/library/${args[5]}` } }] }),
      [`blobs/sha256/${target.slice(7)}`]: target === MANIFEST ? manifest : '{}' }));
    }
    return '';
  };
}
const savedName = file => JSON.parse(readTarFiles(file, ['index.json'])['index.json']).manifests[0].annotations['io.containerd.image.name'];

test('a new pin backs up the image under its config tag, so a restore brings back that tag', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-pin-'));
  try {
    const tags = { 'wintermute-eval-base:candidate-1': MANIFEST }, calls = [];
    const made = pinImage('wintermute-eval-base:candidate-1', { platform: 'linux/arm64', dir, docker: fakeDocker(tags, calls) });
    const file = path.join(dir, 'wintermute-eval-base-config-e2c5e190e77b.tar');
    assert.deepEqual(made, { tag: BASELINE.tag, config: BASELINE_CONFIG, platform: 'linux/arm64', baseline: null,
      backup: { file, sha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex'), bytes: fs.statSync(file).size },
      blobs: { [MANIFEST]: BASELINE.blobs[MANIFEST] } });
    assert.equal(tags[BASELINE.tag], MANIFEST);
    assert.equal(savedName(file), `docker.io/library/${BASELINE.tag}`, 'docker load restores the tag the pin verifies');
    assert.deepEqual(verifyPinnedImage(made, made.tag, host(tags[made.tag])).config, BASELINE_CONFIG);
    assert.deepEqual(fs.readdirSync(dir), [path.basename(file)]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a new pin never moves an existing config tag or overwrites a backup, and refuses an attested build', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-pin-'));
  try {
    const file = path.join(dir, 'wintermute-eval-base-config-e2c5e190e77b.tar');
    // The active pin's image and backup: a same-config candidate (here its manifest id, not the active index) changes neither.
    fs.writeFileSync(file, 'active backup');
    const tags = { [BASELINE.tag]: INDEX, 'wintermute-eval-base:candidate-2': MANIFEST }, calls = [];
    assert.throws(() => pinImage('wintermute-eval-base:candidate-2', { platform: 'linux/arm64', dir, docker: fakeDocker(tags, calls) }),
      /already/);
    assert.equal(tags[BASELINE.tag], INDEX);
    assert.equal(fs.readFileSync(file, 'utf8'), 'active backup');
    delete tags[BASELINE.tag];
    assert.throws(() => pinImage('wintermute-eval-base:candidate-2', { platform: 'linux/arm64', dir, docker: fakeDocker(tags, calls) }),
      /already/, 'a backup without its tag');
    assert.equal(fs.readFileSync(file, 'utf8'), 'active backup');
    assert.ok(!calls.some(c => c.startsWith('tag')), 'nothing tagged');
    fs.rmSync(file);
    tags['wintermute-eval-base:candidate-3'] = INDEX;
    assert.throws(() => pinImage('wintermute-eval-base:candidate-3', { platform: 'linux/arm64', dir, docker: fakeDocker(tags) }), /--provenance=false/);
    assert.deepEqual(fs.readdirSync(dir), [], 'no partial archive left');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
