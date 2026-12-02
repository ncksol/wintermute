import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

export function cleanupTrial(temp, image) {
  const resolved = path.resolve(temp);
  const roots = new Set([fs.realpathSync(os.tmpdir()), path.resolve(os.tmpdir())]);
  if (!roots.has(path.dirname(resolved)) ||
      !/^wintermute-trial-[A-Za-z0-9]{6}$/.test(path.basename(resolved))) throw new Error('Unsafe trial cleanup path');
  let stat;
  try { stat = fs.lstatSync(resolved); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('Trial cleanup refuses links/non-directories');
  try { fs.rmSync(resolved, { recursive: true, force: true }); }
  catch (error) {
    if (!['EACCES', 'EPERM'].includes(error.code)) throw error;
    console.error('Trial cleanup needs privileged removal inside the exact trial directory.');
    execFileSync('docker', ['run', '--rm', '--label', 'wintermute-eval=1', '--network', 'none',
      '-v', `${resolved}:/cleanup:rw`, image, 'find', '/cleanup', '-mindepth', '1', '-depth', '-delete'],
    { stdio: 'ignore', timeout: 60000 });
    fs.rmSync(resolved, { recursive: true, force: true });
  }
}
