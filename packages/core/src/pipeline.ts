// @jbr589/core — Pipeline IR: types + validation (PURE submodule).
//
// Extracted from `index.ts` (PIPELINE-IR.md) WITHOUT any change in behaviour. Design
// constraint: NO import (neither external `yaml`/`smol-toml` nor internal `./index`).
// This submodule is therefore TOTALLY standalone — importable into a browser bundle
// (viewer or editor) by subpath without pulling in either the rest of the IR or its parsing deps,
// and without coupling that bundle's type-check to `index.ts`. `index.ts` re-exports it
// in full: the `@jbr589/core` barrel remains intact (zero Bun regression).
// See ADR-001 §3.4: PURE (no I/O).

// ─── Pipeline IR (neutral types, target: driver §8) ──────────────────────────────

/** Node type (closed, neutral). Work: agent/command/hook. Control: the rest. */
export type PipelineNodeType =
  | 'start' | 'end' | 'agent' | 'command' | 'hook' | 'parallel' | 'join' | 'branch';

/** Executor of an `agent` node (closed, neutral vocabulary). */
export const PIPELINE_RUNNERS = ['agent', 'delegate'] as const;
export type PipelineRunner = (typeof PIPELINE_RUNNERS)[number];

/** Graph node. `ref` = agent/command/hook id; `agent` = overriding executor. */
export interface PipelineNode {
  id: string;
  type: PipelineNodeType;
  ref?: string;
  agent?: string;
  label?: string;
  /** Executor: `agent` (default) | `delegate` — `agent` nodes only; `label` = statement. */
  runner?: PipelineRunner;
}

/**
 * Dispatch view (pure) of a work node for `pipeline-run --step`: `runner`
 * is only exposed if it is defined (key absent otherwise).
 */
export function pipelineStepDispatch(n: PipelineNode): {
  type: string; ref?: string; agent?: string; label?: string; runner?: PipelineRunner;
} {
  const d: { type: string; ref?: string; agent?: string; label?: string; runner?: PipelineRunner } =
    { type: n.type, ref: n.ref, agent: n.agent, label: n.label };
  if (n.runner !== undefined) d.runner = n.runner;
  return d;
}

/** Directed edge `from`→`to`, with an optional guard evaluated on the state (§4). */
export interface PipelineEdge {
  from: string;
  to: string;
  condition?: string;
}

/** Typed state variable (§5). `values` for enums; `default` initialises the state. */
export interface PipelineStateVar {
  type: string;
  required?: boolean;
  default?: string;
  values?: string[];
}

/** A pipeline = a typed directed graph (nodes + edges) over a shared state (§2). */
export interface Pipeline {
  id: string;
  description: string;
  state: Record<string, PipelineStateVar>;
  nodes: PipelineNode[];
  edges: PipelineEdge[];
}

// ─── Pipeline: validation (pure) ─────────────────────────────────────────────────

/**
 * Subset of `Setup` (index.ts) actually read by `validatePipeline`: only the declared
 * agent/command/hook ids. This parameter is typed STRUCTURALLY here
 * (rather than importing the full `Setup`) to keep this module WITHOUT any import
 * — a condition for a light browser bundle and a type-check decoupled from the IR. `Setup`
 * remains assignable to this type (widening) → zero regression for the existing
 * callers (CLI, tests).  */
export interface PipelineValidationSetup {
  agents?: { id: string }[];
  commands?: { id: string }[];
  hooks?: { id: string }[];
}

/**
 * Allowed charset for Pipeline node ids and state keys (hardening
 * of the emitted bash driver): these values feed bash function names, `KEY=VALUE`
 * keys of the state file and `echo`s of the generated driver. A closed charset makes
 * them safe BY CONSTRUCTION (fail-fast at validation), in addition to — not in
 * place of — the best-effort escaping applied at rendering (`bashDq` /
 * `bashCommentFlatten` in `renderPipelineDriverSh`).
 */
const PIPELINE_IDENT_RE = /^[A-Za-z0-9_.-]+$/;

/**
 * Validates a pipeline against the setup. Returns the list of problems (empty = OK):
 * missing start/end, duplicate ids, node id or state key outside the charset,
 * edge referencing an unknown node, work node without `ref` or whose
 * `ref`/`agent` does not exist in the setup.
 * The CLI treats any problem as a hard error (build/check throw).
 */
export function validatePipeline(pipeline: Pipeline, setup: PipelineValidationSetup): string[] {
  const problems: string[] = [];
  if (!PIPELINE_IDENT_RE.test(pipeline.id))
    problems.push(
      `pipeline id outside the allowed charset (letters/digits/"_"/"."/"-" only): "${pipeline.id}"`,
    );
  const ids = new Set<string>();
  for (const n of pipeline.nodes) {
    if (ids.has(n.id)) problems.push(`duplicate node: "${n.id}"`);
    ids.add(n.id);
    if (!PIPELINE_IDENT_RE.test(n.id))
      problems.push(
        `node id outside the allowed charset (letters/digits/"_"/"."/"-" only): "${n.id}"`,
      );
  }
  for (const k of Object.keys(pipeline.state)) {
    if (!PIPELINE_IDENT_RE.test(k))
      problems.push(
        `state key outside the allowed charset (letters/digits/"_"/"."/"-" only): "${k}"`,
      );
  }
  const starts = pipeline.nodes.filter((n) => n.type === 'start');
  const ends = pipeline.nodes.filter((n) => n.type === 'end');
  if (starts.length === 0) problems.push('no "start" node');
  if (starts.length > 1) problems.push(`several "start" nodes (${starts.length}) — only one allowed`);
  if (ends.length === 0) problems.push('no "end" node');

  const agentIds = new Set((setup.agents ?? []).map((a) => a.id));
  const commandIds = new Set((setup.commands ?? []).map((c) => c.id));
  const hookIds = new Set((setup.hooks ?? []).map((h) => h.id));
  for (const n of pipeline.nodes) {
    if (n.type === 'agent') {
      const ref = n.ref ?? n.agent;
      if (!ref) problems.push(`node "${n.id}" (agent) without "ref"`);
      else if (!agentIds.has(ref)) problems.push(`node "${n.id}" references an unknown agent: "${ref}"`);
    } else if (n.type === 'command') {
      if (!n.ref) problems.push(`node "${n.id}" (command) without "ref"`);
      else if (!commandIds.has(n.ref)) problems.push(`node "${n.id}" references an unknown command: "${n.ref}"`);
    } else if (n.type === 'hook') {
      if (!n.ref) problems.push(`node "${n.id}" (hook) without "ref"`);
      else if (!hookIds.has(n.ref)) problems.push(`node "${n.id}" references an unknown hook: "${n.ref}"`);
    }
    if (n.runner !== undefined) {
      if (n.type !== 'agent')
        problems.push(`node "${n.id}" (${n.type}): runner is only supported on an agent node in this iteration`);
      else if (n.runner === 'delegate' && !(n.label ?? '').trim())
        problems.push(`node "${n.id}": a delegated node carries its statement in label`);
    }
    if (n.agent && n.type !== 'agent' && !agentIds.has(n.agent))
      problems.push(`node "${n.id}": unknown executing agent "${n.agent}"`);
  }
  for (const e of pipeline.edges) {
    if (!ids.has(e.from)) problems.push(`edge from an unknown node: "${e.from}" → "${e.to}"`);
    if (!ids.has(e.to)) problems.push(`edge to an unknown node: "${e.from}" → "${e.to}"`);
  }
  return problems;
}

// ─── Pipeline: neutral TOML export (pure) ─────────────────────────────────────────
// Symmetric writer of `parsePipeline` (index.ts, via smol-toml) — but this module
// stays ZERO IMPORT (file-header constraint): no dependency on
// smol-toml or on any third-party TOML writer, string built by hand.
// Round-trip proven in tests (packages/core/test/) against `setup/pipeline/*.toml`.

/**
 * Escapes a string for a TOML basic string (double quotes, single line):
 * `\`/`"` + the usual control characters via their named sequences, any
 * other control character (< 0x20) via `\u00XX`. Without this escaping, a
 * `description`/`label`/`condition` containing a newline or a tab
 * would break the TOML syntax — breaking the `parse(render(parse(src)))` round-trip outright.
 */
function tomlString(s: string): string {
  let out = '"';
  for (const ch of s) {
    switch (ch) {
      case '\\': out += '\\\\'; break;
      case '"': out += '\\"'; break;
      case '\n': out += '\\n'; break;
      case '\r': out += '\\r'; break;
      case '\t': out += '\\t'; break;
      case '\b': out += '\\b'; break;
      case '\f': out += '\\f'; break;
      default:
        out += ch.charCodeAt(0) < 0x20 ? `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}` : ch;
    }
  }
  return out + '"';
}

/** TOML array of strings, single line (enum `values` stay short). */
function tomlStringArray(a: string[]): string {
  return `[${a.map(tomlString).join(', ')}]`;
}

/**
 * Renders a Pipeline as neutral TOML — symmetric to `parsePipeline`: `[pipeline]` (meta),
 * `[state."<key>"]` (one sub-table PER variable, key always quoted — a variable id
 * allowed by `PIPELINE_IDENT_RE` can contain a `.`, which would break
 * the nesting of the TOML table path if it were not quoted), `[[node]]`,
 * `[[edge]]`. NO `x`/`y` field: these are not fields of `Pipeline` (they
 * live in a graphical editor's view-model, outside this type) — an object
 * that carried them anyway (e.g. `EditorPipeline`, structurally assignable to
 * `Pipeline`) would therefore never have them read here. Pure, deterministic: follows the
 * declaration order of `pipeline.state`/`pipeline.nodes`/`pipeline.edges`.
 */
export function renderPipelineToml(pipeline: Pipeline): string {
  const lines: string[] = ['[pipeline]', `id = ${tomlString(pipeline.id)}`];
  if (pipeline.description) lines.push(`description = ${tomlString(pipeline.description)}`);

  for (const [key, v] of Object.entries(pipeline.state)) {
    lines.push('', `[state.${tomlString(key)}]`, `type = ${tomlString(v.type)}`);
    if (v.required !== undefined) lines.push(`required = ${v.required}`);
    if (v.default !== undefined) lines.push(`default = ${tomlString(v.default)}`);
    if (v.values !== undefined) lines.push(`values = ${tomlStringArray(v.values)}`);
  }

  for (const n of pipeline.nodes) {
    lines.push('', '[[node]]', `id = ${tomlString(n.id)}`, `type = ${tomlString(n.type)}`);
    if (n.ref !== undefined) lines.push(`ref = ${tomlString(n.ref)}`);
    if (n.agent !== undefined) lines.push(`agent = ${tomlString(n.agent)}`);
    if (n.label !== undefined) lines.push(`label = ${tomlString(n.label)}`);
    if (n.runner !== undefined) lines.push(`runner = ${tomlString(n.runner)}`);
  }

  for (const e of pipeline.edges) {
    lines.push('', '[[edge]]', `from = ${tomlString(e.from)}`, `to = ${tomlString(e.to)}`);
    if (e.condition !== undefined) lines.push(`condition = ${tomlString(e.condition)}`);
  }

  return `${lines.join('\n')}\n`;
}
