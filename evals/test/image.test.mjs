import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { ROOT } from '../lib/tasks.mjs';
import { readImagePin, verifyPinnedImage, pinnedIds, pinImage, readTarFiles, REGISTRY_REPOSITORY, pullPinned, mismatchRefused, verifiedImageId,
  pinRemote } from '../lib/image.mjs';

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
      encoding: 'utf8', env: { ...process.env, PATH: `${tmp}:${process.env.PATH}`, COPILOT_EVAL_PAT: '', EVAL_INPUT_SHA: '0'.repeat(40),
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

const REGISTERED = { ...BASELINE, registry: { repository: REGISTRY_REPOSITORY, digest: INDEX } };
const recorder = (answer = () => '') => { const calls = []; const docker = (...args) => { calls.push(args); return answer(args); }; return { calls, docker }; };

test('a registry pin must name the GHCR repository and a pinned digest that resolves to its config', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-registry-pin-'));
  try {
    const read = pin => { fs.writeFileSync(path.join(dir, 'image-pin.json'), JSON.stringify(pin)); return readImagePin(dir); };
    assert.deepEqual(read(REGISTERED).registry, REGISTERED.registry);
    assert.equal(read(BASELINE).registry, undefined, 'a pin without a registry still reads');
    for (const registry of [{ repository: 'ghcr.io/someone/else', digest: INDEX }, { repository: REGISTRY_REPOSITORY, digest: OLDER },
      { repository: REGISTRY_REPOSITORY, digest: 'latest' }, null]) {
      assert.throws(() => read({ ...BASELINE, registry }), /Invalid image-pin.json registry/, JSON.stringify(registry));
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('eval-run pulls the registry digest, runs the config check, and only then tags it with the pin tag', () => {
  const ref = `${REGISTRY_REPOSITORY}@${INDEX}`;
  const ok = recorder();
  assert.deepEqual(pullPinned(REGISTERED, { docker: ok.docker, imageId: host(INDEX) }),
    { failure: null, digest: INDEX, config: BASELINE_CONFIG, id: INDEX, reason: null });
  assert.deepEqual(ok.calls, [['pull', '--platform', 'linux/arm64', ref], ['tag', ref, BASELINE.tag]]);
  // A refused image never gets the pin tag, so no later step can start it by that name.
  const refused = recorder();
  const mismatch = pullPinned(REGISTERED, { docker: refused.docker, imageId: host(OLDER) });
  assert.equal(mismatch.failure, 'image_mismatch');
  assert.equal(mismatch.id, null);
  assert.deepEqual(refused.calls, [['pull', '--platform', 'linux/arm64', ref]]);
  // The tag must resolve to the image the check accepted.
  const moved = pullPinned(REGISTERED, { docker: recorder().docker, imageId: name => name === ref ? INDEX : OLDER });
  assert.equal(moved.failure, 'image_mismatch');
  const down = pullPinned(REGISTERED, { docker: () => { throw Object.assign(new Error('x'), { stderr: 'denied: unauthorized\n' }); }, imageId: host(INDEX) });
  assert.deepEqual([down.failure, down.reason], ['image_unavailable', 'denied: unauthorized']);
  const none = recorder();
  assert.equal(pullPinned(BASELINE, { docker: none.docker }).failure, 'image_unavailable');
  assert.deepEqual(none.calls, []);
});

test('later check steps run only the image id the image step verified, checked again against the pin', () => {
  const fact = { failure: null, id: INDEX };
  assert.equal(verifiedImageId(fact, BASELINE, host(INDEX)), INDEX);
  for (const bad of [null, { failure: 'image_mismatch', id: INDEX }, { failure: null, id: null }, { failure: null, id: BASELINE.tag },
    { id: INDEX }]) {
    assert.throws(() => verifiedImageId(bad, BASELINE, host(INDEX)), /No verified eval image/, JSON.stringify(bad));
  }
  assert.throws(() => verifiedImageId(fact, BASELINE, host(OLDER)), /is not the pinned eval image/);
  assert.throws(() => verifiedImageId(fact, BASELINE, () => MANIFEST), /No verified eval image/);
});

test('the mismatch probe commits a relabelled copy, expects the config check to refuse it, and removes it', () => {
  const run = recorder(args => args[0] === 'create' ? 'cid\n' : '');
  assert.equal(mismatchRefused(BASELINE, { image: INDEX, docker: run.docker, imageId: host(OLDER), nonce: 'n1' }), true);
  assert.deepEqual(run.calls, [['create', '--pull', 'never', '--label', 'wintermute-eval=1', INDEX, 'true'],
    ['commit', '--change', 'LABEL wintermute-eval-mismatch=n1', 'cid', 'wintermute-eval-mismatch:n1'],
    ['rm', '--force', 'cid'], ['image', 'rm', '--force', 'wintermute-eval-mismatch:n1']]);
  assert.equal(mismatchRefused(BASELINE, { image: INDEX, docker: recorder(() => 'cid').docker, imageId: host(INDEX), nonce: 'n2' }), false,
    'a copy the check accepts is a failed probe');
  assert.throws(() => mismatchRefused(BASELINE, { docker: recorder(() => 'cid').docker }), /verified image id/);
});

test('pin-remote pins a pushed tag from its raw manifests and checks it is the image built here', () => {
  const tag = `${REGISTRY_REPOSITORY}:candidate-7`;
  const registry = (blobs = BASELINE.blobs) => recorder(args => args.includes('--format') ? `${INDEX}\n`
    : `${blobs[args.at(-1).split('@')[1]]}\n`);
  const run = registry();
  const pin = pinRemote(tag, { platform: 'linux/arm64', docker: run.docker, imageId: host(INDEX) });
  assert.deepEqual(pin, { tag: BASELINE.tag, config: BASELINE_CONFIG, platform: 'linux/arm64', baseline: null, backup: null,
    registry: { repository: REGISTRY_REPOSITORY, digest: INDEX }, blobs: BASELINE.blobs });
  assert.deepEqual(run.calls.map(c => c.at(-1)), [tag, `${REGISTRY_REPOSITORY}@${INDEX}`, `${REGISTRY_REPOSITORY}@${MANIFEST}`]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-pin-remote-'));
  try {
    fs.writeFileSync(path.join(dir, 'image-pin.json'), JSON.stringify(pin));
    assert.deepEqual(readImagePin(dir), pin);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  assert.throws(() => pinRemote('ghcr.io/other/image:1', { platform: 'linux/arm64', docker: run.docker, imageId: host(INDEX) }), /takes a tag of/);
  assert.throws(() => pinRemote(tag, { platform: 'linux/arm64', docker: registry({ ...BASELINE.blobs, [MANIFEST]: '{}' }).docker,
    imageId: host(INDEX) }), /don't hash to it/);
  assert.throws(() => pinRemote(tag, { platform: 'linux/amd64', docker: registry().docker, imageId: host(INDEX) }), /no single linux\/amd64/);
  assert.throws(() => pinRemote(tag, { platform: 'linux/arm64', docker: registry().docker, imageId: host(OLDER) }), /is not the pinned eval image/);
});
