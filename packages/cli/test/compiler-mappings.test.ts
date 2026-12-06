// Behavioural tests of the compiler (the three hard mappings and the invariants).
import { test, expect } from 'bun:test';
import { parseAgent, parsePolicy, resolveModel, type Setup } from '@jbr589/core';
import { claudeEmitter } from '@jbr589/emitter-claude-code';
import { opencodeEmitter } from '@jbr589/emitter-opencode';

// Hand-rolled console.warn spy (bun:test's spyOn(console,'warn') proved unreliable
// here in files with several sequential tests: .mock.calls sometimes falls back
// to 0 although the real WARN was emitted; see the identical helper already used
// in emitter-regressions.test.ts).
function spyOnWarn() {
  const calls: string[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => { calls.push(a.map(String).join(' ')); };
  return { calls, restore: () => { console.warn = orig; } };
}

// [fallbacks.github-copilot] deep = "fast" (NOT "standard"): the EXPLICIT fallback
// points at a different tier from the implicit GENERIC fallback of resolveModel
// (which always falls back to "standard"). Deliberate choice: with an explicit
// fallback equal to "standard", a test could NOT tell "the fallback declared in
// policy.fallbacks was applied" apart from "resolveModel hit its generic safety
// net without even looking at policy.fallbacks": both paths would then produce
// the same model as output (a guaranteed false positive).
const policy = parsePolicy(`
default_provider = "anthropic"
[tiers.anthropic]
fast = "claude-haiku-4-5"
standard = "claude-sonnet-5"
deep = "claude-opus-4-8"
[tiers.github-copilot]
fast = "github-copilot/claude-haiku-4.5"
standard = "github-copilot/claude-sonnet-4.5"
[fallbacks.github-copilot]
deep = "fast"
`);

const setupOf = (md: string, id: string): Setup => ({ agents: [parseAgent(md, id)], policy });

const DEEP = `---
id: architect
description: "x"
tier: deep
capabilities: [read, write, edit, shell, search]
---
body`;

const READONLY = `---
id: reviewer
description: "x"
tier: standard
capabilities: [read, search]
access:
  read: ["**"]
  write: []
  edit: []
---
body`;

// Mapping 1: tier → model (per target, with fallback)
test('claude: tier deep → opus alias', () => {
  const [f] = claudeEmitter.emit(setupOf(DEEP, 'architect'));
  expect(f.path).toBe('.claude/agents/architect.md');
  expect(f.contents).toContain('model: opus');
});

// Replaces the former dummy test (which merely asserted "sonnet", indistinguishable
// from the implicit generic fallback; see the comment on `policy` above). This test
// checks the SPECIFIC model of the declared fallback AND the WARN it emits; it
// fails if `[fallbacks]` is removed or ignored by `resolveModel` (the generic
// fallback would then give "standard" → sonnet, not "fast" → haiku).
test('opencode: tier deep unavailable → EXPLICIT fallback "fast" ([fallbacks]), NOT the generic fallback "standard"', () => {
  const warn = spyOnWarn();
  const [f] = opencodeEmitter.emit(setupOf(DEEP, 'architect'));
  warn.restore();
  expect(f.contents).toContain('model: github-copilot/claude-haiku-4.5');
  expect(f.contents).not.toContain('claude-sonnet-4.5');
  expect(warn.calls.some((c) =>
    c.includes('tier "deep" unavailable for github-copilot') && c.includes('fallback "fast"'),
  )).toBe(true);
});

// Also pins `resolveModel` directly (the pure function underlying both
// targets): the returned model is that of the fallback tier, not a default.
test('resolveModel: declared fallback → model of the fallback tier + WARN naming the exact fallback', () => {
  const warn = spyOnWarn();
  const model = resolveModel(policy, 'github-copilot', 'deep');
  warn.restore();
  expect(model).toBe('github-copilot/claude-haiku-4.5');
  expect(warn.calls.some((c) => c.includes('fallback "fast"'))).toBe(true);
});

// With no fallback declared for this provider: falls back to the generic "standard" safety net.
test('resolveModel: NO fallback declared for the provider → generic "standard" safety net', () => {
  const noFallback = parsePolicy(`
default_provider = "anthropic"
[tiers.anthropic]
standard = "claude-sonnet-5"
[tiers.github-copilot]
fast = "github-copilot/claude-haiku-4.5"
standard = "github-copilot/claude-sonnet-4.5"
`);
  const warn = spyOnWarn();
  const model = resolveModel(noFallback, 'github-copilot', 'deep');
  warn.restore();
  expect(model).toBe('github-copilot/claude-sonnet-4.5');
  expect(warn.calls.some((c) =>
    c.includes('tier "deep" not supported for github-copilot') && c.includes('fallback "standard"'),
  )).toBe(true);
});

// Mapping 2: read-only access (asymmetry between targets)
test('claude: read-only agent → tools without Write/Edit/Bash', () => {
  const [f] = claudeEmitter.emit(setupOf(READONLY, 'reviewer'));
  expect(f.contents).toContain('tools: Read, Grep, Glob');
  expect(f.contents).not.toContain('Write');
  expect(f.contents).not.toContain('Bash');
});

test('opencode: read-only agent → native deny permission', () => {
  const [f] = opencodeEmitter.emit(setupOf(READONLY, 'reviewer'));
  expect(f.contents).toContain('write: deny');
  expect(f.contents).toContain('edit: deny');
});

// Invariants: generated header + determinism (idempotence, as required by the backend contract)
test('"generated" header present on every output', () => {
  const [c] = claudeEmitter.emit(setupOf(DEEP, 'architect'));
  const [o] = opencodeEmitter.emit(setupOf(DEEP, 'architect'));
  expect(c.contents).toContain('do not edit by hand');
  expect(o.contents).toContain('do not edit by hand');
});

test('deterministic emission (2 calls = identical)', () => {
  const s = setupOf(DEEP, 'architect');
  expect(claudeEmitter.emit(s)[0].contents).toBe(claudeEmitter.emit(s)[0].contents);
  expect(opencodeEmitter.emit(s)[0].contents).toBe(opencodeEmitter.emit(s)[0].contents);
});
