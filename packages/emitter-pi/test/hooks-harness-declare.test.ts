// Revue de fin de plan (I1, C2 de `products`, ADR-018 §22.4) : l'extension pi d'un hook SANS verrou natif (session-start, stop, session-end)
// DÉCLARE son harnais dans le payload transmis au corps du hook (`harness: "pi"`), pour que le corps ne se prenne pas pour Claude Code (le
// hook `session-start` ne pose pas la marque de complétude des artefacts sur un harnais qui n'a pas `artifacts-detect`). Les hooks à verrou
// natif (pre-tool, post-tool, prompt-submit) ne sont pas concernés : leur payload reste inchangé.
import { describe, test, expect } from 'bun:test';
import { parseHook, parsePolicy, type Setup, type Hook } from '@jbr589/core';
import { emitPiHooks } from '../src/hooks';

const policy = parsePolicy('default_provider = "x"\n[tiers.x]\nstandard = "m"\n');
const setupOf = (hooks: Hook[]): Setup => ({ agents: [], commands: [], policy, hooks, hookLibs: [], mcp: [], pipelines: [] });
const piHook = (id: string, event: string): Hook => ({
  ...parseHook(`id = "${id}"\ndescription = "d"\nevent = "${event}"\nmatch = []\ncontract = "block-on-exit-2"`, id),
  impl: 'export function evaluate() { return { block: false }; }',
  targets: ['pi'],
});
const extension = (id: string, event: string): string => emitPiHooks(setupOf([piHook(id, event)])).find((f) => f.path === `.pi/extensions/${id}/index.ts`)!.contents;

describe('payload de l\'extension pi : harnais déclaré', () => {
  test.each([['session-start'], ['stop'], ['session-end']])('%s : le payload porte `harness: "pi"`', (event) => {
    const c = extension(`h-${event}`, event);
    expect(c).toContain('const payload = {');
    expect(c).toContain('harness: "pi"');
  });
  test.each([['pre-tool'], ['post-tool'], ['prompt-submit']])('%s : payload inchangé (aucun champ `harness`)', (event) => {
    const c = extension(`h-${event}`, event);
    expect(c).not.toContain('harness:');
  });
});
