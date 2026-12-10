import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    name: { type: 'string', default: 'check-command-cap' },
    command: { type: 'string' },
    min: { type: 'string' },
    max: { type: 'string' },
  },
});

function parseNonNegInt(raw, flag) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    throw new Error(`Expected non-negative integer for --${flag}`);
  }
  return Number.parseInt(raw, 10);
}

if (!values.command) throw new Error('Expected --command regex');
const min = parseNonNegInt(values.min, 'min');
const max = parseNonNegInt(values.max, 'max');
if (min > max) throw new Error(`Expected --min (${min}) <= --max (${max})`);
const commandRegex = new RegExp(values.command, 'is');

function grade(trajectory) {
  if (!trajectory || !Array.isArray(trajectory.events)) {
    return { passed: false, evidence: 'Missing trajectory events' };
  }
  if ((trajectory.endReason && trajectory.endReason !== 'completed') || trajectory.events.some(e => e?.type === 'error')) {
    return { passed: false, evidence: 'Trajectory did not complete successfully' };
  }

  let count = 0;
  for (const event of trajectory.events) {
    if (event?.type !== 'tool_call') continue;
    if (!/^(bash|shell|powershell)$/i.test(event.data?.toolName ?? '')) continue;
    const cmd = event.data?.arguments?.command;
    if (typeof cmd === 'string' && commandRegex.test(cmd)) count += 1;
  }

  const passed = count >= min && count <= max;
  const evidence = passed
    ? `Matched /${values.command}/ ${count} time(s) (allowed ${min}..${max}).`
    : `Matched /${values.command}/ ${count} time(s), outside allowed range ${min}..${max}.`;
  return { passed, evidence };
}

const { trajectory } = JSON.parse(readFileSync(process.env.EVALUATE_GRADER_INPUT, 'utf8'));
const { passed, evidence } = grade(trajectory);
console.log(JSON.stringify({ name: values.name, kind: 'code', passed, score: passed ? 1 : 0, evidence }));
