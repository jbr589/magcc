// Provenance label — an inherited entry of a composed base names a DECLARED LABEL in its
// "generated" header instead of a `setup/…` path that does not exist in the project (IR-SPEC §11bis).
// PURE: no disk I/O, everything is built in memory.
//
// The expected values are written in clear here, never imported from `src/`: they state the LAW
// (grammar of a label, what counts as "inherited", exact header and marker bytes), not the code.
// The modules are imported BY NAMESPACE and the first assertion of each behaviour test checks the
// symbol exists: the file always loads, a missing symbol is a red ASSERTION, never a load failure.
//
// Covered:
//   (a) `parseBaseLabel` — grammar, WARN + drop, never a cast;
//   (b) `composeSetups(base, overlay, layering?, label?)` — the map holds the INHERITED entries only
//       (b′ in layering mode, b″ through the downstream resolutions);
//   (c) `provenanceSource`, `guardrailsSource`, `renderGuardrailsBody`, `emitPipelineDriver` — exact text;
//   (d) `setupFeatureDemands` — one `provenance-label` demand per mapped entry that has an emitter file.
import { test, expect, describe } from 'bun:test';
import * as core from '@jbr589/core';
import type {
  SetupRaw, Setup, Agent, Command, Hook, Pipeline, Guardrail, ModelPolicy, McpServer, HookLib,
} from '@jbr589/core';

/** Manual `console.warn` spy (more reliable than bun:test's `spyOn` across sequential tests). */
function spyOnWarn() {
  const calls: string[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => { calls.push(a.map(String).join(' ')); };
  return { calls, restore: () => { console.warn = orig; } };
}

/** Runs `fn` with `console.warn` captured; always restores it. */
function withWarns<T>(fn: () => T): { result: T; warns: string[] } {
  const spy = spyOnWarn();
  try {
    const result = fn();
    return { result, warns: spy.calls };
  } finally {
    spy.restore();
  }
}

const POLICY: ModelPolicy = {
  default_provider: 'anthropic',
  tiers: { anthropic: { fast: 'claude-haiku-4-5', standard: 'claude-sonnet-5', deep: 'claude-opus-4-8' } },
};

function emptyRaw(overrides: Partial<SetupRaw> = {}): SetupRaw {
  return {
    agents: [], bases: [], commands: [], hooks: [], hookLibs: [], mcp: [], pipelines: [],
    policy: POLICY,
    ...overrides,
  };
}

function mkAgent(id: string, overrides: Partial<Agent> = {}): Agent {
  return {
    id, name: id, description: `agent ${id}`, tier: 'standard', capabilities: [],
    body: `body of ${id}`,
    ...overrides,
  };
}
function mkCommand(id: string): Command {
  return { id, description: `command ${id}`, args: [], body: `body of ${id}` };
}
function mkHook(id: string, overrides: Partial<Hook> = {}): Hook {
  return {
    id, description: `hook ${id}`, event: 'pre-tool', match: ['write'],
    contract: 'block-on-exit-2', impl: `// impl ${id}`,
    ...overrides,
  };
}
function mkPipeline(id: string, overrides: Partial<Pipeline> = {}): Pipeline {
  return { id, description: `pipeline ${id}`, state: {}, nodes: [], edges: [], ...overrides };
}
function mkGuardrail(id: string, overrides: Partial<Guardrail> = {}): Guardrail {
  return { id, body: `body of ${id}`, ...overrides };
}
const mkLib = (name: string): HookLib => ({ name, contents: `// ${name}` });
const mkMcp = (id: string): McpServer => ({ id, transport: 'stdio', command: ['node', `${id}.mjs`] });

// ── (a) parseBaseLabel ──────────────────────────────────────────────────────────────────────
describe('parseBaseLabel — a label is a short token, never a path', () => {
  const FIELD = 'proj/setup.toml: [setup] base_label';
  const expectedWarn = (value: unknown) =>
    `WARN: ${FIELD}: ${JSON.stringify(value)} is not a valid base label ` +
    `(1 to 64 characters from A-Z, a-z, 0-9, "_" and "-", starting and ending with a letter or a digit, no "--") ` +
    `— dropped; headers keep the default form.`;

  test('the validator is exported', () => {
    expect(typeof core.parseBaseLabel).toBe('function');
  });

  for (const valid of ['shared-base', 'base2', 'a', 'x_y', 'A-b_9', 'a'.repeat(64)]) {
    test(`a valid label is returned as is, with no WARN: ${valid.length > 20 ? '64 characters' : valid}`, () => {
      expect(typeof core.parseBaseLabel).toBe('function');
      const { result, warns } = withWarns(() => core.parseBaseLabel(valid, FIELD));
      expect(result).toBe(valid);
      expect(warns).toEqual([]);
    });
  }

  const invalid: Array<[string, unknown]> = [
    ['a number', 42],
    ['an array', ['shared-base']],
    ['an empty string', ''],
    ['a space', 'a b'],
    ['a slash', 'a/b'],
    ['a colon', 'a:b'],
    ['a double dash', 'a--b'],
    ['a leading dash', '-a'],
    ['a trailing dash', 'a-'],
    ['a leading underscore', '_a'],
    ['a dot', 'v0.3'],
    ['65 characters', 'a'.repeat(65)],
    ['a non-ASCII letter', 'café'],
  ];
  for (const [what, value] of invalid) {
    test(`an invalid label (${what}) is dropped with exactly one exact WARN`, () => {
      expect(typeof core.parseBaseLabel).toBe('function');
      const { result, warns } = withWarns(() => core.parseBaseLabel(value, FIELD));
      expect(result).toBeUndefined();
      expect(warns).toEqual([expectedWarn(value)]);
    });
  }
});

// ── (b) composeSetups — the provenance map ────────────────────────────────────────────────
/**
 * A base carrying every kind, and an overlay that: ADDs entries, REPLACEs some, refines one, and
 * reuses a base agent id for a command (a different kind: the agent stays inherited).
 */
function baseSetup(): SetupRaw {
  return emptyRaw({
    bases: [mkAgent('engineer', { body: '## Role\n\nGeneric role.' })],
    agents: [
      mkAgent('triage-agent'),
      mkAgent('shared-agent', { description: 'base version' }),
      mkAgent('twin'),
      mkAgent('scout-agent'),
    ],
    commands: [mkCommand('greet'), mkCommand('shared-command')],
    hooks: [mkHook('guard'), mkHook('shared-hook')],
    hookLibs: [mkLib('util.mjs')],
    mcp: [mkMcp('docs')],
    pipelines: [mkPipeline('flow'), mkPipeline('shared-flow')],
    memory: { guardrails: [mkGuardrail('base-rule'), mkGuardrail('shared-rule', { title: 'base version' })] },
  });
}
function overlaySetup(): SetupRaw {
  return emptyRaw({
    agents: [
      mkAgent('own-agent'),
      mkAgent('shared-agent', { description: 'overlay version' }),
      // refines a parent of bases/: its file is the overlay's, never "inherited"
      mkAgent('child-agent', { extends: 'engineer' }),
    ],
    commands: [
      mkCommand('own-command'),
      { ...mkCommand('shared-command'), description: 'overlay version' },
      mkCommand('twin'), // same id as the base AGENT "twin": a different kind
    ],
    hooks: [mkHook('own-hook'), mkHook('shared-hook', { description: 'overlay version' })],
    pipelines: [mkPipeline('own-flow'), mkPipeline('shared-flow', { description: 'overlay version' })],
    memory: { guardrails: [mkGuardrail('own-rule'), mkGuardrail('shared-rule', { title: 'overlay version' })] },
  });
}

/** The overlay of the layering tests: also refines a BASE agent (`scout-agent`), which the layering excludes. */
function layeredOverlaySetup(): SetupRaw {
  const o = overlaySetup();
  return { ...o, agents: [...o.agents, mkAgent('scout-child', { extends: 'scout-agent' })] };
}

/** The INHERITED entries of the fixture above (base entries, after `exclude`, not carried by the overlay for the same kind). */
const INHERITED_ALL = {
  'agent:scout-agent': 'shared-base',
  'agent:triage-agent': 'shared-base',
  'agent:twin': 'shared-base',
  'command:greet': 'shared-base',
  'guardrail:base-rule': 'shared-base',
  'hook:guard': 'shared-base',
  'pipeline:flow': 'shared-base',
};

describe('composeSetups(base, overlay, undefined, label) — the map holds the inherited entries only', () => {
  test('the map is exactly the inherited agents, commands, hooks, pipelines and guardrails of the base', () => {
    const { result } = withWarns(() => core.composeSetups(baseSetup(), overlaySetup(), undefined, 'shared-base'));
    expect(result.provenance).toEqual(INHERITED_ALL);
  });

  test('no REPLACE, ADD, refinement, hook lib or MCP server is in the map; an id reused by another kind stays inherited', () => {
    const { result } = withWarns(() => core.composeSetups(baseSetup(), overlaySetup(), undefined, 'shared-base'));
    const keys = Object.keys(result.provenance ?? {});
    expect(keys.length).toBeGreaterThan(0);
    for (const k of ['agent:shared-agent', 'agent:own-agent', 'agent:child-agent', 'command:shared-command',
      'command:own-command', 'hook:shared-hook', 'hook:own-hook', 'pipeline:shared-flow', 'pipeline:own-flow',
      'guardrail:shared-rule', 'guardrail:own-rule']) {
      expect(keys, k).not.toContain(k);
    }
    expect(keys.filter((k) => k.startsWith('hookLib:') || k.startsWith('mcp:'))).toEqual([]);
    expect(keys).toContain('agent:twin'); // the overlay COMMAND "twin" does not hide the base AGENT "twin"
  });

  test('every value of the map is the label', () => {
    const { result } = withWarns(() => core.composeSetups(baseSetup(), overlaySetup(), undefined, 'another-label'));
    expect(Object.keys(result.provenance ?? {}).length).toBeGreaterThan(0);
    expect(new Set(Object.values(result.provenance ?? {}))).toEqual(new Set(['another-label']));
  });

  test('without a label the field is ABSENT (never an empty object)', () => {
    const { result } = withWarns(() => core.composeSetups(baseSetup(), overlaySetup()));
    expect('provenance' in result).toBe(false);
    const { result: r2 } = withWarns(() => core.composeSetups(baseSetup(), overlaySetup(), undefined, undefined));
    expect('provenance' in r2).toBe(false);
  });

  test('a label but nothing inherited (hook libs and MCP servers only, or every entry replaced): field ABSENT', () => {
    const base = emptyRaw({
      agents: [mkAgent('shared-agent')],
      hookLibs: [mkLib('util.mjs')],
      mcp: [mkMcp('docs')],
    });
    const overlay = emptyRaw({ agents: [mkAgent('shared-agent', { description: 'overlay version' })] });
    const { result } = withWarns(() => core.composeSetups(base, overlay, undefined, 'shared-base'));
    expect(result.agents.map((a) => a.id)).toEqual(['shared-agent']);
    expect('provenance' in result).toBe(false);
  });

  test('the collections themselves are unchanged by the label (same merge as without it)', () => {
    const plain = withWarns(() => core.composeSetups(baseSetup(), overlaySetup())).result;
    const labelled = withWarns(() => core.composeSetups(baseSetup(), overlaySetup(), undefined, 'shared-base')).result;
    const { provenance: _p, ...rest } = labelled as SetupRaw & { provenance?: unknown };
    expect(Object.keys(labelled.provenance ?? {}).length).toBeGreaterThan(0);
    expect(rest).toEqual(plain);
  });
});

describe('composeSetups in layering mode (b′) — the map is relayed, excluded entries are absent', () => {
  const layering = {
    exclude: [
      { kind: 'agent' as const, id: 'scout-agent' },
      { kind: 'guardrail' as const, id: 'base-rule' },
      { kind: 'command' as const, id: 'greet' },
    ],
  };

  test('with a label: the map is present, minus the excluded entries, minus an overlay agent that extends a base agent', () => {
    const { result } = withWarns(() => core.composeSetups(baseSetup(), layeredOverlaySetup(), layering, 'shared-base'));
    expect(Object.keys(result.provenance ?? {})).not.toContain('agent:scout-child');
    expect(result.provenance).toEqual({
      'agent:triage-agent': 'shared-base',
      'agent:twin': 'shared-base',
      'hook:guard': 'shared-base',
      'pipeline:flow': 'shared-base',
    });
    // the layering result still carries its widened pool: the relay did not drop it
    expect(result.bases.map((b) => b.id)).toContain('scout-agent');
  });

  test('without a label: no map, and one WARN counts the inherited entries and names the first key', () => {
    const { result, warns } = withWarns(() => core.composeSetups(baseSetup(), layeredOverlaySetup(), layering));
    expect('provenance' in result).toBe(false);
    const noLabel = warns.filter((w) => w.includes('base label'));
    expect(noLabel).toEqual([
      'WARN: composition: no base label — inherited entries: 4 (first: "agent:triage-agent"); ' +
      'their "generated" header keeps the default "setup/" source, which names no file of this project — ' +
      'declare [setup] base_label.',
    ]);
  });

  test('with a label: no "no base label" WARN', () => {
    const { warns } = withWarns(() => core.composeSetups(baseSetup(), layeredOverlaySetup(), layering, 'shared-base'));
    expect(warns.filter((w) => w.includes('base label'))).toEqual([]);
  });

  test('no WARN when nothing is inherited (everything excluded or replaced), label or not', () => {
    const base = emptyRaw({ agents: [mkAgent('only-agent')] });
    const { warns } = withWarns(() => core.composeSetups(base, emptyRaw(), { exclude: [{ kind: 'agent', id: 'only-agent' }] }));
    expect(warns.filter((w) => w.includes('base label'))).toEqual([]);
  });

  test('simple composition without a label emits NO "base label" WARN (only layering is noisy)', () => {
    const { warns } = withWarns(() => core.composeSetups(baseSetup(), overlaySetup()));
    expect(warns.filter((w) => w.includes('base label') || w.includes('base_label'))).toEqual([]);
  });
});

describe('the map survives the downstream resolutions (b″)', () => {
  test('an inherited agent that extends a parent of bases/ keeps its key after resolveSetupInheritance', () => {
    const base = emptyRaw({
      bases: [mkAgent('engineer', { body: '## Role\n\nGeneric role.' })],
      agents: [mkAgent('refined-agent', { extends: 'engineer', body: '## Extra\n\nMore.' })],
    });
    const composed = core.composeSetups(base, emptyRaw(), undefined, 'shared-base');
    const resolved = core.resolveSetupInheritance(composed.agents, composed.bases);
    // the refinement really happened (the agent is now FLAT)…
    expect(resolved.find((a) => a.id === 'refined-agent')?.body).toContain('Generic role.');
    expect(resolved.find((a) => a.id === 'refined-agent')?.extends).toBeUndefined();
    // …and the entry is still mapped
    expect(composed.provenance).toEqual({ 'agent:refined-agent': 'shared-base' });
  });

  test('the map reaches the final Setup (spread of the composed result, then resolveMemoryKnowledge)', () => {
    const composed = core.composeSetups(baseSetup(), overlaySetup(), undefined, 'shared-base');
    const { bases: _b, ...flat } = composed;
    const agents = core.resolveSetupInheritance(composed.agents, composed.bases);
    const setup = core.resolveMemoryKnowledge({ ...flat, agents });
    expect(setup.provenance).toEqual(INHERITED_ALL);
  });
});

// ── (c) header and marker text ────────────────────────────────────────────────────────────
describe('provenanceSource — the source named by a "generated" header', () => {
  test('the helper is exported', () => {
    expect(typeof core.provenanceSource).toBe('function');
  });

  test('a mapped key gives "<label>:<path in the base>"', () => {
    expect(typeof core.provenanceSource).toBe('function');
    expect(core.provenanceSource({ 'agent:triage-agent': 'shared-base' }, 'agent:triage-agent', 'agents/triage-agent.md'))
      .toBe('shared-base:agents/triage-agent.md');
  });

  test('an unmapped key, a map without that key, or no map at all keeps the default "setup/<path>"', () => {
    expect(typeof core.provenanceSource).toBe('function');
    expect(core.provenanceSource({ 'agent:other': 'shared-base' }, 'agent:triage-agent', 'agents/triage-agent.md'))
      .toBe('setup/agents/triage-agent.md');
    expect(core.provenanceSource({}, 'agent:triage-agent', 'agents/triage-agent.md'))
      .toBe('setup/agents/triage-agent.md');
    expect(core.provenanceSource(undefined, 'agent:triage-agent', 'agents/triage-agent.md'))
      .toBe('setup/agents/triage-agent.md');
  });

  test('the kind is part of the key: a mapped agent does not label the command of the same id', () => {
    expect(typeof core.provenanceSource).toBe('function');
    expect(core.provenanceSource({ 'agent:twin': 'shared-base' }, 'command:twin', 'commands/twin.md'))
      .toBe('setup/commands/twin.md');
  });

  test('the header line built from it is the single-line form, per comment style', () => {
    expect(typeof core.provenanceSource).toBe('function');
    const src = core.provenanceSource({ 'agent:triage-agent': 'shared-base' }, 'agent:triage-agent', 'agents/triage-agent.md');
    expect(core.generatedHeaderFor(src, 'html'))
      .toBe('<!-- Generated from shared-base:agents/triage-agent.md — do not edit by hand. -->');
    expect(core.generatedHeaderFor(src, 'hash'))
      .toBe('# Generated from shared-base:agents/triage-agent.md — do not edit by hand.');
    expect(core.generatedHeaderFor(src, 'slash'))
      .toBe('// Generated from shared-base:agents/triage-agent.md — do not edit by hand.');
  });

  test('the historical header helper is untouched (default form, byte for byte)', () => {
    expect(core.generatedHeader('x', 'agents')).toBe('<!-- Generated from setup/agents/x.md — do not edit by hand. -->');
    expect(core.generatedHeader('x', 'commands')).toBe('<!-- Generated from setup/commands/x.md — do not edit by hand. -->');
  });
});

describe('guardrailsSource — the header of the (possibly mixed) guardrails file', () => {
  const own = mkGuardrail('own-rule');
  const inherited = mkGuardrail('base-rule');
  const inherited2 = mkGuardrail('other-base-rule');

  test('the helper is exported', () => {
    expect(typeof core.guardrailsSource).toBe('function');
  });

  test('no guardrail in the map (or no map): the default source', () => {
    expect(typeof core.guardrailsSource).toBe('function');
    expect(core.guardrailsSource([own, inherited], undefined)).toBe('setup/memory/guardrails/');
    expect(core.guardrailsSource([own, inherited], {})).toBe('setup/memory/guardrails/');
    expect(core.guardrailsSource([own], { 'guardrail:base-rule': 'shared-base' })).toBe('setup/memory/guardrails/');
  });

  test('every guardrail in the map: the label alone', () => {
    expect(typeof core.guardrailsSource).toBe('function');
    expect(core.guardrailsSource(
      [inherited, inherited2],
      { 'guardrail:base-rule': 'shared-base', 'guardrail:other-base-rule': 'shared-base' },
    )).toBe('shared-base:memory/guardrails/');
  });

  test('a mix: the project source first, then the label', () => {
    expect(typeof core.guardrailsSource).toBe('function');
    expect(core.guardrailsSource([own, inherited], { 'guardrail:base-rule': 'shared-base' }))
      .toBe('setup/memory/guardrails/ + shared-base:memory/guardrails/');
  });

  test('the header line of the mixed file', () => {
    expect(typeof core.guardrailsSource).toBe('function');
    const src = core.guardrailsSource([own, inherited], { 'guardrail:base-rule': 'shared-base' });
    expect(core.generatedHeaderFor(src, 'html'))
      .toBe('<!-- Generated from setup/memory/guardrails/ + shared-base:memory/guardrails/ — do not edit by hand. -->');
  });
});

describe('renderGuardrailsBody(guardrails, provenance) — one marker per inherited guardrail', () => {
  const own = mkGuardrail('a-own', { title: 'Own rule', severity: 'important', body: 'Own body.' });
  const inherited = mkGuardrail('b-base', {
    title: 'Base rule', severity: 'important', applies_to: ['**'], body: 'Base body.',
  });

  test('without a map the body is the historical one, byte for byte', () => {
    const expected =
      '## Own rule\n\n> severity: important\n\nOwn body.\n\n' +
      '## Base rule\n\n> severity: important · applies_to: **\n\nBase body.';
    expect(core.renderGuardrailsBody([inherited, own])).toBe(expected);
    expect(core.renderGuardrailsBody([inherited, own], undefined)).toBe(expected);
    expect(core.renderGuardrailsBody([inherited, own], {})).toBe(expected);
  });

  test('an inherited guardrail gets the marker glued to its "## " line, no blank line added; order and separators unchanged', () => {
    const body = core.renderGuardrailsBody([inherited, own], { 'guardrail:b-base': 'shared-base' });
    expect(body).toBe(
      '## Own rule\n\n> severity: important\n\nOwn body.\n\n' +
      '<!-- from shared-base:memory/guardrails/b-base.md -->\n' +
      '## Base rule\n\n> severity: important · applies_to: **\n\nBase body.',
    );
  });

  test('the marker opens the body when the inherited guardrail sorts first; the own one has none', () => {
    const first = mkGuardrail('0-first', { title: 'First', body: 'First body.' });
    const body = core.renderGuardrailsBody([own, first], { 'guardrail:0-first': 'shared-base' });
    expect(body).toBe(
      '<!-- from shared-base:memory/guardrails/0-first.md -->\n## First\n\nFirst body.\n\n' +
      '## Own rule\n\n> severity: important\n\nOwn body.',
    );
  });

  test('a guardrail without a title is marked and titled by its id', () => {
    const noTitle = mkGuardrail('no-title', { body: 'Body.' });
    expect(core.renderGuardrailsBody([noTitle], { 'guardrail:no-title': 'shared-base' }))
      .toBe('<!-- from shared-base:memory/guardrails/no-title.md -->\n## no-title\n\nBody.');
  });
});

describe('emitPipelineDriver(pipeline, provenance) — the driver header', () => {
  const flow = mkPipeline('flow', {
    nodes: [{ id: 'start', type: 'start' }, { id: 'end', type: 'end' }],
    edges: [{ from: 'start', to: 'end' }],
  });
  const sh = (files: core.EmittedFile[]) => files.find((f) => f.path === 'pipelines/flow.sh')!.contents;

  test('a mapped pipeline names the label on line 2 of the driver; the rest is unchanged', () => {
    const labelled = sh(core.emitPipelineDriver(flow, { 'pipeline:flow': 'shared-base' }));
    const plain = sh(core.emitPipelineDriver(flow));
    expect(labelled.split('\n')[1]).toBe('# Generated from shared-base:pipeline/flow.toml — do not edit by hand.');
    expect(plain.split('\n')[1]).toBe('# Generated from setup/pipeline/flow.toml — do not edit by hand.');
    expect(labelled.replace('shared-base:pipeline/flow.toml', 'setup/pipeline/flow.toml')).toBe(plain);
  });

  test('an unmapped pipeline (other key, or empty map) keeps the default header', () => {
    expect(sh(core.emitPipelineDriver(flow, { 'pipeline:other': 'shared-base' }))).toBe(sh(core.emitPipelineDriver(flow)));
    expect(sh(core.emitPipelineDriver(flow, {}))).toBe(sh(core.emitPipelineDriver(flow)));
  });

  test('the JSON driver carries no header and is identical with or without the map', () => {
    const json = (files: core.EmittedFile[]) => files.find((f) => f.path === 'pipelines/flow.json')!.contents;
    expect(json(core.emitPipelineDriver(flow, { 'pipeline:flow': 'shared-base' }))).toBe(json(core.emitPipelineDriver(flow)));
  });
});

// ── (d) setupFeatureDemands ───────────────────────────────────────────────────────────────
describe('setupFeatureDemands — one "provenance-label" demand per mapped entry that has an emitter file', () => {
  function labelled(provenance?: Record<string, string>): Setup {
    return {
      policy: POLICY,
      agents: [mkAgent('a')],
      commands: [mkCommand('c')],
      hooks: [mkHook('h', { targets: ['claude-code'] }), mkHook('free')],
      hookLibs: [],
      mcp: [],
      pipelines: [mkPipeline('p')],
      memory: { guardrails: [mkGuardrail('g')] },
      ...(provenance ? { provenance } : {}),
    };
  }
  const labelDemands = (s: Setup) => core.setupFeatureDemands(s).filter((d) => d.feature === 'provenance-label');

  test('one demand per agent, command, hook and guardrail key; the hook carries its targets; none for the pipeline', () => {
    const demands = labelDemands(labelled({
      'agent:a': 'shared-base', 'command:c': 'shared-base', 'hook:h': 'shared-base',
      'hook:free': 'shared-base', 'guardrail:g': 'shared-base', 'pipeline:p': 'shared-base',
    }));
    const bySource = new Map(demands.map((d) => [d.source, d]));
    expect([...bySource.keys()].sort()).toEqual(['agent "a"', 'command "c"', 'guardrail "g"', 'hook "free"', 'hook "h"']);
    expect(demands.length).toBe(5); // no duplicate
    expect(bySource.get('hook "h"')?.targets).toEqual(['claude-code']);
    for (const s of ['agent "a"', 'command "c"', 'guardrail "g"', 'hook "free"']) {
      expect(bySource.get(s)?.targets, s).toBeUndefined();
    }
  });

  test('a map restricted to some keys demands only those', () => {
    const demands = labelDemands(labelled({ 'agent:a': 'shared-base' }));
    expect(demands.map((d) => d.source)).toEqual(['agent "a"']);
  });

  test('a pipeline-only map demands nothing', () => {
    expect(labelDemands(labelled({ 'pipeline:p': 'shared-base' }))).toEqual([]);
  });

  test('no map: no demand (and the setup is otherwise untouched)', () => {
    expect(labelDemands(labelled())).toEqual([]);
    const withMap = core.setupFeatureDemands(labelled({ 'agent:a': 'shared-base' })).filter((d) => d.feature !== 'provenance-label');
    expect(withMap).toEqual(core.setupFeatureDemands(labelled()));
  });
});
