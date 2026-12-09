import fs from 'node:fs';
import path from 'node:path';
import { constants } from 'node:os';
import { spawnSync } from 'node:child_process';

// lib/identity.mjs pins these wrapper bytes because this process launches the driver.
const [origin, out, command, ...args] = process.argv.slice(2);
console.error('Trial wrapper starting driver.');
const driver = spawnSync(command, args, { stdio: 'inherit' });
process.exitCode = driver.status ?? (driver.signal ? 128 + constants.signals[driver.signal]
  : driver.error?.code === 'ENOENT' ? 127 : 126);
if (driver.error) console.error('Could not start the trial driver.');
if (driver.signal) console.error('Trial driver ended by a signal.');
try {
  fs.writeFileSync(path.join(out, 'driver-exit.json'), JSON.stringify({
    schema: 1, exitCode: driver.status, signal: driver.signal, runResultExists: fs.existsSync(path.join(out, 'run-result.json')),
  }), { flag: 'wx' });
  console.error('Trial driver exit recorded.');
} catch {
  console.error('Could not record the trial driver exit.');
}
try {
  const { captureRetiredHeads, RETIRED_PACK, CAPTURE_DONE } = await import('../lib/retired-heads.mjs');
  fs.writeFileSync(path.join(out, RETIRED_PACK), captureRetiredHeads(origin), { flag: 'wx' });
  console.log(CAPTURE_DONE);
} catch {
  console.error('Retired-head capture failed; no supplemental Git evidence will be used.');
}
