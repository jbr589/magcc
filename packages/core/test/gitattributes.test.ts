// gitattributesPatterns / gitattributesContents — line-ending normalisation of the EMITTED
// outputs. PURE core without disk: IN-MEMORY inputs (lists of toy paths), no I/O here
// (writing lives on the CLI side, `emitAll`). The measured behaviour these tests PIN is
// described in the header of `packages/core/src/gitattributes.ts`.
import { test, expect, describe } from 'bun:test';
import { gitattributesPatterns, gitattributesContents, GITATTRIBUTES_PATH } from '@jbr589/core';

describe('gitattributesPatterns', () => {
  test('an owned root becomes a RECURSIVE pattern, a root file an EXACT path', () => {
    expect(gitattributesPatterns(['.claude/agents/x.md', 'CLAUDE.md'])).toEqual([
      '.claude/**',
      '.gitattributes', // self-coverage: otherwise the ONLY file in scope that autocrlf rewrites
      'CLAUDE.md',
    ]);
  });

  test('roots before root files, each sorted and deduplicated — STABLE order (zero-drift parity)', () => {
    // Input deliberately UNORDERED and redundant: two files under the same root, and root
    // files in reverse order. The output must depend only on the SET.
    const a = gitattributesPatterns([
      'opencode.json', '.opencode/agent/b.md', 'CLAUDE.md', '.claude/agents/a.md',
      '.claude/commands/c.md', 'AGENTS.md',
    ]);
    const b = gitattributesPatterns([
      '.claude/commands/c.md', 'AGENTS.md', '.claude/agents/a.md', 'CLAUDE.md',
      '.opencode/agent/b.md', 'opencode.json',
    ]);
    expect(a).toEqual([
      '.claude/**', '.opencode/**', '.gitattributes', 'AGENTS.md', 'CLAUDE.md', 'opencode.json',
    ]);
    expect(b).toEqual(a);
  });

  test('the project root is NEVER a `**` pattern (otherwise the whole repository would be claimed)', () => {
    const patterns = gitattributesPatterns(['CLAUDE.md', 'AGENTS.md', '.mcp.json']);
    expect(patterns).toEqual(['.gitattributes', '.mcp.json', 'AGENTS.md', 'CLAUDE.md']);
    expect(patterns).not.toContain('/**');
    expect(patterns.some((p) => p === '**' || p === './**')).toBe(false);
  });
});

describe('gitattributesContents', () => {
  test('`#`-style "generated" header + one `-text` line per pattern', () => {
    const out = gitattributesContents(['.claude/agents/x.md', 'CLAUDE.md'])!;
    const lines = out.split('\n');
    expect(lines[0]).toBe(
      '# Generated from the list of emitted outputs (magcc build) — do not edit by hand.',
    );
    expect(out).toContain('.claude/** -text');
    expect(out).toContain('CLAUDE.md -text');
    expect(out.endsWith('\n')).toBe(true);
  });

  test('NEVER `text eol=lf`: it corrupts a binary containing `0D 0A` (measured) while the scope covers entire roots', () => {
    const out = gitattributesContents(['.claude/agents/x.md', 'CLAUDE.md'])!;
    // On the ATTRIBUTE lines only: the header comment legitimately cites `text eol=lf` to
    // explain why it is dropped.
    const rules = out.split('\n').filter((l) => l.trim() && !l.startsWith('#'));
    expect(rules).toEqual(['.claude/** -text', '.gitattributes -text', 'CLAUDE.md -text']);
    for (const r of rules) expect(r).not.toContain('eol=lf');
  });

  test('no emitted file → `null` (no empty `.gitattributes` claiming a null scope)', () => {
    expect(gitattributesContents([])).toBeNull();
  });

  test('the emitted file sits at the ROOT, hence without `/`: it introduces no owned root', () => {
    expect(GITATTRIBUTES_PATH).toBe('.gitattributes');
    expect(GITATTRIBUTES_PATH).not.toContain('/');
  });

  test('the file covers ITSELF, even when no root output is emitted', () => {
    const out = gitattributesContents(['.claude/agents/x.md'])!;
    expect(out).toContain(`${GITATTRIBUTES_PATH} -text`);
  });
});
