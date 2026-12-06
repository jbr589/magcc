// `deps [--json]` — READ-ONLY CLI command
// (no file written) + wiring of `warnDependencyTargetGaps` into `build`/`check`
// (same channel/format as `warnCapabilityGaps`, emit + WARN, never a drop).
// Same discipline as `cli-e2e.test.ts`: the CLI is NEVER imported directly (its root
// module runs a command on load according to `process.argv`) — driven as a
// subprocess, fixtures always under `mkdtempSync(os.tmpdir())`, never inside the repository.
import { test, expect, afterEach } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CLI = join(import.meta.dir, '..', 'src', 'bin.ts');

const POLICY = `default_provider = "anthropic"
[tiers.anthropic]
fast = "claude-haiku-4-5"
standard = "claude-sonnet-5"
deep = "claude-opus-4-8"
`;

function hookToml(id: string, targets: string[], requires?: string[]): string {
  return `id          = "${id}"
description = "Demo hook (deps-cli.test.ts)."
event       = "pre-tool"
match       = ["write"]
contract    = "block-on-exit-2"
impl        = "impl/${id}.mjs"
targets     = [${targets.map((t) => `"${t}"`).join(', ')}]
${requires ? `requires    = [${requires.map((r) => `"${r}"`).join(', ')}]\n` : ''}`;
}

const dirsToClean: string[] = [];

/**
 * Toy setup with two hooks linked by `requires` (hook-a → hook-b): `targets`
 * configurable on both sides to cover the case WITHOUT a gap (A ⊆ B) and the case
 * WITH a gap (A ⊄ B). No `impl/*.mjs` written: `loadHooks` tolerates its absence
 * (WARN + empty `impl`, see `packages/cli/src/index.ts`), irrelevant here.
 */
function mkFixture(targetsA: string[], targetsB: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'magcc-deps-cli-'));
  dirsToClean.push(dir);
  mkdirSync(join(dir, 'setup', 'hooks'), { recursive: true });
  writeFileSync(join(dir, 'setup', 'model-policy.toml'), POLICY);
  writeFileSync(join(dir, 'setup', 'hooks', 'hook-a.toml'), hookToml('hook-a', targetsA, ['hook:hook-b']));
  writeFileSync(join(dir, 'setup', 'hooks', 'hook-b.toml'), hookToml('hook-b', targetsB));
  return dir;
}

function runCli(args: string[]): { exitCode: number; stdout: string; stderr: string } {
  const p = Bun.spawnSync(['bun', CLI, ...args]);
  return { exitCode: p.exitCode ?? -1, stdout: p.stdout.toString(), stderr: p.stderr.toString() };
}

afterEach(() => {
  while (dirsToClean.length) rmSync(dirsToClean.pop()!, { recursive: true, force: true });
});

// ── `deps --json`: manifest format (serialised DepGraph) ──────────────────────

test('deps --json: valid JSON, DepGraph shape, declared edge present (A ⊆ B → no gap)', () => {
  const dir = mkFixture(['claude-code'], ['claude-code', 'opencode']);
  const r = runCli(['deps', '--json', dir]);

  expect(r.exitCode).toBe(0); // a data query, never a gate.
  const graph = JSON.parse(r.stdout); // throws unless it is a single, valid JSON document.
  expect(Array.isArray(graph.nodes)).toBe(true);
  expect(Array.isArray(graph.edges)).toBe(true);
  expect(Array.isArray(graph.cycles)).toBe(true);
  expect(Array.isArray(graph.warnings)).toBe(true);
  expect(graph.nodes).toContainEqual({ kind: 'hook', id: 'hook-a' });
  expect(graph.nodes).toContainEqual({ kind: 'hook', id: 'hook-b' });
  expect(graph.edges).toContainEqual({
    from: { kind: 'hook', id: 'hook-a' },
    to: { kind: 'hook', id: 'hook-b' },
    origin: 'declared',
  });
  expect(graph.warnings).toEqual([]);
});

test('deps --json: no stdout pollution by the composition/output summary lines (single-JSON contract)', () => {
  const dir = mkFixture(['claude-code'], ['claude-code']);
  const r = runCli(['deps', '--json', dir]);
  expect(r.exitCode).toBe(0);
  expect(() => JSON.parse(r.stdout)).not.toThrow();
});

// ── `deps` (without --json): readable report ──────────────────────────────────

test('deps: readable report — nodes, edges (structural/declared), cycles, gaps', () => {
  const dir = mkFixture(['claude-code'], ['claude-code', 'opencode']);
  const r = runCli(['deps', dir]);

  expect(r.exitCode).toBe(0);
  expect(r.stdout).toContain('Nodes:');
  expect(r.stdout).toContain('hook:hook-a');
  expect(r.stdout).toContain('hook:hook-b');
  expect(r.stdout).toContain('Structural edges:');
  expect(r.stdout).toContain('Declared edges (requires):');
  expect(r.stdout).toContain('hook:hook-a → hook:hook-b');
  expect(r.stdout).toContain('Cycles:');
  expect(r.stdout).toContain('Target consistency gaps: none.');
});

test('deps: a real gap (A ⊄ B) appears in the readable report AND leaves --json UNCHANGED (gaps are outside DepGraph)', () => {
  const dir = mkFixture(['claude-code', 'opencode'], ['claude-code']);
  const r = runCli(['deps', dir]);
  expect(r.exitCode).toBe(0); // `deps` is a REPORT, never a gate — even with a gap.
  expect(r.stdout).toContain('Target consistency gaps (1):');
  expect(r.stdout).toContain('target "opencode"');
  expect(r.stdout).toContain('hook:hook-a');
  expect(r.stdout).toContain('hook:hook-b');

  // The DepGraph JSON stays the PURE manifest format (nodes/edges/cycles/warnings) —
  // the targets-consistency gaps are not part of it (computed separately by
  // `dependencyTargetGaps`, never injected into `projectDependencyGraph`).
  const graph = JSON.parse(runCli(['deps', '--json', dir]).stdout);
  expect(Object.keys(graph).sort()).toEqual(['cycles', 'edges', 'nodes', 'warnings']);
});

// ── `deps` writes NO file (read-only) ──────────────────────────────────────────

test('deps [--json]: read-only — no file written under the project directory', () => {
  const dir = mkFixture(['claude-code'], ['claude-code']);
  runCli(['deps', dir]);
  runCli(['deps', '--json', dir]);
  // Only the source files written by `mkFixture` must exist: no `.claude/`,
  // `.opencode/`, nor any committed JSON manifest has appeared.
  expect(existsSync(join(dir, '.claude'))).toBe(false);
  expect(existsSync(join(dir, '.opencode'))).toBe(false);
});

// ── build/check wiring (emit + WARN, never a drop) ───────────────────────

test('build: a targets-consistency gap produces a stderr WARN in the SAME format/channel as warnCapabilityGaps, without blocking (exit 0) or changing the output', () => {
  const dir = mkFixture(['claude-code', 'opencode'], ['claude-code']);
  const r = runCli(['build', dir]);

  expect(r.exitCode).toBe(0); // advisory, never a throw.
  expect(r.stderr).toContain('WARN: target "opencode"');
  expect(r.stderr).toContain('"hook:hook-a"');
  expect(r.stderr).toContain('"hook:hook-b"');
  expect(r.stderr).toContain('inconsistent guardrail (IR dependencies)');
  // The orphaned entity is still EMITTED (emit + WARN, not a drop): hook-a does
  // come out on the opencode side despite the gap (`.opencode/hooks/<id>.mjs`,
  // see `packages/emitter-opencode/src/index.ts`).
  expect(existsSync(join(dir, '.opencode', 'hooks', 'hook-a.mjs'))).toBe(true);
});

test('build/check: NO gap → NO targets-consistency WARN on stderr', () => {
  const dir = mkFixture(['claude-code'], ['claude-code', 'opencode']);
  const r1 = runCli(['build', dir]);
  expect(r1.exitCode).toBe(0);
  expect(r1.stderr).not.toContain('inconsistent guardrail');

  const r2 = runCli(['check', dir]);
  expect(r2.exitCode).toBe(0); // 0 drift: regenerating immediately after build.
  expect(r2.stderr).not.toContain('inconsistent guardrail');
});
