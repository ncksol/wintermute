import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function stripFrontmatter(markdown) {
  const normalized = String(markdown).replace(/\r\n/g, '\n');
  const match = normalized.match(/^---\n[\s\S]*?\n---\n+([\s\S]*)$/);
  if (!match) throw new Error('Expected leading YAML frontmatter block in wintermute-peon.agent.md');
  return match[1];
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  const selfPath = fileURLToPath(import.meta.url);
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(selfPath);
  } catch {
    return path.resolve(process.argv[1]) === selfPath;
  }
}

if (isDirectRun()) {
  const srcPath = path.resolve('.peon-agent-src.md');
  const scriptPath = path.resolve('.stage-peon.mjs');
  const body = stripFrontmatter(fs.readFileSync(srcPath, 'utf8'));
  fs.mkdirSync('.github', { recursive: true });
  fs.writeFileSync(path.join('.github', 'copilot-instructions.md'), body, 'utf8');
  fs.rmSync(srcPath, { force: true });
  fs.rmSync(scriptPath, { force: true });
}
