// @jbr589/core — Pipeline driver: compilation to bash (§8) + pure execution (PURE submodule).
//
// The compilation of a `Pipeline` into its emitted files (`emitPipelineDriver`,
// §8 — readable bash driver + normalised JSON) and the PURE execution primitives consumed by
// the CLI subcommand `pipeline-run` (`parsePipelineState`, `evalPipelineCondition`,
// `pipelineExecutionOrder`, `pipelineNext`, `PIPELINE_RUN_SUPPORTED_NODES`,
// `isPipelineRunSupported`, `pipelineRunUnsupportedNodes`). Imports the `EmittedFile` type from
// `./ir-types`, `generatedHeaderFor`/`bashDq`/`bashCommentFlatten` from `./emit-helpers`, and the
// types `Pipeline`/`PipelineNode`/`PipelineEdge`/`PipelineNodeType` from `./pipeline`.
//
// Deliberate split: this module stays SEPARATE from `./pipeline` (which only carries the
// types + `validatePipeline` + `renderPipelineToml`, NO import — a condition for a light
// browser bundle, without `yaml`/`smol-toml` or this bash driver) — do not merge the two.
// `index.ts` re-exports the public symbols in full (the `@jbr589/core` barrel is intact). See
// ADR-001 §3.4 (PURE) — no I/O here: neither reading the state file nor dispatching an agent/
// command, which remains the CLI's role (packages/cli), see PIPELINE-IR §11.

import type { EmittedFile } from './ir-types';
import { bashDq, bashCommentFlatten, generatedHeaderFor, provenanceSource } from './emit-helpers';
import type { Pipeline, PipelineNode, PipelineEdge, PipelineNodeType } from './pipeline';

// ─── Pipeline: compilation to driver (§8, pure + deterministic) ───────────────────

/** Safe bash identifier (node ids may contain hyphens). */
function pipelineShId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_]/g, '_');
}

/**
 * Topological sort by DFS from `start`, detecting back edges
 * (back-edges = loops: an edge to an ancestor still on the stack). Reversed
 * post-order = topological order. Deterministic (follows the declaration order of the
 * edges). Nodes not reached from `start` are appended at the end.
 */
function pipelineTopo(pipeline: Pipeline): { order: string[]; backEdges: PipelineEdge[] } {
  const out = new Map<string, PipelineEdge[]>();
  for (const n of pipeline.nodes) out.set(n.id, []);
  for (const e of pipeline.edges) out.get(e.from)?.push(e);
  const color = new Map<string, 0 | 1 | 2>(); // 0 white, 1 grey, 2 black
  for (const n of pipeline.nodes) color.set(n.id, 0);
  const order: string[] = [];
  const backEdges: PipelineEdge[] = [];
  const visit = (id: string): void => {
    color.set(id, 1);
    for (const e of out.get(id) ?? []) {
      const c = color.get(e.to);
      if (c === 1) backEdges.push(e);
      else if (c === 0) visit(e.to);
    }
    color.set(id, 2);
    order.push(id);
  };
  const start = pipeline.nodes.find((n) => n.type === 'start');
  if (start) visit(start.id);
  for (const n of pipeline.nodes) if (color.get(n.id) === 0) visit(n.id);
  order.reverse();
  return { order, backEdges };
}

/**
 * Grammar §4 of edge conditions (`var == 'val'`, `var != 'val'`, or a bare `var`
 * = presence). SHARED constant — the ONLY source of truth for this
 * grammar: `pipelineCondToBash` (bash generation), `isRecognizedPipelineCondition`
 * (diagnostic) and `evalPipelineCondition` (pure evaluation) all three
 * refer to it. NEVER duplicate these regexes elsewhere — a 2nd, divergent
 * grammar would break the guarantee "the bash driver and the pure evaluator
 * see exactly the same conditions as recognised".
 */
const PIPELINE_COND_EQ_RE = /^\s*(\w+)\s*(==|!=)\s*['"]?([^'"]*)['"]?\s*$/;
const PIPELINE_COND_PRESENCE_RE = /^\s*(\w+)\s*$/;

/**
 * Translates a neutral condition (§4: `var == 'val'`, `var != 'val'`, or a bare `var`
 * = presence) into a bash test reading the state. Any other form → a commented
 * `false` (never arbitrary code; stays analysable).
 */
function pipelineCondToBash(cond: string): string {
  const m = cond.match(PIPELINE_COND_EQ_RE);
  if (m) return `[ "$(state_get ${m[1]})" ${m[2] === '!=' ? '!=' : '='} "${bashDq(m[3])}" ]`;
  const p = cond.match(PIPELINE_COND_PRESENCE_RE);
  if (p) return `[ -n "$(state_get ${p[1]})" ]`;
  return `false  # unsupported condition: ${cond}`;
}

/** Normalised (canonical) pipeline → deterministic JSON. Without authoring x/y. */
function renderPipelineJson(pipeline: Pipeline): string {
  const nodes = pipeline.nodes.map((n) => {
    const o: Record<string, unknown> = { id: n.id, type: n.type };
    if (n.ref !== undefined) o.ref = n.ref;
    if (n.agent !== undefined) o.agent = n.agent;
    if (n.label !== undefined) o.label = n.label;
    if (n.runner !== undefined) o.runner = n.runner;
    return o;
  });
  const edges = pipeline.edges.map((e) => {
    const o: Record<string, unknown> = { from: e.from, to: e.to };
    if (e.condition !== undefined) o.condition = e.condition;
    return o;
  });
  const norm = { id: pipeline.id, description: pipeline.description, state: pipeline.state, nodes, edges };
  return JSON.stringify(norm, null, 2) + '\n';
}

/**
 * Renders the bash DRIVER: generated header, execution outline as a comment, state
 * file, one `phase_<id>` function per work node (echo + dispatch PLACEHOLDER),
 * then `run_pipeline`, which sequences the nodes in topological order. Conditional
 * edges become an `if/elif` on the state; a back edge
 * (loop) is wrapped in a `while` bounded by `MAX_ITERS`. DISPATCHES and
 * EXECUTES nothing (PIPELINE-IR §11): the real dispatch is harness-specific.
 */
function renderPipelineDriverSh(pipeline: Pipeline, provenance?: Record<string, string>): string {
  const { order, backEdges } = pipelineTopo(pipeline);
  const byId = new Map(pipeline.nodes.map((n) => [n.id, n]));
  const out = new Map<string, PipelineEdge[]>();
  for (const n of pipeline.nodes) out.set(n.id, []);
  for (const e of pipeline.edges) out.get(e.from)?.push(e);
  const edgeKey = (e: PipelineEdge): string => `${e.from.length}:${e.from}${e.to}`; // length-prefixed: injective key whatever the characters of the ids (no ambiguous separator)
  const backSet = new Set(backEdges.map(edgeKey));
  const isBack = (e: PipelineEdge): boolean => backSet.has(edgeKey(e));

  const L: string[] = [];
  L.push('#!/usr/bin/env bash');
  L.push(generatedHeaderFor(
    provenanceSource(provenance, `pipeline:${pipeline.id}`, `pipeline/${bashCommentFlatten(pipeline.id)}.toml`), 'hash'));
  L.push('#');
  L.push(`# Pipeline driver: ${bashCommentFlatten(pipeline.id)}`);
  if (pipeline.description) L.push(`# ${bashCommentFlatten(pipeline.description)}`);
  L.push('#');
  L.push("# Execution plan (topological order from `start`):");
  L.push(`#   ${order.join(' → ')}`);
  for (const e of backEdges)
    L.push(`#   ↺ back edge (loop): ${bashCommentFlatten(e.from)} → ${bashCommentFlatten(e.to)}` +
      `${e.condition ? ` [${bashCommentFlatten(e.condition)}]` : ''}`);
  L.push('#');
  L.push('# WARNING: dispatch is a PLACEHOLDER. PIPELINE-IR §11 — EXECUTION is');
  L.push('# OUT OF SCOPE. This driver DOCUMENTS and SEQUENCES the plan; a concrete harness');
  L.push('# plugs each step into its agent/command (harness-specific dispatch).');
  L.push('');
  L.push('set -euo pipefail');
  L.push('');
  L.push(`STATE_FILE="\${STATE_FILE:-.magcc/pipeline-${bashDq(pipeline.id)}.state}"`);
  L.push('MAX_ITERS="${MAX_ITERS:-10}"   # bound of the loops (back edges)');
  L.push('mkdir -p "$(dirname "$STATE_FILE")"');
  L.push(': > "$STATE_FILE"   # (re)initialises the pipeline state');
  for (const [k, v] of Object.entries(pipeline.state))
    if (v.default !== undefined) L.push(`echo "${bashDq(k)}=${bashDq(v.default)}" >> "$STATE_FILE"   # default`);
  L.push('');
  L.push("# Reads a state variable (KEY=VALUE lines; last write wins).");
  L.push('state_get() { grep -E "^$1=" "$STATE_FILE" 2>/dev/null | tail -n1 | cut -d= -f2- || true; }');
  L.push('# A harness writes the state via:  echo "verdict=approved" >> "$STATE_FILE"');
  L.push('');
  L.push('# ─── Steps (work nodes) ──────────────────────────────────────────────────');
  for (const id of order) {
    const n = byId.get(id);
    if (!n || (n.type !== 'agent' && n.type !== 'command' && n.type !== 'hook')) continue;
    const target = n.ref ?? n.id;
    const via = n.agent ? ` (executing agent: ${bashDq(n.agent)})` : '';
    L.push(`phase_${pipelineShId(id)}() {`);
    L.push(`  echo "PHASE ${bashDq(id)} → delegates to ${bashDq(n.type)}:${bashDq(target)}${via}"`);
    L.push(`  # DISPATCH PLACEHOLDER: a harness dispatches ${bashCommentFlatten(n.type)} ` +
      `'${bashCommentFlatten(target)}' here.`);
    L.push('}');
  }
  L.push('');
  L.push('# ─── Graph execution ─────────────────────────────────────────────────────');
  L.push('run_pipeline() {');

  const emitBranch = (id: string, outs: PipelineEdge[], indent: string, inLoop: boolean): void => {
    L.push(`${indent}# branch on '${bashCommentFlatten(id)}' (routing according to the state)`);
    let first = true;
    for (const e of outs) {
      const cond = e.condition ? pipelineCondToBash(e.condition) : 'true';
      L.push(`${indent}${first ? 'if' : 'elif'} ${cond}; then`);
      first = false;
      const label = e.condition ? ` (${bashDq(e.condition)})` : '';
      const from = bashDq(e.from), to = bashDq(e.to);
      if (isBack(e)) {
        L.push(`${indent}  echo "  ↺ back edge ${from} → ${to}${label}; loop"`);
        L.push(`${indent}  ${inLoop ? 'continue' : ': # loop outside a loop context'}`);
      } else if (byId.get(e.to)?.type === 'end') {
        L.push(`${indent}  echo "  → edge ${from} → ${to}${label}"`);
        L.push(`${indent}  ${inLoop ? 'break' : ':'}`);
      } else {
        L.push(`${indent}  echo "  → edge ${from} → ${to}${label}; continuing"`);
        L.push(`${indent}  :`);
      }
    }
    L.push(`${indent}else`);
    L.push(`${indent}  echo "WARN: no condition satisfied at '${bashDq(id)}'" >&2`);
    L.push(`${indent}  ${inLoop ? 'break' : ':'}`);
    L.push(`${indent}fi`);
  };

  const emitNode = (id: string, indent: string, inLoop: boolean): void => {
    const n = byId.get(id);
    if (!n || n.type === 'start') return;
    if (n.type === 'end') { L.push(`${indent}echo "PHASE ${bashDq(id)} → pipeline finished"`); return; }
    if (n.type === 'parallel')
      L.push(`${indent}echo "FAN-OUT ${bashDq(id)} (parallel) → activates all outputs"`);
    else if (n.type === 'join')
      L.push(`${indent}echo "BARRIER ${bashDq(id)} (join) → waits for all inputs"`);
    // `branch` = control node (router): NO `phase_<id>` (no function
    // is generated for it — only agent/command/hook have one). The routing
    // point is announced; the `emitBranch` below emits the if/elif on the state.
    else if (n.type === 'branch')
      L.push(`${indent}echo "ROUTING ${bashDq(id)} (branch) → picks the output according to the state"`);
    else L.push(`${indent}phase_${pipelineShId(id)}`);
    const outs = out.get(id) ?? [];
    if (outs.length && (n.type === 'branch' || outs.length > 1 || outs.some((e) => e.condition)))
      emitBranch(id, outs, indent, inLoop);
  };

  const idx = (id: string): number => order.indexOf(id);
  const loopStart = backEdges.length ? Math.min(...backEdges.map((e) => idx(e.to))) : -1;
  const loopEnd = backEdges.length ? Math.max(...backEdges.map((e) => idx(e.from))) : -1;

  if (backEdges.length) {
    for (const id of order.slice(0, loopStart)) emitNode(id, '  ', false);
    L.push('  local __iter=0');
    L.push('  while [ "$__iter" -lt "$MAX_ITERS" ]; do');
    L.push('    __iter=$(( __iter + 1 ))');
    L.push('    echo "── iteration $__iter / $MAX_ITERS ──"');
    for (const id of order.slice(loopStart, loopEnd + 1)) emitNode(id, '    ', true);
    L.push('  done');
    for (const id of order.slice(loopEnd + 1)) emitNode(id, '  ', false);
  } else {
    for (const id of order) emitNode(id, '  ', false);
  }
  L.push('}');
  L.push('');
  L.push('run_pipeline "$@"');
  L.push('');
  return L.join('\n');
}

/**
 * Compiles a pipeline into its emitted files (§8): `pipelines/<id>.sh` (readable bash
 * driver) + `pipelines/<id>.json` (canonical normalised pipeline). Pure, deterministic,
 * idempotent. Executes nothing (dispatch = placeholder, PIPELINE-IR §11).
 * `provenance` (optional, IR-SPEC §11bis.11): a pipeline INHERITED from a labelled base
 * (key `pipeline:<id>`) names `<label>:pipeline/<id>.toml` in its driver header; without it,
 * the header is the historical `setup/pipeline/<id>.toml`.
 */
export function emitPipelineDriver(pipeline: Pipeline, provenance?: Record<string, string>): EmittedFile[] {
  return [
    { path: `pipelines/${pipeline.id}.sh`, contents: renderPipelineDriverSh(pipeline, provenance) },
    { path: `pipelines/${pipeline.id}.json`, contents: renderPipelineJson(pipeline) },
  ];
}

/**
 * Pure predicate: is an edge condition recognised by grammar §4
 * (`var`, `var == 'val'`, `var != 'val'`)? Read-only MIRROR of the grammar of
 * `pipelineCondToBash` (to be kept in sync — consolidation belongs to the Pipeline driver).
 * Used for the build diagnostic: an UNRECOGNISED condition compiles to `false`
 * (dead edge); the CLI REPORTS it instead of losing it silently. Does NOT change
 * the shell generation.
 */
export function isRecognizedPipelineCondition(cond: string): boolean {
  return PIPELINE_COND_EQ_RE.test(cond) || PIPELINE_COND_PRESENCE_RE.test(cond);
}

// ─── Pipeline: execution (pure primitives, consumed by the CLI subcommand ──
// `pipeline-run` — NEVER the other way round). No I/O here: neither reading the
// state file nor dispatching an agent/command — that remains the CLI's role (packages/cli),
// see PIPELINE-IR §11 (real EXECUTION is out of scope for the core).

/**
 * Parses the content of a pipeline state file (`KEY=VALUE` lines, one per
 * write). EXACT MIRROR of the `state_get` semantics of the emitted bash driver
 * (`grep ^KEY= | tail -n1 | cut -d= -f2-`): last write wins, empty
 * lines and `#` comments ignored. Pure (string → object) — reading the
 * `.magcc/pipeline-<id>.state` file remains the CLI's job.
 */
export function parsePipelineState(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq);
    const value = line.slice(eq + 1);
    out[key] = value; // last write wins: assignment in reading order
  }
  return out;
}

/**
 * Evaluates an edge condition §4 on an already parsed state. Evaluation MIRROR of
 * the SAME grammar as `pipelineCondToBash`/`isRecognizedPipelineCondition`
 * (shared `PIPELINE_COND_EQ_RE`/`PIPELINE_COND_PRESENCE_RE` — never a 2nd
 * grammar): a bare `var` = presence (`state[var]` non-empty); `var == 'val'` /
 * `var != 'val'` = equality/inequality on `state[var] ?? ''`. Any UNRECOGNISED
 * form → `false` (as the driver compiles to `false`: dead edge, never
 * arbitrary code evaluated).
 */
export function evalPipelineCondition(cond: string, state: Record<string, string>): boolean {
  const m = cond.match(PIPELINE_COND_EQ_RE);
  if (m) {
    const value = state[m[1]] ?? '';
    return m[2] === '!=' ? value !== m[3] : value === m[3];
  }
  const p = cond.match(PIPELINE_COND_PRESENCE_RE);
  if (p) return (state[p[1]] ?? '') !== '';
  return false;
}

/**
 * Execution order of a pipeline (topological sort from `start` + back edges/
 * loops detected). PUBLIC wrapper of `pipelineTopo` (internal, already used
 * by `renderPipelineDriverSh`) — does NOT duplicate its DFS logic, it reuses
 * it as is so that `pipeline-run` sees EXACTLY the same order as the
 * emitted bash driver.
 */
export function pipelineExecutionOrder(pipeline: Pipeline): { order: string[]; backEdges: PipelineEdge[] } {
  return pipelineTopo(pipeline);
}

/**
 * From node `fromId`, picks the NEXT edge to follow: walks the
 * outgoing edges in their declaration order (`pipeline.edges`, filtered on
 * `from`), an edge without `condition` counting as `true`, otherwise evaluated via
 * `evalPipelineCondition`. The first satisfied edge wins. Mirror of the `if/elif`
 * generated by `renderPipelineDriverSh`/`emitBranch` (same priority, same semantics).
 * No outgoing edge OR no satisfied condition → `{ next: null,
 * terminal: false, unmatched: true }`: never a blind advance, it is up to the CLI/
 * command to WARN about it (never silent).
 */
export function pipelineNext(
  pipeline: Pipeline,
  fromId: string,
  state: Record<string, string>,
): { next: string | null; edge?: PipelineEdge; terminal: boolean; unmatched?: boolean } {
  const byId = new Map(pipeline.nodes.map((n) => [n.id, n]));
  for (const edge of pipeline.edges) {
    if (edge.from !== fromId) continue;
    const satisfied = edge.condition ? evalPipelineCondition(edge.condition, state) : true;
    if (!satisfied) continue;
    return { next: edge.to, edge, terminal: byId.get(edge.to)?.type === 'end' };
  }
  return { next: null, terminal: false, unmatched: true };
}

/**
 * Node types supported by `pipeline-run` V1: sequential
 * work nodes (`agent`/`command`) + simple control (`start`/`end`/`branch`).
 * `parallel`/`join`/`hook` remain OUT OF SCOPE for V1 — closed-vocabulary
 * doctrine (CLAUDE.md): the CLI WARNs + drops, never a silent partial
 * execution of a pipeline it cannot execute faithfully.
 */
export const PIPELINE_RUN_SUPPORTED_NODES: readonly PipelineNodeType[] = [
  'start',
  'end',
  'agent',
  'command',
  'branch',
];

/** Pure predicate: can this node type be executed by `pipeline-run` V1? */
export function isPipelineRunSupported(type: PipelineNodeType): boolean {
  return (PIPELINE_RUN_SUPPORTED_NODES as readonly string[]).includes(type);
}

/**
 * Lists the nodes of a pipeline outside the V1 scope of `pipeline-run` (`parallel`/`join`/
 * `hook`) — used for V1's flat refusal (the CLI/command WARNs + refuses
 * to execute rather than advancing partially over a graph it cannot
 * unroll faithfully).
 */
export function pipelineRunUnsupportedNodes(pipeline: Pipeline): PipelineNode[] {
  return pipeline.nodes.filter((n) => !isPipelineRunSupported(n.type));
}
