import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

export function discoverSpecs(rootDir = root) {
  const casesDir = path.join(rootDir, 'cases');
  if (!fs.existsSync(casesDir)) return [];
  return fs.readdirSync(casesDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => path.join('cases', entry.name, 'eval.yaml'))
    .filter(spec => fs.statSync(path.join(rootDir, spec), { throwIfNoEntry: false })?.isFile())
    .sort();
}

function runVally(rootDir, args) {
  const cli = fileURLToPath(import.meta.resolve('@microsoft/vally-cli/dist/index.js'));
  const { status, signal, error } = spawnSync(process.execPath, [cli, ...args], { cwd: rootDir, stdio: 'inherit' });
  if (error) throw error;
  if (signal) throw new Error(`Vally interrupted by ${signal}`);
  return status;
}

export function runOracleForSpecs(rootDir, specs, run = args => runVally(rootDir, args)) {
  if (!specs.length) throw new Error('No eval.yaml specs found under cases/');
  for (const spec of specs) {
    for (const [label, flags] of [['positive', []], ['baseline', ['--no-golden-input']]]) {
      console.log(`\n=== Oracle (${label}): ${spec} ===`);
      const status = run(['oracle', '--eval-spec', spec, ...flags]);
      if (status !== 0) throw new Error(`Oracle ${label} check failed for ${spec} (exit ${status})`);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const specs = process.argv.slice(2);
  runOracleForSpecs(root, specs.length ? specs : discoverSpecs());
}
