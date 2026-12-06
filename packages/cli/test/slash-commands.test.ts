// Slash commands: parsing, per-target argument translation, loss of the default.
import { test, expect, spyOn } from 'bun:test';
import { parseCommand, parsePolicy, resolveModel, type Setup } from '@jbr589/core';
import { claudeEmitter } from '@jbr589/emitter-claude-code';
import { opencodeEmitter } from '@jbr589/emitter-opencode';

// [fallbacks.github-copilot] deep = "fast" (NOT "standard"): see the twin
// comment in compiler-mappings.test.ts — with an explicit fallback equal to
// "standard", no test could tell "the declared fallback was applied" apart
// from "resolveModel hit its generic safety net without even looking at
// policy.fallbacks" (same model as output in both cases).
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

// Hand-rolled console.warn spy (see compiler-mappings.test.ts: more reliable than bun:test
// spyOn in this file — `.mock.calls` sometimes falls back to 0 despite a real WARN being emitted).
function spyOnWarn() {
  const calls: string[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => { calls.push(a.map(String).join(' ')); };
  return { calls, restore: () => { console.warn = orig; } };
}

const setupOf = (md: string, id: string): Setup =>
  ({ agents: [], commands: [parseCommand(md, id)], policy });

const SINGLE = `---
id: summarize
description: "Summarises an input."
tier: standard
capabilities: [read]
args:
  - { name: input, required: true }
---
Summarise this: {{input}}`;

const MULTI = `---
id: plan-action
description: "Generates a plan from a ticket."
tier: deep
capabilities: [read, write]
args:
  - { name: ticket, required: true }
  - { name: scope, required: false, default: "module" }
---
Read the ticket {{ticket}} for the scope {{scope}}.`;

// ── Parsing ──────────────────────────────────────────────────────────────────
test('parseCommand: frontmatter + template', () => {
  const c = parseCommand(MULTI, 'x');
  expect(c.id).toBe('plan-action');
  expect(c.tier).toBe('deep');
  expect(c.capabilities).toEqual(['read', 'write']);
  expect(c.args).toEqual([
    { name: 'ticket', required: true },
    { name: 'scope', required: false, default: 'module' },
  ]);
  expect(c.body).toContain('{{ticket}}');
});

// ── Claude: a single arg → $ARGUMENTS ────────────────────────────────────────
test('claude: single-arg command → {{x}} becomes $ARGUMENTS', () => {
  const [f] = claudeEmitter.emit(setupOf(SINGLE, 'summarize'));
  expect(f.path).toBe('.claude/commands/summarize.md');
  expect(f.contents).toContain('Summarise this: $ARGUMENTS');
  expect(f.contents).not.toContain('{{input}}');
  expect(f.contents).not.toContain('$1');
  expect(f.contents).toContain('model: sonnet');
  expect(f.contents).toContain('allowed-tools: Read');
});

// ── Claude: several args → positional $1/$2 + legend ──────────────────────────
test('claude: multi-arg command → positional $1/$2 + legend', () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  const [f] = claudeEmitter.emit(setupOf(MULTI, 'plan-action'));
  warn.mockRestore();
  expect(f.contents).toContain('Read the ticket $1 for the scope $2.');
  expect(f.contents).toContain('$1 = ticket');
  expect(f.contents).toContain('$2 = scope');
  expect(f.contents).toContain('model: opus');
});

// ── Claude: the default is lost → WARN + never emitted ───────────────────────
test('claude: an arg\'s default → WARN emitted and default absent from the output', () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  const [f] = claudeEmitter.emit(setupOf(MULTI, 'plan-action'));
  expect(warn).toHaveBeenCalled();
  expect(warn.mock.calls.some((c) => String(c[0]).includes('default "module"'))).toBe(true);
  warn.mockRestore();
  expect(f.contents).not.toContain('module');
  expect(f.contents).not.toContain('default');
});

// ── opencode: no ${input:name} — same positionals as Claude ──────────────
test('opencode: multi-arg command → positional $1/$2 + legend (no more ${input:x})', () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  const [f] = opencodeEmitter.emit(setupOf(MULTI, 'plan-action'));
  warn.mockRestore();
  expect(f.path).toBe('.opencode/command/plan-action.md');
  // opencode has no ${input:name} syntax (checked against the official opencode
  // docs, "Custom Commands") — only $ARGUMENTS and the positionals $1..$n exist.
  expect(f.contents).toContain('Read the ticket $1 for the scope $2.');
  expect(f.contents).toContain('$1 = ticket');
  expect(f.contents).toContain('$2 = scope');
  expect(f.contents).not.toContain('${input:');
  // tier deep unavailable on the copilot side → EXPLICIT fallback "fast" ([fallbacks];
  // see the dedicated test below for the isolated check of the WARN + the model).
  expect(f.contents).toContain('model: github-copilot/claude-haiku-4.5');
});

// Command-path counterpart of the agent test in compiler-mappings.test.ts: pins the
// SPECIFIC model of the declared fallback AND the emitted WARN, for the COMMAND
// path (opencodeCommand → resolveModel), distinct from the AGENT path already
// covered there. Fails if `[fallbacks]` is removed or ignored (the generic
// fallback would give "standard" → sonnet, not "fast" → haiku).
test('opencode: command with tier deep unavailable → EXPLICIT fallback "fast" ([fallbacks]), WARN naming the fallback', () => {
  const warn = spyOnWarn();
  const [f] = opencodeEmitter.emit(setupOf(MULTI, 'plan-action'));
  warn.restore();
  expect(f.contents).toContain('model: github-copilot/claude-haiku-4.5');
  expect(f.contents).not.toContain('claude-sonnet-4.5');
  expect(warn.calls.some((c) =>
    c.includes('tier "deep" unavailable for github-copilot') && c.includes('fallback "fast"'),
  )).toBe(true);
});

// Also pins `resolveModel` directly for the provider used by commands (the same
// pure function as on the agent side, exercised here through its second caller).
test('resolveModel (command path): declared fallback → model of the fallback tier', () => {
  const warn = spyOnWarn();
  const model = resolveModel(policy, 'github-copilot', 'deep');
  warn.restore();
  expect(model).toBe('github-copilot/claude-haiku-4.5');
  expect(warn.calls.some((c) => c.includes('fallback "fast"'))).toBe(true);
});

// ── opencode: the default is lost → WARN + never emitted (as with Claude) ───
test('opencode: an arg\'s default → WARN emitted and default absent from the output', () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  const [f] = opencodeEmitter.emit(setupOf(MULTI, 'plan-action'));
  expect(warn).toHaveBeenCalled();
  expect(warn.mock.calls.some((c) => String(c[0]).includes('default "module"'))).toBe(true);
  warn.mockRestore();
  expect(f.contents).not.toContain('module');
  expect(f.contents).not.toContain('default');
});

// ── opencode: a single arg → $ARGUMENTS (as with Claude) ──────────────────────
test('opencode: single-arg command → {{x}} becomes $ARGUMENTS', () => {
  const [f] = opencodeEmitter.emit(setupOf(SINGLE, 'summarize'));
  expect(f.path).toBe('.opencode/command/summarize.md');
  expect(f.contents).toContain('Summarise this: $ARGUMENTS');
  expect(f.contents).not.toContain('{{input}}');
  expect(f.contents).not.toContain('${input:');
});

// ── Both targets: description + generated header ──────────────────────────────
test('both targets carry the description + the "generated file" header', () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  const [c] = claudeEmitter.emit(setupOf(MULTI, 'plan-action'));
  const [o] = opencodeEmitter.emit(setupOf(MULTI, 'plan-action'));
  warn.mockRestore();
  for (const f of [c, o]) {
    expect(f.contents).toContain('description: "Generates a plan from a ticket."');
    expect(f.contents).toContain('setup/commands/plan-action.md');
    expect(f.contents.endsWith('\n')).toBe(true);
  }
});

// ── Determinism ──────────────────────────────────────────────────────────────
test('deterministic emission (2 calls = identical) on both targets', () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  const s = setupOf(MULTI, 'plan-action');
  expect(claudeEmitter.emit(s)).toEqual(claudeEmitter.emit(s));
  expect(opencodeEmitter.emit(s)).toEqual(opencodeEmitter.emit(s));
  warn.mockRestore();
});
