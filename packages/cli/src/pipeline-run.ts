// @jbr589/cli — `pipeline-run` command: the I/O layer for running a compiled pipeline.
// All graph/condition logic comes from `@jbr589/core` (PURE):
// `pipelineExecutionOrder`/`pipelineNext`/`parsePipelineState`/`pipelineRunUnsupportedNodes`.
// This module reimplements NEITHER the condition grammar, NOR the topological sort, NOR the
// computation of the next node: it reads `pipelines/<id>.json` and `.magcc/pipeline-<id>.state`
// (both ALWAYS relative to `process.cwd()`, never a positional `[dir]`).

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import {
  parsePipelineState, pipelineExecutionOrder, pipelineNext, pipelineRunUnsupportedNodes,
  pipelineStepDispatch, isRecognizedPipelineCondition,
  type Pipeline, type PipelineNode,
} from '@jbr589/core';

/** Single WARN message for a pipeline containing a node outside the V1 scope. */
const PIPELINE_RUN_UNSUPPORTED_MSG =
  'unsupported node type in V1: parallel/join/hook — see PIPELINE-IR §11, V1.1';

type PipelineRunLoad = { ok: true; pipeline: Pipeline } | { ok: false; problems: string[] };

/**
 * Pre-scans (at load time, BEFORE any evaluation/routing) the edge conditions of a
 * runtime pipeline `pipelines/<id>.json`, with the SAME grammar as `emitPipelines`
 * (`isRecognizedPipelineCondition`, pure core). WARNs — on the same `console.warn`
 * channel as `emitPipelines` — for each DISTINCT **unrecognised** condition (deduplicated
 * through a `Set`: the same malformed condition repeated on several edges warns only once,
 * never spam). Says NOTHING about a recognised condition that evaluates to `false` — that is
 * the normal silence of a legitimately dead edge (`evalPipelineCondition`, in the core, stays
 * unchanged).
 *
 * Closes a runtime gap: the build already WARNs (`emitPipelines`), but a pipeline EMITTED
 * BEFORE that diagnostic existed would silently run a malformed condition as `false`, never
 * warning. Chosen over a WARN inside `evalPipelineCondition` in the core: that function is
 * called in a loop by `pipelineNext` (once per candidate outgoing edge) — a WARN there would
 * spam on every evaluation; here, a single pass over ALL the edges, once per load
 * (`loadPipelineForRun`, hence once per CLI invocation), at the level where `console`/I/O
 * are already legitimate (the core stays pure, unchanged).
 */
function warnUnrecognizedPipelineConditions(pipeline: Pipeline): void {
  const seen = new Set<string>();
  for (const edge of pipeline.edges) {
    if (!edge.condition || isRecognizedPipelineCondition(edge.condition) || seen.has(edge.condition)) continue;
    seen.add(edge.condition);
    console.warn(
      `WARN: pipeline "${pipeline.id}": unrecognised condition "${edge.condition}" ` +
      `(edge ${edge.from} → ${edge.to}) → evaluated to \`false\` at runtime (dead edge, never any ` +
      `arbitrary code evaluated). Grammar §4: var | var=='val' | var!='val'.`,
    );
  }
}

/**
 * Loads the EMITTED normalised pipeline `pipelines/<id>.json` (the execution source —
 * never the TOML at runtime). DIRECT `JSON.parse` rather than `parsePipeline`: the file
 * emitted by `renderPipelineJson` has EXACTLY the `Pipeline` shape (same keys, same
 * nesting, already validated/normalised by `emitPipelines` at build time) — going back
 * through the TOML parser would be a pointless conversion of an already canonical format.
 * Missing file → `ok:false` (an unknown pipeline — run `magcc build` first).
 * Flat refusal: a pipeline containing a node outside the V1 scope (`parallel`/
 * `join`/`hook`, `pipelineRunUnsupportedNodes` non-empty) is NOT returned as usable
 * — WARN (same channel as `emitPipelines`) + `ok:false`, BEFORE any routing computation,
 * for ALL modes (never a silent partial execution of a graph this CLI cannot unroll
 * faithfully). Even before that flat refusal, it pre-scans the edge conditions
 * (`warnUnrecognizedPipelineConditions`) — a pipeline emitted before the build diagnostic
 * existed never warned at runtime about a malformed condition (silently `false`, dead edge).
 */
function loadPipelineForRun(id: string): PipelineRunLoad {
  const path = join(process.cwd(), 'pipelines', `${id}.json`);
  if (!existsSync(path))
    return {
      ok: false,
      problems: [`unknown pipeline — run \`magcc build\` first (${path} not found).`],
    };
  let pipeline: Pipeline;
  try {
    pipeline = JSON.parse(readFileSync(path, 'utf8')) as Pipeline;
  } catch (err) {
    return { ok: false, problems: [`pipeline "${id}": invalid JSON (${(err as Error).message}).`] };
  }
  warnUnrecognizedPipelineConditions(pipeline);
  const unsupported = pipelineRunUnsupportedNodes(pipeline);
  if (unsupported.length) {
    const list = unsupported.map((n) => `${n.id} (${n.type})`).join(', ');
    const msg = `${PIPELINE_RUN_UNSUPPORTED_MSG} — node(s) dropped: ${list}.`;
    console.warn(`WARN: pipeline "${id}": ${msg}`);
    return { ok: false, problems: [msg] };
  }
  return { ok: true, pipeline };
}

/** Path of the runtime state file (gitignored, `.magcc/`) — ALWAYS relative to cwd. */
function pipelineStatePath(id: string): string {
  return join(process.cwd(), '.magcc', `pipeline-${id}.state`);
}

/** Defaults of `pipeline.state` (`v.default`), same semantics as `renderPipelineDriverSh`. */
function pipelineStateDefaults(pipeline: Pipeline): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(pipeline.state)) if (v.default !== undefined) out[k] = v.default;
  return out;
}

/** Current state: read from `.magcc/pipeline-<id>.state` if it exists, otherwise the defaults. */
function readCurrentPipelineState(pipeline: Pipeline): Record<string, string> {
  const path = pipelineStatePath(pipeline.id);
  if (!existsSync(path)) return pipelineStateDefaults(pipeline);
  return parsePipelineState(readFileSync(path, 'utf8'));
}

type PipelineRunNodeInfo = {
  id: string;
  type: PipelineNode['type'];
  label?: string;
  dispatch?: { id: string; type: string; ref?: string; agent?: string; label?: string; runner?: string };
  outgoing?: { to: string; condition?: string }[];
};

/**
 * `--json` view of a node: work nodes (`agent`/`command`) carry their dispatch
 * target; `branch` nodes carry their outgoing conditions (in edge declaration
 * order, the same order as `pipelineNext`).
 */
function pipelineRunNodeInfo(pipeline: Pipeline, n: PipelineNode): PipelineRunNodeInfo {
  const info: PipelineRunNodeInfo = { id: n.id, type: n.type };
  if (n.label !== undefined) info.label = n.label;
  if (n.type === 'agent' || n.type === 'command')
    info.dispatch = {
      id: n.id, type: n.type, ref: n.ref, agent: n.agent, label: n.label,
      ...(n.runner !== undefined ? { runner: n.runner } : {}),
    };
  if (n.type === 'branch')
    info.outgoing = pipeline.edges
      .filter((e) => e.from === n.id)
      .map((e) => ({ to: e.to, condition: e.condition }));
  return info;
}

/**
 * `pipeline-run --json <id>`: a data query (like `deps --json`) —
 * ALWAYS exit 0, even with `ok:false` (unknown/invalid pipeline, or outside the V1 scope): it
 * is up to the consumer (the `/pipeline-run` command) to read the `ok` field.
 */
function pipelineRunJson(id: string): void {
  const loaded = loadPipelineForRun(id);
  if (!loaded.ok) {
    console.log(JSON.stringify({ ok: false, id, order: [], nodes: [], state: null, problems: loaded.problems }));
    return;
  }
  const { pipeline } = loaded;
  const { order } = pipelineExecutionOrder(pipeline);
  const nodes = pipeline.nodes.map((n) => pipelineRunNodeInfo(pipeline, n));
  const state = { schema: pipeline.state, current: readCurrentPipelineState(pipeline) };
  console.log(JSON.stringify({ ok: true, id, order, nodes, state, problems: [] }));
}

/**
 * `pipeline-run --init <id>`: (re)writes `.magcc/pipeline-<id>.state` with the DEFAULTS of
 * `pipeline.state` — same semantics as the emitted bash driver (`: > "$STATE_FILE" ;
 * echo "promote=no" >> "$STATE_FILE"`, `renderPipelineDriverSh`): resets the
 * file rather than appending to it, creates `.magcc/` if needed (`mkdirSync recursive`).
 */
function pipelineRunInit(id: string): void {
  const loaded = loadPipelineForRun(id);
  if (!loaded.ok) {
    console.log(JSON.stringify({ ok: false, id, state: null, problems: loaded.problems }));
    return;
  }
  const defaults = pipelineStateDefaults(loaded.pipeline);
  const path = pipelineStatePath(id);
  mkdirSync(dirname(path), { recursive: true });
  const lines = Object.entries(defaults).map(([k, v]) => `${k}=${v}`);
  writeFileSync(path, lines.length ? `${lines.join('\n')}\n` : '');
  console.log(JSON.stringify({ ok: true, id, state: defaults, problems: [] }));
}

/**
 * `pipeline-run --set <id> <key>=<value>`: VALIDATED write (closed vocabulary,
 * CLAUDE.md) — `key` absent from `pipeline.state`, OR a variable with `values` (enum) and
 * `value` outside the table → WARN (same channel as `emitPipelines`) + DROPS, writes NOTHING,
 * never a silent cast. Otherwise APPENDS `key=value` (never an in-place rewrite:
 * last write wins on read, `parsePipelineState`/`state_get`, same format as the state
 * file emitted by the bash driver).
 */
function pipelineRunSet(id: string, assignment: string | undefined): void {
  const loaded = loadPipelineForRun(id);
  if (!loaded.ok) {
    console.log(JSON.stringify({ ok: false, id, state: null, problems: loaded.problems }));
    return;
  }
  const { pipeline } = loaded;
  const eq = assignment ? assignment.indexOf('=') : -1;
  if (!assignment || eq === -1) {
    console.error(`usage: cli pipeline-run --set <id> <key>=<value> (received ${JSON.stringify(assignment ?? '')})`);
    process.exit(2);
  }
  const key = assignment.slice(0, eq);
  const value = assignment.slice(eq + 1);

  const schema = pipeline.state[key];
  if (!schema) {
    const known = Object.keys(pipeline.state).join(', ') || '(none)';
    const msg = `pipeline "${id}": unknown state key "${key}" (vocabulary: ${known}) — dropped.`;
    console.warn(`WARN: ${msg}`);
    console.log(JSON.stringify({ ok: false, id, state: readCurrentPipelineState(pipeline), problems: [msg] }));
    return;
  }
  if (schema.values && !schema.values.includes(value)) {
    const msg =
      `pipeline "${id}": value "${value}" outside the closed vocabulary of "${key}" ` +
      `(${schema.values.join(', ')}) — dropped.`;
    console.warn(`WARN: ${msg}`);
    console.log(JSON.stringify({ ok: false, id, state: readCurrentPipelineState(pipeline), problems: [msg] }));
    return;
  }

  const path = pipelineStatePath(id);
  mkdirSync(dirname(path), { recursive: true });
  const prior = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const sep = prior.length && !prior.endsWith('\n') ? '\n' : '';
  writeFileSync(path, `${prior}${sep}${key}=${value}\n`);
  console.log(
    JSON.stringify({ ok: true, id, state: parsePipelineState(readFileSync(path, 'utf8')), problems: [] }),
  );
}

type PipelineRunKind = 'work' | 'branch' | 'control' | 'end';

/**
 * Classifies the `from` node for the harness: `work` (agent/command, to be
 * delegated); `branch` (routing already resolved by `pipelineNext` below); `end`
 * (pipeline finished); `control` = everything else (`start` — expected, a simple pass-through;
 * `parallel`/`join`/`hook` should never reach this point, already refused
 * by `loadPipelineForRun`).
 */
function pipelineRunKind(type: PipelineNode['type']): PipelineRunKind {
  if (type === 'agent' || type === 'command') return 'work';
  if (type === 'branch') return 'branch';
  if (type === 'end') return 'end';
  return 'control';
}

/**
 * `pipeline-run --step <id> --from <node>`: computes the NEXT node from `<node>`
 * via `pipelineNext` (pure) on the CURRENT state (`readCurrentPipelineState` — the
 * defaults if `.magcc/pipeline-<id>.state` does not exist yet, e.g. before `--init`).
 * `unmatched` (no condition satisfied) → WARN + `ok:false`: never a
 * blind advance, it is up to the harness to stop there.
 */
function pipelineRunStep(id: string, from: string | undefined): void {
  if (!from) {
    console.error('usage: cli pipeline-run --step <id> --from <node>');
    process.exit(2);
  }
  const loaded = loadPipelineForRun(id);
  if (!loaded.ok) {
    console.log(JSON.stringify({ ok: false, id, from, problems: loaded.problems }));
    return;
  }
  const { pipeline } = loaded;
  const node = pipeline.nodes.find((n) => n.id === from);
  if (!node) {
    const msg = `pipeline "${id}": unknown node "${from}".`;
    console.warn(`WARN: ${msg}`);
    console.log(JSON.stringify({ ok: false, id, from, problems: [msg] }));
    return;
  }

  const kind = pipelineRunKind(node.type);
  const dispatch =
    kind === 'work' ? pipelineStepDispatch(node) : undefined;

  if (kind === 'end') {
    console.log(JSON.stringify({ ok: true, id, from, kind, dispatch, next: null, terminal: false }));
    return;
  }

  const state = readCurrentPipelineState(pipeline);
  const result = pipelineNext(pipeline, from, state);

  if (result.unmatched) {
    const msg = `pipeline "${id}": no condition satisfied from "${from}" — routing refused (never a blind advance).`;
    console.warn(`WARN: ${msg}`);
    console.log(
      JSON.stringify({
        ok: false, id, from, kind, dispatch, next: null, terminal: false, unmatched: true, problems: [msg],
      }),
    );
    return;
  }

  console.log(
    JSON.stringify({
      ok: true, id, from, kind, dispatch, next: result.next, edge: result.edge, terminal: result.terminal,
    }),
  );
}

/**
 * `pipeline-run --json|--init|--set|--step <id> [...]`: internal dispatch of the 4 modes
 * (argument resolution). `rest` = `process.argv.slice(3)`, the args AFTER
 * `pipeline-run` (same convention as `deps` above).
 */
export function pipelineRun(rest: string[]): void {
  if (rest.includes('--json')) {
    const id = rest.find((a) => !a.startsWith('--'));
    if (!id) { console.error('usage: cli pipeline-run --json <id>'); process.exit(2); }
    pipelineRunJson(id);
  } else if (rest.includes('--init')) {
    const id = rest.find((a) => !a.startsWith('--'));
    if (!id) { console.error('usage: cli pipeline-run --init <id>'); process.exit(2); }
    pipelineRunInit(id);
  } else if (rest.includes('--set')) {
    const idx = rest.indexOf('--set');
    pipelineRunSet(rest[idx + 1], rest[idx + 2]);
  } else if (rest.includes('--step')) {
    const idx = rest.indexOf('--step');
    const id = rest[idx + 1];
    const fromIdx = rest.indexOf('--from');
    if (!id) { console.error('usage: cli pipeline-run --step <id> --from <node>'); process.exit(2); }
    pipelineRunStep(id, fromIdx !== -1 ? rest[fromIdx + 1] : undefined);
  } else {
    console.error(
      'usage: cli pipeline-run --json <id> | --init <id> | --set <id> <key>=<value> | ' +
      '--step <id> --from <node>',
    );
    process.exit(2);
  }
}
