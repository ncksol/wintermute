import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';

const TOKEN = /\b(?:gh[opusr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|tid=[A-Za-z0-9;=:._-]{20,})/;

export function validateCredential(value = '') {
  const token = value.trim();
  if (!token) return null;
  if (!/^github_pat_[A-Za-z0-9_]{50,}$/.test(token)) {
    throw new Error('Only a fine-grained Copilot Requests PAT is accepted; no broad OAuth/classic token.');
  }
  return token;
}

export function assertCleanBytes(bytes, exact = []) {
  if (TOKEN.test(bytes.toString('latin1')) || exact.some(s => s && bytes.includes(Buffer.from(s)))) {
    throw new Error('Credential pattern found in artifacts; publication refused.');
  }
}

export function scanArtifacts(dir, exact = []) {
  const files = [];
  function walk(p) {
    const stat = fs.lstatSync(p);
    if (stat.isSymbolicLink()) throw new Error('Artifact link refused.');
    if (stat.isDirectory()) {
      for (const n of fs.readdirSync(p)) walk(path.join(p, n));
    } else {
      if (!stat.isFile()) throw new Error('Non-regular artifact refused.');
      const bytes = fs.readFileSync(p);
      assertCleanBytes(bytes, exact);
      if (p.endsWith('.gz')) assertCleanBytes(gunzipSync(bytes), exact);
      files.push(p);
    }
  }
  walk(dir);
  return files;
}

export function sanitizedEnv(source, root) {
  const env = {};
  for (const key of ['PATH', 'LANG', 'LC_ALL', 'TZ', 'TERM']) if (source[key]) env[key] = source[key];
  return {
    ...env, HOME: `${root}/home`, COPILOT_HOME: `${root}/copilot`,
    XDG_CACHE_HOME: `${root}/home/.cache`, XDG_CONFIG_HOME: `${root}/home/.config`,
    XDG_DATA_HOME: `${root}/home/.local/share`, COPILOT_HEADLESS: '1',
    COPILOT_DISABLE_ASK_MODE: '1', WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS: '1',
    HYPERFRAMES_NO_UPDATE_CHECK: '1', HYPERFRAMES_NO_TELEMETRY: '1',
  };
}
