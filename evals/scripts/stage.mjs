import fs from 'node:fs';
import path from 'node:path';
import { ROOT, taskConfig } from '../lib/tasks.mjs';
import { checkStagedLimits, stageTasks } from '../lib/stage.mjs';
import { parseFlags, requestedTasks, writeFact } from '../lib/run-facts.mjs';

// eval-run: complete the requested tasks in this kit with the holdout's hidden files, and delete the holdout checkout
// (lib/stage.mjs). The task inputs are this kit's own.
const { kit, holdout, facts } = parseFlags(process.argv.slice(2), ['kit', 'holdout', 'facts']);
try {
  // taskConfig reads this kit's tasks, so require the kit containing this script.
  if (path.resolve(kit) !== path.resolve(ROOT)) throw new Error('--kit must be the kit this script runs from');
  const staged = stageTasks({ kit, holdout, tasks: requestedTasks(), validate: id => checkStagedLimits(taskConfig(id)) });
  writeFact(facts, 'stage', { tasks: staged.tasks, hiddenDigest: staged.hiddenDigest, files: staged.files });
  console.log(`Staged ${staged.tasks.join(', ')}: ${staged.files} hidden files, ${staged.hiddenDigest}; holdout checkout removed`);
} catch (error) {
  // A system error can name a path from the checkouts: control characters are escaped so it stays on one line.
  console.error(`Staging failed: ${error.message.replace(/[\u0000-\u001f\u007f]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}`);
  process.exitCode = 1;
} finally {
  // The hidden files leave the holdout checkout on every path, staged or not.
  fs.rmSync(holdout, { recursive: true, force: true });
}
