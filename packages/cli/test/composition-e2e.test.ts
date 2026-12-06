// CLI end to end — base+overlay composition + decoupled external emission
// (IR-SPEC §11bis).
// Same discipline as `cli-e2e.test.ts`: real subprocess (the CLI is
// NEVER imported — its root module runs a command on load),
// everything on disk under `mkdtempSync(os.tmpdir())`, NEVER in the repository.
//
// Cases covered:
//   (a) build of a `setup.toml` overlay (extends+out) to a temporary
//       external directory → composed files in the right place, one agent
//       ADD, one agent REPLACE (REPLACES the base), output DECOUPLED from the
//       project dir;
//   (b) idempotence: second build + check on `out` → 0 drift;
//   (c) no regression: build/check WITHOUT `setup.toml` → behaviour
//       identical to before (same exit codes, same tree, source
//       = output);
//   (d) `targets` really restricts the emission (+ unknown id → WARN/dropped,
//       empty set → hard error).
import { test, expect, afterEach } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CLI = join(import.meta.dir, '..', 'src', 'bin.ts');

const POLICY = `default_provider = "anthropic"
[tiers.anthropic]
fast = "claude-haiku-4-5"
standard = "claude-sonnet-5"
deep = "claude-opus-4-8"
`;

const BASE_AGENT_ROLE = `---
id: engineer
description: "Generic engineer role, reusable base."
tier: standard
capabilities: [read, write, edit]
---
## Role

Generic engineer, focused on quality.`;

const BASE_REVIEWER = `---
id: reviewer-agent
description: "Read-only review (base)."
tier: standard
capabilities: [read, search]
access:
  read: ["**"]
  write: []
  edit: []
---
Reviewer body (base).`;

const OVERLAY_DOCWRITER = `---
id: docwriter-agent
description: "ADD agent — overlay only."
tier: fast
capabilities: [read, write]
---
Docwriter body (overlay, ADD).`;

const OVERLAY_REVIEWER_REPLACE = `---
id: reviewer-agent
description: "Read-only review (overlay, REPLACE)."
tier: standard
capabilities: [read, search]
access:
  read: ["**"]
  write: []
  edit: []
---
Reviewer body (overlay, REPLACES the base).`;

// Never in the repository: always under os.tmpdir(). Cleaned up after each test.
const dirsToClean: string[] = [];

function freshDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirsToClean.push(dir);
  return dir;
}

/** Minimal disposable base: model-policy.toml + `bases/engineer` + `agents/reviewer-agent`. */
function mkBase(): string {
  const dir = freshDir('magcc-compose-base-');
  mkdirSync(join(dir, 'agents'), { recursive: true });
  mkdirSync(join(dir, 'bases'), { recursive: true });
  writeFileSync(join(dir, 'model-policy.toml'), POLICY);
  writeFileSync(join(dir, 'bases', 'engineer.md'), BASE_AGENT_ROLE);
  writeFileSync(join(dir, 'agents', 'reviewer-agent.md'), BASE_REVIEWER);
  return dir;
}

/** Thin overlay: ADD (docwriter) + REPLACE (reviewer-agent) + `setup.toml` (extends/out/targets). */
function mkOverlay(baseDir: string, outDir: string, targetsToml = ''): string {
  const dir = freshDir('magcc-compose-overlay-');
  mkdirSync(join(dir, 'setup', 'agents'), { recursive: true });
  writeFileSync(join(dir, 'setup', 'agents', 'docwriter-agent.md'), OVERLAY_DOCWRITER);
  writeFileSync(join(dir, 'setup', 'agents', 'reviewer-agent.md'), OVERLAY_REVIEWER_REPLACE);
  writeFileSync(
    join(dir, 'setup.toml'),
    `[setup]\nextends = "${baseDir}"\n\n[emit]\nout = "${outDir}"\n${targetsToml}`,
  );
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

// ── (a) composed build → DECOUPLED output, ADD + REPLACE visible ─────────────
test('cli build: overlay setup.toml (extends+out) → composed to an external directory, ADD + REPLACE visible', () => {
  const base = mkBase();
  const out = freshDir('magcc-compose-out-');
  const overlay = mkOverlay(base, out);

  const r = runCli(['build', overlay]);
  expect(r.exitCode).toBe(0);
  expect(r.stdout).toContain('composition:');
  expect(r.stdout).toContain('files emitted');

  // DECOUPLED output: nothing lands under `overlay/` (neither `.claude` nor `.opencode`).
  expect(existsSync(join(overlay, '.claude'))).toBe(false);
  expect(existsSync(join(overlay, '.opencode'))).toBe(false);

  // ADD: the overlay-only agent exists on both targets.
  expect(existsSync(join(out, '.claude', 'agents', 'docwriter-agent.md'))).toBe(true);
  expect(existsSync(join(out, '.opencode', 'agent', 'docwriter-agent.md'))).toBe(true);

  // REPLACE: the emitted content reflects the OVERLAY, not the base.
  const claudeReviewer = readFileSync(join(out, '.claude', 'agents', 'reviewer-agent.md'), 'utf8');
  expect(claudeReviewer).toContain('REPLACES the base');
  expect(claudeReviewer).not.toContain('Reviewer body (base)');
});

// ── (b) idempotence: build again + check on `out` → 0 drift ──────────────────
test('cli check (external): roundtrip idempotence — build again then check on `out` → 0 drift', () => {
  const base = mkBase();
  const out = freshDir('magcc-compose-out-');
  const overlay = mkOverlay(base, out);

  expect(runCli(['build', overlay]).exitCode).toBe(0);
  expect(runCli(['build', overlay]).exitCode).toBe(0); // second build: must stay stable

  const r = runCli(['check', overlay]);
  expect(r.exitCode).toBe(0);
  expect(r.stdout).toContain('parity OK');
  expect(r.stderr).not.toContain('out of sync');
});

// ── (c) no regression: WITHOUT setup.toml, behaviour identical to before ─────
test('cli build/check: WITHOUT setup.toml → behaviour identical to before (source = output, no composition log)', () => {
  const dir = freshDir('magcc-compose-noop-');
  mkdirSync(join(dir, 'setup', 'agents'), { recursive: true });
  writeFileSync(join(dir, 'setup', 'model-policy.toml'), POLICY);
  writeFileSync(join(dir, 'setup', 'agents', 'reviewer-agent.md'), BASE_REVIEWER);

  const rBuild = runCli(['build', dir]);
  expect(rBuild.exitCode).toBe(0);
  expect(rBuild.stdout).not.toContain('composition:');
  expect(rBuild.stdout).not.toContain('output:');
  // IN-PLACE emission: `<dir>/.claude`, no external directory.
  expect(existsSync(join(dir, '.claude', 'agents', 'reviewer-agent.md'))).toBe(true);
  expect(existsSync(join(dir, '.opencode', 'agent', 'reviewer-agent.md'))).toBe(true);

  const rCheck = runCli(['check', dir]);
  expect(rCheck.exitCode).toBe(0);
  expect(rCheck.stdout).toContain('parity OK');
});

// ── (d) `targets` restricts the emission ──────────────────────────────────────
test('cli build: setup.toml [emit] targets = ["claude-code"] → ONLY that target is emitted', () => {
  const base = mkBase();
  const out = freshDir('magcc-compose-out-');
  const overlay = mkOverlay(base, out, 'targets = ["claude-code"]\n');

  const r = runCli(['build', overlay]);
  expect(r.exitCode).toBe(0);
  expect(existsSync(join(out, '.claude', 'agents', 'docwriter-agent.md'))).toBe(true);
  expect(existsSync(join(out, '.opencode'))).toBe(false); // target dropped: nothing emitted on the opencode side
});

// Fixture dedicated to the `pi` target alone (a major coverage gap:
// `assertNoPathCollisions` was proven for the 3 default targets
// and for `targets = ["claude-code"]` (test above), but
// NO committed test exercised `targets = ["pi"]` through the real CLI path). Setup NOT
// composed (no `[setup] extends`): the manifest carries ONLY `[emit] targets`, which
// exercises the `out === dir` path (in-place emission, §11bis.6) — deliberately
// distinct from the overlay/extends pattern of tests (a)-(c)/(e)-(h) to prove that
// `[emit] targets` also works outside composition. `deepseek` policy (PROVIDER of
// `packages/emitter-pi/src/index.ts`) so that the agent's model resolution is
// nominal (no unavailable-tier fallback WARN, useless noise for this test).
const POLICY_PI = `default_provider = "deepseek"
[tiers.deepseek]
fast = "deepseek-v4-flash"
standard = "deepseek-v4-pro"
`;

const PI_AGENT = `---
id: pi-demo-agent
description: "Demo agent, pi target only."
tier: standard
capabilities: [read, write, edit]
---
Pi demo body.`;

const PI_COMMAND = `---
id: pi-greet
description: "Greets (pi target only)."
args:
  - { name: who, required: true }
---
Greets {{who}}.`;

const PI_GUARDRAIL = `---
id: pi-demo-rule
title: "Demo rule (T1, pi target only)"
severity: important
---
Rule body, must land in .pi/APPEND_SYSTEM.md.`;

test('cli build: setup.toml [emit] targets = ["pi"] → ONLY the pi target is emitted, .pi/** complete, no collision', () => {
  const dir = freshDir('magcc-compose-pi-only-');
  mkdirSync(join(dir, 'setup', 'agents'), { recursive: true });
  mkdirSync(join(dir, 'setup', 'commands'), { recursive: true });
  mkdirSync(join(dir, 'setup', 'memory', 'guardrails'), { recursive: true });
  writeFileSync(join(dir, 'setup', 'model-policy.toml'), POLICY_PI);
  writeFileSync(join(dir, 'setup', 'agents', 'pi-demo-agent.md'), PI_AGENT);
  writeFileSync(join(dir, 'setup', 'commands', 'pi-greet.md'), PI_COMMAND);
  writeFileSync(join(dir, 'setup', 'memory', 'guardrails', 'pi-demo-rule.md'), PI_GUARDRAIL);
  writeFileSync(join(dir, 'setup.toml'), '[emit]\ntargets = ["pi"]\n');

  const r = runCli(['build', dir]);
  expect(r.exitCode).toBe(0); // (b) — no collision exception (assertNoPathCollisions passes)
  expect(r.stdout).toContain('files emitted');

  // (a) presence: exactly the 4 families of pi output expected for this setup.
  expect(existsSync(join(dir, '.pi', 'APPEND_SYSTEM.md'))).toBe(true); // T1 guardrails
  expect(existsSync(join(dir, '.pi', 'prompts', 'pi-greet.md'))).toBe(true); // command → prompt template
  expect(existsSync(join(dir, '.pi', 'agents', 'pi-demo-agent.md'))).toBe(true); // agent
  expect(existsSync(join(dir, '.pi', 'extensions', 'magcc-subagents', 'index.ts'))).toBe(true); // subagents extension

  // Real contents, not a hollow count.
  const guardrailBody = readFileSync(join(dir, '.pi', 'APPEND_SYSTEM.md'), 'utf8');
  expect(guardrailBody).toContain('Rule body, must land in .pi/APPEND_SYSTEM.md.');
  const promptBody = readFileSync(join(dir, '.pi', 'prompts', 'pi-greet.md'), 'utf8');
  expect(promptBody).toContain('argument-hint: "<who>"');
  const agentBody = readFileSync(join(dir, '.pi', 'agents', 'pi-demo-agent.md'), 'utf8');
  expect(agentBody).toContain('name: pi-demo-agent');
  expect(agentBody).toContain('model: deepseek-v4-pro'); // tier "standard" resolved, NOT a fallback

  // (c) strict absence of any trace of the two other targets: neither directories
  // nor root files that they would emit had they run.
  expect(existsSync(join(dir, '.claude'))).toBe(false);
  expect(existsSync(join(dir, '.opencode'))).toBe(false);
  expect(existsSync(join(dir, 'AGENTS.md'))).toBe(false);
  expect(existsSync(join(dir, 'CLAUDE.md'))).toBe(false);
  expect(existsSync(join(dir, 'opencode.json'))).toBe(false);
});

test('cli build: setup.toml [emit] targets with an UNKNOWN id (mixed with a valid one) → WARN + dropped, build succeeds on the rest', () => {
  const base = mkBase();
  const out = freshDir('magcc-compose-out-');
  const overlay = mkOverlay(base, out, 'targets = ["claude-code", "cursor-cli"]\n');

  const r = runCli(['build', overlay]);
  expect(r.exitCode).toBe(0);
  expect(r.stderr).toContain('WARN');
  expect(r.stderr).toContain('cursor-cli');
  expect(existsSync(join(out, '.claude', 'agents', 'docwriter-agent.md'))).toBe(true);
  expect(existsSync(join(out, '.opencode'))).toBe(false);
});

test('cli build: setup.toml [emit] targets designating NO valid target → hard error (never a silently empty build)', () => {
  const base = mkBase();
  const out = freshDir('magcc-compose-out-');
  const overlay = mkOverlay(base, out, 'targets = ["cursor-cli", "windsurf"]\n');

  const r = runCli(['build', overlay]);
  expect(r.exitCode).not.toBe(0);
  expect(r.stderr).toContain('targets');
  expect(existsSync(out)).toBe(true);
  expect(existsSync(join(out, '.claude'))).toBe(false);
  expect(existsSync(join(out, '.opencode'))).toBe(false);
});

// ── (e) overlay policy override VISIBLE in the external emission ─────────────
// The opencode emitter resolves `model:` via `resolveModel(setup.policy, 'github-copilot',
// tier)` (packages/emitter-opencode/src/index.ts): a `tiers.github-copilot.*` override
// on the overlay side must therefore appear in the emitted frontmatter. The Claude Code
// emitter, for its part, maps the tier to a fixed ALIAS (haiku/sonnet/opus, packages/emitter-claude-code/src/
// index.ts `alias()`) WITHOUT ever consulting `model-policy.toml` — the override is
// therefore NOT observable there; documented negative control so as not to leave this
// asymmetry implicit.
const POLICY_GH = `default_provider = "github-copilot"
[tiers.github-copilot]
fast = "github-copilot/claude-haiku-4.5"
standard = "github-copilot/claude-sonnet-4.5"
deep = "github-copilot/claude-opus-4.7"
`;

test('cli build: policy override (overlay model-policy.toml) VISIBLE in the emitted `model:` frontmatter (opencode)', () => {
  const base = freshDir('magcc-compose-base-gh-');
  mkdirSync(join(base, 'agents'), { recursive: true });
  writeFileSync(join(base, 'model-policy.toml'), POLICY_GH);
  writeFileSync(join(base, 'agents', 'reviewer-agent.md'), BASE_REVIEWER);

  const out = freshDir('magcc-compose-out-');
  const overlay = freshDir('magcc-compose-overlay-gh-');
  mkdirSync(join(overlay, 'setup'), { recursive: true });
  writeFileSync(
    join(overlay, 'setup', 'model-policy.toml'),
    '[tiers.github-copilot]\nstandard = "github-copilot/claude-sonnet-4.5-PERSO"\n',
  );
  writeFileSync(join(overlay, 'setup.toml'), `[setup]\nextends = "${base}"\n\n[emit]\nout = "${out}"\n`);

  const r = runCli(['build', overlay]);
  expect(r.exitCode).toBe(0);

  const opencodeReviewer = readFileSync(join(out, '.opencode', 'agent', 'reviewer-agent.md'), 'utf8');
  expect(opencodeReviewer).toContain('model: github-copilot/claude-sonnet-4.5-PERSO');

  const claudeReviewer = readFileSync(join(out, '.claude', 'agents', 'reviewer-agent.md'), 'utf8');
  expect(claudeReviewer).toContain('model: sonnet'); // fixed alias, never the overridden id
  expect(claudeReviewer).not.toContain('PERSO');
});

// ── (f) override via cross-setup `extends`: merged body VISIBLE in the emitted output ──
const OVERLAY_ENGINEER_EXTENDS = `---
id: engineer-agent
extends: engineer
description: "Personal engineer (overlay, cross-setup extends)."
tier: standard
capabilities: [read, write, edit]
---
## Style

Direct tone, no waffle.`;

test('cli build: override via cross-setup `extends` (overlay agent → base of the BASE setup) → section-grained merged body visible in the output', () => {
  const base = mkBase(); // provides `bases/engineer.md` (id "engineer", section `## Role`)
  const out = freshDir('magcc-compose-out-');
  const overlay = freshDir('magcc-compose-overlay-');
  mkdirSync(join(overlay, 'setup', 'agents'), { recursive: true });
  writeFileSync(join(overlay, 'setup', 'agents', 'engineer-agent.md'), OVERLAY_ENGINEER_EXTENDS);
  writeFileSync(join(overlay, 'setup.toml'), `[setup]\nextends = "${base}"\n\n[emit]\nout = "${out}"\n`);

  const r = runCli(['build', overlay]);
  expect(r.exitCode).toBe(0);

  const claudeBody = readFileSync(join(out, '.claude', 'agents', 'engineer-agent.md'), 'utf8');
  expect(claudeBody).toContain('## Role'); // INHERIT from the "engineer" base (bases/, cross-setup)
  expect(claudeBody).toContain('Generic engineer, focused on quality.');
  expect(claudeBody).toContain('## Style'); // APPEND on the overlay side
  expect(claudeBody).toContain('Direct tone, no waffle.');
  expect(claudeBody).toContain('Personal engineer (overlay, cross-setup extends).'); // overlay description

  const opencodeBody = readFileSync(join(out, '.opencode', 'agent', 'engineer-agent.md'), 'utf8');
  expect(opencodeBody).toContain('## Role');
  expect(opencodeBody).toContain('## Style');
});

// ── (g) error cases of the composed manifest (§11bis.4/.5) ───────────────────
test('cli build: setup.toml [setup] extends → directory NOT FOUND → non-zero exit, message naming the missing path', () => {
  const overlay = freshDir('magcc-compose-overlay-');
  const missingBase = join(overlay, 'no-such-base'); // never created
  const out = freshDir('magcc-compose-out-');
  mkdirSync(join(overlay, 'setup', 'agents'), { recursive: true });
  writeFileSync(join(overlay, 'setup', 'agents', 'docwriter-agent.md'), OVERLAY_DOCWRITER);
  writeFileSync(join(overlay, 'setup.toml'), `[setup]\nextends = "${missingBase}"\n\n[emit]\nout = "${out}"\n`);

  const r = runCli(['build', overlay]);
  expect(r.exitCode).not.toBe(0);
  expect(r.stderr).toContain('no-such-base'); // the missing path is NAMED, not just "error"
  expect(r.stderr).toContain('model-policy.toml');
  expect(existsSync(join(out, '.claude'))).toBe(false); // nothing emitted
  expect(existsSync(join(out, '.opencode'))).toBe(false);
});

test('cli build: base referenced by `extends` WITHOUT model-policy.toml → clear error (never a silent crash)', () => {
  const base = freshDir('magcc-compose-base-nopolicy-');
  mkdirSync(join(base, 'agents'), { recursive: true });
  writeFileSync(join(base, 'agents', 'reviewer-agent.md'), BASE_REVIEWER); // no model-policy.toml

  const out = freshDir('magcc-compose-out-');
  const overlay = freshDir('magcc-compose-overlay-');
  mkdirSync(join(overlay, 'setup', 'agents'), { recursive: true });
  writeFileSync(join(overlay, 'setup', 'agents', 'docwriter-agent.md'), OVERLAY_DOCWRITER);
  writeFileSync(join(overlay, 'setup.toml'), `[setup]\nextends = "${base}"\n\n[emit]\nout = "${out}"\n`);

  const r = runCli(['build', overlay]);
  expect(r.exitCode).not.toBe(0);
  expect(r.stderr).toContain('model-policy.toml');
  expect(r.stderr).toContain(base); // names the faulty base
  expect(existsSync(join(out, '.claude'))).toBe(false);
});

test('cli build: overlay WITHOUT model-policy.toml (policyOptional) → build OK, policy inherited from the BASE, visible in the output', () => {
  const base = freshDir('magcc-compose-base-gh2-');
  mkdirSync(join(base, 'agents'), { recursive: true });
  writeFileSync(join(base, 'model-policy.toml'), POLICY_GH);
  writeFileSync(join(base, 'agents', 'reviewer-agent.md'), BASE_REVIEWER);

  const out = freshDir('magcc-compose-out-');
  const overlay = freshDir('magcc-compose-overlay-');
  // The overlay ADDS an agent but provides NO `setup/model-policy.toml`.
  mkdirSync(join(overlay, 'setup', 'agents'), { recursive: true });
  writeFileSync(join(overlay, 'setup', 'agents', 'docwriter-agent.md'), OVERLAY_DOCWRITER);
  writeFileSync(join(overlay, 'setup.toml'), `[setup]\nextends = "${base}"\n\n[emit]\nout = "${out}"\n`);

  const r = runCli(['build', overlay]);
  expect(r.exitCode).toBe(0); // policyOptional on the composed overlay side: NOT an error (§11bis.2)

  // The composed policy = that of the BASE, verbatim → visible in the opencode `model:`.
  const opencodeReviewer = readFileSync(join(out, '.opencode', 'agent', 'reviewer-agent.md'), 'utf8');
  expect(opencodeReviewer).toContain('model: github-copilot/claude-sonnet-4.5'); // the base's value, not "-PERSO"
});

// ── (h) external `check` detects a REAL drift ─────────────────────────────────
test('cli check (external): a file of `out` edited by hand → out-of-sync detected, non-zero exit', () => {
  const base = mkBase();
  const out = freshDir('magcc-compose-out-');
  const overlay = mkOverlay(base, out);

  expect(runCli(['build', overlay]).exitCode).toBe(0);

  const tamperedPath = join(out, '.claude', 'agents', 'reviewer-agent.md');
  const original = readFileSync(tamperedPath, 'utf8');
  writeFileSync(tamperedPath, `${original}\n<!-- edited by hand, outside the build -->\n`);

  const r = runCli(['check', overlay]);
  expect(r.exitCode).not.toBe(0);
  expect(r.stderr).toContain('out of sync');
  expect(r.stderr).toContain('.claude/agents/reviewer-agent.md');
  expect(r.stdout).not.toContain('parity OK');
});
