// ownedOutputRoots / orphanCandidates — ownership of the EMITTED output trees
// PURE core without disk: IN-MEMORY inputs (lists of toy paths), no I/O here
// (git ls-files/rm live on the CLI side, see build-prune.test.ts).
import { test, expect, describe } from 'bun:test';
import { ownedOutputRoots, orphanCandidates } from '@jbr589/core';

describe('ownedOutputRoots', () => {
  test('an emitted path with `/` → its first segment is an owned root', () => {
    expect(ownedOutputRoots(['.claude/agents/x.md', '.opencode/agent/x.md'])).toEqual([
      '.claude',
      '.opencode',
    ]);
  });

  test('an emitted path WITHOUT `/` (root file) → no root introduced', () => {
    expect(ownedOutputRoots(['CLAUDE.md', 'AGENTS.md', '.mcp.json', 'opencode.json'])).toEqual([]);
  });

  test('mix of root files + trees → only the roots of the nested paths appear, deduplicated', () => {
    expect(
      ownedOutputRoots([
        'CLAUDE.md',
        '.claude/agents/a.md',
        '.claude/agents/b.md',
        '.pi/hooks/lib/registry.mjs',
      ]),
    ).toEqual(['.claude', '.pi']);
  });
});

describe('orphanCandidates', () => {
  test('a file once emitted under an owned root, missing from the current emission → detected', () => {
    const emitted = ['.pi/magcc-hooks/session-start.mjs'];
    const tracked = ['.pi/magcc-hooks/session-start.mjs', '.pi/hooks/session-start.mjs', '.pi/hooks/lib/registry.mjs'];
    expect(orphanCandidates(emitted, tracked)).toEqual([
      '.pi/hooks/lib/registry.mjs',
      '.pi/hooks/session-start.mjs',
    ]);
  });

  test('recursive, not just dirname: a deeply nested file under the old tree is detected', () => {
    // Measured motivating incident: dirname-only misses `.pi/hooks/lib/registry.mjs`
    // (dirname = `.pi/hooks/lib`, never named by any emitted path); recursive finds it.
    const emitted = ['.pi/magcc-hooks/x.mjs'];
    const tracked = ['.pi/hooks/lib/registry.mjs'];
    expect(orphanCandidates(emitted, tracked)).toEqual(['.pi/hooks/lib/registry.mjs']);
  });

  test('tracked file outside any owned root → never a candidate', () => {
    const emitted = ['.claude/agents/x.md'];
    const tracked = ['README.md', 'package.json', 'docs/notes.md'];
    expect(orphanCandidates(emitted, tracked)).toEqual([]);
  });

  test('an exactly emitted path is never a candidate even if tracked', () => {
    const emitted = ['.claude/agents/x.md'];
    const tracked = ['.claude/agents/x.md'];
    expect(orphanCandidates(emitted, tracked)).toEqual([]);
  });

  test('no-op: nothing tracked outside the emitted set → 0 candidates', () => {
    const emitted = ['.claude/agents/x.md', 'CLAUDE.md'];
    const tracked = ['.claude/agents/x.md', 'CLAUDE.md', 'README.md'];
    expect(orphanCandidates(emitted, tracked)).toEqual([]);
  });
});

describe('orphanCandidates — `kept` (authored paths under an owned root)', () => {
  const emitted = ['.pi/agents/a.md', '.pi/prompts/p.md'];
  const tracked = ['.pi/agents/a.md', '.pi/prompts/p.md', '.pi/settings.json', '.pi/stale.md'];

  test('without a declaration, an authored file is indistinguishable from an orphan', () => {
    // Real case: `.pi/settings.json` is written by hand, magcc does not
    // emit it, and `build --prune` would have silently deleted it.
    expect(orphanCandidates(emitted, tracked)).toEqual(['.pi/settings.json', '.pi/stale.md']);
  });

  test('declared in `keep`, it leaves the candidates — and it alone', () => {
    expect(orphanCandidates(emitted, tracked, ['.pi/settings.json'])).toEqual(['.pi/stale.md']);
  });

  test('EXACT path comparison: declaring a root does not neutralise the detection', () => {
    // A prefix-based `keep` would let `keep = [".pi"]` silently disable the guardrail
    // — exactly what it fights.
    expect(orphanCandidates(emitted, tracked, ['.pi'])).toEqual(['.pi/settings.json', '.pi/stale.md']);
  });

  test('default `keep` ([]): strictly identical behaviour to before', () => {
    expect(orphanCandidates(emitted, tracked, [])).toEqual(orphanCandidates(emitted, tracked));
  });

  test('a `keep` that matches nothing hides nothing and does not throw', () => {
    expect(orphanCandidates(emitted, tracked, ['.pi/never-seen.json'])).toEqual([
      '.pi/settings.json', '.pi/stale.md',
    ]);
  });
});
