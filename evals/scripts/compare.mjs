import fs from 'node:fs';
import path from 'node:path';
import { compare } from '../lib/statistics.mjs';
function results(dir) {
  return fs.readdirSync(dir, { recursive: true }).filter(f => f === 'results.json' || f.endsWith('/results.json'))
    .map(f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
}
const [baseline, candidate, settings] = process.argv.slice(2);
if (!baseline || !candidate || !settings) throw new Error('Usage: compare BASELINE_DIR CANDIDATE_DIR EXPERIMENT.json');
const output = compare(results(baseline), results(candidate), JSON.parse(fs.readFileSync(settings, 'utf8')));
console.log(JSON.stringify(output, null, 2));
console.error(`Cost comparison excluded ${output.costExcludedPairs} of ${output.pairs} pair(s) with incomplete cost; correctness and time include them.`);
process.exitCode = ['absolute_gate_failed', 'unacceptably_slower', 'cost_guardrail_failed', 'invalid_infra_imbalance'].includes(output.decision) ? 1 : 0;
