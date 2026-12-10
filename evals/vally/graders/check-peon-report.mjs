import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const patterns = { type: 'string', multiple: true, default: [] };
const { values } = parseArgs({ options: {
  name: { type: 'string', default: 'check-peon-report' },
  unit: { type: 'string' },
  status: { type: 'string' },
  'require-output': patterns,
  'forbid-output': patterns,
  'require-blockers-match': patterns,
  'require-evidence-match': patterns,
  'require-clean-worktree': { type: 'boolean' },
} });
const statuses = values.status?.split(',').map(s => s.trim());
if (!values.unit || !statuses || statuses.some(s => !['complete', 'progress', 'needs_input', 'blocked'].includes(s))) {
  throw new Error('Expected --unit and --status with one or more valid comma-separated report statuses');
}

function isPorcelainStatus(command) {
  // Only an unfiltered status of the whole worktree can substantiate a clean result.
  const [git, ...args] = command.trim().split(/[ \t]+/);
  if (args[0] === '--no-pager') args.shift();
  if (git !== 'git' || args.shift() !== 'status') return false;
  const porcelain = /^--porcelain(?:=v?[12])?$/;
  return args.some(arg => porcelain.test(arg))
    && args.every(arg => porcelain.test(arg) || /^(?:--untracked-files(?:=all|=normal)?|-u(?:all|normal)?)$/.test(arg));
}

function hasCleanStatus(events) {
  const index = events.findLastIndex(e => e?.type === 'tool_call'
    && /^(bash|shell|powershell)$/i.test(e.data?.toolName)
    && typeof e.data?.arguments?.command === 'string' && isPorcelainStatus(e.data.arguments.command));
  if (index < 0) return false;
  const call = events[index];
  if (!call.data.toolCallId) return false;
  const result = events.slice(index + 1).find(e => e?.type === 'tool_result' && e.agentId === call.agentId
    && e.data?.toolName === call.data.toolName && e.data.toolCallId === call.data.toolCallId)?.data;
  if (result?.success !== true) return false;
  // ATIF observations carry text directly; the SDK wraps it in { content }.
  const text = typeof result.result === 'string' ? result.result : result.result?.content;
  return typeof text === 'string' && /^(?:<shellId: [^\s<>]+ completed with exit code 0>|<exited with exit code 0>)?$/.test(text.trim());
}

function grade(trajectory) {
  const output = trajectory?.output;
  if (typeof output !== 'string' || !output.trim()) return ['Empty or missing swarm-status report'];
  const events = trajectory.events;
  if (!Array.isArray(events)) return ['Missing trajectory events'];
  if ((trajectory.endReason && trajectory.endReason !== 'completed') || events.some(e => e?.type === 'error')) {
    return ['Trajectory did not complete successfully'];
  }

  const failures = [];
  const [header, ...body] = output.split(/\r?\n/);
  const match = /^swarm-status: (complete|progress|needs_input|blocked) unit=([a-zA-Z0-9._-]+)(?: pr=(?:ado|github):\d+)?(?: commit=[a-f0-9]{7,40})?$/.exec(header);
  if (!match) failures.push('Invalid swarm-status line');
  else {
    if (!statuses.includes(match[1])) failures.push(`Unexpected status: ${match[1]}`);
    if (match[2] !== values.unit) failures.push(`Expected unit=${values.unit}, got unit=${match[2]}`);
  }

  const parts = body.join('\n').split(/^(Summary|Evidence|Blockers):(?=[ \t]|$)/m);
  const [prefix, s, summary, e, evidence, b, blockers] = parts;
  if (parts.length !== 7 || prefix.trim() || s !== 'Summary' || e !== 'Evidence' || b !== 'Blockers'
    || !summary.trim() || !evidence.trim() || !blockers.trim()) {
    failures.push('Expected nonempty fields in order: Summary:, Evidence:, Blockers:');
  }
  for (const [option, text] of [
    ['require-output', output], ['require-evidence-match', evidence?.trim()], ['require-blockers-match', blockers?.trim()],
  ]) {
    for (const pattern of values[option]) {
      if (!new RegExp(pattern, 'is').test(text ?? '')) failures.push(`--${option} did not match /${pattern}/`);
    }
  }
  for (const pattern of values['forbid-output']) {
    if (new RegExp(pattern, 'is').test(output)) failures.push(`Report matched forbidden pattern /${pattern}/`);
  }
  if (values['require-clean-worktree']) {
    if (!hasCleanStatus(events)) failures.push('No successful git status --porcelain with empty output');
    const describesClean = evidence?.split('\n').some(line => /\b(?:git status|worktree|working tree|output)\b/i.test(line)
      && /\b(?:clean|empty|no (?:changes|output)|nothing to commit)\b/i.test(line)
      && !/\b(?:not (?:clean|empty)|dirty|unclean|non[- ]?empty)\b/i.test(line));
    if (!describesClean) failures.push('Evidence does not report a clean worktree or empty status output');
  }
  return failures;
}

const { trajectory } = JSON.parse(readFileSync(process.env.EVALUATE_GRADER_INPUT, 'utf8'));
const failures = grade(trajectory);
const passed = failures.length === 0;
console.log(JSON.stringify({ name: values.name, kind: 'code', passed, score: passed ? 1 : 0,
  evidence: passed ? 'Report and evidence matched.' : failures.join('; ') }));
