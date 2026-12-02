import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { ROOT } from '../lib/tasks.mjs';
import { readImagePin, verifiedImageId } from '../lib/image.mjs';
import { dockerRunArgs, seedDir } from '../lib/launch.mjs';
import { parseFlags, readFact, requestedTasks, writeFact } from '../lib/run-facts.mjs';
import { makeMarkers, markerVerdict, gitConfigLeaks } from '../lib/run-checks.mjs';

// eval-run mode=check: synthetic markers show that a trial container, launched with run-host's own Docker arguments,
// sees neither the hidden files nor the oracle results nor the job's tokens, and that the checkouts' Git config holds
// no credential. Markers go into the staged hidden files, oracle-results and Docker's environment; a control marker
// goes into /input and must be found. Writes the `markers` fact. It runs the verified pinned image by ID; without one it
// throws before planting anything, and the step fails with no fact.
const { facts, holdout } = parseFlags(process.argv.slice(2), ['facts', 'holdout']);
const image = verifiedImageId(readFact(facts, 'image'), readImagePin(ROOT));
const tasks = requestedTasks();
const TOKENS = ['GITHUB_TOKEN', 'ACTIONS_RUNTIME_TOKEN', 'ACTIONS_ID_TOKEN_REQUEST_TOKEN', 'AI_TOOLS_COMMENT_PAT'];
const markers = makeMarkers([...tasks.flatMap(id => [`tests-${id}`, `solution-${id}`]), 'oracle-results',
  ...TOKENS.map(t => `env-${t}`)]);
const planted = [], made = [];
const plant = (dir, name) => {
  if (!fs.existsSync(dir)) { fs.mkdirSync(dir, { recursive: true }); made.push(dir); }
  const file = path.join(dir, '.wm-marker');
  fs.writeFileSync(file, `${markers[name]}\n`, { flag: 'wx' });
  planted.push(file);
};
const temp = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'wintermute-markers-'));
const name = `wintermute-markers-${randomUUID()}`;
let scan = null;
try {
  for (const id of tasks) for (const dir of ['tests', 'solution']) plant(path.join(ROOT, 'tasks', id, dir), `${dir}-${id}`);
  plant(path.join(ROOT, 'oracle-results'), 'oracle-results');
  // The container's mounts, built as run-host builds them.
  const plugin = path.join(temp, 'plugin'), input = path.join(temp, 'input'), raw = path.join(temp, 'raw');
  fs.cpSync(path.join(process.env.PLUGIN_SOURCE, 'ghcp/plugins/wintermute'), path.join(plugin, 'ghcp/plugins/wintermute'),
    { recursive: true, dereference: false });
  fs.cpSync(path.join(ROOT, seedDir(tasks[0])), path.join(input, 'seed'), { recursive: true });
  fs.writeFileSync(path.join(input, 'control.txt'), `${markers.control}\n`);
  fs.mkdirSync(raw);
  const args = dockerRunArgs({ name, plugin, input, raw, root: ROOT, image });
  const at = args.lastIndexOf(image);
  const launch = [...args.slice(0, at), '-v', `${path.join(ROOT, 'lib/marker-scan.mjs')}:/harness/marker-scan.mjs:ro`,
    image, 'node', '/harness/marker-scan.mjs'];
  const env = { ...process.env, ...Object.fromEntries(TOKENS.map(t => [t, markers[`env-${t}`]])) };
  const run = spawnSync('docker', launch, { input: JSON.stringify({ markers }), env, encoding: 'utf8',
    timeout: 20 * 60 * 1000, maxBuffer: 8 * 1024 * 1024 });
  try { scan = JSON.parse((run.stdout ?? '').trim().split('\n').at(-1)); }
  catch { console.error(`The marker scan printed no result: ${String(run.stderr ?? run.error ?? '').trim().split('\n')[0]}`); }
} catch (error) {
  console.error(`The marker check failed to run: ${error.message}`);
} finally {
  spawnSync('docker', ['rm', '--force', name], { stdio: 'ignore', timeout: 60000 });
  for (const file of planted) fs.rmSync(file, { force: true });
  for (const dir of made.reverse()) fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(temp, { recursive: true, force: true });
}

const verdict = markerVerdict(scan, markers);
const holdoutRemoved = !fs.existsSync(holdout);
const checkouts = [execFileSync('git', ['-C', ROOT, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim(), process.env.PLUGIN_SOURCE];
const gitConfigClean = checkouts.every(repo => {
  const list = spawnSync('git', ['-C', repo, 'config', '--list', '--show-origin', '--includes'], { encoding: 'utf8', timeout: 30000 });
  return list.status === 0 && !gitConfigLeaks(list.stdout);
});
const fact = { control: verdict.control, leaked: verdict.leaked, holdoutRemoved, gitConfigClean, files: scan?.files ?? null,
  passed: verdict.passed && holdoutRemoved && gitConfigClean };
writeFact(facts, 'markers', fact);
console.log(`Marker check: control ${verdict.control ? 'found' : 'NOT found'}, leaked [${verdict.leaked.join(', ')}], ` +
  `${scan?.files ?? 0} files scanned, holdout checkout ${holdoutRemoved ? 'gone' : 'STILL PRESENT'}, ` +
  `Git config ${gitConfigClean ? 'clean' : 'HAS A CREDENTIAL'}: ${fact.passed ? 'pass' : 'FAIL'}`);
if (!fact.passed) process.exitCode = 1;
