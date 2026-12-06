// Tiered memory (§8.3) — pure parsing (core): `parseGuardrail` (tier 1),
// `parseMemory` (aggregation + deterministic sort) and `resolveMemoryKnowledge`
// (tier-4 knowledge folded into `Setup.mcp`). Self-contained in-memory fixtures —
// never any dependency on the real content of `setup/memory/` (self-host).
import { test, expect } from 'bun:test';
import {
  parseGuardrail, parseMemory, parseMcp, resolveMemoryKnowledge,
  type Setup, type McpServer,
} from '@jbr589/core';

const setupOf = (over: Partial<Setup> = {}): Setup => ({
  agents: [], commands: [],
  policy: { default_provider: 'anthropic', tiers: { anthropic: { standard: 'claude-sonnet-5' } } },
  hooks: [], mcp: [], ...over,
});

// ── parseGuardrail: valid frontmatter ───────────────────────────────────────────
const GUARDRAIL_OK = `---
id: no-hand-edit
title: "Never edit a generated output"
severity: important
applies_to:
  - "setup/**"
---

Any regenerated output goes through \`bun run build\`.`;

test('parseGuardrail: full frontmatter → correct id/title/severity/applies_to/body', () => {
  const g = parseGuardrail(GUARDRAIL_OK, 'no-hand-edit');
  expect(g.id).toBe('no-hand-edit');
  expect(g.title).toBe('Never edit a generated output');
  expect(g.severity).toBe('important');
  expect(g.applies_to).toEqual(['setup/**']);
  expect(g.body).toBe('Any regenerated output goes through `bun run build`.');
});

// ── parseGuardrail: minimal (id via fallback, no title/severity) ─────────────
const GUARDRAIL_MINIMAL = `---
id: minimal-rule
---
Minimal body.`;

test('parseGuardrail: minimal frontmatter → title/severity/applies_to missing (no invented value)', () => {
  const g = parseGuardrail(GUARDRAIL_MINIMAL, 'minimal-rule');
  expect(g.title).toBeUndefined();
  expect(g.severity).toBeUndefined();
  expect(g.applies_to).toBeUndefined();
  expect(g.body).toBe('Minimal body.');
});

test('parseGuardrail: id missing from the frontmatter → falls back to the file name (fallbackId)', () => {
  const g = parseGuardrail('---\ntitle: "No id"\n---\nbody', 'from-filename');
  expect(g.id).toBe('from-filename');
});

test('parseGuardrail: YAML frontmatter missing → throws (fail-fast, same contract as parseAgent)', () => {
  expect(() => parseGuardrail('no frontmatter at all', 'x')).toThrow(/frontmatter/);
});

// ── parseGuardrail: severity outside the closed vocabulary → dropped + WARN ──
const GUARDRAIL_BAD_SEVERITY = `---
id: bad-severity
severity: catastrophic
---
Body.`;

test('parseGuardrail: severity "catastrophic" outside the vocabulary (critical|important|info) → dropped + WARN', () => {
  const orig = console.warn;
  const calls: string[] = [];
  console.warn = (...a: unknown[]) => { calls.push(a.map(String).join(' ')); };
  const g = parseGuardrail(GUARDRAIL_BAD_SEVERITY, 'bad-severity');
  console.warn = orig;
  expect(g.severity).toBeUndefined();
  expect(calls.some((c) => c.includes('"catastrophic"') && c.includes('outside the vocabulary'))).toBe(true);
});

// ── parseMemory: aggregates + sorts by id (idempotence) ──────────────────────
test('parseMemory: sorts guardrails by id, regardless of input order', () => {
  const c = parseGuardrail('---\nid: c-rule\n---\nbody c', 'c-rule');
  const a = parseGuardrail('---\nid: a-rule\n---\nbody a', 'a-rule');
  const b = parseGuardrail('---\nid: b-rule\n---\nbody b', 'b-rule');
  const mem = parseMemory([c, a, b]);
  expect(mem.guardrails.map((g) => g.id)).toEqual(['a-rule', 'b-rule', 'c-rule']);
});

test('parseMemory: knowledge taken as is (no transformation here)', () => {
  const knowledge = parseMcp('id = "knowledge"\ntransport = "stdio"\ncommand = ["python3", "srv.py"]', 'knowledge');
  const mem = parseMemory([], knowledge);
  expect(mem.guardrails).toEqual([]);
  expect(mem.knowledge).toEqual(knowledge);
});

test('parseMemory: without guardrails or knowledge → guardrails empty, knowledge undefined', () => {
  const mem = parseMemory([]);
  expect(mem.guardrails).toEqual([]);
  expect(mem.knowledge).toBeUndefined();
});

// ── resolveMemoryKnowledge: folded into Setup.mcp ──────────────────────
const KNOWLEDGE: McpServer = { id: 'knowledge', transport: 'stdio', command: ['python3', 'srv.py'] };

test('resolveMemoryKnowledge: memory.knowledge present → folded into setup.mcp', () => {
  const setup = setupOf({ memory: parseMemory([], KNOWLEDGE) });
  const resolved = resolveMemoryKnowledge(setup);
  expect(resolved.mcp).toHaveLength(1);
  expect(resolved.mcp[0]).toEqual(KNOWLEDGE);
});

test('resolveMemoryKnowledge: without memory.knowledge → setup.mcp unchanged (stable reference)', () => {
  const setup = setupOf({ mcp: [] });
  const resolved = resolveMemoryKnowledge(setup);
  expect(resolved).toBe(setup);
});

test('resolveMemoryKnowledge: without any memory (undefined) → returns the setup unchanged', () => {
  const setup = setupOf();
  const resolved = resolveMemoryKnowledge(setup);
  expect(resolved).toBe(setup);
  expect(resolved.memory).toBeUndefined();
});

test('resolveMemoryKnowledge: preserves the MCP servers already present (adds, does not replace)', () => {
  const existing: McpServer = { id: 'other', transport: 'stdio', command: ['x'] };
  const setup = setupOf({ mcp: [existing], memory: parseMemory([], KNOWLEDGE) });
  const resolved = resolveMemoryKnowledge(setup);
  expect(resolved.mcp.map((s) => s.id).sort()).toEqual(['knowledge', 'other']);
});

test('resolveMemoryKnowledge: id collision with an existing MCP server → throws naming both sources', () => {
  const colliding: McpServer = { id: 'knowledge', transport: 'http', url: 'https://mcp.example.invalid' };
  const setup = setupOf({ mcp: [colliding], memory: parseMemory([], KNOWLEDGE) });
  expect(() => resolveMemoryKnowledge(setup)).toThrow(/knowledge/);
  expect(() => resolveMemoryKnowledge(setup)).toThrow(/collision/);
});
