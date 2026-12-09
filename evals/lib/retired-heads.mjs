import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { assertCleanBytes } from './security.mjs';

export const RETIRED_PACK = 'retired-heads.pack';
export const CAPTURE_DONE = 'Retired-head capture complete.';
const limit = 32 * 1024 * 1024;
const git = (dir, args, input) => execFileSync('git', [...(dir ? ['--git-dir', dir] : []), ...args], {
  env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_NO_REPLACE_OBJECTS: '1' },
  input, stdio: 'pipe', maxBuffer: limit, timeout: 30000,
});

export function captureRetiredHeads(origin) {
  if (!fs.existsSync(origin)) return Buffer.alloc(0);
  // Reflogs keep force-pushed heads. Exclude objects already reachable from the refs in origin.bundle.
  const objects = git(origin, ['rev-list', '--objects', '--no-object-names', '--reflog', '--not', '--all']);
  return objects.length ? git(origin, ['pack-objects', '--stdout'], objects) : objects;
}

// Import into an isolated object view. Do not add the supplemental objects to the landing graph or the verifier's repo.
export function restoreRetiredHeads(pack, origin, view, exactSecrets = []) {
  const stat = fs.lstatSync(pack, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.size > limit) throw new Error('Invalid retired-heads pack file');
  if (stat.size === 0) return null;
  if (!origin || !fs.existsSync(path.join(origin, 'objects'))) throw new Error('Retired-heads pack needs its origin bundle');
  git(null, ['init', '--quiet', '--bare', '--template=', '--object-format=sha1', view]);
  fs.writeFileSync(path.join(view, 'objects/info/alternates'), `${path.resolve(origin, 'objects')}\n`);
  const stored = git(view, ['index-pack', '--stdin', '--strict'], fs.readFileSync(pack)).toString().trim();
  const id = stored.match(/^pack\s+([a-f0-9]{40})$/)?.[1];
  if (!id) throw new Error('Could not identify retired-heads pack');
  const index = fs.readFileSync(path.join(view, 'objects/pack', `pack-${id}.idx`));
  const objects = git(view, ['show-index'], index).toString().trim().split('\n').filter(Boolean);
  if (objects.length) {
    const oids = objects.map(line => line.split(' ')[1]).join('\n') + '\n';
    assertCleanBytes(git(view, ['cat-file', '--batch'], oids), exactSecrets);
  }
  return view;
}
