// @jbr589/core — Dependencies between entities: PURE projection of the DERIVED graph (PURE submodule).
//
// File-header constraint IDENTICAL to `./pipeline.ts`: NO external import (neither
// `yaml`/`smol-toml` nor internal `./index`), NO I/O, NO `console` (this module
// RETURNS its diagnostics in arrays — it is up to the CLI to print them). Only
// TYPES are imported from `./pipeline`. This submodule is therefore TOTALLY standalone —
// importable into a browser bundle by subpath, without pulling in the
// rest of the IR or its parsing dependencies. `index.ts` re-exports it in full
// (the `@jbr589/core` barrel is intact). See ADR-001 §3.4 (PURE).
//
// Doctrine "derive the structural, declare the invisible":
// this module projects the DERIVED — the edges carried by fields that already exist
// (`PipelineNode.ref`/`PipelineNode.agent`, `Agent.mcp`) — AND the DECLARED
// (`Hook.requires`, the only coupling the IR cannot see) via `origin: 'declared'`.
// The SHAPE of a `requires` (closed vocabulary `"<kind>:<id>"`) is validated at parse time
// (`validateDepRefs`, index.ts — outside this PURE module, which is not allowed
// `console`); the EXISTENCE of the referent, cross-entity, is validated HERE (setup-level,
// like `validatePipeline`): unknown referent ⇒ edge dropped + message in `warnings`
// (WARN + drop, never a throw).

import type { Pipeline, PipelineNode } from './pipeline';

// ─── Types (the manifest format — pure JSON, projectable for a viewer) ───────

/** CLOSED vocabulary of entity types (neutral — no harness name). */
export type DepEntityKind = 'agent' | 'command' | 'hook' | 'mcp' | 'pipeline';

/** Typed reference to a declared (or targeted) entity of the setup. */
export interface DepRef {
  kind: DepEntityKind;
  id: string;
}

/**
 * Directed edge: `from` depends on `to`. `origin` distinguishes an edge DERIVED from an
 * existing structural field (`structural`, this module) from an edge DECLARED via
 * `Hook.requires` (`declared`). `via` = readable context (e.g. the id of the
 * pipeline node that carries the edge) — absent when there is no intermediate carrier.
 */
export interface DepEdge {
  from: DepRef;
  to: DepRef;
  origin: 'structural' | 'declared';
  via?: string;
}

/**
 * The projected dependency graph — pure JSON manifest format (whose
 * CONSUMPTION by a viewer is out of scope for v1; here only the shape is fixed). `cycles`
 * is always populated (never a throw). `warnings` carries the advisory
 * messages of `projectDependencyGraph` — currently: a `requires` whose
 * referent does not exist among the setup's nodes (WARN + edge dropped, never a
 * throw; `targets` consistency goes through a dedicated channel on the CLI side,
 * see `dependencyTargetGaps`).
 */
export interface DepGraph {
  nodes: DepRef[];
  edges: DepEdge[];
  cycles: DepRef[][];
  warnings: string[];
}

/**
 * Subset of `Setup` (index.ts) actually read by `projectDependencyGraph`:
 * minimal STRUCTURAL shape, like `PipelineValidationSetup` from `./pipeline` — to stay
 * WITHOUT an import of `./index`. `Setup` remains assignable to it by widening. `requires`
 * is already SHAPE-validated upstream by `validateDepRefs` (index.ts) at
 * parse time — this module only re-validates the EXISTENCE of the referent (cross-entity).
 */
/**
 * `targets?: string[]` is already carried on EVERY shape below (agents/commands/
 * mcp, in addition to hooks) — not because an entity other than a hook emits one
 * in v1 (hooks only, no real code populates it elsewhere), but so
 * that `dependencyTargetGaps` stays a GENERIC predicate per kind, ready
 * for agents restricted to specific targets **without modifying this module** the day
 * a real `targets` appears on agents. `Setup` (index.ts) remains assignable
 * by widening (an optional field absent from the real types = compatible).
 */
export interface DepsSetup {
  agents?: { id: string; mcp?: string[]; targets?: string[] }[];
  commands?: { id: string; targets?: string[] }[];
  hooks?: { id: string; requires?: DepRef[]; targets?: string[] }[];
  mcp?: { id: string; targets?: string[] }[];
  pipelines?: Pipeline[];
}

// ─── SHAPE validation of a declared reference ────
// PURE — this module is not allowed `console` (file header). The WARN + drop
// wrapper (`validateDepRefs`) lives in `index.ts`, modelled on
// `validateCapabilities`; it calls this function for the shape verdict.

/** Closed vocabulary + charset — same charset as `PIPELINE_IDENT_RE` (./pipeline). */
const DEP_REF_RE = /^(agent|command|hook|mcp|pipeline):([A-Za-z0-9_.-]+)$/;

/**
 * Validates the SHAPE of a declared reference `"<kind>:<id>"`: `kind` must
 * belong to the closed vocabulary `DepEntityKind` (agent|command|hook|mcp|pipeline),
 * `id` to the charset of `PIPELINE_IDENT_RE`. Returns `null` if the shape is invalid
 * (missing separator, `kind` outside the vocabulary, empty `id`/invalid charset) —
 * PURE, no `console.warn` here (the role of the `index.ts` wrapper). Reusable by
 * a viewer (same zero-import submodule as the rest of `deps.ts`).
 */
export function parseDepRef(v: string): DepRef | null {
  const m = DEP_REF_RE.exec(v);
  if (!m) return null;
  return { kind: m[1] as DepEntityKind, id: m[2] };
}

// ─── Deterministic order (kind then id) ───────────────────────────────────────

/** Canonical order of the kinds — modelled on the `DepEntityKind` union. */
const KIND_ORDER: DepEntityKind[] = ['agent', 'command', 'hook', 'mcp', 'pipeline'];

function kindRank(kind: DepEntityKind): number {
  return KIND_ORDER.indexOf(kind);
}

/** Stable comparator: kind (canonical order) then id (lexicographic). */
function compareDepRef(a: DepRef, b: DepRef): number {
  const rankDiff = kindRank(a.kind) - kindRank(b.kind);
  if (rankDiff !== 0) return rankDiff;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

function refKey(r: DepRef): string {
  return `${r.kind}:${r.id}`;
}

// ─── Projection of the derived graph (pure) ───────────────────────────────────

/**
 * Projects the DERIVED dependency graph of a setup: one `DepRef` per declared
 * entity (nodes, sorted kind then id) + the STRUCTURAL edges carried by the
 * EXISTING fields:
 * - for each pipeline, each `agent`/`command`/`hook` node → edge
 *   `pipeline:<pipelineId>` → `<kind>:<ref>` (`via` = node id); the referent of an
 *   `agent` node falls back to `node.agent` if `ref` is absent (same rule as
 *   `validatePipeline`);
 * - every NON-agent node carrying `agent` (overriding executor) → additional edge
 *   `pipeline:<pipelineId>` → `agent:<executorId>` (`via` = node id);
 * - for each agent carrying `mcp: [...]`, one edge `agent:<id>` → `mcp:<serverId>`
 *   per id.
 * INVENTS no edge beyond these fields (no `extends`: resolved and removed
 * from the final `Setup`). A STRUCTURAL edge to a referent unknown to the setup
 * is NOT an error here — the derived graph reflects what exists as is (`validatePipeline`
 * remains the hard gate for pipeline refs); a referent absent from the declared `nodes`
 * still appears as an edge target.
 *
 * DECLARED edges: for each hook carrying `requires` (already
 * SHAPE-validated and deduplicated at parse time; equivalent local guard here), an edge
 * `hook:<hookId>` → `<ref>` (`origin:
 * 'declared'`) is added **IF** the referent exists among the setup's nodes;
 * OTHERWISE the edge is DROPPED and a message is pushed into `warnings` ("WARN +
 * drop", the advisory counterpart of the hard guard in `validatePipeline` — a
 * dangling `requires` never blocks the build). Cycles are tolerated + reported
 * (`DFS`, never a throw) — declared edges take part in them.
 */
export function projectDependencyGraph(setup: DepsSetup): DepGraph {
  const nodes: DepRef[] = [];
  const nodeKeys = new Set<string>();
  const addNode = (kind: DepEntityKind, id: string): void => {
    const k = `${kind}:${id}`;
    if (!nodeKeys.has(k)) {
      nodeKeys.add(k);
      nodes.push({ kind, id });
    }
  };
  for (const a of setup.agents ?? []) addNode('agent', a.id);
  for (const c of setup.commands ?? []) addNode('command', c.id);
  for (const h of setup.hooks ?? []) addNode('hook', h.id);
  for (const m of setup.mcp ?? []) addNode('mcp', m.id);
  for (const f of setup.pipelines ?? []) addNode('pipeline', f.id);
  nodes.sort(compareDepRef);

  const edges: DepEdge[] = [];
  for (const f of setup.pipelines ?? []) {
    for (const n of f.nodes) {
      structuralPipelineEdges(f, n).forEach((e) => edges.push(e));
    }
  }
  for (const a of setup.agents ?? []) {
    for (const serverId of a.mcp ?? []) {
      edges.push({ from: { kind: 'agent', id: a.id }, to: { kind: 'mcp', id: serverId }, origin: 'structural' });
    }
  }

  const warnings: string[] = [];
  for (const h of setup.hooks ?? []) {
    // Duplicates: already WARNed + dropped at parse time (`validateDepRefs`) — equivalent
    // local guard for a hand-built `DepsSetup` (tests): a
    // single edge per reference, otherwise each duplicate would also duplicate its possible
    // gap in `dependencyTargetGaps` (noise on the WARN channel).
    const declared = new Set<string>();
    for (const ref of h.requires ?? []) {
      const k = refKey(ref);
      if (declared.has(k)) continue;
      declared.add(k);
      if (nodeKeys.has(k)) {
        edges.push({ from: { kind: 'hook', id: h.id }, to: ref, origin: 'declared' });
      } else {
        warnings.push(
          `hook "${h.id}" requires "${k}": referent unknown to the setup → edge dropped.`,
        );
      }
    }
  }

  return { nodes, edges, cycles: detectCycles(nodes, edges), warnings };
}

/** Structural edges carried by a single pipeline node (see the rules above). */
function structuralPipelineEdges(f: Pipeline, n: PipelineNode): DepEdge[] {
  const out: DepEdge[] = [];
  if (n.type === 'agent' || n.type === 'command' || n.type === 'hook') {
    const ref = n.type === 'agent' ? (n.ref ?? n.agent) : n.ref;
    if (ref) {
      const { id: nodeId } = n;
      out.push({ from: { kind: 'pipeline', id: f.id }, to: { kind: n.type, id: ref }, origin: 'structural', via: nodeId });
    }
  }
  if (n.agent && n.type !== 'agent') {
    const { id: nodeId } = n;
    out.push({ from: { kind: 'pipeline', id: f.id }, to: { kind: 'agent', id: n.agent }, origin: 'structural', via: nodeId });
  }
  return out;
}

// ─── Cycle detection (DFS, tolerant — never a throw) ─────────────

/**
 * Detects the cycles of the graph (DFS with a recursion stack): a cycle is found
 * when an edge falls back on a node already present in the current stack — the
 * cycle = the slice of the stack from that node up to the top. Each cycle is
 * normalised (rotated to its smallest key) then deduplicated, for a
 * deterministic result independent of discovery order. Also explores the targets
 * of edges not declared as nodes (referent unknown to the setup, see
 * `projectDependencyGraph`): they simply have no outgoing edge, so
 * they cannot take part in a cycle. NEVER throws: the derived graph alone is
 * acyclic, but the algorithm is in place for the declared edges
 * (a mutual `requires` between two hooks remains legal — the real setup no longer
 * carries one since the trio became unidirectional, see IR-SPEC §10bis.5/6).
 */
function detectCycles(nodes: DepRef[], edges: DepEdge[]): DepRef[][] {
  const byKey = new Map<string, DepRef>();
  for (const n of nodes) byKey.set(refKey(n), n);
  const adjacency = new Map<string, DepRef[]>();
  for (const n of nodes) adjacency.set(refKey(n), []);
  for (const e of edges) {
    const fromKey = refKey(e.from);
    if (!adjacency.has(fromKey)) adjacency.set(fromKey, []);
    adjacency.get(fromKey)!.push(e.to);
  }
  for (const list of adjacency.values()) list.sort(compareDepRef);

  const cycles: DepRef[][] = [];
  const seenCycles = new Set<string>();
  const visited = new Set<string>();
  const onStack = new Set<string>();
  const stack: string[] = [];

  const visit = (k: string): void => {
    visited.add(k);
    onStack.add(k);
    stack.push(k);
    for (const target of adjacency.get(k) ?? []) {
      const tk = refKey(target);
      if (onStack.has(tk)) {
        const idx = stack.indexOf(tk);
        const cycleKeys = normalizeCycle(stack.slice(idx));
        const cycleId = cycleKeys.join('|');
        if (!seenCycles.has(cycleId)) {
          seenCycles.add(cycleId);
          cycles.push(cycleKeys.map((kk) => byKey.get(kk)!));
        }
      } else if (!visited.has(tk)) {
        if (!byKey.has(tk)) byKey.set(tk, target);
        if (!adjacency.has(tk)) adjacency.set(tk, []);
        visit(tk);
      }
    }
    stack.pop();
    onStack.delete(k);
  };

  for (const n of nodes) {
    const k = refKey(n);
    if (!visited.has(k)) visit(k);
  }
  return cycles;
}

/** Rotates a cycle (keys) so that it starts at its smallest key — canonical form for dedup. */
function normalizeCycle(keys: string[]): string[] {
  let minIdx = 0;
  for (let i = 1; i < keys.length; i++) if (keys[i] < keys[minIdx]) minIdx = i;
  return [...keys.slice(minIdx), ...keys.slice(0, minIdx)];
}

// ─── Reverse query ─────────────────────────────────────────────────────────────

/** "Who depends on `target`": the `from` of the edges whose `to` == `target` (deduplicated, sorted). */
export function dependentsOf(graph: DepGraph, target: DepRef): DepRef[] {
  const seen = new Set<string>();
  const result: DepRef[] = [];
  for (const e of graph.edges) {
    if (e.to.kind === target.kind && e.to.id === target.id) {
      const k = refKey(e.from);
      if (!seen.has(k)) {
        seen.add(k);
        result.push(e.from);
      }
    }
  }
  return result.sort(compareDepRef);
}

// ─── Consistency of `targets` across an edge ────────────────────────────────

/**
 * A `targets` consistency gap: `entity` is emitted for `target` but its
 * `requires` dependency (the other end of the edge) is not — an inconsistent
 * guardrail (e.g. a guard hook emitted alone, without the detectors that unblock it).
 * Pure JSON manifest format, like the rest of this module; `target` = emitter
 * id (opaque here, supplied by the caller — the core knows no concrete
 * target id, see IR neutrality).
 */
export interface TargetGap {
  entity: DepRef;
  requires: DepRef;
  target: string;
}

/**
 * The DECLARED `targets` of the entity pointed to by `ref`, if its shape carries them —
 * GENERIC lookup by `kind`, NOT a hook special case: each branch reads the
 * same optional `targets` field on the matching collection. In v1 only
 * hooks actually populate this field; the other branches return
 * `undefined` for now simply because no data populates it yet
 * — NOT because the code excludes them. `pipeline` has no `targets` shape at all
 * (the `Pipeline` type imported from `./pipeline` does not carry it, out of scope):
 * always `undefined`, same rationale.
 */
function targetsOf(setup: DepsSetup, ref: DepRef): string[] | undefined {
  switch (ref.kind) {
    case 'agent': return setup.agents?.find((a) => a.id === ref.id)?.targets;
    case 'command': return setup.commands?.find((c) => c.id === ref.id)?.targets;
    case 'hook': return setup.hooks?.find((h) => h.id === ref.id)?.targets;
    case 'mcp': return setup.mcp?.find((m) => m.id === ref.id)?.targets;
    case 'pipeline': return undefined;
  }
}

/**
 * `true` if the entity pointed to by `ref` is emitted for the `target` target: rule
 * IDENTICAL to the emitters' (`!h.targets || h.targets.includes(id)`,
 * `targetsClaude`/`targetsOpencode`) — an entity WITHOUT declared `targets` is
 * emitted for ALL targets, hence never orphaned.
 */
function emittedForTarget(setup: DepsSetup, ref: DepRef, target: string): boolean {
  const targets = targetsOf(setup, ref);
  return !targets || targets.includes(target);
}

/**
 * Consistency of `targets` across EVERY edge of the projected graph — structural AND declared, with no special case per `origin`: for each
 * edge `entity → requires` and each `target` of `targetIds`, a gap is
 * reported IF `entity` is emitted for that target but `requires` is not
 * (`emittedForTarget`, same predicate on both sides). PURE (delegates to
 * `projectDependencyGraph` for the edges), deterministic order (edges in
 * projection order, `targetIds` in the order supplied by the caller).
 *
 * v1 scope — generality WITHOUT new code for agents restricted to specific targets:
 * only the entities that actually CARRY a `targets` (currently: hooks)
 * can produce a gap, because an entity without `targets` is
 * `emittedForTarget` for every target (never the "missing" member of a
 * gap). A structural pipeline→agent edge, for example, therefore CANNOT
 * produce a gap in v1 (the referenced agent has no `targets`) — but the
 * day an agent carries one, THIS function needs NO
 * modification: the generic predicate already covers it, only the
 * data is missing for now.
 */
export function dependencyTargetGaps(setup: DepsSetup, targetIds: string[]): TargetGap[] {
  const graph = projectDependencyGraph(setup);
  const gaps: TargetGap[] = [];
  for (const edge of graph.edges) {
    for (const target of targetIds) {
      if (emittedForTarget(setup, edge.from, target) && !emittedForTarget(setup, edge.to, target)) {
        gaps.push({ entity: edge.from, requires: edge.to, target });
      }
    }
  }
  return gaps;
}
