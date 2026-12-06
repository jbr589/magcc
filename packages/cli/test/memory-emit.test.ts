// Tiered memory (§8.3) — emission: tier-1 guardrails → `CLAUDE.md` (Claude Code)
// / `AGENTS.md` (opencode), always loaded, with shared neutral content
// (`renderGuardrailsBody`); tier-4 knowledge → folded into `Setup.mcp` by
// `resolveMemoryKnowledge`, then emitted with no new code by the existing MCP emitters
// (`.mcp.json` / `opencode.json`). Self-contained in-memory fixtures.
import { test, expect } from 'bun:test';
import {
  parseGuardrail, parseMemory, parseMcp, resolveMemoryKnowledge,
  type Setup, type Guardrail,
} from '@jbr589/core';
import { claudeEmitter } from '@jbr589/emitter-claude-code';
import { opencodeEmitter } from '@jbr589/emitter-opencode';

const policy = {
  default_provider: 'anthropic',
  tiers: { anthropic: { standard: 'claude-sonnet-5' } },
};

const setupOf = (over: Partial<Setup> = {}): Setup =>
  ({ agents: [], commands: [], policy, hooks: [], mcp: [], ...over });

const find = (fs: { path: string }[], path: string) => fs.find((f) => f.path === path);

const gA: Guardrail = { id: 'a-rule', title: 'A Rule', severity: 'critical', body: 'Body A.' };
const gB: Guardrail = { id: 'b-rule', body: 'Body B.' };
const gC: Guardrail = {
  id: 'c-rule', title: 'C Rule', applies_to: ['packages/core/**'], body: 'Body C.',
};

// ── No memory: neither CLAUDE.md nor AGENTS.md ────────────────────────────────
test('without memory (undefined): neither CLAUDE.md (claude) nor AGENTS.md (opencode) is emitted', () => {
  const setup = setupOf();
  expect(find(claudeEmitter.emit(setup), 'CLAUDE.md')).toBeUndefined();
  expect(find(opencodeEmitter.emit(setup), 'AGENTS.md')).toBeUndefined();
});

test('memory present but guardrails empty: neither CLAUDE.md nor AGENTS.md is emitted', () => {
  const setup = setupOf({ memory: parseMemory([]) });
  expect(find(claudeEmitter.emit(setup), 'CLAUDE.md')).toBeUndefined();
  expect(find(opencodeEmitter.emit(setup), 'AGENTS.md')).toBeUndefined();
});

// ── Claude Code : CLAUDE.md ────────────────────────────────────────────────────
test('claude: CLAUDE.md emitted at the root, "generated" header as an HTML block comment', () => {
  const setup = setupOf({ memory: parseMemory([gA, gB, gC]) });
  const file = find(claudeEmitter.emit(setup), 'CLAUDE.md')!;
  expect(file).toBeDefined();
  expect(file.contents.startsWith('<!--')).toBe(true);
  expect(file.contents).toContain('Generated');
  expect(file.contents).toContain('do not edit by hand');
});

test('claude: CLAUDE.md sorts guardrails by id, NOT by input order (idempotence)', () => {
  const setup = setupOf({ memory: parseMemory([gC, gA, gB]) }); // input order deliberately shuffled
  const file = find(claudeEmitter.emit(setup), 'CLAUDE.md')!;
  const idxA = file.contents.indexOf('Body A.');
  const idxB = file.contents.indexOf('Body B.');
  const idxC = file.contents.indexOf('Body C.');
  expect(idxA).toBeGreaterThan(-1);
  expect(idxA).toBeLessThan(idxB);
  expect(idxB).toBeLessThan(idxC);
});

test('claude: CLAUDE.md renders title (or id by default), severity and applies_to as an annotation', () => {
  const setup = setupOf({ memory: parseMemory([gA, gB, gC]) });
  const file = find(claudeEmitter.emit(setup), 'CLAUDE.md')!;
  expect(file.contents).toContain('## A Rule');
  expect(file.contents).toContain('## b-rule'); // no title → defaults to the id
  expect(file.contents).toContain('severity: critical');
  expect(file.contents).toContain('applies_to: packages/core/**');
});

// ── opencode: AGENTS.md ───────────────────────────────────────────────────────
test('opencode: AGENTS.md emitted at the root (auto-discovery), same neutral content as CLAUDE.md', () => {
  const setup = setupOf({ memory: parseMemory([gA, gB, gC]) });
  const claudeFile = find(claudeEmitter.emit(setup), 'CLAUDE.md')!;
  const opencodeFile = find(opencodeEmitter.emit(setup), 'AGENTS.md')!;
  expect(opencodeFile).toBeDefined();
  // IR-SPEC §8.3d recommendation: AGENTS.md is emitted ALONE, never listed in `instructions`.
  const config = find(opencodeEmitter.emit(setup), 'opencode.json');
  if (config) expect(JSON.parse(config.contents).instructions).toBeUndefined();
  expect(opencodeFile.contents).toBe(claudeFile.contents);
});

// ── Idempotence (two in-memory builds = identical bytes) ─────────────────────
test('tier-1 emission is idempotent: emitting twice produces identical bytes', () => {
  const setup = setupOf({ memory: parseMemory([gA, gB, gC]) });
  expect(claudeEmitter.emit(setup)).toEqual(claudeEmitter.emit(setup));
  expect(opencodeEmitter.emit(setup)).toEqual(opencodeEmitter.emit(setup));
});

// ── Tier-4 knowledge: folded into Setup.mcp, emitted with no new code ────────
const KNOWLEDGE_TOML = `id        = "knowledge"
transport = "stdio"
command   = ["python3", "path/to/knowledge_server.py"]`;

test('claude: knowledge (tier 4, folded into setup.mcp) appears in .mcp.json', () => {
  const knowledge = parseMcp(KNOWLEDGE_TOML, 'knowledge');
  const setup = resolveMemoryKnowledge(setupOf({ memory: parseMemory([], knowledge) }));
  const mcpJson = JSON.parse(find(claudeEmitter.emit(setup), '.mcp.json')!.contents);
  expect(mcpJson.mcpServers.knowledge.type).toBe('stdio');
  expect(mcpJson.mcpServers.knowledge.command).toBe('python3');
  expect(mcpJson.mcpServers.knowledge.args).toEqual(['path/to/knowledge_server.py']);
});

test('opencode: knowledge (tier 4, folded into setup.mcp) appears in opencode.json (local type)', () => {
  const knowledge = parseMcp(KNOWLEDGE_TOML, 'knowledge');
  const setup = resolveMemoryKnowledge(setupOf({ memory: parseMemory([], knowledge) }));
  const config = JSON.parse(find(opencodeEmitter.emit(setup), 'opencode.json')!.contents);
  expect(config.mcp.knowledge.type).toBe('local');
  expect(config.mcp.knowledge.command).toEqual(['python3', 'path/to/knowledge_server.py']);
  expect(config.mcp.knowledge.enabled).toBe(true);
});

test('tier 1 and tier 4 combined: CLAUDE.md/AGENTS.md AND .mcp.json/opencode.json coexist without a path collision', () => {
  const knowledge = parseMcp(KNOWLEDGE_TOML, 'knowledge');
  const setup = resolveMemoryKnowledge(setupOf({ memory: parseMemory([gA], knowledge) }));
  const claudeFiles = claudeEmitter.emit(setup);
  const opencodeFiles = opencodeEmitter.emit(setup);
  expect(find(claudeFiles, 'CLAUDE.md')).toBeDefined();
  expect(find(claudeFiles, '.mcp.json')).toBeDefined();
  expect(find(opencodeFiles, 'AGENTS.md')).toBeDefined();
  expect(find(opencodeFiles, 'opencode.json')).toBeDefined();
  // DISTINCT root files per target (CLAUDE.md ≠ AGENTS.md): no collision.
  const allPaths = [...claudeFiles, ...opencodeFiles].map((f) => f.path);
  expect(new Set(allPaths).size).toBe(allPaths.length);
});
