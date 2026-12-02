import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

// The trial container image is pinned by its config digest in image-pin.json. Trials never build it: run-host, the
// oracle and the verifier run only an image whose content resolves to that config. The pin keeps the raw index and
// manifest bytes, so the check needs nothing from Docker but the image id: the target digest with the containerd image
// store, which those content-addressed bytes resolve to the config, or the config digest itself with the classic store.
export const PIN_FILE = 'image-pin.json';
export const IMAGES_DIR = '/home/runner/wintermute-eval/images';
const DIGEST = /^sha256:[a-f0-9]{64}$/;
const INDEX = new Set(['application/vnd.oci.image.index.v1+json', 'application/vnd.docker.distribution.manifest.list.v2+json']);
const MANIFEST = new Set(['application/vnd.oci.image.manifest.v1+json', 'application/vnd.docker.distribution.manifest.v2+json']);
const sha256 = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
export const pinTag = config => `wintermute-eval-base:config-${config.slice(7, 19)}`;

export function readImagePin(root) {
  const pin = JSON.parse(fs.readFileSync(path.join(root, PIN_FILE), 'utf8'));
  if (!DIGEST.test(pin.config ?? '') || pin.tag !== pinTag(pin.config) || !/^[a-z0-9]+\/[a-z0-9]+$/.test(pin.platform ?? '') ||
      !pin.blobs || !Object.keys(pin.blobs).length) throw new Error(`Invalid ${PIN_FILE}`);
  return pin;
}

// The config digest an image target resolves to through the pinned blobs, or null when the pin can't show it.
export function resolveConfig(pin, target) {
  const [os, architecture] = pin.platform.split('/');
  for (let digest = target, hops = 0; hops < 3; hops++) {
    const raw = pin.blobs[digest];
    if (typeof raw !== 'string' || sha256(raw) !== digest) return null;
    const doc = JSON.parse(raw);
    const type = doc.mediaType;
    if (MANIFEST.has(type)) return DIGEST.test(doc.config?.digest ?? '') ? doc.config.digest : null;
    if (!INDEX.has(type)) return null;
    const runnable = (doc.manifests ?? []).filter(m => MANIFEST.has(m.mediaType) && m.platform?.os === os &&
      m.platform?.architecture === architecture && !m.annotations?.['vnd.docker.reference.type']);
    if (runnable.length !== 1) return null;
    digest = runnable[0].digest;
  }
  return null;
}

export const dockerImageId = ref => execFileSync('docker', ['image', 'inspect', '--format', '{{.Id}}', ref],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 }).trim();

// The id of the pinned image on this host; throws, so nothing starts, when `ref` is missing or is another image.
export function verifyPinnedImage(pin, ref = pin.tag, imageId = dockerImageId) {
  let id;
  try { id = imageId(ref); }
  catch (error) {
    throw new Error(`Pinned eval image ${ref} is not on this host (${String(error.stderr ?? error.message).trim().split('\n')[0]}). ` +
      `Restore it from ${pin.backup?.file ?? 'its backup'} (README, "Pinned eval image").`);
  }
  const config = !DIGEST.test(id) ? null : id === pin.config ? id : resolveConfig(pin, id);
  if (config !== pin.config) {
    throw new Error(`Image ${ref} (${id || 'no id'}) is not the pinned eval image: ${config ? `its config is ${config}, the pin is ${pin.config}`
      : `the pin can't show its config is ${pin.config}`}. Restore the pinned image or pin a new one deliberately (README, "Pinned eval image").`);
  }
  return { id, config };
}

// Reads named files from an uncompressed tar archive (`docker save` output) without extracting the layers.
export function readTarFiles(file, wanted) {
  const found = {}, fd = fs.openSync(file, 'r');
  try {
    const header = Buffer.alloc(512);
    for (let offset = 0; fs.readSync(fd, header, 0, 512, offset) === 512 && header[0]; ) {
      const field = (start, length) => header.subarray(start, start + length).toString('utf8').replace(/\0.*$/s, '');
      const prefix = field(345, 155), name = (prefix ? `${prefix}/` : '') + field(0, 100);
      const size = parseInt(field(124, 12).trim() || '0', 8);
      if (wanted.includes(name)) {
        const body = Buffer.alloc(size);
        fs.readSync(fd, body, 0, size, offset + 512);
        found[name] = body;
      }
      offset += 512 + Math.ceil(size / 512) * 512;
    }
  } finally { fs.closeSync(fd); }
  return found;
}

// A new pin from an image built on this host: tag it by its config, back that tag up under IMAGES_DIR and return the
// pin. The image must target its platform manifest (build with --provenance=false), because `docker save` keeps only
// that. It never moves an existing config tag or replaces a backup: either may belong to the active pin.
export function pinImage(ref, { platform, dir = IMAGES_DIR, docker = (...args) => execFileSync('docker', args,
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 1800000 }) } = {}) {
  const imageId = name => { try { return docker('image', 'inspect', '--format', '{{.Id}}', name).trim(); } catch { return null; } };
  const id = imageId(ref);
  if (!id) throw new Error(`Image ${ref} is not on this host`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const partial = path.join(dir, `pin-${process.pid}.tar.partial`);
  // The saved archive's target and its manifest bytes, and the name `docker load` gives it back.
  const save = name => {
    docker('save', '--platform', platform, '-o', partial, name);
    const { manifests: [entry] = [] } = JSON.parse(readTarFiles(partial, ['index.json'])['index.json']);
    const blob = `blobs/sha256/${String(entry?.digest).slice(7)}`;
    return { target: entry?.digest, name: entry?.annotations?.['io.containerd.image.name'],
      manifest: readTarFiles(partial, [blob])[blob]?.toString('utf8') };
  };
  try {
    const { target, manifest } = save(ref);
    if (target !== id) throw new Error(`Image ${ref} targets ${id}, not its ${platform} manifest; build it with --provenance=false`);
    const pin = { tag: '', config: '', platform, baseline: null, backup: null, blobs: { [target]: manifest } };
    pin.config = resolveConfig(pin, target);
    if (!pin.config) throw new Error(`Image ${ref}: the saved manifest doesn't match ${target}`);
    pin.tag = pinTag(pin.config);
    const file = path.join(dir, `${pin.tag.replace(':', '-')}.tar`);
    const tagged = imageId(pin.tag);
    if (fs.existsSync(file) || (tagged && tagged !== id)) {
      throw new Error(`Config ${pin.config} is already on this host (${tagged ? `tag ${pin.tag}` : `backup ${file}`}); ` +
        'the image is unchanged, so there is nothing new to pin');
    }
    docker('tag', ref, pin.tag);
    const saved = save(pin.tag);
    if (saved.target !== id || saved.name !== `docker.io/library/${pin.tag}`) throw new Error(`The backup of ${pin.tag} isn't that image`);
    fs.renameSync(partial, file);
    const sum = createHash('sha256');
    const fd = fs.openSync(file, 'r'), chunk = Buffer.alloc(8 * 1024 * 1024);
    try { for (let n; (n = fs.readSync(fd, chunk)) > 0; ) sum.update(chunk.subarray(0, n)); } finally { fs.closeSync(fd); }
    pin.backup = { file, sha256: sum.digest('hex'), bytes: fs.statSync(file).size };
    return pin;
  } finally { fs.rmSync(partial, { force: true }); }
}

// Image ids the pin accepts: its config, and each pinned blob that resolves to it.
export const pinnedIds = pin => [pin.config, ...Object.keys(pin.blobs).filter(d => resolveConfig(pin, d) === pin.config)];
