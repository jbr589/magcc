// `pipeline-run --json|--init|--set|--step` — I/O layer on top of the
// PURE core primitives (`pipelineExecutionOrder`/`pipelineNext`/`parsePipelineState`/
// `pipelineRunUnsupportedNodes`, see `packages/core/test/pipeline-run.test.ts`). Same discipline as
// `deps-cli.test.ts`/`cli-e2e.test.ts`: the CLI is NEVER imported directly (its root
// module runs a command on load according to `process.argv`) — driven in a subprocess,
// fixtures ALWAYS under `mkdtempSync(os.tmpdir())`, never the repository's real `.magcc/`. The
// working directory of the subprocess (`cwd`) IS the temporary project directory:
// `pipeline-run` reads `pipelines/<id>.json` and reads/writes `.magcc/pipeline-<id>.state` ALWAYS relative to
// `process.cwd()` (no positional `[dir]`) —
// it is `cwd` that isolates each test from the real `.magcc/`, never a dedicated flag.
import { test, expect, afterEach } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const CLI = join(import.meta.dir, '..', 'src', 'bin.ts');
const REPO_ROOT = resolve(import.meta.dir, '..', '..', '..');

// EMITTED normalised pipeline (exact `renderPipelineJson` shape) — a frozen copy, independent of the
// repository's current build, of a demonstration pipeline (start → capture(command) →
// triage(branch) → plan(command+agent) → end, `promote` state enum yes/no, default no).
const PLAN_PIPELINE_JSON = {
  id: 'plan-pipeline',
  description: 'From idea to plan (test fixture, mirror of the real pipeline).',
  state: { promote: { type: 'enum', default: 'no', values: ['yes', 'no'] } },
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'capture', type: 'command', ref: 'idea', label: 'Capture the idea' },
    { id: 'triage', type: 'branch', label: 'Ripe idea to promote?' },
    { id: 'plan', type: 'command', ref: 'plan-action', agent: 'planner-agent', label: 'Promote to a plan' },
    { id: 'end', type: 'end' },
  ],
  edges: [
    { from: 'start', to: 'capture' },
    { from: 'capture', to: 'triage' },
    { from: 'triage', to: 'plan', condition: "promote == 'yes'" },
    { from: 'triage', to: 'end', condition: "promote == 'no'" },
    { from: 'plan', to: 'end' },
  ],
};

// DISPOSABLE synthetic fixture: a `parallel` node outside the V1 scope — never committed
// anywhere, built on the fly to prove the clean refusal.
const PARALLEL_PIPELINE_JSON = {
  id: 'synthetic-parallel',
  description: 'disposable fixture: node outside the V1 scope.',
  state: {},
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'fan', type: 'parallel' },
    { id: 'end', type: 'end' },
  ],
  edges: [
    { from: 'start', to: 'fan' },
    { from: 'fan', to: 'end' },
  ],
};

// DISPOSABLE synthetic fixture: an edge with an UNRECOGNISED condition ("foo ~= 'x'",
// outside the §4 grammar), an edge with a RECOGNISED but false condition ("foo == 'other'",
// normal silence, legitimate dead edge), and a catch-all edge without a condition
// (always true) — to PROVE that routing does ignore the unrecognised edge
// (never evaluated to `true` by mistake) rather than merely observing an isolated WARN.
const BAD_CONDITION_PIPELINE_JSON = {
  id: 'synthetic-bad-condition',
  description: 'disposable fixture: edge conditions (L3) — unrecognised vs recognised-but-false.',
  state: { foo: { type: 'enum', default: 'z', values: ['z', 'other'] } },
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'triage', type: 'branch' },
    { id: 'a', type: 'end' },
    { id: 'b', type: 'end' },
    { id: 'c', type: 'end' },
  ],
  edges: [
    { from: 'start', to: 'triage' },
    { from: 'triage', to: 'a', condition: "foo ~= 'x'" }, // outside the §4 grammar → runtime WARN expected
    { from: 'triage', to: 'b', condition: "foo == 'other'" }, // recognised, false (foo=z) → normal silence
    { from: 'triage', to: 'c' }, // catch-all without a condition → always true
  ],
};

const dirsToClean: string[] = [];

/** Temporary project directory with `pipelines/<id>.json` populated — never the real repository. */
function mkFixture(pipelines: Record<string, unknown> = { 'plan-pipeline': PLAN_PIPELINE_JSON }): string {
  const dir = mkdtempSync(join(tmpdir(), 'magcc-pipeline-run-cli-'));
  dirsToClean.push(dir);
  mkdirSync(join(dir, 'pipelines'), { recursive: true });
  for (const [id, pipeline] of Object.entries(pipelines))
    writeFileSync(join(dir, 'pipelines', `${id}.json`), JSON.stringify(pipeline, null, 2) + '\n');
  return dir;
}

function runCli(cwd: string, args: string[]): { exitCode: number; stdout: string; stderr: string } {
  const p = Bun.spawnSync(['bun', CLI, 'pipeline-run', ...args], { cwd });
  return { exitCode: p.exitCode ?? -1, stdout: p.stdout.toString(), stderr: p.stderr.toString() };
}

afterEach(() => {
  while (dirsToClean.length) rmSync(dirsToClean.pop()!, { recursive: true, force: true });
});

// ─── --json ────────────────────────────────────────────────────────────────

test('pipeline-run --json plan-pipeline: ok:true, topological order, work nodes + branch, default state', () => {
  const dir = mkFixture();
  const r = runCli(dir, ['--json', 'plan-pipeline']);
  expect(r.exitCode).toBe(0); // data query (like `plan --json`): exit 0 even if ok:false.

  const out = JSON.parse(r.stdout);
  expect(out.ok).toBe(true);
  expect(out.id).toBe('plan-pipeline');
  expect(out.order).toEqual(['start', 'capture', 'triage', 'plan', 'end']);

  const capture = out.nodes.find((n: { id: string }) => n.id === 'capture');
  expect(capture.dispatch).toEqual({ id: 'capture', type: 'command', ref: 'idea', label: 'Capture the idea' });

  const plan = out.nodes.find((n: { id: string }) => n.id === 'plan');
  expect(plan.dispatch).toEqual({
    id: 'plan', type: 'command', ref: 'plan-action', agent: 'planner-agent', label: 'Promote to a plan',
  });

  const triage = out.nodes.find((n: { id: string }) => n.id === 'triage');
  expect(triage.outgoing).toEqual([
    { to: 'plan', condition: "promote == 'yes'" },
    { to: 'end', condition: "promote == 'no'" },
  ]);

  expect(out.state.schema).toEqual(PLAN_PIPELINE_JSON.state);
  expect(out.state.current).toEqual({ promote: 'no' }); // no .magcc/: defaults of pipeline.state.
  expect(out.problems).toEqual([]);
});

test('pipeline-run --json <unknown id>: ok:false, actionable message, exit 0 (data query)', () => {
  const dir = mkFixture();
  const r = runCli(dir, ['--json', 'nope']);
  expect(r.exitCode).toBe(0);
  const out = JSON.parse(r.stdout);
  expect(out.ok).toBe(false);
  expect(out.problems[0]).toContain('unknown pipeline');
  expect(out.problems[0]).toContain('magcc build');
});

test('pipeline-run --json <pipeline with parallel>: ok:false + WARN, clean V1 refusal, nothing executed', () => {
  const dir = mkFixture({ 'plan-pipeline': PLAN_PIPELINE_JSON, 'synthetic-parallel': PARALLEL_PIPELINE_JSON });
  const r = runCli(dir, ['--json', 'synthetic-parallel']);
  expect(r.exitCode).toBe(0);
  expect(r.stderr).toContain('WARN:');
  expect(r.stderr).toContain('unsupported node type in V1');
  expect(r.stderr).toContain('fan (parallel)');
  const out = JSON.parse(r.stdout);
  expect(out.ok).toBe(false);
  expect(out.order).toEqual([]);
  expect(out.nodes).toEqual([]);
  expect(out.problems[0]).toContain('parallel');
});

// ─── --init ────────────────────────────────────────────────────────────────

test('pipeline-run --init plan-pipeline: writes .magcc/pipeline-plan-pipeline.state with the defaults', () => {
  const dir = mkFixture();
  expect(existsSync(join(dir, '.magcc'))).toBe(false);
  const r = runCli(dir, ['--init', 'plan-pipeline']);
  expect(r.exitCode).toBe(0);

  const out = JSON.parse(r.stdout);
  expect(out.ok).toBe(true);
  expect(out.state).toEqual({ promote: 'no' });

  const statePath = join(dir, '.magcc', 'pipeline-plan-pipeline.state');
  expect(existsSync(statePath)).toBe(true);
  expect(readFileSync(statePath, 'utf8')).toBe('promote=no\n');
});

test('pipeline-run --init: (re)initialises — overwrites a previous state rather than accumulating', () => {
  const dir = mkFixture();
  runCli(dir, ['--init', 'plan-pipeline']);
  runCli(dir, ['--set', 'plan-pipeline', 'promote=yes']);
  const beforeReinit = readFileSync(join(dir, '.magcc', 'pipeline-plan-pipeline.state'), 'utf8');
  expect(beforeReinit).toContain('promote=yes');

  runCli(dir, ['--init', 'plan-pipeline']);
  const afterReinit = readFileSync(join(dir, '.magcc', 'pipeline-plan-pipeline.state'), 'utf8');
  expect(afterReinit).toBe('promote=no\n'); // reset to the defaults, no accumulation.
});

// ─── --set ─────────────────────────────────────────────────────────────────

test("pipeline-run --set plan-pipeline promote=yes: accepted (value in the enum), state updated", () => {
  const dir = mkFixture();
  runCli(dir, ['--init', 'plan-pipeline']);
  const r = runCli(dir, ['--set', 'plan-pipeline', 'promote=yes']);
  expect(r.exitCode).toBe(0);
  const out = JSON.parse(r.stdout);
  expect(out.ok).toBe(true);
  expect(out.state).toEqual({ promote: 'yes' });

  const statePath = join(dir, '.magcc', 'pipeline-plan-pipeline.state');
  // APPEND (never an in-place rewrite): the last write wins on read.
  expect(readFileSync(statePath, 'utf8')).toBe('promote=no\npromote=yes\n');
});

test('pipeline-run --set plan-pipeline promote=maybe: outside the enum → WARN + dropped, state UNCHANGED', () => {
  const dir = mkFixture();
  runCli(dir, ['--init', 'plan-pipeline']);
  const r = runCli(dir, ['--set', 'plan-pipeline', 'promote=maybe']);
  expect(r.exitCode).toBe(0);
  expect(r.stderr).toContain('WARN:');
  expect(r.stderr).toContain('outside the closed vocabulary');
  const out = JSON.parse(r.stdout);
  expect(out.ok).toBe(false);
  expect(out.state).toEqual({ promote: 'no' }); // dropped: never a silent cast.

  const statePath = join(dir, '.magcc', 'pipeline-plan-pipeline.state');
  expect(readFileSync(statePath, 'utf8')).toBe('promote=no\n'); // file NOT modified.
});

test('pipeline-run --set plan-pipeline unknown=x: key absent from pipeline.state → WARN + dropped, nothing written', () => {
  const dir = mkFixture();
  const r = runCli(dir, ['--set', 'plan-pipeline', 'unknown=x']);
  expect(r.exitCode).toBe(0);
  expect(r.stderr).toContain('WARN:');
  expect(r.stderr).toContain('unknown state key');
  const out = JSON.parse(r.stdout);
  expect(out.ok).toBe(false);
  expect(existsSync(join(dir, '.magcc', 'pipeline-plan-pipeline.state'))).toBe(false); // no file created.
});

test('pipeline-run --set without a prior --init: works (current state = defaults, file created at the first --set)', () => {
  const dir = mkFixture();
  const r = runCli(dir, ['--set', 'plan-pipeline', 'promote=yes']);
  expect(r.exitCode).toBe(0);
  const out = JSON.parse(r.stdout);
  expect(out.ok).toBe(true);
  expect(out.state).toEqual({ promote: 'yes' });
});

// ─── --step ────────────────────────────────────────────────────────────────

test("pipeline-run --step plan-pipeline --from triage: promote=yes (state already set) → routes to plan, non-terminal", () => {
  const dir = mkFixture();
  runCli(dir, ['--init', 'plan-pipeline']);
  runCli(dir, ['--set', 'plan-pipeline', 'promote=yes']);
  const r = runCli(dir, ['--step', 'plan-pipeline', '--from', 'triage']);
  expect(r.exitCode).toBe(0);
  const out = JSON.parse(r.stdout);
  expect(out.ok).toBe(true);
  expect(out.kind).toBe('branch');
  expect(out.next).toBe('plan');
  expect(out.terminal).toBe(false);
  expect(out.edge).toEqual({ from: 'triage', to: 'plan', condition: "promote == 'yes'" });
});

test('pipeline-run --step plan-pipeline --from triage: promote=no (default, without --set) → routes to end, terminal', () => {
  const dir = mkFixture();
  runCli(dir, ['--init', 'plan-pipeline']);
  const r = runCli(dir, ['--step', 'plan-pipeline', '--from', 'triage']);
  expect(r.exitCode).toBe(0);
  const out = JSON.parse(r.stdout);
  expect(out.ok).toBe(true);
  expect(out.kind).toBe('branch');
  expect(out.next).toBe('end');
  expect(out.terminal).toBe(true);
});

test('pipeline-run --step plan-pipeline --from capture: work node → kind=work, dispatch={type,ref,agent,label}', () => {
  const dir = mkFixture();
  const r = runCli(dir, ['--step', 'plan-pipeline', '--from', 'capture']);
  expect(r.exitCode).toBe(0);
  const out = JSON.parse(r.stdout);
  expect(out.ok).toBe(true);
  expect(out.kind).toBe('work');
  expect(out.dispatch).toEqual({ type: 'command', ref: 'idea', label: 'Capture the idea' });
  expect(out.next).toBe('triage');
});

test('pipeline-run --step plan-pipeline --from triage: no state (neither --init nor --set) → unmatched, WARN + ok:false', () => {
  const dir = mkFixture({
    'plan-pipeline': { ...PLAN_PIPELINE_JSON, state: { promote: { type: 'enum', values: ['yes', 'no'] } } },
  });
  // No `default` declared on `promote` in this variant → empty current state in
  // the absence of `.magcc/`: neither condition ("== 'yes'"/"== 'no'") is
  // satisfied by an empty value → unmatched (never a blind advance).
  const r = runCli(dir, ['--step', 'plan-pipeline', '--from', 'triage']);
  expect(r.exitCode).toBe(0);
  expect(r.stderr).toContain('WARN:');
  expect(r.stderr).toContain('no condition satisfied');
  const out = JSON.parse(r.stdout);
  expect(out.ok).toBe(false);
  expect(out.unmatched).toBe(true);
  expect(out.next).toBeNull();
});

test('pipeline-run --step plan-pipeline --from start: kind=control (no dispatch), next=capture', () => {
  const dir = mkFixture();
  const r = runCli(dir, ['--step', 'plan-pipeline', '--from', 'start']);
  expect(r.exitCode).toBe(0);
  const out = JSON.parse(r.stdout);
  expect(out.ok).toBe(true);
  expect(out.kind).toBe('control');
  expect(out.dispatch).toBeUndefined();
  expect(out.next).toBe('capture');
  expect(out.terminal).toBe(false);
});

test('pipeline-run --step plan-pipeline --from end: kind=end, next=null, terminal=false (nothing beyond)', () => {
  const dir = mkFixture();
  const r = runCli(dir, ['--step', 'plan-pipeline', '--from', 'end']);
  expect(r.exitCode).toBe(0);
  const out = JSON.parse(r.stdout);
  expect(out.ok).toBe(true);
  expect(out.kind).toBe('end');
  expect(out.next).toBeNull();
});

test('pipeline-run --step <pipeline with parallel>: clean V1 refusal — same gate as --json, ok:false + WARN', () => {
  const dir = mkFixture({ 'plan-pipeline': PLAN_PIPELINE_JSON, 'synthetic-parallel': PARALLEL_PIPELINE_JSON });
  const r = runCli(dir, ['--step', 'synthetic-parallel', '--from', 'start']);
  expect(r.exitCode).toBe(0);
  expect(r.stderr).toContain('WARN:');
  expect(r.stderr).toContain('unsupported node type in V1');
  const out = JSON.parse(r.stdout);
  expect(out.ok).toBe(false);
});

// ─── runtime WARN on an unrecognised edge condition (once, no spam) ─

test(
  'pipeline-run --step <unrecognised condition>: runtime WARN EXACTLY once, ' +
  'the recognised-but-false condition stays silent, routing unchanged (dead edge)',
  () => {
    const dir = mkFixture({ 'synthetic-bad-condition': BAD_CONDITION_PIPELINE_JSON });
    const r = runCli(dir, ['--step', 'synthetic-bad-condition', '--from', 'triage']);
    expect(r.exitCode).toBe(0);

    // Exactly one WARN for the UNRECOGNISED condition — no spam (dedup per condition).
    const badConditionWarnings = r.stderr
      .split('\n')
      .filter((l) => l.includes('unrecognised condition'));
    expect(badConditionWarnings.length).toBe(1);
    expect(badConditionWarnings[0]).toContain("foo ~= 'x'");

    // The recognised but false condition ("foo == 'other'") is CITED nowhere as
    // "unrecognised" — normal silence of a legitimate dead edge.
    expect(r.stderr).not.toContain(`unrecognised condition "foo == 'other'"`);

    // Routing unchanged: the unrecognised edge ("→ a") stays dead (never evaluated to
    // `true` by mistake) — only the catch-all edge without a condition ("→ c") is taken.
    const out = JSON.parse(r.stdout);
    expect(out.ok).toBe(true);
    expect(out.next).toBe('c');
  },
);

test('pipeline-run --json <unrecognised condition>: same pre-scan (WARN once) at load, whatever the mode', () => {
  const dir = mkFixture({ 'synthetic-bad-condition': BAD_CONDITION_PIPELINE_JSON });
  const r = runCli(dir, ['--json', 'synthetic-bad-condition']);
  expect(r.exitCode).toBe(0);
  const badConditionWarnings = r.stderr.split('\n').filter((l) => l.includes('unrecognised condition'));
  expect(badConditionWarnings.length).toBe(1);
  const out = JSON.parse(r.stdout);
  expect(out.ok).toBe(true); // --json stays a data query: the WARN does not prevent reading.
});

// ─── .magcc/ isolation: the pipeline-run state never under the real repository ────
// `.magcc/` is a SHARED directory (gitignored) between several distinct producers:
// `pipeline-run` writes its PROJECT state there (`pipeline-<id>.state`, see `pipelineStatePath`
// in `index.ts`) — that state must NEVER exist under the real repository, only under
// the temporary project directory of each test (cwd of the subprocess, see the header of
// this file) — whereas a third-party tool may LEGITIMATELY write other files under
// `.magcc/` at the root of the current repository. An assertion on the absence of the
// whole `.magcc/` directory would therefore break as soon as such a file exists — we
// check here precisely the absence of the PIPELINE-RUN ARTEFACT, not that of the
// shared directory.
function pipelineRunStateArtifactsUnderRepoRoot(): string[] {
  const dir = join(REPO_ROOT, '.magcc');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => /^pipeline-.*\.state$/.test(name));
}

test('pipeline-run --init/--set NEVER write under the real repository (REPO_ROOT/.magcc)', () => {
  const dir = mkFixture();
  runCli(dir, ['--init', 'plan-pipeline']);
  runCli(dir, ['--set', 'plan-pipeline', 'promote=yes']);
  expect(pipelineRunStateArtifactsUnderRepoRoot()).toEqual([]);
  // The state lives exclusively under the temporary project directory (cwd of the subprocess).
  expect(existsSync(join(dir, '.magcc', 'pipeline-plan-pipeline.state'))).toBe(true);
});
