// composeSetups — composition of base ⊕ overlay setups (IR-SPEC §11bis).
// PURE: no disk I/O — everything is built in memory (no readFileSync).
// Covers the §11bis.2/§11bis.3 table: ADD, OVERRIDE REPLACE, OVERRIDE via
// cross-setup `extends` (compose THEN resolveSetupInheritance on the merged
// `bases` pool — fine-grained, section-level refinement), `policy` override
// (default_provider + one tier key), `policy` inheritance (overlay without
// policy → base verbatim), determinism/idempotence, WARN (byte-identical
// override) and hard ERROR (`extends` not found in the merged pool), and the
// post-compose `memory.knowledge` fold (exactly once + collision detected
// downstream).
import { test, expect, describe } from 'bun:test';
import {
  composeSetups, resolveSetupInheritance, resolveMemoryKnowledge, parseAgent,
  type SetupRaw, type Agent, type ModelPolicy, type McpServer,
  type Command, type Hook, type Pipeline,
} from '@jbr589/core';

/** Manual `console.warn` spy (cf. packages/cli/test/compiler-mappings.test.ts: more
 *  reliable here than bun:test's `spyOn(console,'warn')` across sequential tests). */
function spyOnWarn() {
  const calls: string[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => { calls.push(a.map(String).join(' ')); };
  return { calls, restore: () => { console.warn = orig; } };
}

const BASE_POLICY: ModelPolicy = {
  default_provider: 'anthropic',
  tiers: { anthropic: { fast: 'claude-haiku-4-5', standard: 'claude-sonnet-5', deep: 'claude-opus-4-8' } },
};

/** Empty `SetupRaw` (every collection `[]`, default policy) — the common core
 *  reused by each case, overridden by `overrides` (spread). */
function emptyRaw(overrides: Partial<SetupRaw> = {}): SetupRaw {
  return {
    agents: [], bases: [], commands: [], hooks: [], hookLibs: [], mcp: [], pipelines: [],
    policy: BASE_POLICY,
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

function mkCommand(id: string, overrides: Partial<Command> = {}): Command {
  return { id, description: `command ${id}`, args: [], body: `body of ${id}`, ...overrides };
}

function mkHook(id: string, overrides: Partial<Hook> = {}): Hook {
  return {
    id, description: `hook ${id}`, event: 'pre-tool', match: ['write'],
    contract: 'block-on-exit-2', impl: `// impl ${id}`,
    ...overrides,
  };
}

function mkMcpServer(id: string, overrides: Partial<McpServer> = {}): McpServer {
  return { id, transport: 'stdio', command: ['node', `${id}.mjs`], ...overrides };
}

function mkPipeline(id: string, overrides: Partial<Pipeline> = {}): Pipeline {
  return { id, description: `pipeline ${id}`, state: {}, nodes: [], edges: [], ...overrides };
}

describe('composeSetups — grain collection (§11bis.1/.2)', () => {
  test('ADD: new overlay id → added, base kept, output sorted by id', () => {
    const base = emptyRaw({ agents: [mkAgent('reviewer-agent')] });
    const overlay = emptyRaw({ agents: [mkAgent('docwriter-agent')] });
    const composed = composeSetups(base, overlay);
    expect(composed.agents.map((a) => a.id)).toEqual(['docwriter-agent', 'reviewer-agent']);
  });

  test('OVERRIDE REPLACE: id on both sides, overlay wins (different content → silent)', () => {
    const { calls, restore } = spyOnWarn();
    const base = emptyRaw({ agents: [mkAgent('engineer-agent', { description: 'base' })] });
    const overlay = emptyRaw({ agents: [mkAgent('engineer-agent', { description: 'overlay' })] });
    const composed = composeSetups(base, overlay);
    restore();
    expect(composed.agents).toHaveLength(1);
    expect(composed.agents[0].description).toBe('overlay');
    expect(calls).toHaveLength(0); // legal, silent REPLACE (§11bis.3): substantially different content
  });

  test('hookLibs merge by `name` (not `id`, §11bis.2)', () => {
    const base = emptyRaw({ hookLibs: [{ name: 'session-key.mjs', contents: 'base' }] });
    const overlay = emptyRaw({
      hookLibs: [{ name: 'session-key.mjs', contents: 'overlay' }, { name: 'other.mjs', contents: 'x' }],
    });
    const composed = composeSetups(base, overlay);
    expect(composed.hookLibs.map((l) => l.name)).toEqual(['other.mjs', 'session-key.mjs']);
    expect(composed.hookLibs.find((l) => l.name === 'session-key.mjs')?.contents).toBe('overlay');
  });

  test('OVERRIDE via cross-setup `extends`: compose THEN resolveSetupInheritance on the merged `bases` pool', () => {
    // Base: a generic role in `bases/` (never in `agents/`), with a role section.
    const base = emptyRaw({
      bases: [mkAgent('engineer', { body: '## Role\n\nGeneric engineer, quality-oriented.' })],
    });
    // Overlay: a CONCRETE agent that `extends: engineer` (the base of the BASE setup — not
    // its own) and only adds a section. Composing an already-resolved `Setup` would make this
    // `extends` fail (base "engineer" missing from the overlay's local `bases/`, break (a) §11bis.5).
    const overlayMd = `---
id: engineer-agent
extends: engineer
description: "Personal engineer"
---
## Style

Direct tone, no waffle.`;
    const overlay = emptyRaw({ agents: [parseAgent(overlayMd, 'engineer-agent')] });

    const composed = composeSetups(base, overlay);
    // compose alone does NOT resolve extends: the composed agent still carries it.
    expect(composed.agents.find((a) => a.id === 'engineer-agent')?.extends).toBe('engineer');
    expect(composed.bases.map((b) => b.id)).toEqual(['engineer']);

    // DOWNSTREAM resolution, on the MERGED `bases` pool: cross-setup refinement works.
    const resolved = resolveSetupInheritance(composed.agents, composed.bases);
    const engineer = resolved.find((a) => a.id === 'engineer-agent')!;
    expect(engineer.description).toBe('Personal engineer');
    expect(engineer.body).toContain('## Role'); // inherited from the base (INHERIT, section absent on the overlay side)
    expect(engineer.body).toContain('## Style'); // added by the overlay (APPEND)
    expect(engineer.extends).toBeUndefined(); // directive consumed by the resolution
  });

  test('agent inheritance: "effort" is a SCALAR REPLACEMENT (not the tier rule) — child without effort inherits, with effort wins, "inherit" included', () => {
    const baseWithEffort = emptyRaw({ bases: [mkAgent('generic-base', { effort: 'high' })] });

    // (a) child WITHOUT an "effort" field → inherits it as is from the base.
    const childInherits = parseAgent(
      `---\nid: child-a\nextends: generic-base\n---\nchild body`, 'child-a',
    );
    const composedA = composeSetups(baseWithEffort, emptyRaw({ agents: [childInherits] }));
    const resolvedA = resolveSetupInheritance(composedA.agents, composedA.bases);
    expect(resolvedA.find((a) => a.id === 'child-a')?.effort).toBe('high');

    // (b) child declaring "effort: max" → the child wins (scalar replacement).
    const childOverrides = parseAgent(
      `---\nid: child-b\nextends: generic-base\neffort: max\n---\nchild body`, 'child-b',
    );
    const composedB = composeSetups(baseWithEffort, emptyRaw({ agents: [childOverrides] }));
    const resolvedB = resolveSetupInheritance(composedB.agents, composedB.bases);
    expect(resolvedB.find((a) => a.id === 'child-b')?.effort).toBe('max');

    // (c) child declaring "effort: inherit" → this token also REPLACES (it does NOT fall back
    // to the base's "high" effort): it is resolveEffort, downstream, that turns this
    // "inherit" into an absent emitted field — resolveInheritance itself ONLY
    // does a scalar replacement as soon as the field is declared.
    const childCancels = parseAgent(
      `---\nid: child-c\nextends: generic-base\neffort: inherit\n---\nchild body`, 'child-c',
    );
    const composedC = composeSetups(baseWithEffort, emptyRaw({ agents: [childCancels] }));
    const resolvedC = resolveSetupInheritance(composedC.agents, composedC.bases);
    expect(resolvedC.find((a) => a.id === 'child-c')?.effort).toBe('inherit');
  });
});

describe('composeSetups — ADD × OVERRIDE matrix across several entity types (§11bis.2)', () => {
  // The previous tests cover `agents` (ADD/REPLACE) and `hookLibs` (merge by `name`).
  // Here: the same table (silent ADD, silent OVERRIDE REPLACE when substantially
  // different) replayed on `commands`, `hooks`, `mcp`, `pipelines` — each via `mergeByKey`
  // but with one code PATH per collection (each `keyOf` has its own `id` key).
  test('commands: ADD (overlay only) + OVERRIDE REPLACE (different content, silent)', () => {
    const { calls, restore } = spyOnWarn();
    const base = emptyRaw({ commands: [mkCommand('idea', { description: 'base idea' }), mkCommand('plan-action')] });
    const overlay = emptyRaw({ commands: [mkCommand('idea', { description: 'overlay idea' }), mkCommand('review-pr')] });
    const composed = composeSetups(base, overlay);
    restore();
    expect(composed.commands.map((c) => c.id)).toEqual(['idea', 'plan-action', 'review-pr']);
    expect(composed.commands.find((c) => c.id === 'idea')?.description).toBe('overlay idea');
    expect(calls).toHaveLength(0);
  });

  test('hooks: ADD (overlay only) + OVERRIDE REPLACE (different event, silent)', () => {
    const { calls, restore } = spyOnWarn();
    const base = emptyRaw({ hooks: [mkHook('check-encoding'), mkHook('audit-log')] });
    const overlay = emptyRaw({ hooks: [mkHook('check-encoding', { event: 'post-tool' }), mkHook('perso-guard')] });
    const composed = composeSetups(base, overlay);
    restore();
    expect(composed.hooks.map((h) => h.id)).toEqual(['audit-log', 'check-encoding', 'perso-guard']);
    expect(composed.hooks.find((h) => h.id === 'check-encoding')?.event).toBe('post-tool');
    expect(calls).toHaveLength(0);
  });

  test('mcp: ADD (overlay only) + OVERRIDE REPLACE (different transport, silent)', () => {
    const { calls, restore } = spyOnWarn();
    const base = emptyRaw({ mcp: [mkMcpServer('knowledge'), mkMcpServer('search')] });
    const overlay = emptyRaw({
      mcp: [mkMcpServer('knowledge', { transport: 'http', url: 'https://exemple.invalid', command: undefined }), mkMcpServer('extra')],
    });
    const composed = composeSetups(base, overlay);
    restore();
    expect(composed.mcp.map((s) => s.id)).toEqual(['extra', 'knowledge', 'search']);
    expect(composed.mcp.find((s) => s.id === 'knowledge')?.transport).toBe('http');
    expect(calls).toHaveLength(0);
  });

  test('pipelines: ADD (overlay only) + OVERRIDE REPLACE (different description, silent)', () => {
    const { calls, restore } = spyOnWarn();
    const base = emptyRaw({ pipelines: [mkPipeline('plan-run', { description: 'base plan-run' }), mkPipeline('pre-mr')] });
    const overlay = emptyRaw({ pipelines: [mkPipeline('plan-run', { description: 'overlay plan-run' }), mkPipeline('release')] });
    const composed = composeSetups(base, overlay);
    restore();
    expect(composed.pipelines.map((f) => f.id)).toEqual(['plan-run', 'pre-mr', 'release']);
    expect(composed.pipelines.find((f) => f.id === 'plan-run')?.description).toBe('overlay plan-run');
    expect(calls).toHaveLength(0);
  });
});

describe('composeSetups — policy (§11bis.2, key-by-key merge, never a wholesale REPLACE)', () => {
  test('override: default_provider + a single tier key, the rest inherited from the base', () => {
    const base = emptyRaw({
      policy: {
        default_provider: 'anthropic',
        tiers: { anthropic: { fast: 'haiku', standard: 'sonnet', deep: 'opus' } },
        fallbacks: { anthropic: { deep: 'standard' } },
      },
    });
    const overlay = emptyRaw({
      policy: {
        default_provider: 'openai',
        tiers: { anthropic: { fast: 'haiku-perso' } },
      } as ModelPolicy,
    });
    const composed = composeSetups(base, overlay);
    expect(composed.policy.default_provider).toBe('openai'); // overlay overrides
    expect(composed.policy.tiers.anthropic).toEqual({ fast: 'haiku-perso', standard: 'sonnet', deep: 'opus' });
    expect(composed.policy.fallbacks?.anthropic).toEqual({ deep: 'standard' }); // kept (overlay declares none)
  });

  test('inheritance: overlay WITHOUT model-policy.toml (empty tiers, default_provider not declared) → base VERBATIM', () => {
    const base = emptyRaw({ policy: BASE_POLICY });
    const overlayNoPolicy = { default_provider: undefined, tiers: {} } as unknown as ModelPolicy;
    const overlay = emptyRaw({ policy: overlayNoPolicy });
    const composed = composeSetups(base, overlay);
    expect(composed.policy).toEqual(BASE_POLICY);
  });
});

describe('composeSetups — multi-provider policy (tiers AND fallbacks of TWO providers, §11bis.2)', () => {
  test('overlay overrides one provider, leaves a second INTACT, adds a third (tiers + fallbacks)', () => {
    const base = emptyRaw({
      policy: {
        default_provider: 'anthropic',
        tiers: {
          anthropic: { fast: 'haiku', standard: 'sonnet', deep: 'opus' },
          'github-copilot': { fast: 'gh-haiku', standard: 'gh-sonnet', deep: 'gh-opus' },
        },
        fallbacks: {
          anthropic: { deep: 'standard' },
          'github-copilot': { deep: 'standard' },
        },
      },
    });
    const overlay = emptyRaw({
      policy: {
        tiers: {
          anthropic: { standard: 'sonnet-perso' }, // overrides ONE key of an existing provider
          openai: { fast: 'gpt-mini', standard: 'gpt-standard' }, // NEW provider
        },
        fallbacks: {
          openai: { deep: 'standard' }, // fallback of a new provider
        },
      } as ModelPolicy,
    });
    const composed = composeSetups(base, overlay);
    // anthropic: fast/deep inherited from the base, standard overridden by the overlay.
    expect(composed.policy.tiers.anthropic).toEqual({ fast: 'haiku', standard: 'sonnet-perso', deep: 'opus' });
    // github-copilot: the overlay does not mention it → kept VERBATIM.
    expect(composed.policy.tiers['github-copilot']).toEqual({ fast: 'gh-haiku', standard: 'gh-sonnet', deep: 'gh-opus' });
    // openai: an entirely new provider → added as is.
    expect(composed.policy.tiers.openai).toEqual({ fast: 'gpt-mini', standard: 'gpt-standard' });
    // fallbacks: both base providers survive, the overlay's is added.
    expect(composed.policy.fallbacks).toEqual({
      anthropic: { deep: 'standard' },
      'github-copilot': { deep: 'standard' },
      openai: { deep: 'standard' },
    });
  });

  test('key-by-key fallback on the SAME provider: overlay adds a key without overwriting the one already present', () => {
    const base = emptyRaw({
      policy: {
        default_provider: 'anthropic',
        tiers: { anthropic: { fast: 'haiku', standard: 'sonnet' } },
        fallbacks: { anthropic: { deep: 'standard' } },
      },
    });
    const overlay = emptyRaw({
      policy: { tiers: {}, fallbacks: { anthropic: { fast: 'standard' } } } as ModelPolicy,
    });
    const composed = composeSetups(base, overlay);
    expect(composed.policy.fallbacks?.anthropic).toEqual({ deep: 'standard', fast: 'standard' });
  });
});

describe('composeSetups — policy.efforts (§5.1, merged EXACTLY like fallbacks)', () => {
  test('overlay adds a tier key without overwriting the one already present, on a shared provider', () => {
    const base = emptyRaw({
      policy: {
        default_provider: 'anthropic',
        tiers: { anthropic: { fast: 'haiku', standard: 'sonnet', deep: 'opus' } },
        efforts: { anthropic: { standard: 'high' } },
      },
    });
    const overlay = emptyRaw({
      policy: { tiers: {}, efforts: { anthropic: { deep: 'xhigh' } } } as ModelPolicy,
    });
    const composed = composeSetups(base, overlay);
    expect(composed.policy.efforts?.anthropic).toEqual({ standard: 'high', deep: 'xhigh' });
  });

  test('overlay overrides a shared key, leaves a second provider INTACT, adds a third', () => {
    const base = emptyRaw({
      policy: {
        default_provider: 'anthropic',
        tiers: {
          anthropic: { standard: 'sonnet', deep: 'opus' },
          'github-copilot': { standard: 'gh-sonnet' },
        },
        efforts: {
          anthropic: { standard: 'high', deep: 'xhigh' },
          'github-copilot': { standard: 'medium' },
        },
      },
    });
    const overlay = emptyRaw({
      policy: {
        tiers: {},
        efforts: {
          anthropic: { standard: 'max' }, // overrides a key of the existing provider
          openai: { standard: 'high' }, // new provider
        },
      } as ModelPolicy,
    });
    const composed = composeSetups(base, overlay);
    expect(composed.policy.efforts?.anthropic).toEqual({ standard: 'max', deep: 'xhigh' });
    expect(composed.policy.efforts?.['github-copilot']).toEqual({ standard: 'medium' }); // intact
    expect(composed.policy.efforts?.openai).toEqual({ standard: 'high' }); // added
  });

  test('neither base nor overlay declares "efforts" → policy.efforts absent after composition (not {})', () => {
    const base = emptyRaw({ policy: BASE_POLICY }); // BASE_POLICY has no efforts field
    const overlay = emptyRaw({ policy: BASE_POLICY });
    const composed = composeSetups(base, overlay);
    expect(composed.policy.efforts).toBeUndefined();
  });
});

describe('composeSetups — determinism (idempotence)', () => {
  test('input collection order has no effect; recomposing the composed result on itself changes nothing', () => {
    const base1 = emptyRaw({ agents: [mkAgent('b-agent'), mkAgent('a-agent')] });
    const base2 = emptyRaw({ agents: [mkAgent('a-agent'), mkAgent('b-agent')] }); // same content, reversed order
    const overlay = emptyRaw({ agents: [mkAgent('c-agent')] });

    const composed1 = composeSetups(base1, overlay);
    const composed2 = composeSetups(base2, overlay);
    expect(composed1).toEqual(composed2);
    expect(composed1.agents.map((a) => a.id)).toEqual(['a-agent', 'b-agent', 'c-agent']);

    // Recomposing a setup on itself: each entry is a byte-identical override
    // (advisory WARN expected, cf. §11bis.3) — expected here, not the focus of the test; we
    // spy on `console.warn` only to keep the test output quiet.
    const { restore } = spyOnWarn();
    const recomposed = composeSetups(composed1, composed1);
    restore();
    expect(recomposed).toEqual(composed1);
  });

  test('recomposing a CHAIN 5 times in a row converges and stays stable (no progressive drift)', () => {
    const base = emptyRaw({ agents: [mkAgent('a'), mkAgent('b')], commands: [mkCommand('c1')] });
    const overlay = emptyRaw({ agents: [mkAgent('d')], commands: [mkCommand('c2')] });
    const once = composeSetups(base, overlay);

    const { restore } = spyOnWarn(); // each round recomposes the result on itself (byte-identical, WARN expected)
    let acc = once;
    for (let i = 0; i < 5; i++) acc = composeSetups(acc, acc);
    restore();
    expect(acc).toEqual(once); // 5 rounds of recomposition = strictly the same `SetupRaw`
  });

  test('input order fully reversed on commands/hooks/mcp (not only agents) → same composed result', () => {
    const baseFwd = emptyRaw({
      commands: [mkCommand('c1'), mkCommand('c2')],
      hooks: [mkHook('h1'), mkHook('h2')],
      mcp: [mkMcpServer('m1'), mkMcpServer('m2')],
    });
    const baseRev = emptyRaw({
      commands: [mkCommand('c2'), mkCommand('c1')],
      hooks: [mkHook('h2'), mkHook('h1')],
      mcp: [mkMcpServer('m2'), mkMcpServer('m1')],
    });
    const overlay = emptyRaw({});
    expect(composeSetups(baseFwd, overlay)).toEqual(composeSetups(baseRev, overlay));
  });
});

describe('composeSetups — WARN (§11bis.3, advisory)', () => {
  test('overlay override BYTE-IDENTICAL to the base → WARN, overlay entry has no effect', () => {
    const { calls, restore } = spyOnWarn();
    const cmd = { id: 'idea', description: 'Capture an idea', args: [], body: 'command body' };
    const base = emptyRaw({ commands: [cmd] });
    const overlay = emptyRaw({ commands: [{ ...cmd }] }); // structurally identical, no effect
    const composed = composeSetups(base, overlay);
    restore();
    expect(composed.commands).toHaveLength(1);
    expect(calls.some((c) => c.includes('WARN') && c.includes('BYTE-IDENTICAL') && c.includes('"idea"'))).toBe(true);
  });
});

describe('composeSetups — hard ERROR (DOWNSTREAM resolution on the composed result)', () => {
  test('`extends` not found in the merged `bases` pool (neither base nor overlay) → throw', () => {
    const overlayAgent = parseAgent(
      `---\nid: ghost-agent\nextends: base-fantome\n---\nbody`, 'ghost-agent',
    );
    const base = emptyRaw({ bases: [mkAgent('autre-base')] }); // does NOT contain "base-fantome"
    const overlay = emptyRaw({ agents: [overlayAgent] });
    const composed = composeSetups(base, overlay);
    expect(() => resolveSetupInheritance(composed.agents, composed.bases))
      .toThrow(/base "base-fantome" not found/);
  });

  test('a MERGED base itself declares `extends` (depth > 1) → hard error at DOWNSTREAM resolution', () => {
    // Base side: the root role `grand-parent`. Overlay side: `parent`, which `extends:
    // grand-parent` — a legitimate, silent `bases` COLLECTION merge (two distinct ids,
    // pure ADD); it is only the downstream RESOLUTION, on a concrete agent that
    // `extends: parent`, that must reject depth 2 (see resolveSetupInheritance in core).
    const base = emptyRaw({ bases: [mkAgent('grand-parent', { body: '## Racine\n\ntexte racine' })] });
    const overlayParentBase = parseAgent(
      `---\nid: parent\nextends: grand-parent\n---\n## Child\n\nchild text`, 'parent',
    );
    const overlay = emptyRaw({ bases: [overlayParentBase] });
    const composed = composeSetups(base, overlay);
    // The `bases` COLLECTION merge itself is silent (ADD, no id conflict).
    expect(composed.bases.map((b) => b.id)).toEqual(['grand-parent', 'parent']);

    const child = parseAgent(`---\nid: concrete-agent\nextends: parent\n---\nbody`, 'concrete-agent');
    expect(() => resolveSetupInheritance([child], composed.bases)).toThrow(/itself declares/);
  });

  test('an out-of-vocabulary `tier` on the overlay side is dropped AT PARSE (not at compose); compose never reintroduces it', () => {
    const { calls: parseCalls, restore: restoreParse } = spyOnWarn();
    const overlayAgent = parseAgent(`---\nid: rogue-agent\ntier: ultra-deep\n---\nbody`, 'rogue-agent');
    restoreParse();
    // The WARN + "standard" fallback happens AT PARSE (already covered in isolation for
    // `parseAgent` elsewhere): we check it here only to locate the boundary before `compose`.
    expect(parseCalls.some((c) => c.includes('tier "ultra-deep"'))).toBe(true);
    expect(overlayAgent.tier).toBe('standard');

    const base = emptyRaw({});
    const overlay = emptyRaw({ agents: [overlayAgent] });
    const { calls: composeCalls, restore: restoreCompose } = spyOnWarn();
    const composed = composeSetups(base, overlay);
    restoreCompose();
    // `compose` merges an ALREADY validated entity: the folded value passes through
    // as is, never "ultra-deep"; `compose` itself emits NO WARN for this case
    // (already handled at parse — §11bis.3: "compose never reintroduces an invalid value").
    expect(composed.agents[0].tier).toBe('standard');
    expect(composeCalls).toHaveLength(0);
  });
});

describe('composeSetups — memory (§11bis.2, guardrails by id + single knowledge slot)', () => {
  test('guardrails merge by id (ADD/REPLACE), re-sorted', () => {
    const base = emptyRaw({
      memory: { guardrails: [{ id: 'b-rule', body: 'base b' }, { id: 'a-rule', body: 'base a' }] },
    });
    const overlay = emptyRaw({
      memory: { guardrails: [{ id: 'c-rule', body: 'overlay c' }, { id: 'b-rule', body: 'overlay b' }] },
    });
    const composed = composeSetups(base, overlay);
    expect(composed.memory?.guardrails.map((g) => g.id)).toEqual(['a-rule', 'b-rule', 'c-rule']);
    expect(composed.memory?.guardrails.find((g) => g.id === 'b-rule')?.body).toBe('overlay b');
  });

  test('memory optional on both sides: undefined⊕X=X, X⊕undefined=X, undefined⊕undefined=undefined', () => {
    const withMem = emptyRaw({ memory: { guardrails: [{ id: 'g', body: 'x' }] } });
    const withoutMem = emptyRaw({});
    expect(composeSetups(withoutMem, withMem).memory).toEqual(withMem.memory);
    expect(composeSetups(withMem, withoutMem).memory).toEqual(withMem.memory);
    expect(composeSetups(withoutMem, withoutMem).memory).toBeUndefined();
  });

  test('knowledge: overlay declares it → composed result carries it UNFOLDED; ONE SINGLE post-compose fold (downstream)', () => {
    const knowledge: McpServer = { id: 'docs-wiki', transport: 'stdio', command: ['node', 'docs-server.mjs'] };
    const base = emptyRaw({ memory: { guardrails: [] } });
    const overlay = emptyRaw({ memory: { guardrails: [], knowledge } });

    const composed = composeSetups(base, overlay);
    expect(composed.memory?.knowledge).toEqual(knowledge); // carried, NOT folded
    expect(composed.mcp).toHaveLength(0); // compose never folds knowledge into mcp

    // Canonical order §11bis.5, steps 3-4: resolve extends, THEN a single knowledge fold.
    const agents = resolveSetupInheritance(composed.agents, composed.bases);
    const { bases: _bases, ...flat } = composed;
    const folded = resolveMemoryKnowledge({ ...flat, agents });
    expect(folded.mcp).toHaveLength(1);
    expect(folded.mcp[0]).toEqual(knowledge);
  });

  test('memory.knowledge.id == mcp/<id> collision in the COMPOSED setup → hard error (downstream, resolveMemoryKnowledge)', () => {
    const knowledge: McpServer = { id: 'docs-wiki', transport: 'stdio', command: ['node', 'x.mjs'] };
    const clashingMcp: McpServer = { id: 'docs-wiki', transport: 'http', url: 'https://exemple.invalid' };
    const base = emptyRaw({ mcp: [clashingMcp] });
    const overlay = emptyRaw({ memory: { guardrails: [], knowledge } });

    const composed = composeSetups(base, overlay);
    const agents = resolveSetupInheritance(composed.agents, composed.bases);
    const { bases: _bases, ...flat } = composed;
    expect(() => resolveMemoryKnowledge({ ...flat, agents })).toThrow(/collision/);
  });
});
