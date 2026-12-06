// Pipeline IR → driver (PIPELINE-IR §8). parsePipeline / validatePipeline / emitPipelineDriver.
// PURE core: parsing + validation + compilation to a bash driver + normalised JSON.
// EXECUTION is OUT OF SCOPE (PIPELINE-IR §11): the emitted dispatch is a placeholder.
import { test, expect } from 'bun:test';
import {
  parsePipeline, validatePipeline, emitPipelineDriver, parsePolicy, isRecognizedPipelineCondition,
  type Setup, type Agent, type Pipeline, type EmittedFile,
} from '@jbr589/core';

const policy = parsePolicy(`
default_provider = "anthropic"
[tiers.anthropic]
standard = "claude-sonnet-5"
`);

const agent = (id: string): Agent => ({
  id, name: id, description: '', tier: 'standard', capabilities: [], body: '',
});

// The demo pipeline.
const DEMO = `[pipeline]
id = "plan-pipeline"
description = "Plan → execution → review, with a rejection loop (PIPELINE-IR §6)."

[state]
verdict = { type = "enum", values = ["approved", "rejected"] }

[[node]]
id = "start"
type = "start"
[[node]]
id = "plan"
type = "agent"
ref = "planner"
label = "plan"
[[node]]
id = "exec"
type = "agent"
ref = "engineer"
label = "exec"
[[node]]
id = "review"
type = "agent"
ref = "reviewer"
label = "review"
[[node]]
id = "end"
type = "end"

[[edge]]
from = "start"
to = "plan"
[[edge]]
from = "plan"
to = "exec"
[[edge]]
from = "exec"
to = "review"
[[edge]]
from = "review"
to = "end"
condition = "verdict == 'approved'"
[[edge]]
from = "review"
to = "plan"
condition = "verdict == 'rejected'"
`;

const setupOf = (over: Partial<Setup> = {}): Setup => ({
  agents: [agent('planner'), agent('engineer'), agent('reviewer')],
  commands: [], policy, hooks: [], mcp: [], pipelines: [], ...over,
});
const find = (fs: EmittedFile[], path: string): EmittedFile =>
  fs.find((f) => f.path === path)!;
const shOf = (pipeline: Pipeline): string => find(emitPipelineDriver(pipeline), `pipelines/${pipeline.id}.sh`).contents;
const jsonOf = (pipeline: Pipeline): string => find(emitPipelineDriver(pipeline), `pipelines/${pipeline.id}.json`).contents;

// ── parsePipeline: round-trip of the demo ─────────────────────────────────────────
test('parsePipeline: round-trip of the demo (meta, state, nodes, edges)', () => {
  const f = parsePipeline(DEMO, 'fallback');
  expect(f.id).toBe('plan-pipeline');
  expect(f.description).toContain('rejection loop');
  expect(f.state.verdict).toEqual({ type: 'enum', values: ['approved', 'rejected'] });
  expect(f.nodes.map((n) => n.id)).toEqual(['start', 'plan', 'exec', 'review', 'end']);
  expect(f.nodes.find((n) => n.id === 'plan')).toEqual({
    id: 'plan', type: 'agent', ref: 'planner', label: 'plan',
  });
  expect(f.edges).toHaveLength(5);
  expect(f.edges[3]).toEqual({ from: 'review', to: 'end', condition: "verdict == 'approved'" });
  expect(f.edges[4]).toEqual({ from: 'review', to: 'plan', condition: "verdict == 'rejected'" });
});

test('parsePipeline: fallback id if [pipeline].id is missing', () => {
  expect(parsePipeline('[[node]]\nid="s"\ntype="start"', 'my-pipeline').id).toBe('my-pipeline');
});

// ── validatePipeline: valid pipeline → no problems ────────────────────────────────────
test('validatePipeline: the demo is valid (0 problems)', () => {
  expect(validatePipeline(parsePipeline(DEMO, 'x'), setupOf())).toEqual([]);
});

// ── validatePipeline: unknown node ref ────────────────────────────────────────────
test('validatePipeline: reports an unknown agent', () => {
  const f = parsePipeline(DEMO.replace('ref = "planner"', 'ref = "ghost"'), 'x');
  const problems = validatePipeline(f, setupOf());
  expect(problems.some((p) => p.includes('ghost') && p.includes('unknown agent'))).toBe(true);
});

// ── validatePipeline: dangling edge ───────────────────────────────────────────────
test('validatePipeline: reports an edge to an unknown node', () => {
  const f = parsePipeline(DEMO + '\n[[edge]]\nfrom = "review"\nto = "nowhere"\n', 'x');
  const problems = validatePipeline(f, setupOf());
  expect(problems.some((p) => p.includes('nowhere') && p.includes('unknown'))).toBe(true);
});

test('validatePipeline: reports the missing start', () => {
  const f = parsePipeline('[pipeline]\nid="x"\n[[node]]\nid="end"\ntype="end"', 'x');
  expect(validatePipeline(f, setupOf()).some((p) => p.includes('no "start" node'))).toBe(true);
});

// ── .sh driver: steps in topological order ────────────────────────────────────
test('.sh driver: steps in topological order + generated header', () => {
  const sh = shOf(parsePipeline(DEMO, 'x'));
  expect(sh.startsWith('#!/usr/bin/env bash\n')).toBe(true);
  expect(sh).toContain('do not edit by hand');
  const iPlan = sh.indexOf('PHASE plan');
  const iExec = sh.indexOf('PHASE exec');
  const iReview = sh.indexOf('PHASE review');
  const iEnd = sh.indexOf('PHASE end');
  expect(iPlan).toBeGreaterThan(0);
  expect(iPlan).toBeLessThan(iExec);
  expect(iExec).toBeLessThan(iReview);
  expect(iReview).toBeLessThan(iEnd);
  // dispatch = placeholder (execution out of scope, §11)
  expect(sh).toContain('DISPATCH PLACEHOLDER');
  expect(sh).toContain('delegates to agent:planner');
});

// ── .sh driver: branch on verdict ─────────────────────────────────────────────
test('.sh driver: if/elif branch on the verdict state', () => {
  const sh = shOf(parsePipeline(DEMO, 'x'));
  expect(sh).toContain('[ "$(state_get verdict)" = "approved" ]');
  expect(sh).toContain('[ "$(state_get verdict)" = "rejected" ]');
  expect(sh).toContain("branch on 'review'");
});

// ── .sh driver: bounded loop on the back edge ─────────────────────────────────
test('.sh driver: the back-edge becomes a bounded while loop', () => {
  const sh = shOf(parsePipeline(DEMO, 'x'));
  expect(sh).toContain('while [ "$__iter" -lt "$MAX_ITERS" ]');
  expect(sh).toContain('continue');   // back edge review → plan
  expect(sh).toContain('break');      // edge review → end
  expect(sh).toContain('back edge (loop): review → plan');
});

// ── .sh driver: syntactically valid bash ──────────────────────────────────────
test('.sh driver: passes bash -n (valid syntax)', () => {
  const sh = shOf(parsePipeline(DEMO, 'x'));
  const proc = Bun.spawnSync(['bash', '-n', '/dev/stdin'], { stdin: Buffer.from(sh) });
  expect(proc.exitCode).toBe(0);
});

// ── .json driver: normalised shape ────────────────────────────────────────────
test('.json driver: normalised pipeline (nodes ref/label, edges condition)', () => {
  const norm = JSON.parse(jsonOf(parsePipeline(DEMO, 'x')));
  expect(norm.id).toBe('plan-pipeline');
  expect(norm.nodes.find((n: { id: string }) => n.id === 'plan')).toEqual({
    id: 'plan', type: 'agent', ref: 'planner', label: 'plan',
  });
  expect(norm.edges[3]).toEqual({ from: 'review', to: 'end', condition: "verdict == 'approved'" });
  expect(jsonOf(parsePipeline(DEMO, 'x')).endsWith('\n')).toBe(true);
});

// A `not.toContain('"x"')` assertion would be VACUOUS — the demo has no
// authoring x/y field anyway, so such an assertion would hold by construction
// and could never detect a regression. Hence a pipeline whose nodes ACTUALLY
// CARRY x/y (draft form), to prove that `parsePipeline` ignores them and that
// they NEVER make it through to the emitted normalised JSON.
test('.json driver: authoring x/y (draft form) are really absent from the normalised JSON', () => {
  const withXY = `[pipeline]
id = "with-xy"
[[node]]
id = "start"
type = "start"
x = 100
y = 200
[[node]]
id = "end"
type = "end"
x = 300
y = 200
[[edge]]
from = "start"
to = "end"
`;
  const norm = JSON.parse(jsonOf(parsePipeline(withXY, 'with-xy')));
  // Strict STRUCTURAL comparison: if x/y survived the parse, `toEqual` would
  // fail (extra keys), unlike a vacuous `not.toContain('"x"')`.
  expect(norm.nodes).toEqual([
    { id: 'start', type: 'start' },
    { id: 'end', type: 'end' },
  ]);
  expect(JSON.stringify(norm)).not.toContain('100');
  expect(JSON.stringify(norm)).not.toContain('300');
});

// ── Linear without a loop: no while ───────────────────────────────────────────
test('.sh driver: linear pipeline (no back-edge) emits no while', () => {
  const linear = `[pipeline]
id = "lin"
[[node]]
id = "start"
type = "start"
[[node]]
id = "work"
type = "command"
ref = "build"
[[node]]
id = "end"
type = "end"
[[edge]]
from = "start"
to = "work"
[[edge]]
from = "work"
to = "end"`;
  const sh = shOf(parsePipeline(linear, 'lin'));
  expect(sh).not.toContain('while');
  expect(sh).toContain('PHASE work → delegates to command:build');
});

// A test named "emit: a pipeline with an unknown ref must be rejected" would NOT
// test emission — it would merely call `validatePipeline` again (already covered
// word for word by "validatePipeline: reports an unknown agent" above), under a
// misleading title suggesting a CLI/emit-side check. The REAL emission check
// (the CLI must throw before writing a single file, see `emitPipelines` in
// packages/cli/src/index.ts) lives in packages/cli/test/cli-e2e.test.ts.

// ── Edge condition grammar (PIPELINE-IR §4) — MIRRORS pipelineCondToBash ──────────
// `isRecognizedPipelineCondition` serves as a pure diagnostic for the CLI (a build-time WARN
// about an unrecognised condition and dead edge, see cli-e2e.test.ts): a
// condition outside the grammar (`var`, `var=='val'`, `var!='val'`) compiles to
// `false` on the driver side — a silently dead edge without this safeguard.
test('isRecognizedPipelineCondition: grammar of §4 recognised (var, var==\'val\', var!=\'val\')', () => {
  expect(isRecognizedPipelineCondition('verdict')).toBe(true);
  expect(isRecognizedPipelineCondition("verdict == 'approved'")).toBe(true);
  expect(isRecognizedPipelineCondition("verdict != 'rejected'")).toBe(true);
});

test('isRecognizedPipelineCondition: form outside the grammar ("foo ~~ bar") → NOT recognised', () => {
  expect(isRecognizedPipelineCondition('foo ~~ bar')).toBe(false);
});

// ── Determinism / idempotence ─────────────────────────────────────────────────
test('emitPipelineDriver: deterministic (two identical emissions)', () => {
  const f = parsePipeline(DEMO, 'x');
  expect(emitPipelineDriver(f)).toEqual(emitPipelineDriver(f));
  expect(emitPipelineDriver(parsePipeline(DEMO, 'x'))).toEqual(emitPipelineDriver(parsePipeline(DEMO, 'x')));
});
