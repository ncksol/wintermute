import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { RETIRED_PACK } from './retired-heads.mjs';

// The trial container writes /out, a host folder, for as long as it runs; whatever it leaves there is untrusted. The
// host reads it only after the container is confirmed stopped, copies its regular files into a host-owned folder that
// is never mounted, and writes its own files (oracle result, logs, grades) only there.

// Top-level names only the host writes. A trial entry at one of them (a forged oracle result, a link to a host file, a
// prepared Git directory) is dropped unread.
export const HOST_FILES = Object.freeze(['oracle.json', 'results.json', 'summary.md', 'MANIFEST.sha256', 'container.log',
  'host-error.log', 'retired-heads.json', 'wintermute-core.agent.md', 'origin-check.git']);
// Git exports the host verifies before it keeps them: copied to host-only paths, and only when they are regular files.
export const QUARANTINED = Object.freeze(['origin.bundle', RETIRED_PACK]);
// The driver writes its own manifest; the host always regenerates it, so dropping it is not news.
const EXPECTED_DROPS = new Set(['MANIFEST.sha256']);

// The host's import budget for one attempt's output, quarantined Git exports included. One real 10-trial run retained
// about 380 MB of evidence in all, about 40 MB a trial, in far fewer files than this, so the limits leave wide headroom
// while stopping an export from filling the host disk. Sizes are counted as the files claim them, so a sparse file
// counts at its full length. Exceeding a limit fails the import, which the host records as an infra_error.
export const IMPORT_LIMITS = Object.freeze({ bytes: 2 * 1024 ** 3, entries: 100000 });

const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// The Docker CLI can return (client timeout, signal, I/O error) while its container still runs. Remove it, then
// require Docker to report it absent, exited or dead.
export function confirmStopped(name, { attempts = 3, delayMs = 1000 } = {}) {
  for (let i = 0; i < attempts; i++) {
    if (i) sleep(delayMs);
    spawnSync('docker', ['rm', '--force', name], { stdio: 'ignore', timeout: 60000 });
    const ps = spawnSync('docker', ['ps', '--all', '--no-trunc', '--filter', `name=${name}`, '--format', '{{.Names}}\t{{.State}}'],
      { encoding: 'utf8', timeout: 60000 });
    if (ps.error || ps.status !== 0) continue;
    const states = ps.stdout.split('\n').filter(Boolean).map(line => line.split('\t'))
      .filter(([names]) => names.split(',').includes(name)).map(([, state]) => state?.trim());
    if (states.every(state => state === 'exited' || state === 'dead')) return;
  }
  throw new Error(`Trial container ${name} not confirmed stopped; its output was not read`);
}

const budget = limits => ({ limits, bytes: 0, entries: 0 });
function charge(spent, bytes, entries = 0) {
  spent.bytes += bytes;
  spent.entries += entries;
  if (spent.bytes > spent.limits.bytes || spent.entries > spent.limits.entries) {
    throw Object.assign(new Error(`Trial output exceeds the host import budget (${spent.limits.bytes} bytes, ` +
      `${spent.limits.entries} entries)`), { code: 'IMPORT_BUDGET' });
  }
}
// Size up an entry before anything is copied.
function measure(from, spent) {
  const stat = fs.lstatSync(from);
  charge(spent, stat.isFile() ? stat.size : 0, 1);
  if (stat.isDirectory()) for (const name of fs.readdirSync(from)) measure(path.join(from, name), spent);
}

function copyRegular(from, to, spent) {
  const input = fs.openSync(from, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    if (!fs.fstatSync(input).isFile()) throw new Error('Non-regular artifact refused.');
    charge(spent, 0, 1);
    const output = fs.openSync(to, 'wx', 0o600);
    try {
      const buffer = Buffer.allocUnsafe(1 << 20);
      for (let n; (n = fs.readSync(input, buffer, 0, buffer.length, null)) > 0;) {
        charge(spent, n);
        for (let done = 0; done < n;) {
          const written = fs.writeSync(output, buffer, done, n - done);
          if (!(written > 0)) throw new Error('Artifact copy made no progress');
          done += written;
        }
      }
    } finally { fs.closeSync(output); }
  } finally { fs.closeSync(input); }
}

function copyTree(from, to, spent) {
  const stat = fs.lstatSync(from);
  if (stat.isSymbolicLink()) throw new Error('Artifact link refused.');
  if (stat.isDirectory()) {
    charge(spent, 0, 1);
    fs.mkdirSync(to, { mode: 0o700 });
    for (const name of fs.readdirSync(from)) copyTree(path.join(from, name), path.join(to, name), spent);
  } else if (stat.isFile()) copyRegular(from, to, spent);
  else throw new Error('Non-regular artifact refused.');
}

// Copy a stopped trial's output into dest, which must not exist yet. Entries at host-owned names are dropped;
// quarantine maps each QUARANTINED name to the host-only path for its copy. Any other link or special file, or output
// over the import budget (checked before copying and again while copying), fails the import, leaving nothing at dest.
export function importTrialOutput(raw, dest, quarantine = {}, limits = IMPORT_LIMITS) {
  const top = fs.lstatSync(raw);
  if (top.isSymbolicLink() || !top.isDirectory()) throw new Error('Trial output folder refused');
  const measured = budget(limits), spent = budget(limits);
  for (const name of fs.readdirSync(raw)) measure(path.join(raw, name), measured);
  fs.mkdirSync(dest, { mode: 0o700 });
  const dropped = [], quarantined = {}, made = [];
  try {
    for (const name of fs.readdirSync(raw).sort()) {
      const from = path.join(raw, name);
      if (HOST_FILES.includes(name)) {
        if (!EXPECTED_DROPS.has(name)) dropped.push(name);
      } else if (QUARANTINED.includes(name)) {
        if (!Object.hasOwn(quarantine, name)) throw new Error(`No quarantine path for ${name}`);
        if (!fs.lstatSync(from).isFile()) { dropped.push(name); continue; }
        made.push(quarantine[name]);
        copyRegular(from, quarantine[name], spent);
        quarantined[name] = quarantine[name];
      } else copyTree(from, path.join(dest, name), spent);
    }
  } catch (error) {
    fs.rmSync(dest, { recursive: true, force: true });
    for (const file of made) fs.rmSync(file, { force: true });
    throw error;
  }
  return { dropped, quarantined };
}
