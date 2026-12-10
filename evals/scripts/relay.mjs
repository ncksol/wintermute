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
} catch {
  const { request } = parseRequest(env);
  result = { code: 'relay_error', lines: ['relay: relay_error', `action: ${request.action ?? 'n/a'}`,
    `request: ${request.requestId ?? 'n/a'}`] };
}
const text = `${result.lines.join('\n')}\n`;
process.stdout.write(text);
if (env.GITHUB_STEP_SUMMARY) {
  try { fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `\`\`\`\n${text}\`\`\`\n`); }
  catch { /* The summary is a best-effort copy of the authoritative stdout result. */ }
}
if (!['dispatched', 'queued', 'in_progress', 'completed'].includes(result.code)) process.exitCode = 1;
