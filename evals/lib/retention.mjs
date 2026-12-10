import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { scanTrialArtifacts } from './trial-output.mjs';

const RUN_ID = /^\d+(?:-\d+)?$/;
const MARKER = 'wintermute-eval-results-v1';

function directory(dir) {
  const stat = fs.lstatSync(dir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('Result directory link or non-directory refused');
  if (process.getuid && stat.uid !== process.getuid()) throw new Error('Result directory must be owned by the runner user');
}

// The real path of a location that may not exist yet: its nearest existing ancestor with every link resolved, then
// the rest. A dangling link on the way is refused, since following it later could land anywhere.
function canonical(location) {
  const rest = [];
  for (let current = path.resolve(location); ; current = path.dirname(current)) {
    if (fs.lstatSync(current, { throwIfNoEntry: false })) {
      try { return path.join(fs.realpathSync.native(current), ...rest); }
      catch { throw new Error(`Retained results path could not be resolved: ${location}`); }
    }
    if (path.dirname(current) === current) return path.join(current, ...rest);
    rest.unshift(path.basename(current));
  }
}

// Transcripts and hidden-test results never go into a public checkout: refuse a results root at or under any of
// them, comparing real paths so that a linked folder can't hide one. Call before anything is created there.
export function assertOutsideCheckout(root, ...checkouts) {
  const target = canonical(root);
  for (const checkout of checkouts) {
    const relative = path.relative(canonical(checkout), target);
    if (relative === '' || relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
      throw new Error('Retained results must be outside the public checkout');
    }
  }
  return target;
}

export function retainTrial(root, runId, trialId, source, { keepRuns = 20, exactSecrets = [] } = {}) {
  if (!RUN_ID.test(runId) || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,80}$/.test(trialId) ||
      !Number.isInteger(keepRuns) || keepRuns < 1) throw new Error('Invalid retention identity or limit');
  scanTrialArtifacts(source, exactSecrets);
  // Run folders are private (0700); an existing root keeps the mode its owner chose.
  const created = fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  directory(root);
  if (created) fs.chmodSync(root, 0o700);
  root = fs.realpathSync(root);
  const run = path.join(root, runId), output = path.join(run, trialId);
  if (!fs.existsSync(run)) fs.mkdirSync(run, { mode: 0o700 });
  directory(run);
  const marker = path.join(run, 'run.json');
  if (!fs.existsSync(marker)) fs.writeFileSync(marker, JSON.stringify({ marker: MARKER, runId }), { flag: 'wx', mode: 0o600 });
  if (fs.lstatSync(marker).isSymbolicLink()) throw new Error('Result marker link refused');
  const metadata = JSON.parse(fs.readFileSync(marker, 'utf8'));
  if (metadata.marker !== MARKER || metadata.runId !== runId) throw new Error('Unmanaged result run refused');
  if (fs.existsSync(output)) throw new Error('Refusing to overwrite an existing trial export');
  const staging = path.join(run, `.partial-${crypto.randomUUID()}`);
  try {
    fs.cpSync(source, staging, { recursive: true, errorOnExist: true, force: false });
    fs.chmodSync(staging, 0o700);
    scanTrialArtifacts(staging, exactSecrets);
    fs.renameSync(staging, output);
  } finally {
    if (fs.existsSync(staging)) fs.rmSync(staging, { recursive: true, force: true });
  }
  const managed = [];
  for (const id of fs.readdirSync(root).filter(id => RUN_ID.test(id))) {
    const dir = path.join(root, id);
    directory(dir);
    const file = path.join(dir, 'run.json');
    if (!fs.existsSync(file)) continue;
    if (fs.lstatSync(file).isSymbolicLink()) throw new Error('Result marker link refused');
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data.marker === MARKER && data.runId === id && !fs.existsSync(path.join(dir, '.keep'))) managed.push(id);
  }
  managed.sort((a, b) => {
    const [ar, aa = '1'] = a.split('-'), [br, ba = '1'] = b.split('-');
    return BigInt(ar) === BigInt(br) ? Number(BigInt(ba) - BigInt(aa)) : BigInt(ar) > BigInt(br) ? -1 : 1;
  });
  const retained = new Set([runId, ...managed.filter(id => id !== runId).slice(0, keepRuns - 1)]);
  const pruned = managed.filter(id => !retained.has(id));
  for (const id of pruned) fs.rmSync(path.join(root, id), { recursive: true });
  return { path: output, pruned };
}
