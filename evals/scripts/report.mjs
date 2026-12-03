import { parseArgs } from 'node:util';
import { buildReport } from '../lib/report-build.mjs';
import { postComment, prepareRejection } from '../lib/report-comment.mjs';
import { publishReport } from '../lib/report-publish.mjs';

const commands = new Map([
  ['build', [buildReport, ['records', 'holdout', 'out']]],
  ['publish', [publishReport, ['holdout', 'out']]],
  ['reject', [prepareRejection, ['out']]],
  ['comment', [postComment, ['out']]],
]);
const [action, ...args] = process.argv.slice(2);
if (!commands.has(action)) throw Error('Expected build, publish, reject or comment');
const [run, names] = commands.get(action);
const { values } = parseArgs({ args, options: Object.fromEntries(names.map(k => [k, { type: 'string' }])) });
if (!names.every(k => values[k])) throw Error(`Missing report argument: ${names.filter(k => !values[k]).join(', ')}`);
const result = run({ ...values, env: process.env });
if (action === 'comment') {
  console.log(result.message);
  if (result.status === 'comment_failed') process.exitCode = 1;
}
