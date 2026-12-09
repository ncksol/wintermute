import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { ROOT } from '../lib/tasks.mjs';
import { readImagePin, verifiedImageId } from '../lib/image.mjs';
import { TRIAL_LIMITS } from '../lib/launch.mjs';
import { parseFlags, readFact, writeFact } from '../lib/run-facts.mjs';
import { MEMORY_FILL_SCRIPT, fillMilestones, hostOomLines, memoryCapMiB, memoryPassed } from '../lib/run-checks.mjs';

// eval-run mode=check: fill a container with the trial limits (tmpfs and shm included) until the cgroup kills it,
// and show the host didn't run out of memory and stayed responsive. Writes the `memory` fact. It runs the verified
// pinned image by ID; without one it throws before starting a container, and the step fails with no fact.
const { facts } = parseFlags(process.argv.slice(2), ['facts']);
const image = verifiedImageId(readFact(facts, 'image'), readImagePin(ROOT));
const name = `wintermute-memcheck-${randomUUID()}`;
const dmesg = () => { const r = spawnSync('sudo', ['-n', 'dmesg'], { encoding: 'utf8', timeout: 30000, maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null; };
const before = dmesg();

let maxLagMs = 0, expected = Date.now() + 100;
const heartbeat = setInterval(() => { const now = Date.now(); maxLagMs = Math.max(maxLagMs, now - expected); expected = now + 100; }, 100);
// The fill's progress lines are kept (capped) to show how far it got, and still shown in the log.
let stdout = '';
const child = spawn('docker', ['run', '--name', name, '--label', 'wintermute-eval=1', '--pull', 'never', ...TRIAL_LIMITS,
  image, 'node', '-e', MEMORY_FILL_SCRIPT], { stdio: ['ignore', 'pipe', 'inherit'] });
child.stdout.on('data', chunk => { if (stdout.length < 64 * 1024) stdout += chunk; process.stdout.write(chunk); });
const timer = setTimeout(() => spawnSync('docker', ['kill', name], { stdio: 'ignore', timeout: 30000 }), 5 * 60 * 1000);
const exit = await new Promise(resolve => { child.on('exit', code => resolve(code)); child.on('error', () => resolve(null)); });
clearTimeout(timer);
clearInterval(heartbeat);

const inspect = spawnSync('docker', ['inspect', '--format', '{{.State.OOMKilled}}', name], { encoding: 'utf8', timeout: 30000 });
spawnSync('docker', ['rm', '--force', name], { stdio: 'ignore', timeout: 60000 });
const after = dmesg();
const oomKilled = inspect.status === 0 ? inspect.stdout.trim() === 'true' : null;
const hostLines = before === null || after === null ? null : hostOomLines(before, after);
const capMiB = memoryCapMiB(TRIAL_LIMITS);
const fact = { oomKilled, hostOom: hostLines === null ? null : hostLines.length > 0, maxLagMs, exitCode: exit, capMiB,
  ...fillMilestones(stdout) };
fact.passed = memoryPassed(fact, capMiB);
writeFact(facts, 'memory', fact);
console.log(`Memory check: container exit ${exit}, tmpfs filled ${fact.tmpfsFilled}, shm filled ${fact.shmFilled}, ` +
  `${fact.allocatedMiB} MiB allocated (cap ${capMiB} MiB), OOM-killed ${oomKilled}, host OOM ${fact.hostOom}, ` +
  `max event-loop lag ${maxLagMs} ms: ${fact.passed ? 'pass' : 'FAIL'}`);
if (!fact.passed) process.exitCode = 1;
