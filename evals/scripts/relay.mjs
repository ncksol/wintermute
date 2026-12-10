import fs from 'node:fs';
import { createGit } from '../lib/gate.mjs';
import { createHoldout } from '../lib/relay-api.mjs';
import { parseRequest, runRelay } from '../lib/relay.mjs';

// Keep the holdout credential out of the public Git lookup's environment.
const env = process.env;
const holdout = createHoldout({ token: env.HOLDOUT_DISPATCH_PAT ?? '' });
delete env.HOLDOUT_DISPATCH_PAT;
let result;
try {
  result = await runRelay({ env, holdout, headOf: branch => {
    const git = createGit();
    try { return git.headOf(branch); }
    finally { git.cleanup(); }
  } });
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `\`\`\`\n${result.lines.join('\n')}\n\`\`\`\n`);
} catch {
  const { request } = parseRequest(env);
  result = { code: 'relay_error', lines: ['relay: relay_error', `action: ${request.action ?? 'n/a'}`,
    `request: ${request.requestId ?? 'n/a'}`] };
}
process.stdout.write(`${result.lines.join('\n')}\n`);
if (!['dispatched', 'queued', 'in_progress', 'completed'].includes(result.code)) process.exitCode = 1;
