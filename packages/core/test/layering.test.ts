// Layering — `composeSetups(base, overlay, layering?)` (IR-SPEC §11bis.10).
// PURE: no disk I/O, everything is built in memory.
//
// Contract judged here (the LAW, not a constant):
//  - `exclude` removes entries of the BASE from the composed setup (every `kind` of the closed
//    vocabulary); an excluded AGENT stays a valid `extends` parent;
//  - `overrides` (even empty) switches on the STRICT mode: an undeclared REPLACE warns;
//  - the layering mode (3rd argument present) widens the `extends` pool to the base agents and
//    detects id collisions in that pool;
//  - without the 3rd argument, `composeSetups` behaves exactly as before (non-regression);
//  - `parseEntryRefs(values, field)` validates raw `<kind>:<id>` references (closed vocabulary,
//    WARN + drop, never a silent cast).
//
// Every judge fails ON AN ASSERTION: the new export is read through the namespace (a missing
// export is `undefined`, never a crash of the file).
import { test, expect, describe } from 'bun:test';
import * as core from '@jbr589/core';
import {
  composeSetups, resolveSetupInheritance, resolveInheritance, parseAgent,
  type SetupRaw, type Agent, type ModelPolicy, type McpServer,
  type Command, type Hook, type Pipeline,
} from '@jbr589/core';

// ─── Contract surface (written down for the implementation phase) ───────────────────────────
// EntryRef = { kind: EntryKind; id: string }; EntryKind = agent | command | hook | hookLib | mcp |
// pipeline | guardrail. Layering = { exclude: EntryRef[]; overrides?: EntryRef[] } (3rd argument).
// `overrides` PRESENT (even `[]`) = strict mode. `parseEntryRefs(values: unknown[], field: string)`.
interface EntryRef { kind: string; id: string }
interface Layering { exclude: EntryRef[]; overrides?: EntryRef[] }
type ComposeFn = (base: SetupRaw, overlay: SetupRaw, layering?: Layering) => SetupRaw;
const compose = composeSetups as unknown as ComposeFn;
const maybeParseEntryRefs = (core as unknown as {
  parseEntryRefs?: (values: unknown[], field: string) => EntryRef[];
}).parseEntryRefs;
/** Asserts the export exists first, so a missing export fails ON AN ASSERTION. */
function parseEntryRefs(values: unknown[], field: string): EntryRef[] {
  expect(typeof maybeParseEntryRefs).toBe('function');
  return maybeParseEntryRefs!(values, field);
}

/** `'agent:foo'` → `{ kind: 'agent', id: 'foo' }` (first colon splits; ids may carry dots). */
function ref(s: string): EntryRef {
  const i = s.indexOf(':');
  return { kind: s.slice(0, i), id: s.slice(i + 1) };
}
function layering(exclude: string[], overrides?: string[]): Layering {
  return { exclude: exclude.map(ref), ...(overrides ? { overrides: overrides.map(ref) } : {}) };
}

/** Manual `console.warn` spy (same as composition.test.ts / parse-policy.test.ts). */
function spyOnWarn() {
  const calls: string[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => { calls.push(a.map(String).join(' ')); };
  return { calls, restore: () => { console.warn = orig; } };
}

const POLICY: ModelPolicy = {
  default_provider: 'anthropic',
  tiers: { anthropic: { fast: 'm-fast', standard: 'm-standard', deep: 'm-deep' } },
};

function emptyRaw(overrides: Partial<SetupRaw> = {}): SetupRaw {
  return {
    agents: [], bases: [], commands: [], hooks: [], hookLibs: [], mcp: [], pipelines: [],
    policy: POLICY,
    ...overrides,
  };
}
function mkAgent(id: string, overrides: Partial<Agent> = {}): Agent {
  return { id, name: id, description: `agent ${id}`, tier: 'standard', capabilities: [], body: `body of ${id}`, ...overrides };
}
function mkCommand(id: string, overrides: Partial<Command> = {}): Command {
  return { id, description: `command ${id}`, args: [], body: `body of ${id}`, ...overrides };
}
function mkHook(id: string, overrides: Partial<Hook> = {}): Hook {
  return { id, description: `hook ${id}`, event: 'pre-tool', match: ['write'], contract: 'block-on-exit-2', impl: `// impl ${id}`, ...overrides };
}
function mkMcp(id: string, overrides: Partial<McpServer> = {}): McpServer {
  return { id, transport: 'stdio', command: ['node', `${id}.mjs`], ...overrides };
}
function mkPipeline(id: string, overrides: Partial<Pipeline> = {}): Pipeline {
  return { id, description: `pipeline ${id}`, state: {}, nodes: [], edges: [], ...overrides };
}

/** Compose then resolve `extends` on the merged pool: the full downstream the CLI runs. */
function composeAndResolve(base: SetupRaw, overlay: SetupRaw, l?: Layering) {
  const composed = compose(base, overlay, l);
  const resolved = resolveSetupInheritance(composed.agents, composed.bases);
  return { composed, resolved };
}

/**
 * Run `fn` with `console.warn` captured; always restores. The "no base label" WARN (layering
 * without `[setup] base_label`, IR-SPEC §11bis.11) is filtered out: it is judged in
 * `provenance-label.test.ts`; these judges are about exclusion, strict mode and the pool.
 */
function withWarns<T>(fn: () => T): { value: T; calls: string[] } {
  const { calls, restore } = spyOnWarn();
  try {
    const value = fn();
    return { value, calls: calls.filter((c) => !c.startsWith('WARN: composition: no base label')) };
  } finally {
    restore();
  }
}

/** Error message thrown by `fn`, or `undefined` if it did not throw (asserted on by the caller). */
function thrownMessage(fn: () => unknown): string | undefined {
  const { restore } = spyOnWarn();
  try {
    fn();
    return undefined;
  } catch (e) {
    return (e as Error).message;
  } finally {
    restore();
  }
}

// ─── One entry of every kind, tagged by side, to exercise each `kind` the same way ──────────
type Kind = 'agent' | 'command' | 'hook' | 'hookLib' | 'mcp' | 'pipeline' | 'guardrail';
const KINDS: { kind: Kind; id: string }[] = [
  { kind: 'agent', id: 'item' },
  { kind: 'command', id: 'item' },
  { kind: 'hook', id: 'item' },
  { kind: 'hookLib', id: 'item.mjs' },
  { kind: 'mcp', id: 'item' },
  { kind: 'pipeline', id: 'item' },
  { kind: 'guardrail', id: 'item' },
];

/** A setup holding exactly the given ids of one kind; `tag` makes the content differ per side. */
function rawWith(kind: Kind, ids: string[], tag: string): SetupRaw {
  switch (kind) {
    case 'agent': return emptyRaw({ agents: ids.map((i) => mkAgent(i, { description: tag })) });
    case 'command': return emptyRaw({ commands: ids.map((i) => mkCommand(i, { description: tag })) });
    case 'hook': return emptyRaw({ hooks: ids.map((i) => mkHook(i, { description: tag })) });
    case 'hookLib': return emptyRaw({ hookLibs: ids.map((i) => ({ name: i, contents: tag })) });
    case 'mcp': return emptyRaw({ mcp: ids.map((i) => mkMcp(i, { command: ['node', `${tag}.mjs`] })) });
    case 'pipeline': return emptyRaw({ pipelines: ids.map((i) => mkPipeline(i, { description: tag })) });
    case 'guardrail': return emptyRaw({ memory: { guardrails: ids.map((i) => ({ id: i, body: tag })) } });
  }
}
/** Ids (names for hookLibs) of one kind in a composed setup. */
function idsOf(s: SetupRaw, kind: Kind): string[] {
  switch (kind) {
    case 'agent': return s.agents.map((a) => a.id);
    case 'command': return s.commands.map((c) => c.id);
    case 'hook': return s.hooks.map((h) => h.id);
    case 'hookLib': return s.hookLibs.map((l) => l.name);
    case 'mcp': return s.mcp.map((m) => m.id);
    case 'pipeline': return s.pipelines.map((p) => p.id);
    case 'guardrail': return (s.memory?.guardrails ?? []).map((g) => g.id);
  }
}
/** A hook-lib name carries `.mjs`; the other kinds use the plain id. */
const second = (kind: Kind) => (kind === 'hookLib' ? 'other.mjs' : 'other');

// ─── J1 ───────────────────────────────────────────────────────────────────────────────────────
describe('J1 — an excluded agent is not emitted but stays a valid `extends` parent', () => {
  const scout = parseAgent(
    `---\nid: scout\ndescription: "Base scout"\ntier: fast\ncapabilities: [read]\n---\n` +
    `Base preamble.\n\n## Scope\n\nbase scope\n\n## Output\n\nbase output`,
    'scout',
  );
  const refined = parseAgent(
    `---\nid: refined\nextends: scout\ndescription: "Refined scout"\n---\n` +
    `## Output\n\nrefined output\n\n## Extra\n\nextra section`,
    'refined',
  );

  test('the excluded parent is absent from `agents` but present in the `extends` pool', () => {
    const { value: composed } = withWarns(() =>
      compose(emptyRaw({ agents: [scout] }), emptyRaw({ agents: [refined] }), layering(['agent:scout'])));
    expect(composed.agents.map((a) => a.id)).toEqual(['refined']);
    expect(composed.bases.map((b) => b.id)).toContain('scout');
  });

  test('the child is merged at the `## ` grain, exactly like an `extends` onto a local base', () => {
    const { value } = withWarns(() =>
      composeAndResolve(emptyRaw({ agents: [scout] }), emptyRaw({ agents: [refined] }), layering(['agent:scout'])));
    const child = value.resolved.find((a) => a.id === 'refined')!;
    expect(child).toBeDefined();
    expect(child.body).toBe(resolveInheritance(refined, scout).body); // the law: same merge as `extends`
    expect(child.body).toContain('Base preamble.'); // preamble inherited
    expect(child.body).toContain('base scope'); // section kept from the parent
    expect(child.body).toContain('refined output'); // section replaced by the child
    expect(child.body).not.toContain('base output');
    expect(child.body).toContain('extra section'); // section added by the child
    expect(child.extends).toBeUndefined(); // directive consumed
    expect(value.resolved.map((a) => a.id)).not.toContain('scout');
  });
});

// ─── J2 ───────────────────────────────────────────────────────────────────────────────────────
describe('J2 — `exclude` removes a base entry, for every kind of the closed vocabulary', () => {
  for (const { kind, id } of KINDS) {
    test(`${kind}:${id} is dropped, its sibling is kept, no WARN`, () => {
      const keep = second(kind);
      const base = rawWith(kind, [id, keep], 'base');
      const { value: composed, calls } = withWarns(() => compose(base, emptyRaw(), layering([`${kind}:${id}`])));
      expect(idsOf(composed, kind)).toEqual([keep]);
      expect(calls).toEqual([]);
    });
  }

  test('an exclusion leaves the other collections untouched', () => {
    const base = emptyRaw({ agents: [mkAgent('a')], commands: [mkCommand('a')], hooks: [mkHook('a')] });
    const { value: composed } = withWarns(() => compose(base, emptyRaw(), layering(['command:a'])));
    expect(composed.agents.map((a) => a.id)).toEqual(['a']);
    expect(composed.hooks.map((h) => h.id)).toEqual(['a']);
    expect(composed.commands).toEqual([]);
  });
});

// ─── J3 ───────────────────────────────────────────────────────────────────────────────────────
describe('J3 — a dead exclusion (absent from the base) warns', () => {
  for (const { kind, id } of KINDS) {
    test(`exclude ${kind}:${id} on a base that does not carry it → WARN naming the reference`, () => {
      const base = rawWith(kind, [second(kind)], 'base');
      const { value: composed, calls } = withWarns(() => compose(base, emptyRaw(), layering([`${kind}:${id}`])));
      expect(calls.some((c) => c.startsWith('WARN') && c.includes(`${kind}:${id}`))).toBe(true);
      expect(idsOf(composed, kind)).toEqual([second(kind)]); // nothing else removed
    });
  }

  test('a base without any memory: `guardrail:x` is dead too (no crash)', () => {
    const { calls } = withWarns(() => compose(emptyRaw(), emptyRaw(), layering(['guardrail:x'])));
    expect(calls.some((c) => c.includes('guardrail:x'))).toBe(true);
  });
});

// ─── J4 ───────────────────────────────────────────────────────────────────────────────────────
describe('J4 — an exclusion of an entry the overlay also declares warns; the overlay entry is kept', () => {
  for (const { kind, id } of KINDS) {
    test(`${kind}:${id}: declared on both sides + excluded → WARN, overlay entry kept`, () => {
      const base = rawWith(kind, [id], 'base');
      const overlay = rawWith(kind, [id], 'overlay');
      const { value: composed, calls } = withWarns(() => compose(base, overlay, layering([`${kind}:${id}`])));
      expect(calls.some((c) => c.startsWith('WARN') && c.includes(`${kind}:${id}`))).toBe(true);
      expect(calls.some((c) => c.includes('overrides'))).toBe(true); // tells where the REPLACE belongs
      expect(idsOf(composed, kind)).toEqual([id]); // the overlay entry survives
    });
  }

  test('the surviving entry is the OVERLAY one', () => {
    const base = rawWith('agent', ['item'], 'base');
    const overlay = rawWith('agent', ['item'], 'overlay');
    const { value: composed } = withWarns(() => compose(base, overlay, layering(['agent:item'])));
    expect(composed.agents[0].description).toBe('overlay');
  });
});

// ─── J5 ───────────────────────────────────────────────────────────────────────────────────────
describe('J5 — strict mode (`overrides` present, even empty): an undeclared REPLACE warns', () => {
  for (const { kind, id } of KINDS) {
    test(`${kind}:${id}: undeclared REPLACE → WARN naming the reference`, () => {
      const base = rawWith(kind, [id], 'base');
      const overlay = rawWith(kind, [id], 'overlay');
      const { calls } = withWarns(() => compose(base, overlay, layering([], [])));
      expect(calls.some((c) => c.startsWith('WARN') && c.includes(`${kind}:${id}`))).toBe(true);
    });

    test(`${kind}:${id}: declared REPLACE → silence, the overlay entry wins`, () => {
      const base = rawWith(kind, [id], 'base');
      const overlay = rawWith(kind, [id], 'overlay');
      const { value: composed, calls } = withWarns(() => compose(base, overlay, layering([], [`${kind}:${id}`])));
      expect(calls).toEqual([]);
      expect(idsOf(composed, kind)).toEqual([id]);
      const emitted = JSON.stringify({ ...composed, bases: [] }); // the widened pool is not emitted
      expect(emitted).toContain('overlay');
      expect(emitted).not.toMatch(/\bbase\b/); // the base tag is gone (whole word: `bases` is a key)
    });

    test(`${kind}:${id}: no \`overrides\` key (layering without strict mode) → silent REPLACE, as today`, () => {
      const base = rawWith(kind, [id], 'base');
      const overlay = rawWith(kind, [id], 'overlay');
      const { calls } = withWarns(() => compose(base, overlay, layering([])));
      expect(calls).toEqual([]);
    });
  }

  test('strict mode does not warn on an ADD (overlay-only id)', () => {
    const { calls } = withWarns(() =>
      compose(rawWith('agent', ['a'], 'base'), rawWith('agent', ['b'], 'overlay'), layering([], [])));
    expect(calls).toEqual([]);
  });

  test('a REPLACE of one id does not cover another undeclared REPLACE', () => {
    const base = emptyRaw({ agents: [mkAgent('a'), mkAgent('b')] });
    const overlay = emptyRaw({ agents: [mkAgent('a', { description: 'x' }), mkAgent('b', { description: 'y' })] });
    const { calls } = withWarns(() => compose(base, overlay, layering([], ['agent:a'])));
    expect(calls.some((c) => c.includes('agent:b'))).toBe(true);
    expect(calls.some((c) => c.includes('agent:a'))).toBe(false);
  });

  test('no 3rd argument: REPLACE stays silent (non-regression of the 0.1.x behaviour)', () => {
    const { calls } = withWarns(() => compose(rawWith('agent', ['a'], 'base'), rawWith('agent', ['a'], 'overlay')));
    expect(calls).toEqual([]);
  });
});

// ─── J6 ───────────────────────────────────────────────────────────────────────────────────────
describe('J6 — a dead `overrides` declaration warns', () => {
  test('id absent from the base (and from the overlay) → WARN', () => {
    const { calls } = withWarns(() =>
      compose(rawWith('agent', ['a'], 'base'), rawWith('agent', ['a'], 'overlay'), layering([], ['agent:ghost'])));
    expect(calls.some((c) => c.startsWith('WARN') && c.includes('agent:ghost'))).toBe(true);
  });

  test('id only on the overlay side (nothing to replace) → WARN', () => {
    const { calls } = withWarns(() =>
      compose(rawWith('agent', ['a'], 'base'), rawWith('agent', ['b'], 'overlay'), layering([], ['agent:b'])));
    expect(calls.some((c) => c.startsWith('WARN') && c.includes('agent:b'))).toBe(true);
  });

  test('id present in the base but not declared by the overlay → WARN', () => {
    const { calls } = withWarns(() =>
      compose(rawWith('agent', ['a'], 'base'), emptyRaw(), layering([], ['agent:a'])));
    expect(calls.some((c) => c.startsWith('WARN') && c.includes('agent:a'))).toBe(true);
  });

  for (const { kind, id } of KINDS) {
    test(`${kind}:${id}: dead declaration → WARN naming it`, () => {
      const { calls } = withWarns(() => compose(emptyRaw(), emptyRaw(), layering([], [`${kind}:${id}`])));
      expect(calls.some((c) => c.startsWith('WARN') && c.includes(`${kind}:${id}`))).toBe(true);
    });
  }
});

// ─── J7 ───────────────────────────────────────────────────────────────────────────────────────
describe('J7 — layering mode: an overlay agent can `extends` a NON-excluded base agent', () => {
  const generic = parseAgent(`---\nid: generic\ndescription: "Generic"\ntier: standard\n---\n## Role\n\nbase role`, 'generic');
  const special = parseAgent(`---\nid: special\nextends: generic\ndescription: "Special"\n---\n## Style\n\nspecial style`, 'special');

  test('both agents are emitted and the child is merged', () => {
    const { value } = withWarns(() =>
      composeAndResolve(emptyRaw({ agents: [generic] }), emptyRaw({ agents: [special] }), layering([])));
    expect(value.resolved.map((a) => a.id)).toEqual(['generic', 'special']);
    const child = value.resolved.find((a) => a.id === 'special')!;
    expect(child.body).toContain('base role');
    expect(child.body).toContain('special style');
  });
});

// ─── J8 ───────────────────────────────────────────────────────────────────────────────────────
describe('J8 — layering mode: an id collision in the widened `extends` pool', () => {
  const twinAgent = mkAgent('twin', { body: '## Role\n\nas an agent' });
  const twinBase = mkAgent('twin', { body: '## Role\n\nas a base' });
  const child = parseAgent(`---\nid: child\nextends: twin\ndescription: "Child"\n---\n## More\n\nmore`, 'child');
  const bystander = mkAgent('bystander');

  for (const side of ['base', 'overlay'] as const) {
    test(`a base agent vs a \`bases/\` entry of the ${side}, targeted by an \`extends\` → hard error naming both`, () => {
      const base = emptyRaw({ agents: [twinAgent], ...(side === 'base' ? { bases: [twinBase] } : {}) });
      const overlay = emptyRaw({ agents: [child], ...(side === 'overlay' ? { bases: [twinBase] } : {}) });
      const msg = thrownMessage(() => composeAndResolve(base, overlay, layering([])));
      expect(msg).toBeDefined();
      expect(msg).toContain('twin');
      expect(msg!.toLowerCase()).toContain('agent'); // the agent entry…
      expect(msg!.toLowerCase()).toMatch(/\bbases?\b/); // …and the `bases/` entry
    });

    test(`same collision (${side}), no \`extends\` targets it → NO error, a WARN naming the id, composition succeeds`, () => {
      const base = emptyRaw({ agents: [twinAgent], ...(side === 'base' ? { bases: [twinBase] } : {}) });
      const overlay = emptyRaw({ agents: [bystander], ...(side === 'overlay' ? { bases: [twinBase] } : {}) });
      const { value, calls } = withWarns(() => composeAndResolve(base, overlay, layering([])));
      expect(calls.some((c) => c.startsWith('WARN') && c.includes('twin'))).toBe(true);
      expect(value.resolved.map((a) => a.id).sort()).toEqual(['bystander', 'twin']);
    });
  }

  test('an excluded base agent still collides (the pool keeps excluded agents)', () => {
    const base = emptyRaw({ agents: [twinAgent], bases: [twinBase] });
    const { calls } = withWarns(() => compose(base, emptyRaw({ agents: [bystander] }), layering(['agent:twin'])));
    expect(calls.some((c) => c.startsWith('WARN') && c.includes('twin'))).toBe(true);
  });

  test('no collision → no WARN and no error', () => {
    const { calls } = withWarns(() =>
      composeAndResolve(emptyRaw({ agents: [twinAgent] }), emptyRaw({ agents: [bystander] }), layering([])));
    expect(calls).toEqual([]);
  });
});

// ─── J9 ───────────────────────────────────────────────────────────────────────────────────────
describe('J9 — a base agent that itself declares `extends` cannot be a parent (depth 1)', () => {
  test('hard depth error, not a "not found"', () => {
    const grand = mkAgent('grand', { body: '## G\n\ng' });
    const parent = parseAgent(`---\nid: parent\nextends: grand\ndescription: "Parent"\n---\n## P\n\np`, 'parent');
    const kid = parseAgent(`---\nid: kid\nextends: parent\ndescription: "Kid"\n---\n## K\n\nk`, 'kid');
    const msg = thrownMessage(() =>
      composeAndResolve(emptyRaw({ agents: [parent], bases: [grand] }), emptyRaw({ agents: [kid] }), layering([])));
    expect(msg).toBeDefined();
    expect(msg).toContain('parent');
    expect(msg!.toLowerCase()).toMatch(/depth|transitive/);
    expect(msg!.toLowerCase()).not.toContain('not found');
  });
});

// ─── J10 ──────────────────────────────────────────────────────────────────────────────────────
describe('J10 — an excluded hook lib still imported by an emitted hook is a hard error', () => {
  const lib = { name: 'session-key.mjs', contents: 'export const k = 1;' };
  const importing = mkHook('guard', { impl: "import { k } from './lib/session-key.mjs';\nexport const v = k;" });
  const plain = mkHook('plain');

  test('base hook imports the excluded lib → error naming the hook and the lib', () => {
    const msg = thrownMessage(() =>
      composeAndResolve(emptyRaw({ hooks: [importing], hookLibs: [lib] }), emptyRaw(), layering(['hookLib:session-key.mjs'])));
    expect(msg).toBeDefined();
    expect(msg).toContain('guard');
    expect(msg).toContain('session-key.mjs');
  });

  test('an OVERLAY hook importing the excluded lib is the same error', () => {
    const msg = thrownMessage(() =>
      composeAndResolve(emptyRaw({ hookLibs: [lib] }), emptyRaw({ hooks: [importing] }), layering(['hookLib:session-key.mjs'])));
    expect(msg).toBeDefined();
    expect(msg).toContain('guard');
    expect(msg).toContain('session-key.mjs');
  });

  test('excluded and not imported by any emitted hook → fine, the lib is gone', () => {
    const { value: composed } = withWarns(() =>
      compose(emptyRaw({ hooks: [plain], hookLibs: [lib] }), emptyRaw(), layering(['hookLib:session-key.mjs'])));
    expect(composed.hookLibs).toEqual([]);
    expect(composed.hooks.map((h) => h.id)).toEqual(['plain']);
  });

  test('the importing hook is excluded too → fine (no emitted hook imports the lib)', () => {
    const { value: composed } = withWarns(() =>
      compose(emptyRaw({ hooks: [importing], hookLibs: [lib] }), emptyRaw(),
        layering(['hook:guard', 'hookLib:session-key.mjs'])));
    expect(composed.hooks).toEqual([]);
    expect(composed.hookLibs).toEqual([]);
  });

  test('the lib is NOT excluded and imported → fine (the rule only covers excluded libs)', () => {
    const { value: composed } = withWarns(() =>
      compose(emptyRaw({ hooks: [importing], hookLibs: [lib] }), emptyRaw(), layering([])));
    expect(composed.hookLibs.map((l) => l.name)).toEqual(['session-key.mjs']);
  });
});

// ─── J11 ──────────────────────────────────────────────────────────────────────────────────────
describe('J11 — non-regression and determinism', () => {
  const baseAgent = mkAgent('helper', { body: '## Role\n\nas an agent' });
  const poolEntry = mkAgent('helper', { body: '## Role\n\nas a base' });
  const child = parseAgent(`---\nid: child\nextends: helper\ndescription: "Child"\n---\n## More\n\nmore`, 'child');

  test('(a) without 3rd argument: no base agent enters `bases`', () => {
    const { value: composed } = withWarns(() =>
      compose(emptyRaw({ agents: [baseAgent, mkAgent('other')] }), emptyRaw({ bases: [poolEntry] })));
    expect(composed.bases.map((b) => b.id)).toEqual(['helper']);
    expect(composed.bases[0].body).toContain('as a base'); // the `bases/` entry, never the agent
  });

  test('(a) without 3rd argument: an agent/`bases/` id collision neither throws nor warns', () => {
    const { value, calls } = withWarns(() =>
      composeAndResolve(emptyRaw({ agents: [baseAgent], bases: [poolEntry] }), emptyRaw({ agents: [child] })));
    expect(calls).toEqual([]);
    expect(value.resolved.find((a) => a.id === 'child')!.body).toContain('as a base');
  });

  test('(a) without 3rd argument: `extends` of a base AGENT is still "not found" (today\'s behaviour)', () => {
    const msg = thrownMessage(() => composeAndResolve(emptyRaw({ agents: [baseAgent] }), emptyRaw({ agents: [child] })));
    expect(msg).toBeDefined();
    expect(msg!).toContain('not found');
  });

  test('(b) `{ exclude: [] }` removes nothing and warns nothing: only the pool widens', () => {
    const base = emptyRaw({
      agents: [baseAgent, mkAgent('other')], commands: [mkCommand('c')], hooks: [mkHook('h')],
      hookLibs: [{ name: 'l.mjs', contents: 'x' }], mcp: [mkMcp('m')], pipelines: [mkPipeline('p')],
      memory: { guardrails: [{ id: 'g', body: 'g' }] },
    });
    const overlay = emptyRaw({ agents: [mkAgent('extra')] });
    const plain = withWarns(() => compose(base, overlay));
    const layered = withWarns(() => compose(base, overlay, layering([])));
    expect(layered.calls).toEqual([]);
    expect(layered.value.agents).toEqual(plain.value.agents);
    expect(layered.value.commands).toEqual(plain.value.commands);
    expect(layered.value.hooks).toEqual(plain.value.hooks);
    expect(layered.value.hookLibs).toEqual(plain.value.hookLibs);
    expect(layered.value.mcp).toEqual(plain.value.mcp);
    expect(layered.value.pipelines).toEqual(plain.value.pipelines);
    expect(layered.value.memory).toEqual(plain.value.memory);
    expect(layered.value.policy).toEqual(plain.value.policy);
    expect(plain.value.bases).toEqual([]);
    expect(layered.value.bases.map((b) => b.id)).toEqual(['helper', 'other']); // widened pool, base agents only
  });

  test('(c) the result does not depend on the order of the entries or of the references', () => {
    const agents = [mkAgent('a'), mkAgent('b'), mkAgent('c')];
    const cmds = [mkCommand('x'), mkCommand('y'), mkCommand('z')];
    const forward = layering(['agent:b', 'command:y'], ['agent:a']);
    const shuffled = layering(['command:y', 'agent:b'], ['agent:a']);
    const overlayAgents = [mkAgent('a', { description: 'overlay a' }), mkAgent('d')];
    const r1 = withWarns(() => compose(
      emptyRaw({ agents, commands: cmds }), emptyRaw({ agents: overlayAgents }), forward));
    const r2 = withWarns(() => compose(
      emptyRaw({ agents: [...agents].reverse(), commands: [...cmds].reverse() }),
      emptyRaw({ agents: [...overlayAgents].reverse() }), shuffled));
    expect(r2.value).toEqual(r1.value);
    expect(r1.value.agents.map((a) => a.id)).toEqual(['a', 'c', 'd']); // b excluded in both
    expect(r1.value.commands.map((c) => c.id)).toEqual(['x', 'z']);
    expect(r1.value.bases.map((b) => b.id)).toEqual(['a', 'b', 'c']); // the pool keeps the excluded one
    expect(r2.calls.sort()).toEqual(r1.calls.sort());
  });
});

// ─── J12 ──────────────────────────────────────────────────────────────────────────────────────
describe('J12 — `parseEntryRefs`: pure validation of raw `<kind>:<id>` references', () => {
  test('the function is exported by the core', () => {
    expect(typeof maybeParseEntryRefs).toBe('function');
  });

  test('every kind of the closed vocabulary is accepted, id kept verbatim (dots included)', () => {
    const raw = ['agent:a', 'command:b', 'hook:c', 'hookLib:marker-lib.mjs', 'mcp:d', 'pipeline:e', 'guardrail:f'];
    const { value, calls } = withWarns(() => parseEntryRefs(raw, '[setup] exclude'));
    expect(value).toEqual([
      { kind: 'agent', id: 'a' }, { kind: 'command', id: 'b' }, { kind: 'hook', id: 'c' },
      { kind: 'hookLib', id: 'marker-lib.mjs' }, { kind: 'mcp', id: 'd' },
      { kind: 'pipeline', id: 'e' }, { kind: 'guardrail', id: 'f' },
    ]);
    expect(calls).toEqual([]);
  });

  test('a kind outside the table (incl. knowledge and policy, never excludable) → WARN + dropped', () => {
    const bad = ['bogus:x', 'knowledge:x', 'policy:x', 'Agent:x'];
    const { value, calls } = withWarns(() => parseEntryRefs([...bad, 'agent:ok'], '[setup] exclude'));
    expect(value).toEqual([{ kind: 'agent', id: 'ok' }]);
    for (const b of bad) expect(calls.some((c) => c.startsWith('WARN') && c.includes(b)), b).toBe(true);
  });

  test('no colon, empty id, empty kind → WARN + dropped', () => {
    const bad = ['nocolon', 'agent:', ':x', ''];
    const { value, calls } = withWarns(() => parseEntryRefs([...bad, 'hook:ok'], '[setup] overrides'));
    expect(value).toEqual([{ kind: 'hook', id: 'ok' }]);
    expect(calls.filter((c) => c.startsWith('WARN')).length).toBe(bad.length);
    expect(calls.some((c) => c.includes('nocolon'))).toBe(true);
  });

  test('a non-string value → WARN + dropped (never cast)', () => {
    const { value, calls } = withWarns(() => parseEntryRefs([42, null, { kind: 'agent', id: 'x' }, ['agent:x'], true, 'agent:ok'], '[setup] exclude'));
    expect(value).toEqual([{ kind: 'agent', id: 'ok' }]);
    expect(calls.filter((c) => c.startsWith('WARN')).length).toBe(5);
  });

  test('a duplicate is de-duplicated, first occurrence order kept', () => {
    const { value } = withWarns(() => parseEntryRefs(['agent:b', 'agent:a', 'agent:b', 'agent:a', 'hook:b'], '[setup] exclude'));
    expect(value).toEqual([
      { kind: 'agent', id: 'b' }, { kind: 'agent', id: 'a' }, { kind: 'hook', id: 'b' },
    ]);
  });

  test('the WARN names the field, so the author finds the line', () => {
    const { calls } = withWarns(() => parseEntryRefs(['nope'], '[setup] overrides'));
    expect(calls.some((c) => c.includes('[setup] overrides'))).toBe(true);
  });

  test('an empty list is valid and silent', () => {
    const { value, calls } = withWarns(() => parseEntryRefs([], '[setup] overrides'));
    expect(value).toEqual([]);
    expect(calls).toEqual([]);
  });
});

// ─── J22 — pins of the current behaviour (gaps found in review) ───────────────────────
// Judged on the LAW, not on a constant: which delimiters make an import of an excluded lib
// "recognised", that a pattern built from a lib NAME matches that name literally, that one
// violation costs exactly one WARN, and that a reference with stray spaces is never taken in silence.

/** Does composing with `hookLib:<lib>` excluded refuse a hook whose impl is `impl`? */
function refusesImport(lib: string, impl: string): boolean {
  const base = emptyRaw({
    hooks: [mkHook('guard', { impl })],
    hookLibs: [{ name: lib, contents: 'export const k = 1;' }],
  });
  return thrownMessage(() => compose(base, emptyRaw(), layering([`hookLib:${lib}`]))) !== undefined;
}

describe('J22a — import delimiters of an excluded lib: matching quotes recognised, anything else not', () => {
  const LIB = 'shared.mjs';
  const QUOTES: [string, string][] = [['double', '"'], ['single', "'"], ['backtick', '`']];

  for (const [label, q] of QUOTES) {
    test(`a ${label}-quoted \`./lib/<name>\` is recognised → hard error`, () => {
      expect(refusesImport(LIB, `import { k } from ${q}./lib/${LIB}${q};`)).toBe(true);
    });
  }

  test('mixed delimiters (opening ", closing \') are NOT recognised → no error', () => {
    expect(refusesImport(LIB, `import { k } from "./lib/${LIB}';`)).toBe(false);
  });

  test('mixed delimiters (opening \', closing ") are NOT recognised → no error', () => {
    expect(refusesImport(LIB, `import { k } from './lib/${LIB}";`)).toBe(false);
  });

  test('an unquoted `./lib/<name>` (a comment, say) is NOT recognised → no error', () => {
    expect(refusesImport(LIB, `// see ./lib/${LIB} for details\nexport const v = 1;`)).toBe(false);
  });

  test('a recognised import is found anywhere in the impl, not only on the first line', () => {
    expect(refusesImport(LIB, `// header\n\nconst m = await import("./lib/${LIB}");\n`)).toBe(true);
  });

  test('a quoted import of ANOTHER lib name does not trip the exclusion', () => {
    expect(refusesImport(LIB, 'import { k } from "./lib/other.mjs";')).toBe(false);
  });
});

describe('J22b — the lib name is matched literally (regex metacharacters are escaped)', () => {
  /** Base carries the excluded `lib` and an UNRELATED kept lib `lookalike`; the hook imports only `imported`. */
  function refuses(lib: string, lookalike: string, imported: string): boolean {
    const base = emptyRaw({
      hooks: [mkHook('guard', { impl: `import { k } from "./lib/${imported}";` })],
      hookLibs: [{ name: lib, contents: 'a' }, { name: lookalike, contents: 'b' }],
    });
    return thrownMessage(() => compose(base, emptyRaw(), layering([`hookLib:${lib}`]))) !== undefined;
  }

  test('`+` is literal: excluding `a+b.mjs` does not trip on an import of `aab.mjs`', () => {
    expect(refuses('a+b.mjs', 'aab.mjs', 'aab.mjs')).toBe(false);
  });

  test('`+` is literal: an import of the real `a+b.mjs` IS still refused', () => {
    expect(refuses('a+b.mjs', 'aab.mjs', 'a+b.mjs')).toBe(true);
  });

  test('`.` is literal: excluding `a.b` does not trip on an import of `axb`', () => {
    expect(refuses('a.b', 'axb', 'axb')).toBe(false);
  });

  test('`.` is literal: an import of the real `a.b` IS still refused', () => {
    expect(refuses('a.b', 'axb', 'a.b')).toBe(true);
  });

  test('other metacharacters stay literal: `(x)|y.mjs`, `[z]*.mjs`', () => {
    expect(refuses('(x)|y.mjs', 'y.mjs', 'y.mjs')).toBe(false);
    expect(refuses('(x)|y.mjs', 'y.mjs', '(x)|y.mjs')).toBe(true);
    expect(refuses('[z]*.mjs', 'z.mjs', 'z.mjs')).toBe(false);
    expect(refuses('[z]*.mjs', 'z.mjs', '[z]*.mjs')).toBe(true);
  });
});

describe('J22c — one violation costs exactly ONE WARN (no duplicate, no extra line)', () => {
  for (const { kind, id } of KINDS) {
    test(`dead exclusion ${kind}:${id} → exactly one WARN`, () => {
      const base = rawWith(kind, [second(kind)], 'base');
      const { calls } = withWarns(() => compose(base, emptyRaw(), layering([`${kind}:${id}`])));
      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain(`${kind}:${id}`);
    });
  }

  test('exclusion of an entry the overlay also declares → exactly one WARN', () => {
    const { calls } = withWarns(() =>
      compose(rawWith('agent', ['x'], 'base'), rawWith('agent', ['x'], 'overlay'), layering(['agent:x'])));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('agent:x');
  });

  test('undeclared REPLACE in strict mode → exactly one WARN', () => {
    const { calls } = withWarns(() =>
      compose(rawWith('agent', ['x'], 'base'), rawWith('agent', ['x'], 'overlay'), layering([], [])));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('agent:x');
  });

  test('dead override (three shapes) → exactly one WARN each', () => {
    const shapes: [string, SetupRaw, SetupRaw][] = [
      ['neither side', emptyRaw(), emptyRaw()],
      ['overlay only', emptyRaw(), rawWith('agent', ['x'], 'overlay')],
      ['base only', rawWith('agent', ['x'], 'base'), emptyRaw()],
    ];
    for (const [label, b, o] of shapes) {
      const { calls } = withWarns(() => compose(b, o, layering([], ['agent:x'])));
      expect({ label, n: calls.length }).toEqual({ label, n: 1 });
      expect(calls[0]).toContain('agent:x');
    }
  });

  test('declared REPLACE + valid exclusion → zero WARN', () => {
    const base = emptyRaw({ agents: [mkAgent('x'), mkAgent('y')] });
    const overlay = emptyRaw({ agents: [mkAgent('x', { description: 'overlay' })] });
    const { calls } = withWarns(() => compose(base, overlay, layering(['agent:y'], ['agent:x'])));
    expect(calls).toEqual([]);
  });

  test('id collision in the extends pool, not targeted → exactly one WARN', () => {
    const base = emptyRaw({ agents: [mkAgent('twin')], bases: [mkAgent('twin')] });
    const { calls } = withWarns(() => compose(base, emptyRaw({ agents: [mkAgent('other')] }), layering([])));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('twin');
  });

  test('parseEntryRefs: each malformed reference → exactly one WARN, each valid one → none', () => {
    const bad = ['nope', 'agent:', ':x', 'bogus:x', 42];
    for (const v of bad) {
      const { calls, value } = withWarns(() => parseEntryRefs([v], 'f'));
      expect({ v, n: calls.length }).toEqual({ v, n: 1 });
      expect(value).toEqual([]);
    }
    const { calls } = withWarns(() => parseEntryRefs(['agent:a', 'hookLib:b.mjs', 'agent:a'], 'f'));
    expect(calls).toEqual([]);
  });
});

describe('J22d — a `<kind>:<id>` reference with stray spaces is never accepted in silence', () => {
  test('a space before the kind (" agent:x") → exactly one WARN, dropped', () => {
    const { value, calls } = withWarns(() => parseEntryRefs([' agent:x'], '[setup] exclude'));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('[setup] exclude');
    expect(value).toEqual([]);
  });

  test('a space before the colon ("agent :x") → exactly one WARN, dropped', () => {
    const { value, calls } = withWarns(() => parseEntryRefs(['agent :x'], '[setup] exclude'));
    expect(calls).toHaveLength(1);
    expect(value).toEqual([]);
  });

  for (const spaced of ['agent: x', 'agent:x ']) {
    test(`${JSON.stringify(spaced)} cannot silently exclude (or silently miss) the base agent "x": one WARN end to end`, () => {
      const base = emptyRaw({ agents: [mkAgent('x'), mkAgent('y')] });
      const { value: composed, calls } = withWarns(() => {
        const refs = parseEntryRefs([spaced], '[setup] exclude');
        return compose(base, emptyRaw(), { exclude: refs });
      });
      // Either the parser drops it (unknown / malformed) or the composition reports a dead
      // exclusion — exactly one WARN in all cases, and the entry `x` is not removed by a typo.
      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain('x');
      expect(composed.agents.map((a) => a.id).sort()).toEqual(['x', 'y']);
    });
  }
});
