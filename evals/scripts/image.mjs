import fs from 'node:fs';
import { ROOT } from '../lib/tasks.mjs';
import { readImagePin, verifyPinnedImage, pinImage } from '../lib/image.mjs';

const [command, ref] = process.argv.slice(2);
if (command === 'verify') {
  const pin = readImagePin(ROOT);
  const { id, config } = verifyPinnedImage(pin, ref ?? pin.tag);
  console.log(`Pinned eval image ${ref ?? pin.tag}: id ${id}, config ${config}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `id=${id}\n`);
} else if (command === 'pin' && ref) {
  const pin = pinImage(ref, { platform: readImagePin(ROOT).platform });
  const text = JSON.stringify(pin, null, 2) + '\n';
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    `### New eval image pin (not active)\n\nCommit this as \`image-pin.json\` in a PR, then record a new baseline on it.\n\n\`\`\`json\n${text}\`\`\`\n`);
} else throw new Error('Usage: image.mjs verify [REF] | image.mjs pin REF');
