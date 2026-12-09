// Runs inside a trial container in eval-run's mode=check (scripts/marker-check.mjs): reads { markers: { name: value } }
// from stdin, then looks for each value in every regular file under / (or `root`, for tests; not /proc, /sys or /dev; files over 8 MiB are
// skipped), in file paths, and in its own and PID 1's environment. Prints one JSON line: { found, files, skipped }.
// Node built-ins only: it runs on the image's own Node, and its markers never touch the container's filesystem.
import fs from 'node:fs';
import path from 'node:path';

const LIMIT = 8 * 1024 * 1024;
const SKIP = new Set(['/proc', '/sys', '/dev']);
const { markers, root = '/' } = JSON.parse(fs.readFileSync(0, 'utf8'));
const needles = Object.entries(markers).map(([name, value]) => [name, Buffer.from(String(value))]);
const found = new Set();
let files = 0, skipped = 0;
const check = bytes => { for (const [name, needle] of needles) if (!found.has(name) && bytes.includes(needle)) found.add(name); };

const stack = [root];
while (stack.length) {
  const dir = stack.pop();
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
  for (const entry of entries) {
    const file = path.join(dir, entry.name);
    if (SKIP.has(file)) continue;
    check(Buffer.from(file));
    if (entry.isDirectory()) stack.push(file);
    else if (entry.isFile()) {
      try {
        if (fs.statSync(file).size > LIMIT) { skipped++; continue; }
        check(fs.readFileSync(file));
        files++;
      } catch { skipped++; }
    }
  }
}
for (const file of ['/proc/self/environ', '/proc/1/environ']) {
  try { check(fs.readFileSync(file)); } catch {}
}
console.log(JSON.stringify({ found: [...found].sort(), files, skipped }));
