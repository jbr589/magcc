// Tiered memory (§8.3) — explicit loss: `memory:guardrails` (tier 1) is
// added to `setupFeatureDemands(setup)` as soon as a guardrail exists, AND declared
// by BOTH current `capabilities()` → 0 WARNs. Tier 4 (knowledge) reuses the existing `mcp`
// token (no dedicated demand), covered by memory-emit.test.ts.
// Completed by a real round trip through the CLI on disk (never in the repository,
// always under mkdtempSync(os.tmpdir())): this is the ONLY path that exercises
// `loadMemory` (reading `setup/memory/guardrails/*.md` + `knowledge.toml`).
import { test, expect, afterEach } from 'bun:test';
import { setupFeatureDemands, type Setup, type Guardrail } from '@jbr589/core';
import { claudeEmitter } from '@jbr589/emitter-claude-code';
import { opencodeEmitter } from '@jbr589/emitter-opencode';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const policy = {
  default_provider: 'anthropic',
  tiers: { anthropic: { standard: 'claude-sonnet-5' } },
};

const setupOf = (over: Partial<Setup> = {}): Setup =>
  ({ agents: [], commands: [], policy, hooks: [], mcp: [], ...over });

const g: Guardrail = { id: 'a-rule', body: 'Body A.' };

// ── setupFeatureDemands: "memory:guardrails" token ───────────────────────────
test('setupFeatureDemands: setup without memory → NO "memory:guardrails" demand', () => {
  const demands = setupFeatureDemands(setupOf());
  expect(demands.some((d) => d.feature === 'memory:guardrails')).toBe(false);
});

test('setupFeatureDemands: memory without guardrails (guardrails: []) → NO demand', () => {
  const demands = setupFeatureDemands(setupOf({ memory: { guardrails: [] } }));
  expect(demands.some((d) => d.feature === 'memory:guardrails')).toBe(false);
});

test('setupFeatureDemands: at least one guardrail → "memory:guardrails" demand present', () => {
  const demands = setupFeatureDemands(setupOf({ memory: { guardrails: [g] } }));
  const d = demands.find((d) => d.feature === 'memory:guardrails');
  expect(d).toBeDefined();
  expect(d!.source).toContain('memory');
});

// ── capabilities(): BOTH current targets declare "memory:guardrails" (0 WARNs) ─
test('claudeEmitter.capabilities() declares "memory:guardrails"', () => {
  expect(claudeEmitter.capabilities().has('memory:guardrails')).toBe(true);
});

test('opencodeEmitter.capabilities() declares "memory:guardrails"', () => {
  expect(opencodeEmitter.capabilities().has('memory:guardrails')).toBe(true);
});

// ── Real round trip through the CLI on disk ──────────────────────────────────────────
const CLI = join(import.meta.dir, '..', 'src', 'bin.ts');

const POLICY = `default_provider = "anthropic"
[tiers.anthropic]
standard = "claude-sonnet-5"
[tiers.github-copilot]
standard = "github-copilot/claude-sonnet-4.5"
`;

const GUARDRAIL_A = `---
id: alpha-rule
title: "Alpha rule"
severity: critical
---
Alpha body.`;

const GUARDRAIL_B = `---
id: beta-rule
---
Beta body.`;

const GUARDRAIL_BAD_SEVERITY = `---
id: gamma-rule
severity: apocalyptic
---
Gamma body.`;

const KNOWLEDGE_TOML = `id        = "knowledge"
transport = "stdio"
command   = ["python3", "path/to/knowledge_server.py"]
`;

const dirsToClean: string[] = [];

function mkMemoryFixture(includeBadSeverity = false): string {
  const dir = mkdtempSync(join(tmpdir(), 'magcc-memory-e2e-'));
  dirsToClean.push(dir);
  mkdirSync(join(dir, 'setup', 'memory', 'guardrails'), { recursive: true });
  writeFileSync(join(dir, 'setup', 'model-policy.toml'), POLICY);
  writeFileSync(join(dir, 'setup', 'memory', 'guardrails', 'alpha-rule.md'), GUARDRAIL_A);
  writeFileSync(join(dir, 'setup', 'memory', 'guardrails', 'beta-rule.md'), GUARDRAIL_B);
  if (includeBadSeverity)
    writeFileSync(join(dir, 'setup', 'memory', 'guardrails', 'gamma-rule.md'), GUARDRAIL_BAD_SEVERITY);
  writeFileSync(join(dir, 'setup', 'memory', 'knowledge.toml'), KNOWLEDGE_TOML);
  return dir;
}

function runCli(args: string[]): { exitCode: number; stdout: string; stderr: string } {
  const p = Bun.spawnSync(['bun', CLI, ...args]);
  return { exitCode: p.exitCode ?? -1, stdout: p.stdout.toString(), stderr: p.stderr.toString() };
}

afterEach(() => {
  while (dirsToClean.length) {
    const d = dirsToClean.pop()!;
    rmSync(d, { recursive: true, force: true });
  }
});

test('cli build: real setup/memory/ on disk → CLAUDE.md, AGENTS.md, .mcp.json, opencode.json emitted, 0 "memory:guardrails" WARNs', () => {
  const dir = mkMemoryFixture();
  const r = runCli(['build', dir]);
  expect(r.exitCode).toBe(0);
  expect(existsSync(join(dir, 'CLAUDE.md'))).toBe(true);
  expect(existsSync(join(dir, 'AGENTS.md'))).toBe(true);
  expect(existsSync(join(dir, '.mcp.json'))).toBe(true);
  expect(existsSync(join(dir, 'opencode.json'))).toBe(true);
  // 0 lossy WARNs for the dedicated tier-1 token — both targets can express it.
  expect(r.stderr).not.toContain('memory:guardrails');

  const claudeMd = readFileSync(join(dir, 'CLAUDE.md'), 'utf8');
  expect(claudeMd).toContain('Alpha rule');
  expect(claudeMd).toContain('Beta body.');
  const mcpJson = JSON.parse(readFileSync(join(dir, '.mcp.json'), 'utf8'));
  expect(mcpJson.mcpServers.knowledge.command).toBe('python3');
  const opencodeJson = JSON.parse(readFileSync(join(dir, 'opencode.json'), 'utf8'));
  expect(opencodeJson.mcp.knowledge.type).toBe('local');
});

test('cli build: real idempotence on disk (a second build = byte-for-byte identical CLAUDE.md/.mcp.json)', () => {
  const dir = mkMemoryFixture();
  expect(runCli(['build', dir]).exitCode).toBe(0);
  const claude1 = readFileSync(join(dir, 'CLAUDE.md'), 'utf8');
  const mcp1 = readFileSync(join(dir, '.mcp.json'), 'utf8');
  expect(runCli(['build', dir]).exitCode).toBe(0);
  const claude2 = readFileSync(join(dir, 'CLAUDE.md'), 'utf8');
  const mcp2 = readFileSync(join(dir, '.mcp.json'), 'utf8');
  expect(claude2).toBe(claude1);
  expect(mcp2).toBe(mcp1);
});

test('cli check after build (memory): parity OK, exit 0', () => {
  const dir = mkMemoryFixture();
  expect(runCli(['build', dir]).exitCode).toBe(0);
  const r = runCli(['check', dir]);
  expect(r.exitCode).toBe(0);
  expect(r.stdout).toContain('parity OK');
  expect(r.stderr).not.toContain('out of sync');
});

test('cli build: guardrail with a severity outside the vocabulary → "outside the vocabulary" WARN on stderr, build still exits 0', () => {
  const dir = mkMemoryFixture(true);
  const r = runCli(['build', dir]);
  expect(r.exitCode).toBe(0);
  expect(r.stderr).toContain('"apocalyptic"');
  expect(r.stderr).toContain('outside the vocabulary');
  // Dropped: no trace of "apocalyptic" in the emitted CLAUDE.md.
  const claudeMd = readFileSync(join(dir, 'CLAUDE.md'), 'utf8');
  expect(claudeMd).not.toContain('apocalyptic');
  expect(claudeMd).toContain('Gamma body.'); // the guardrail itself is still emitted, only the annotation is dropped
});

test('cli build: setup/memory/ missing (self-host without memory) → no CLAUDE.md, AGENTS.md or .mcp.json, exit 0', () => {
  const dir = mkdtempSync(join(tmpdir(), 'magcc-memory-e2e-none-'));
  dirsToClean.push(dir);
  mkdirSync(join(dir, 'setup', 'agents'), { recursive: true });
  writeFileSync(join(dir, 'setup', 'model-policy.toml'), POLICY);
  writeFileSync(
    join(dir, 'setup', 'agents', 'demo.md'),
    '---\nid: demo\ndescription: "d"\ntier: standard\ncapabilities: [read]\n---\nbody',
  );
  const r = runCli(['build', dir]);
  expect(r.exitCode).toBe(0);
  expect(existsSync(join(dir, 'CLAUDE.md'))).toBe(false);
  expect(existsSync(join(dir, 'AGENTS.md'))).toBe(false);
  expect(existsSync(join(dir, '.mcp.json'))).toBe(false);
});
