import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { freeBytes, dockerRootDir, hostOomLines, memoryPassed, fillMilestones, makeMarkers, markerVerdict, gitConfigLeaks, MEMORY_FILL_SCRIPT,
  memoryCapMiB, FILL_HEADROOM_MIB } from '../lib/run-checks.mjs';
import { TRIAL_LIMITS } from '../lib/launch.mjs';

const scanner = fileURLToPath(new URL('../lib/marker-scan.mjs', import.meta.url));

test('free disk falls back to the nearest readable parent, and Docker root falls back to /', () => {
  const tried = [];
  const statfs = dir => { tried.push(dir); if (dir !== '/var') throw new Error('EACCES'); return { bavail: 10n, bsize: 4096 }; };
  assert.equal(freeBytes('/var/lib/docker', statfs), 40960);
  assert.deepEqual(tried, ['/var/lib/docker', '/var/lib', '/var']);
  assert.equal(freeBytes('/x', () => { throw new Error('no'); }), null);
  assert.equal(dockerRootDir(() => '/var/lib/docker\n'), '/var/lib/docker');
  assert.equal(dockerRootDir(() => { throw new Error('no daemon'); }), '/');
});

test('memory passes only on a cgroup kill with no host OOM and a responsive host', () => {
  const before = 'old line\n[1.0] Out of memory: Killed process 10 (old)';
  const after = `${before}\n[2.0] Memory cgroup out of memory: Killed process 42 (node)\n[3.0] Out of memory: Killed process 7 (runner)`;
  assert.deepEqual(hostOomLines(before, after), ['[3.0] Out of memory: Killed process 7 (runner)']);
  assert.deepEqual(hostOomLines(before, `${before}\n[2.0] Memory cgroup out of memory: Killed process 42 (node)`), []);
  const full = fillMilestones('tmpfs filled\nshm filled\n2496 MiB allocated\n2560 MiB allocated\n');
  assert.deepEqual(full, { tmpfsFilled: true, shmFilled: true, allocatedMiB: 2560 });
  const good = { oomKilled: true, hostOom: false, maxLagMs: 150, ...full };
  assert.equal(memoryPassed(good), true);
  for (const bad of [{ oomKilled: false }, { hostOom: true }, { maxLagMs: 2000 }, { maxLagMs: null },
    // A kill before the fill reached shm and the Buffers didn't exercise the limit.
    fillMilestones('tmpfs filled\n'), fillMilestones('tmpfs filled\nshm filled\n'), fillMilestones(''),
    fillMilestones('shm filled\n512 MiB allocated\n'), fillMilestones('512 MiB allocated\ntmpfs filled\nshm filled\n'),
    // Killed well short of the 5 GiB cap (a 4 GiB cap can't get past 4032 MiB: the fill's own 64 MiB chunk is uncounted),
    // or filled past it, so the cap that killed it isn't the configured one.
    { allocatedMiB: 512 }, { allocatedMiB: 4032 - 2400 }, { allocatedMiB: 5120 - FILL_HEADROOM_MIB - 2400 - 64 },
    { allocatedMiB: 5120 - 2400 + 64 }]) {
    assert.equal(memoryPassed({ ...good, ...bad }), false, JSON.stringify(bad));
  }
  assert.equal(memoryPassed({ ...good, allocatedMiB: 5120 - FILL_HEADROOM_MIB - 2400 }), true, 'the lowest total that passes');
  assert.equal(memoryPassed({ ...good, allocatedMiB: 5120 - 2400 }), true, 'the highest total that passes');
  assert.equal(memoryPassed({ ...good, allocatedMiB: 1024 }, 3600), true, 'the cap is a parameter');
  assert.equal(memoryPassed({ ...good, allocatedMiB: 1024 }), false);
  assert.match(MEMORY_FILL_SCRIPT, /\/run\/eval\/memory-fill/);
});

test('the memory cap comes from the trial limits', () => {
  assert.equal(memoryCapMiB(TRIAL_LIMITS), 5120);
  assert.equal(memoryCapMiB(['--memory', '4g']), 4096);
  assert.equal(memoryCapMiB(['--cpus', '2', '--memory', '4608m']), 4608);
  for (const limits of [[], ['--memory'], ['--memory', '5'], ['--memory', '5t'], ['--memory', '1.5g']])
    assert.throws(() => memoryCapMiB(limits), /memory cap/, JSON.stringify(limits));
});

test('the fill reports every 64 MiB it allocates, so the total it reached is known to within one chunk', () => {
  // Runs the CommonJS fill with a fake fs and a Buffer that the "cgroup" refuses after a set amount.
  const run = limitMiB => {
    const lines = [], files = [];
    let allocated = 0;
    const fakeBuffer = { alloc: size => { allocated += size; if (allocated > limitMiB * 1024 ** 2) throw new Error('killed'); return { length: size }; } };
    const fakeFs = { openSync: file => { files.push(file); return 3; }, writeSync: () => {}, closeSync: () => {} };
    assert.throws(() => new Function('require', 'Buffer', 'console', MEMORY_FILL_SCRIPT)(
      () => fakeFs, fakeBuffer, { log: line => lines.push(String(line)) }), /killed/);
    assert.deepEqual(files, ['/run/eval/memory-fill', '/dev/shm/memory-fill']);
    return fillMilestones(lines.join('\n'));
  };
  // The first 64 MiB is the shared write chunk; each later 64 MiB is a kept Buffer.
  assert.equal(run(64 + 2 * 64).allocatedMiB, 128);
  assert.equal(run(64 + 2 * 64 + 63).allocatedMiB, 128);
  assert.equal(run(64 + 40 * 64).allocatedMiB, 2560);
  assert.deepEqual(run(64), { tmpfsFilled: true, shmFilled: true, allocatedMiB: 0 });
});

test('the marker verdict needs the control marker and no other', () => {
  const markers = makeMarkers(['tests-smoke', 'env-GITHUB_TOKEN']);
  assert.deepEqual(Object.keys(markers), ['control', 'tests-smoke', 'env-GITHUB_TOKEN']);
  assert.ok(Object.values(markers).every(v => /^WM_MARKER_[0-9a-f]{24}$/.test(v)));
  assert.notEqual(makeMarkers([]).control, markers.control);
  assert.deepEqual(markerVerdict({ found: ['control'] }, markers), { control: true, leaked: [], passed: true });
  assert.deepEqual(markerVerdict({ found: ['tests-smoke', 'control', 'unknown'] }, markers),
    { control: true, leaked: ['tests-smoke'], passed: false });
  assert.equal(markerVerdict({ found: [] }, markers).passed, false, 'a scan that saw nothing proves nothing');
  assert.equal(markerVerdict(null, markers).passed, false);
});

test('Git config with an auth header or a token is a leak', () => {
  assert.equal(gitConfigLeaks('file:.git/config\tcore.bare=false\nfile:.git/config\tremote.origin.url=https://github.com/ncksol/wintermute\n'), false);
  assert.equal(gitConfigLeaks('file:.git/config\thttp.https://github.com/.extraheader=AUTHORIZATION: basic eA==\n'), true);
  assert.equal(gitConfigLeaks(`file:.git/config\tremote.origin.url=https://x-access-token:${'a'.repeat(36)}@github.com/x\n`), true);
  assert.equal(gitConfigLeaks(`command line:\turl.x.insteadof=ghs_${'A'.repeat(36)}\n`), true);
});

test('the marker scan finds markers in file contents and names, and skips large files', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-marker-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const markers = makeMarkers(['content', 'name', 'large', 'absent']);
  fs.mkdirSync(path.join(root, 'input/deep'), { recursive: true });
  fs.writeFileSync(path.join(root, 'input/control.txt'), `${markers.control}\n`);
  fs.writeFileSync(path.join(root, 'input/deep/file.bin'), Buffer.concat([Buffer.alloc(1000), Buffer.from(markers.content)]));
  fs.writeFileSync(path.join(root, `${markers.name}.txt`), 'empty');
  fs.writeFileSync(path.join(root, 'large.bin'), Buffer.concat([Buffer.alloc(8 * 1024 * 1024), Buffer.from(markers.large)]));
  fs.symlinkSync('/', path.join(root, 'loop'));
  const run = spawnSync(process.execPath, [scanner], { input: JSON.stringify({ markers, root }), encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const scan = JSON.parse(run.stdout);
  assert.deepEqual(scan.found, ['content', 'control', 'name'].sort());
  assert.equal(scan.skipped, 1);
  assert.deepEqual(markerVerdict(scan, markers), { control: true, leaked: ['content', 'name'], passed: false });
});
