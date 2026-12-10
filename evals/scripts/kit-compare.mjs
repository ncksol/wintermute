import fs from 'node:fs';
import { compareKit } from '../lib/kit-compare.mjs';

// eval-run's report job can still build the report with kit=unknown if the comparison or its output fails.
const env = process.env;
let kit = 'unknown';
try {
  const sha = JSON.parse(env.EVAL_GATE ?? '').inputs?.sha ?? '';
  kit = compareKit({ kit: env.EVAL_KIT_DIR ?? '', pin: env.EVAL_PIN_SHA ?? '', sha: typeof sha === 'string' ? sha : '' });
} catch { kit = 'unknown'; }
if (env.GITHUB_OUTPUT) {
  try { fs.appendFileSync(env.GITHUB_OUTPUT, `kit=${kit}\n`); }
  catch { kit = 'unknown'; }
}
console.log(`Kit: ${kit}`);
