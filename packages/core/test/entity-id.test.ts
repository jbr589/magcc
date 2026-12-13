// Entity ids are validated at parse time (closed vocabulary: WARN + fall back, never a silent
// cast). An `id` declared in a front-matter / TOML source ends up in emitted file paths, in a
// shell command line and in a JavaScript identifier: a value like `../../../x` must never get
// there. Rule pinned here (independently of the implementation):
//   - a valid id is a STRING matching `^[a-z0-9][a-z0-9._-]*$`;
//   - an invalid declared id (bad string or non-string) → WARN quoting the raw value, fall back to
//     the file-derived `fallbackId` when that one is valid;
//   - if the fallback is invalid too, the pure parser THROWS `InvalidEntityIdError` (the CLI
//     catches it and drops the entity).
// The namespace import keeps each test red on its own while the symbols do not exist yet.
import { describe, test, expect } from 'bun:test';
import * as core from '@jbr589/core';

const { parseAgent, parseCommand, parseHook, parseMcp, parseGuardrail } = core;

// Hand-rolled console.warn spy (same approach as parse-lossy-validation.test.ts).
function spyOnWarn() {
  const calls: string[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => { calls.push(a.map(String).join(' ')); };
  return { calls, restore: () => { console.warn = orig; } };
}

/** Runs `fn` with `console.warn` captured; returns its value and the WARN lines. */
function withWarn<T>(fn: () => T): { value: T; warns: string[] } {
  const spy = spyOnWarn();
  try {
    return { value: fn(), warns: spy.calls };
  } finally {
    spy.restore();
  }
}

/** The error thrown by `fn`, or `undefined` when it does not throw. */
function thrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return undefined;
}

const agentMd = (idLine: string) => `---\n${idLine}\ndescription: "d"\ntier: standard\ncapabilities: [read]\n---\nbody`;
const commandMd = (idLine: string) => `---\n${idLine}\ndescription: "d"\ntier: standard\nargs: []\n---\nbody`;
const guardrailMd = (idLine: string) => `---\n${idLine}\nseverity: important\n---\nrule`;
const hookToml = (idLine: string) => `${idLine}\nevent = "pre-tool"\nmatch = ["shell"]\n`;
const mcpToml = (idLine: string) => `${idLine}\ntransport = "stdio"\ncommand = ["x"]\n`;

describe('isValidEntityId', () => {
  test.each(['reviewer', 'plan-run', 'a.b', '1abc', 'x_y'])('accepts %p', (id) => {
    expect(core.isValidEntityId(id)).toBe(true);
  });

  test.each(['../x', 'a/b', '..', '.a', '-a', 'A', 'a b', ''])('rejects the string %p', (id) => {
    expect(core.isValidEntityId(id)).toBe(false);
  });

  test('rejects non-strings (a YAML number or list must not slip through a RegExp coercion)', () => {
    expect(core.isValidEntityId(123)).toBe(false);
    expect(core.isValidEntityId(['a'])).toBe(false);
    expect(core.isValidEntityId(null)).toBe(false);
    expect(core.isValidEntityId(undefined)).toBe(false);
  });

  test('ENTITY_ID_RE is exported and is the rule above', () => {
    expect(core.ENTITY_ID_RE.test('reviewer')).toBe(true);
    expect(core.ENTITY_ID_RE.test('../x')).toBe(false);
  });
});

// One row per parser: how to feed it an `id` line, and how to read the resulting id.
const PARSERS: Array<{
  kind: string;
  run: (idLine: string, fallback: string) => { id: string };
}> = [
  { kind: 'agent', run: (l, f) => parseAgent(agentMd(l), f) },
  { kind: 'command', run: (l, f) => parseCommand(commandMd(l), f) },
  { kind: 'hook', run: (l, f) => parseHook(hookToml(l), f) },
  { kind: 'mcp server', run: (l, f) => parseMcp(mcpToml(l), f) },
  { kind: 'guardrail', run: (l, f) => parseGuardrail(guardrailMd(l), f) },
];

// TOML sources quote strings; YAML front-matter takes them bare. `123` is a number in both.
const idLine = (kind: string, raw: string) => (kind === 'hook' || kind === 'mcp server' ? `id = ${raw}` : `id: ${raw}`);
const quoted = (kind: string, s: string) => (kind === 'hook' || kind === 'mcp server' ? JSON.stringify(s) : s);

describe.each(PARSERS)('$kind parser', ({ kind, run }) => {
  test('a path-traversal id falls back to the file-derived id and WARNs quoting the raw value', () => {
    const { value, warns } = withWarn(() => run(idLine(kind, quoted(kind, '../../../escaped-marker')), 'safe'));
    expect(value.id).toBe('safe');
    expect(warns.some((w) => w.includes('../../../escaped-marker'))).toBe(true);
  });

  test('a non-string id (YAML/TOML number) falls back and WARNs', () => {
    const { value, warns } = withWarn(() => run(idLine(kind, '123'), 'safe'));
    expect(value.id).toBe('safe');
    expect(warns.some((w) => w.includes('123'))).toBe(true);
  });

  test('a valid declared id is kept, with no WARN', () => {
    const { value, warns } = withWarn(() => run(idLine(kind, quoted(kind, 'good-id.2')), 'safe'));
    expect(value.id).toBe('good-id.2');
    expect(warns).toEqual([]);
  });

  test('no declared id: the valid file-derived id is used, with no WARN', () => {
    const { value, warns } = withWarn(() => run('', 'from-file'));
    expect(value.id).toBe('from-file');
    expect(warns).toEqual([]);
  });

  test('invalid declared id AND invalid fallback: throws InvalidEntityIdError (never returns an invalid id)', () => {
    const err = thrown(() => run(idLine(kind, quoted(kind, '../x')), 'Bad Name'));
    expect(err).toBeInstanceOf(Error);
    expect(core.InvalidEntityIdError).toBeDefined();
    expect(err instanceof core.InvalidEntityIdError).toBe(true);
  });

  test('absent declared id AND invalid fallback: throws InvalidEntityIdError', () => {
    const err = thrown(() => run('', 'Bad Name'));
    expect(core.InvalidEntityIdError).toBeDefined();
    expect(err instanceof core.InvalidEntityIdError).toBe(true);
  });
});
