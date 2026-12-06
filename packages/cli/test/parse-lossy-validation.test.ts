// "Explicit lossy" validation at parse time (IR-SPEC §5, §6.1, §7.1).
// Pins capabilities, hook event and tier: a value outside the vocabulary is
// NEVER silently cast — the parse WARNs, then drops or falls back on the
// value. Without this, an invalid capability/tier/event went straight through
// to emission (`tools: undefined`, a hook under an "undefined" key, etc.).
import { test, expect } from 'bun:test';
import {
  parseAgent, parseCommand, parseHook, parsePolicy, claudeToolsForCapabilities,
  type Setup, type Hook,
} from '@jbr589/core';
import { claudeEmitter } from '@jbr589/emitter-claude-code';
import { opencodeEmitter } from '@jbr589/emitter-opencode';

// Hand-rolled console.warn spy (see compiler-mappings.test.ts/emitter-regressions.test.ts:
// bun:test's spyOn(console,'warn') proved unreliable in files with several sequential tests).
function spyOnWarn() {
  const calls: string[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => { calls.push(a.map(String).join(' ')); };
  return { calls, restore: () => { console.warn = orig; } };
}

const policy = parsePolicy(`
default_provider = "anthropic"
[tiers.anthropic]
standard = "claude-sonnet-5"
[tiers.github-copilot]
standard = "github-copilot/claude-sonnet-4.5"
`);

// ── Capability outside the vocabulary (agent) ─────────────────────────────────
const AGENT_TYPO_CAP = `---
id: x
description: "d"
tier: standard
capabilities: [read, serach]
---
body`;

test('parseAgent: capability "serach" (typo) → dropped + WARN (outside the vocabulary)', () => {
  const warn = spyOnWarn();
  const a = parseAgent(AGENT_TYPO_CAP, 'x');
  warn.restore();
  expect(a.capabilities).toEqual(['read']);
  expect(warn.calls.some((c) => c.includes('"serach"') && c.includes('outside the vocabulary'))).toBe(true);
});

// ── Capability outside the vocabulary (command) ───────────────────────────────
const CMD_TYPO_CAP = `---
id: y
description: "d"
tier: standard
capabilities: [read, serach]
args: []
---
body`;

test('parseCommand: capability "serach" (typo) → dropped + WARN (outside the vocabulary)', () => {
  const warn = spyOnWarn();
  const c = parseCommand(CMD_TYPO_CAP, 'y');
  warn.restore();
  expect(c.capabilities).toEqual(['read']);
  expect(warn.calls.some((w) => w.includes('"serach"') && w.includes('outside the vocabulary'))).toBe(true);
});

// ── Valid mcp:<id> → NEVER dropped, NEVER translated to "undefined" ───────────
const AGENT_MCP_CAP = `---
id: z
description: "d"
tier: standard
capabilities: [read, "mcp:knowledge"]
---
body`;

test('parseAgent: valid capability "mcp:knowledge" → kept as is (not dropped)', () => {
  const a = parseAgent(AGENT_MCP_CAP, 'z');
  expect(a.capabilities).toEqual(['read', 'mcp:knowledge']);
});

test('claudeToolsForCapabilities: "mcp:knowledge" → "mcp__knowledge__*", never "undefined"', () => {
  const tools = claudeToolsForCapabilities(['read', 'mcp:knowledge']);
  expect(tools).toContain('mcp__knowledge__*');
  expect(tools.some((t) => t.includes('undefined'))).toBe(false);
});

// ── Hook event outside the vocabulary → fallback "pre-tool" + WARN ────────────
const HOOK_BAD_EVENT = `id = "weird"
description = "d"
event = "on-tuesday"
match = ["write"]
contract = "block-on-exit-2"`;

test('parseHook: event "on-tuesday" outside the vocabulary → fallback "pre-tool" + WARN', () => {
  const warn = spyOnWarn();
  const h = parseHook(HOOK_BAD_EVENT, 'weird');
  warn.restore();
  expect(h.event).toBe('pre-tool');
  expect(warn.calls.some((c) => c.includes('"on-tuesday"') && c.includes('outside the vocabulary'))).toBe(true);
});

test('invalid hook event: emitted under "PreToolUse" (fallback), NEVER under an "undefined" key', () => {
  const warn = spyOnWarn();
  const hook: Hook = {
    ...parseHook(HOOK_BAD_EVENT, 'weird'),
    impl: 'export function evaluate() { return { block: false } }',
  };
  warn.restore();
  const setup: Setup = { agents: [], commands: [], policy, hooks: [hook], mcp: [] };
  const files = claudeEmitter.emit(setup);
  const settings = JSON.parse(files.find((f) => f.path === '.claude/settings.json')!.contents);
  expect(settings.hooks.PreToolUse).toBeDefined();
  expect(settings.hooks.PreToolUse[0].hooks[0].command).toContain('weird.mjs');
  expect(settings.hooks.undefined).toBeUndefined();
  expect(JSON.stringify(settings)).not.toContain('undefined');
});

// ── Tier outside the vocabulary (agent) → coercion to "standard" + WARN ───────
const AGENT_BAD_TIER = `---
id: w
description: "d"
tier: yolo
capabilities: [read]
---
body`;

test('parseAgent: tier "yolo" outside the vocabulary → coercion to "standard" + WARN', () => {
  const warn = spyOnWarn();
  const a = parseAgent(AGENT_BAD_TIER, 'w');
  warn.restore();
  expect(a.tier).toBe('standard');
  expect(warn.calls.some((c) => c.includes('"yolo"') && c.includes('outside the vocabulary'))).toBe(true);
});

test('invalid tier: claude AND opencode both resolve the SAME "standard" fallback tier', () => {
  const warn = spyOnWarn();
  const a = parseAgent(AGENT_BAD_TIER, 'w');
  warn.restore();
  const setup: Setup = { agents: [a], commands: [], policy, hooks: [], mcp: [] };
  const [c] = claudeEmitter.emit(setup);
  const [o] = opencodeEmitter.emit(setup);
  expect(c.contents).toContain('model: sonnet');
  expect(o.contents).toContain('model: github-copilot/claude-sonnet-4.5');
});

// ── Tier outside the vocabulary (command, optional) → ignored + WARN ──────────
const CMD_BAD_TIER = `---
id: v
description: "d"
tier: yolo
args: []
---
body`;

test('parseCommand: tier "yolo" outside the vocabulary → ignored (undefined, no pin) + WARN', () => {
  const warn = spyOnWarn();
  const c = parseCommand(CMD_BAD_TIER, 'v');
  warn.restore();
  expect(c.tier).toBeUndefined();
  expect(warn.calls.some((w) => w.includes('"yolo"') && w.includes('outside the vocabulary'))).toBe(true);
});
