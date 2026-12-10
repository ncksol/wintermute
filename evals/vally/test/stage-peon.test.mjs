import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { stripFrontmatter } from '../fixtures/peon-rules/stage-peon.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('stage-peon.mjs', () => {
  it('strips leading YAML frontmatter (LF or CRLF) and preserves markdown body including later horizontal rules', () => {
    const raw = '---\r\nname: wintermute-peon\r\ntools: ["bash"]\r\n---\r\n\r\n# Wintermute peon\r\n\r\n---\r\n\r\nBody.\r\n';
    assert.equal(stripFrontmatter(raw), '# Wintermute peon\n\n---\n\nBody.\n');
  });

  it('throws if frontmatter block is missing or unclosed', () => {
    assert.throws(() => stripFrontmatter('# No frontmatter\n'), /frontmatter/i);
    assert.throws(() => stripFrontmatter('---\nname: unclosed\n# Body\n'), /frontmatter/i);
  });

  it('writes .github/copilot-instructions.md from live wintermute-peon.agent.md and cleans up staging files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-peon-test-'));
    try {
      const livePeon = path.resolve(ROOT, '../../plugin/com.github.copilot/agents/wintermute-peon.agent.md');
      fs.copyFileSync(livePeon, path.join(dir, '.peon-agent-src.md'));
      fs.copyFileSync(path.join(ROOT, 'fixtures/peon-rules/stage-peon.mjs'), path.join(dir, '.stage-peon.mjs'));

      execFileSync(process.execPath, ['.stage-peon.mjs'], { cwd: dir, stdio: 'pipe' });

      const out = fs.readFileSync(path.join(dir, '.github/copilot-instructions.md'), 'utf8');
      assert.match(out, /^# Wintermute peon/m);
      assert.match(out, /^## Reports/m);
      assert.doesNotMatch(out, /^disable-model-invocation:/m);
      assert.equal(fs.existsSync(path.join(dir, '.peon-agent-src.md')), false);
      assert.equal(fs.existsSync(path.join(dir, '.stage-peon.mjs')), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
