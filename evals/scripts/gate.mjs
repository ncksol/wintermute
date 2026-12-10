import fs from 'node:fs';
import { ROOT } from '../lib/tasks.mjs';
import { commentTarget, createApi, createGit, decide, gateOutputs, matrixFor, parseInputs, postsRejection, readTrackingIssue,
  recheck } from '../lib/gate.mjs';
import { SCHEMAS } from '../lib/eval-run-codes.mjs';

// eval-run's gate, with the inputs in EVAL_INPUT_* (README, "eval-run").
//   node scripts/gate.mjs                     the gate job: writes the job outputs ok, code, reject, tasks, matrix and
//                                             gate; exits 0 when the run job (ok) or the reject job (reject) takes over,
//                                             and 1 for pin_not_allowed and gate_error, which end the run here.
//   node scripts/gate.mjs recheck             a run job, before it touches the holdout or a secret: the same inputs must
//                                             still be accepted, with EVAL_KEY among the keys. Exits 1 otherwise.
//   node scripts/gate.mjs recheck --pin-only  the report job, before it touches the holdout or a write token.
const env = process.env;
const [command, ...flags] = process.argv.slice(2);
const summary = text => { if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, text); };
const git = createGit();
const api = createApi({ token: env.GH_TOKEN });

if (command === 'recheck' && (flags.length === 0 || (flags.length === 1 && flags[0] === '--pin-only'))) {
  const pinOnly = flags[0] === '--pin-only';
  let result;
  // Never print the error: it can hold API or Git text. The code says what happened.
  try { result = await recheck({ env, api, git, key: env.EVAL_KEY ?? null, pinOnly }); }
  catch { result = { ok: false, code: 'gate_error' }; } finally { git.cleanup(); }
  console.log(`Recheck${pinOnly ? ' (pin)' : ''}: ${result.code}${result.ok ? '' : ', refused'}`);
  if (!result.ok) {
    summary(`### eval-run recheck${pinOnly ? ' (pin)' : ''}: \`${result.code}\`, refused\n`);
    process.exitCode = 1;
  }
} else if (command === undefined) {
  const trackingIssue = readTrackingIssue(ROOT);
  let result;
  try {
    result = await decide({ env, api, git, trackingIssue });
  } catch {
    const { inputs } = parseInputs(env);
    result = { gate: { schema: SCHEMAS.gate, ok: false, code: 'gate_error', inputs, sha: { onMain: null, pr: null, branch: null },
      pin: { sha: null, onMain: null, pr: null, branch: null }, keys: [], comment: commentTarget(null, trackingIssue) },
    matrix: matrixFor(inputs, false) };
  } finally { git.cleanup(); }

  const lines = gateOutputs(result);
  if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, lines.join('\n') + '\n');
  else console.log(lines.join('\n'));
  console.log(`Gate: ${result.gate.code}`);
  summary(`### eval-run gate: \`${result.gate.code}\`\n`);
  if (!result.gate.ok && !postsRejection(result.gate)) process.exitCode = 1;
} else {
  git.cleanup();
  console.error('Usage: gate.mjs [recheck [--pin-only]]');
  process.exitCode = 1;
}
