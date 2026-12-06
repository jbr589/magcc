// projectDependencyGraph / dependentsOf / dependencyTargetGaps — DERIVED dependency
// graph + consistency of `targets`.
// IN-MEMORY inputs (toy setup), PURE core with no disk.
import { test, expect, describe } from 'bun:test';
import {
  projectDependencyGraph, dependentsOf, dependencyTargetGaps,
  type DepsSetup, type DepGraph,
} from '@jbr589/core';

// Toy setup: 2 agents (one with `mcp`), 1 command, 1 hook, 1 mcp, 1 pipeline that
// references the agent (node `work`) and the hook (node `check`).
const TOY_SETUP: DepsSetup = {
  agents: [
    { id: 'planner-agent', mcp: ['docs-mcp'] },
    { id: 'engineer-agent' },
  ],
  commands: [{ id: 'plan-run' }],
  hooks: [{ id: 'plan-gate' }],
  mcp: [{ id: 'docs-mcp' }],
  pipelines: [
    {
      id: 'demo-pipeline',
      description: 'demo',
      state: {},
      nodes: [
        { id: 'start', type: 'start' },
        { id: 'work', type: 'agent', ref: 'planner-agent', label: 'Planifier' },
        { id: 'check', type: 'hook', ref: 'plan-gate' },
        { id: 'end', type: 'end' },
      ],
      edges: [
        { from: 'start', to: 'work' },
        { from: 'work', to: 'check' },
        { from: 'check', to: 'end' },
      ],
    },
  ],
};

describe('projectDependencyGraph: nodes', () => {
  test('one DepRef per declared entity, sorted by kind then id', () => {
    const graph = projectDependencyGraph(TOY_SETUP);
    expect(graph.nodes).toEqual([
      { kind: 'agent', id: 'engineer-agent' },
      { kind: 'agent', id: 'planner-agent' },
      { kind: 'command', id: 'plan-run' },
      { kind: 'hook', id: 'plan-gate' },
      { kind: 'mcp', id: 'docs-mcp' },
      { kind: 'pipeline', id: 'demo-pipeline' },
    ]);
  });
});

describe('projectDependencyGraph: structural edges', () => {
  test('pipeline → agent (node of type agent, via = node id)', () => {
    const graph = projectDependencyGraph(TOY_SETUP);
    expect(graph.edges).toContainEqual({
      from: { kind: 'pipeline', id: 'demo-pipeline' },
      to: { kind: 'agent', id: 'planner-agent' },
      origin: 'structural',
      via: 'work',
    });
  });

  test('pipeline → hook (node of type hook, via = node id)', () => {
    const graph = projectDependencyGraph(TOY_SETUP);
    expect(graph.edges).toContainEqual({
      from: { kind: 'pipeline', id: 'demo-pipeline' },
      to: { kind: 'hook', id: 'plan-gate' },
      origin: 'structural',
      via: 'check',
    });
  });

  test('agent → mcp (Agent.mcp)', () => {
    const graph = projectDependencyGraph(TOY_SETUP);
    expect(graph.edges).toContainEqual({
      from: { kind: 'agent', id: 'planner-agent' },
      to: { kind: 'mcp', id: 'docs-mcp' },
      origin: 'structural',
    });
  });

  test('exactly 3 structural edges on this setup (none invented)', () => {
    const graph = projectDependencyGraph(TOY_SETUP);
    expect(graph.edges).toHaveLength(3);
    expect(graph.edges.every((e) => e.origin === 'structural')).toBe(true);
  });

  test('node "start"/"end" (control, without ref/agent) produces no edge', () => {
    const graph = projectDependencyGraph(TOY_SETUP);
    expect(graph.edges.some((e) => e.via === 'start' || e.via === 'end')).toBe(false);
  });

  test('non-agent node carrying an executing `agent` produces an additional edge to agent:<id>', () => {
    const setup: DepsSetup = {
      agents: [{ id: 'reviewer-agent' }],
      hooks: [{ id: 'plan-gate' }],
      pipelines: [
        {
          id: 'override-pipeline',
          description: 'demo',
          state: {},
          nodes: [
            { id: 'start', type: 'start' },
            { id: 'check', type: 'hook', ref: 'plan-gate', agent: 'reviewer-agent' },
            { id: 'end', type: 'end' },
          ],
          edges: [],
        },
      ],
    };
    const graph = projectDependencyGraph(setup);
    expect(graph.edges).toContainEqual({
      from: { kind: 'pipeline', id: 'override-pipeline' },
      to: { kind: 'hook', id: 'plan-gate' },
      origin: 'structural',
      via: 'check',
    });
    expect(graph.edges).toContainEqual({
      from: { kind: 'pipeline', id: 'override-pipeline' },
      to: { kind: 'agent', id: 'reviewer-agent' },
      origin: 'structural',
      via: 'check',
    });
    expect(graph.edges).toHaveLength(2);
  });

  test('pipeline → command (node of type command, via = node id)', () => {
    const setup: DepsSetup = {
      commands: [{ id: 'plan-run' }],
      pipelines: [
        {
          id: 'command-pipeline',
          description: 'demo',
          state: {},
          nodes: [
            { id: 'start', type: 'start' },
            { id: 'run', type: 'command', ref: 'plan-run' },
            { id: 'end', type: 'end' },
          ],
          edges: [
            { from: 'start', to: 'run' },
            { from: 'run', to: 'end' },
          ],
        },
      ],
    };
    const graph = projectDependencyGraph(setup);
    expect(graph.edges).toContainEqual({
      from: { kind: 'pipeline', id: 'command-pipeline' },
      to: { kind: 'command', id: 'plan-run' },
      origin: 'structural',
      via: 'run',
    });
    expect(graph.edges).toHaveLength(1);
  });
});

describe('projectDependencyGraph: determinism', () => {
  test('two successive projections of the same setup produce a strictly equal graph', () => {
    const a = projectDependencyGraph(TOY_SETUP);
    const b = projectDependencyGraph(TOY_SETUP);
    expect(a).toEqual(b);
  });
});

describe('projectDependencyGraph: cycles + warnings', () => {
  test('the derived graph alone is acyclic: empty cycles', () => {
    const graph = projectDependencyGraph(TOY_SETUP);
    expect(graph.cycles).toEqual([]);
  });

  test('empty warnings (no declared edge)', () => {
    const graph = projectDependencyGraph(TOY_SETUP);
    expect(graph.warnings).toEqual([]);
  });
});

describe('dependentsOf: reverse query', () => {
  test('who depends on agent:planner-agent → the pipeline', () => {
    const graph = projectDependencyGraph(TOY_SETUP);
    expect(dependentsOf(graph, { kind: 'agent', id: 'planner-agent' })).toEqual([
      { kind: 'pipeline', id: 'demo-pipeline' },
    ]);
  });

  test('who depends on mcp:docs-mcp → the agent', () => {
    const graph = projectDependencyGraph(TOY_SETUP);
    expect(dependentsOf(graph, { kind: 'mcp', id: 'docs-mcp' })).toEqual([
      { kind: 'agent', id: 'planner-agent' },
    ]);
  });

  test('no edge towards a target → empty array', () => {
    const graph = projectDependencyGraph(TOY_SETUP);
    expect(dependentsOf(graph, { kind: 'command', id: 'plan-run' })).toEqual([]);
  });
});

test('empty setup → empty graph (no throw)', () => {
  const graph: DepGraph = projectDependencyGraph({});
  expect(graph).toEqual({ nodes: [], edges: [], cycles: [], warnings: [] });
});

// ── DECLARED edges (Hook.requires) ──────────────────────────────
describe('projectDependencyGraph: declared edges (Hook.requires)', () => {
  test('a hook requires another EXISTING hook → origin:"declared" edge present', () => {
    const setup: DepsSetup = {
      hooks: [
        { id: 'plan-gate', requires: [{ kind: 'hook', id: 'plan-prompt-detect' }] },
        { id: 'plan-prompt-detect' },
      ],
    };
    const graph = projectDependencyGraph(setup);
    expect(graph.edges).toContainEqual({
      from: { kind: 'hook', id: 'plan-gate' },
      to: { kind: 'hook', id: 'plan-prompt-detect' },
      origin: 'declared',
    });
    expect(graph.warnings).toEqual([]);
  });

  test('a hook requires a referent UNKNOWN to the setup → NO edge + message in warnings', () => {
    const setup: DepsSetup = {
      hooks: [
        { id: 'plan-gate', requires: [{ kind: 'hook', id: 'no-such-hook' }] },
      ],
    };
    const graph = projectDependencyGraph(setup);
    expect(graph.edges.some((e) => e.origin === 'declared')).toBe(false);
    expect(graph.warnings).toHaveLength(1);
    expect(graph.warnings[0]).toContain('plan-gate');
    expect(graph.warnings[0]).toContain('hook:no-such-hook');
    expect(graph.warnings[0]).toContain('referent unknown to the setup');
  });

  test('requires towards a referent of ANOTHER kind (e.g. mcp) → declared edge if the mcp exists', () => {
    const setup: DepsSetup = {
      hooks: [{ id: 'plan-gate', requires: [{ kind: 'mcp', id: 'docs-mcp' }] }],
      mcp: [{ id: 'docs-mcp' }],
    };
    const graph = projectDependencyGraph(setup);
    expect(graph.edges).toContainEqual({
      from: { kind: 'hook', id: 'plan-gate' },
      to: { kind: 'mcp', id: 'docs-mcp' },
      origin: 'declared',
    });
  });

  test('two hooks requiring EACH OTHER → cycle detected in graph.cycles (never a throw)', () => {
    const setup: DepsSetup = {
      hooks: [
        { id: 'plan-gate', requires: [{ kind: 'hook', id: 'plan-prompt-detect' }] },
        { id: 'plan-prompt-detect', requires: [{ kind: 'hook', id: 'plan-gate' }] },
      ],
    };
    const graph = projectDependencyGraph(setup);
    expect(graph.cycles.length).toBeGreaterThan(0);
    const cycleKeys = graph.cycles[0].map((r) => `${r.kind}:${r.id}`).sort();
    expect(cycleKeys).toEqual(['hook:plan-gate', 'hook:plan-prompt-detect']);
    expect(graph.warnings).toEqual([]); // both referents exist, no edge dropped
  });
});

// ── Consistency of `targets` ───────────────────────────────────
describe('dependencyTargetGaps: consistency of targets across a declared edge', () => {
  test('A requires B, A emitted only where B is too → no gap', () => {
    const setup: DepsSetup = {
      hooks: [
        { id: 'hook-a', targets: ['claude-code'], requires: [{ kind: 'hook', id: 'hook-b' }] },
        { id: 'hook-b', targets: ['claude-code', 'opencode'] },
      ],
    };
    expect(dependencyTargetGaps(setup, ['claude-code', 'opencode'])).toEqual([]);
  });

  test('A requires B, A emitted on a target where B is NOT → one gap on that target', () => {
    const setup: DepsSetup = {
      hooks: [
        { id: 'hook-a', targets: ['claude-code', 'opencode'], requires: [{ kind: 'hook', id: 'hook-b' }] },
        { id: 'hook-b', targets: ['claude-code'] },
      ],
    };
    const gaps = dependencyTargetGaps(setup, ['claude-code', 'opencode']);
    expect(gaps).toEqual([
      {
        entity: { kind: 'hook', id: 'hook-a' },
        requires: { kind: 'hook', id: 'hook-b' },
        target: 'opencode',
      },
    ]);
  });

  test('neither A nor B carries targets → never a gap (emitted for every target)', () => {
    const setup: DepsSetup = {
      hooks: [
        { id: 'hook-a', requires: [{ kind: 'hook', id: 'hook-b' }] },
        { id: 'hook-b' },
      ],
    };
    expect(dependencyTargetGaps(setup, ['claude-code', 'opencode'])).toEqual([]);
  });

  test('structural edge pipeline→agent: NEVER produces a gap in v1 (agent without targets)', () => {
    // Even if the HOOK referenced by another node of the same pipeline is restricted to
    // "claude-code" (declared targets), the pipeline→agent edge is indifferent to this
    // coupling: the referent (the agent) has no `targets` in v1 → always
    // "emitted for every target" → never the missing member of a gap.
    const setup: DepsSetup = {
      agents: [{ id: 'planner-agent' }],
      hooks: [{ id: 'claude-only-hook', targets: ['claude-code'] }],
      pipelines: [
        {
          id: 'demo-pipeline',
          description: 'demo',
          state: {},
          nodes: [
            { id: 'start', type: 'start' },
            { id: 'work', type: 'agent', ref: 'planner-agent' },
            { id: 'end', type: 'end' },
          ],
          edges: [
            { from: 'start', to: 'work' },
            { from: 'work', to: 'end' },
          ],
        },
      ],
    };
    const gaps = dependencyTargetGaps(setup, ['claude-code', 'opencode']);
    expect(gaps.some((g) => g.entity.kind === 'pipeline' && g.requires.kind === 'agent')).toBe(false);
    expect(gaps).toEqual([]);
  });

  test('empty setup / empty targetIds → empty array, never a throw', () => {
    expect(dependencyTargetGaps({}, [])).toEqual([]);
    expect(dependencyTargetGaps({ hooks: [{ id: 'h', targets: ['claude-code'] }] }, [])).toEqual([]);
  });
});

// ── Post-merge review follow-up: derived+declared merge + requires dedup ──
describe('dependentsOf: derived + declared merge', () => {
  test('a target with a STRUCTURAL dependent (pipeline) AND a DECLARED dependent (hook) → both, sorted (kind then id)', () => {
    const setup: DepsSetup = {
      hooks: [
        { id: 'plan-gate', requires: [{ kind: 'hook', id: 'lint' }] },
        { id: 'lint' },
      ],
      pipelines: [
        {
          id: 'demo-pipeline',
          nodes: [
            { id: 'start', type: 'start' },
            { id: 'check', type: 'hook', ref: 'lint' },
            { id: 'end', type: 'end' },
          ],
          edges: [
            { from: 'start', to: 'check' },
            { from: 'check', to: 'end' },
          ],
        },
      ],
    };
    const graph = projectDependencyGraph(setup);
    // No filter by `origin` in dependentsOf: both origins merge,
    // canonical order of kinds (`hook` before `pipeline`).
    expect(dependentsOf(graph, { kind: 'hook', id: 'lint' })).toEqual([
      { kind: 'hook', id: 'plan-gate' },
      { kind: 'pipeline', id: 'demo-pipeline' },
    ]);
  });
});

describe('projectDependencyGraph: duplicates in requires (local guard of the pure module)', () => {
  test('duplicated requires → ONE single declared edge, hence ONE single gap (not two WARN lines)', () => {
    // The duplicate WARN lives at parse (validateDepRefs); this guard covers
    // hand-built DepsSetups (tests) — without it each duplicate would also
    // duplicate its gap in dependencyTargetGaps (noise on the WARN channel).
    const setup: DepsSetup = {
      hooks: [
        {
          id: 'plan-gate', targets: ['claude-code', 'opencode'], requires: [
            { kind: 'hook', id: 'plan-prompt-detect' },
            { kind: 'hook', id: 'plan-prompt-detect' },
          ],
        },
        { id: 'plan-prompt-detect', targets: ['claude-code'] },
      ],
    };
    const graph = projectDependencyGraph(setup);
    expect(graph.edges.filter((e) => e.origin === 'declared')).toHaveLength(1);
    const gaps = dependencyTargetGaps(setup, ['claude-code', 'opencode']);
    expect(gaps).toEqual([{
      entity: { kind: 'hook', id: 'plan-gate' },
      requires: { kind: 'hook', id: 'plan-prompt-detect' },
      target: 'opencode',
    }]);
  });
});
