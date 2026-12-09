import fs from 'node:fs';
import path from 'node:path';
import { oracle } from '../lib/tasks.mjs';
const args = process.argv.slice(2);
const imageAt = args.indexOf('--image'), outputAt = args.indexOf('--output');
const image = imageAt < 0 ? undefined : args[imageAt + 1];
const output = outputAt < 0 ? undefined : args[outputAt + 1];
const ids = args.filter((v, i) => !v.startsWith('--') && !(imageAt >= 0 && i === imageAt + 1) && !(outputAt >= 0 && i === outputAt + 1));
let failed = false;
for (const id of ids.length ? ids : ['smoke', 'roman-duration']) {
  const result = oracle(id, { image });
  if (output) {
    fs.mkdirSync(output, { recursive: true });
    fs.writeFileSync(path.join(output, `${id}.json`), JSON.stringify(result, null, 2));
  }
  const passed = !result.seed.passed && result.reference.passed;
  console.log(`${id}: seed ${result.seed.pass}/${result.seed.tests}; reference ${result.reference.pass}/${result.reference.tests}; oracle ${passed ? 'PASS' : 'FAIL'}`);
  failed ||= !passed;
}
process.exitCode = failed ? 1 : 0;
