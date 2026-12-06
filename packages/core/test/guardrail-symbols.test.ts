// PURE extraction of the symbol/path candidates of a guardrail (§8.3): backticked tokens of the
// title/body, plus `applies_to`. Actual existence (I/O) is still tested on the CLI side
// (packages/cli/test/guardrail-symbols.test.ts).
import { test, expect } from 'bun:test';
import { guardrailSymbolCandidates, type Guardrail } from '@jbr589/core';

const g = (over: Partial<Guardrail> = {}): Guardrail => ({ id: 'demo', body: '', ...over });

test('extracts a PascalCase symbol and a function from the body', () => {
  const out = guardrailSymbolCandidates(g({
    body: 'Le `AppConfig` pilote `load_config()` au tick.',
  }));
  expect(out).toEqual([
    { kind: 'symbol', token: 'AppConfig', guardrailId: 'demo' },
    { kind: 'symbol', token: 'load_config()', guardrailId: 'demo' },
  ]);
});

test('extracts an ASCII constant (uppercase + underscore)', () => {
  const out = guardrailSymbolCandidates(g({ body: 'Never exceed `MAX_RETRIES` nor `SAVE_VERSION`.' }));
  expect(out.map((c) => c.token)).toEqual(['MAX_RETRIES', 'SAVE_VERSION']);
  expect(out.every((c) => c.kind === 'symbol')).toBe(true);
});

test('extracts a literal path as is (no glob)', () => {
  const out = guardrailSymbolCandidates(g({ body: 'See `src/zz.py` for the pattern.' }));
  expect(out).toEqual([{ kind: 'path', token: 'src/zz.py', guardrailId: 'demo' }]);
});

test('a glob is reduced to its prefix without `*`', () => {
  const out = guardrailSymbolCandidates(g({ body: 'Scope: `packages/core/**` and `src/*.rs`.' }));
  expect(out).toEqual([
    { kind: 'path', token: 'packages/core', guardrailId: 'demo' },
    { kind: 'path', token: 'src', guardrailId: 'demo' },
  ]);
});

test('dotted form A.b() split into its two parts', () => {
  const out = guardrailSymbolCandidates(g({ body: 'Appelle `Loader.load_config()` au nettoyage.' }));
  expect(out).toEqual([
    { kind: 'symbol', token: 'load_config()', guardrailId: 'demo' },
    { kind: 'symbol', token: 'Loader', guardrailId: 'demo' },
  ]);
});

test('applies_to is taken as a "path" candidate, without backticks', () => {
  const out = guardrailSymbolCandidates(g({ body: 'body.', applies_to: ['packages/core/**', 'setup/**'] }));
  expect(out).toEqual([
    { kind: 'path', token: 'packages/core', guardrailId: 'demo' },
    { kind: 'path', token: 'setup', guardrailId: 'demo' },
  ]);
});

test('title also scanned for backticks', () => {
  const out = guardrailSymbolCandidates(g({ title: 'Guard `JobBoard` consistent', body: 'neutral body.' }));
  expect(out).toEqual([{ kind: 'symbol', token: 'JobBoard', guardrailId: 'demo' }]);
});

test('ignores French words in backticks, accented forms and CLI flags', () => {
  const out = guardrailSymbolCandidates(g({
    body: 'On dit `héritage`, jamais `pour toi`, et surtout pas `--flag=valeur` ni `à moitié`.',
  }));
  expect(out).toEqual([]);
});

test('deduplicated: the same token cited twice comes out only once', () => {
  const out = guardrailSymbolCandidates(g({ body: 'Always `AppConfig`, again `AppConfig`.' }));
  expect(out).toEqual([{ kind: 'symbol', token: 'AppConfig', guardrailId: 'demo' }]);
});

test('idempotent: re-extracting from the same guardrail returns the same list', () => {
  const guardrail = g({
    body: 'Cite `Registry`, `MAX_RETRIES`, `bar_baz()`, `src/foo.py` et `packages/**`.',
    applies_to: ['docs/**'],
  });
  const first = guardrailSymbolCandidates(guardrail);
  const second = guardrailSymbolCandidates(guardrail);
  expect(second).toEqual(first);
});

test('deterministic sorted output: path before symbol, then alphabetical order of the token', () => {
  const out = guardrailSymbolCandidates(g({ body: 'Voir `ZZZ_TOP`, `src/a.py`, `AaaFirst`.' }));
  expect(out.map((c) => `${c.kind}:${c.token}`)).toEqual(['path:src/a.py', 'symbol:AaaFirst', 'symbol:ZZZ_TOP']);
});
