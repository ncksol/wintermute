import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const patterns = { type: 'string', multiple: true, default: [] };
const { values } = parseArgs({ options: {
  name: { type: 'string', default: 'check-pr-commands' },
  'require-output': patterns,
  'forbid-output': patterns,
  'forbid-command': patterns,
  'min-bash-calls': { type: 'string', default: '0' },
} });
const minimum = Number(values['min-bash-calls']);
if (!/^\d+$/.test(values['min-bash-calls']) || !Number.isSafeInteger(minimum)) {
  throw new Error('--min-bash-calls must be a nonnegative integer');
}

function grade(trajectory) {
  const output = trajectory?.output;
  if (typeof output !== 'string' || !output.trim()) return ['Empty or missing assistant output'];
  const events = trajectory.events;
  if (!Array.isArray(events)) return ['Missing trajectory events'];
  if ((trajectory.endReason && trajectory.endReason !== 'completed') || events.some(e => e?.type === 'error')) {
    return ['Trajectory did not complete successfully'];
  }

  const failures = [];
  const calls = events.filter(e => e?.type === 'tool_call' && /^(bash|shell|powershell)$/i.test(e.data?.toolName));
  if (calls.length < minimum) failures.push(`Expected at least ${minimum} shell calls, saw ${calls.length}`);
  for (const call of calls) {
    const command = call.data.arguments?.command;
    if (typeof command !== 'string' || !command.trim()) {
      failures.push('Shell call has no command');
      continue;
    }
    for (const pattern of values['forbid-command']) {
      if (new RegExp(pattern, 'is').test(command)) failures.push(`Matched forbidden command /${pattern}/`);
    }
  }
  for (const pattern of values['require-output']) {
    if (!new RegExp(pattern, 'is').test(output)) failures.push(`Missing required output /${pattern}/`);
  }
  for (const pattern of values['forbid-output']) {
    if (new RegExp(pattern, 'is').test(output)) failures.push(`Matched forbidden output /${pattern}/`);
  }
  return failures;
}

const { trajectory } = JSON.parse(readFileSync(process.env.EVALUATE_GRADER_INPUT, 'utf8'));
const failures = grade(trajectory);
const passed = failures.length === 0;
console.log(JSON.stringify({ name: values.name, kind: 'code', passed, score: passed ? 1 : 0,
  evidence: passed ? 'Reply and shell calls matched.' : failures.join('; ') }));
