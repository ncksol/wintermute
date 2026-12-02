import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const [report, timeoutText, limitText, ...tests] = process.argv.slice(2);
const timeout = Number(timeoutText), limit = Number(limitText);
if (!Number.isInteger(timeout) || timeout < 100 || timeout > 110000 ||
    !Number.isInteger(limit) || limit < 1024 || limit > 1024 * 1024) throw new Error('Invalid verifier limits');
const here = path.dirname(fileURLToPath(import.meta.url));
fs.writeFileSync(report, '', { flag: 'wx', mode: 0o600 });
try {
  const child = spawn(process.execPath, ['--test', '--import', path.join(here, 'drop-worker.mjs'),
    `--test-reporter=${path.join(here, 'reporter.mjs')}`, `--test-reporter-destination=${report}`, ...tests],
  { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let failure = null, diagnosticBytes = 0, verifierStarted = false;
  const killNotes = [];
  const diagnostic = [];
  const stop = reason => {
    if (failure) return;
    failure = reason;
    process.stdout.write(JSON.stringify({ limitTripped: failure }) + '\n');
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    for (const [target, pid] of [['group', -child.pid], ['child', child.pid]]) {
      try { process.kill(pid, 'SIGKILL'); return; }
      catch (e) {
        const note = { target, code: e.code ?? 'unknown' };
        killNotes.push(note);
        process.stdout.write(JSON.stringify({ killNote: note }) + '\n');
      }
    }
  };
  const inspect = () => {
    const bytes = fs.statSync(report).size;
    if (bytes && !verifierStarted) {
      verifierStarted = true;
      process.stdout.write('{"verifierStarted":true}\n');
    }
    if (bytes + diagnosticBytes > limit) stop('output_limit');
  };
  const capture = chunk => {
    diagnostic.push(chunk.subarray(0, Math.max(0, limit - diagnosticBytes)));
    diagnosticBytes += chunk.length;
    if (diagnosticBytes > limit) stop('output_limit');
  };
  child.stdout.on('data', capture);
  child.stderr.on('data', capture);
  const timer = setTimeout(() => stop('timeout'), timeout);
  const monitor = setInterval(inspect, 20);
  let code, signal;
  try {
    ({ code, signal } = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => resolve({ code, signal }));
    }));
    inspect();
  } finally { clearTimeout(timer); clearInterval(monitor); }
  const fd = fs.openSync(report, 'r');
  const bytes = Buffer.alloc(Math.min(fs.statSync(report).size, Math.max(0, limit - Math.min(limit, diagnosticBytes))));
  try { fs.readSync(fd, bytes); } finally { fs.closeSync(fd); }
  const text = bytes.subarray(0, bytes.lastIndexOf(10) + 1).toString('utf8');
  const events = text.split('\n').filter(Boolean).map(JSON.parse);
  process.stdout.write(JSON.stringify({ verifierStarted, events, output: Buffer.concat(diagnostic).toString('utf8'),
    failure: failure ?? (signal ? 'terminated' : null), signal, killNotes }) + '\n');
  process.exitCode = failure || signal ? 1 : code ?? 1;
} finally {
  fs.rmSync(report, { force: true });
}
