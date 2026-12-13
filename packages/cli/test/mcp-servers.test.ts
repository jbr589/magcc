// MCP servers (aggregated config) + lossy hardening (path-scope WARN).
import { test, expect, spyOn } from 'bun:test';
import {
  parseMcp, parseAgent, parseHook, parsePolicy,
  type Setup, type McpServer, type Hook, type Agent,
} from '@jbr589/core';
import { claudeEmitter } from '@jbr589/emitter-claude-code';
import { opencodeEmitter } from '@jbr589/emitter-opencode';

const policy = parsePolicy(`
default_provider = "anthropic"
[tiers.anthropic]
standard = "claude-sonnet-5"
[tiers.github-copilot]
standard = "github-copilot/claude-sonnet-4.5"
`);

const MCP_TOML = `id        = "knowledge"
transport = "stdio"
command   = ["python3", "mcp/knowledge/server.py"]`;

const HOOK_TOML = `id          = "protect-generated"
description = "Refuses to edit a generated file."
event       = "pre-tool"
match       = ["write", "edit"]
contract    = "block-on-exit-2"`;

const BASH = `#!/bin/bash
echo hi
exit 0`;

const mcpOf = (): McpServer => parseMcp(MCP_TOML, 'knowledge');
const hookOf = (): Hook => ({ ...parseHook(HOOK_TOML, 'x'), impl: BASH });
const setupOf = (over: Partial<Setup> = {}): Setup =>
  ({ agents: [], commands: [], policy, hooks: [], mcp: [], ...over });
const find = (fs: { path: string }[], path: string) => fs.find((f) => f.path === path);

// ── MCP parsing (pure core) ───────────────────────────────────────────────────
test('parseMcp: neutral stdio declaration', () => {
  const s = parseMcp(MCP_TOML, 'fallback');
  expect(s.id).toBe('knowledge');
  expect(s.transport).toBe('stdio');
  expect(s.command).toEqual(['python3', 'mcp/knowledge/server.py']);
  expect(s.url).toBeUndefined();
});

test('parseMcp: http', () => {
  const s = parseMcp(`transport = "http"\nurl = "https://mcp.example.invalid/sse"`, 'remote');
  expect(s.id).toBe('remote');
  expect(s.transport).toBe('http');
  expect(s.url).toBe('https://mcp.example.invalid/sse');
});

// ── Claude: .mcp.json carries mcpServers (stdio → command/args), NOT settings.json ──
// (Claude Code's project MCP config is read from .mcp.json under mcpServers, an
// object indexed by server name — not from settings.json under an `mcp` array.)
test('claude: .mcp.json carries mcpServers with knowledge (stdio)', () => {
  const files = claudeEmitter.emit(setupOf({ mcp: [mcpOf()] }));
  const mcpJson = JSON.parse(find(files, '.mcp.json')!.contents);
  expect(mcpJson.mcpServers.knowledge.type).toBe('stdio');
  expect(mcpJson.mcpServers.knowledge.command).toBe('python3');
  expect(mcpJson.mcpServers.knowledge.args).toEqual(['mcp/knowledge/server.py']);
});

// ── Claude: mcp and hooks live in two SEPARATE, independent files ─────────────
test('claude: .mcp.json (mcp) and .claude/settings.json (hooks) are two independent files', () => {
  const files = claudeEmitter.emit(setupOf({ mcp: [mcpOf()], hooks: [hookOf()] }));
  const mcpJson = JSON.parse(find(files, '.mcp.json')!.contents);
  const settings = JSON.parse(find(files, '.claude/settings.json')!.contents);
  expect(mcpJson.mcpServers.knowledge.type).toBe('stdio');
  expect(mcpJson.hooks).toBeUndefined();
  expect(settings.hooks.PreToolUse[0].matcher).toBe('Edit|Write');
  expect(settings.mcp).toBeUndefined();
});

test('claude: mcp alone (no hook) emits .mcp.json but NOT settings.json', () => {
  const files = claudeEmitter.emit(setupOf({ mcp: [mcpOf()] }));
  expect(find(files, '.mcp.json')).toBeDefined();
  expect(find(files, '.claude/settings.json')).toBeUndefined();
});

test('claude: neither mcp nor hook → neither settings.json nor .mcp.json', () => {
  const files = claudeEmitter.emit(setupOf());
  expect(find(files, '.claude/settings.json')).toBeUndefined();
  expect(find(files, '.mcp.json')).toBeUndefined();
});

// ── opencode: opencode.json carries the mcp object (stdio → local type) ───────
test('opencode: opencode.json carries an mcp object with knowledge (local type)', () => {
  const files = opencodeEmitter.emit(setupOf({ mcp: [mcpOf()] }));
  const config = JSON.parse(find(files, 'opencode.json')!.contents);
  expect(config.mcp.knowledge.type).toBe('local');
  expect(config.mcp.knowledge.command).toEqual(['python3', 'mcp/knowledge/server.py']);
  expect(config.mcp.knowledge.enabled).toBe(true);
});

test('opencode: opencode.json carries mcp only; hook plugins are discovered in .opencode/plugins/ (no plugin key)', () => {
  const files = opencodeEmitter.emit(setupOf({ mcp: [mcpOf()], hooks: [hookOf()] }));
  const config = JSON.parse(find(files, 'opencode.json')!.contents);
  expect(config.plugin).toBeUndefined();
  expect(find(files, '.opencode/plugins/protect-generated.js')).toBeDefined();
  expect(config.mcp.knowledge.type).toBe('local');
});

// McpRemoteConfig has no "environment" key (reserved for "local") — an http
// server must NEVER carry one, even if the neutral IR has an `env`.
test('opencode: http → remote type + url, NEVER an "environment" key', () => {
  const remote = parseMcp(`id = "r"\ntransport = "http"\nurl = "https://mcp.example.invalid/sse"`, 'r');
  const config = JSON.parse(
    find(opencodeEmitter.emit(setupOf({ mcp: [remote] })), 'opencode.json')!.contents,
  );
  expect(config.mcp.r.type).toBe('remote');
  expect(config.mcp.r.url).toBe('https://mcp.example.invalid/sse');
  expect(config.mcp.r.environment).toBeUndefined();
});

test('opencode: http with a neutral `env` → lossy WARN, never mapped onto "environment"', () => {
  const remote = { id: 'r', transport: 'http' as const, url: 'https://mcp.example.invalid/sse', env: { KEY: '$KEY' } };
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  const config = JSON.parse(
    find(opencodeEmitter.emit(setupOf({ mcp: [remote] })), 'opencode.json')!.contents,
  );
  expect(warn.mock.calls.some((c) => String(c[0]).includes('"r"') && String(c[0]).includes('environment'))).toBe(true);
  warn.mockRestore();
  expect(config.mcp.r.environment).toBeUndefined();
});

test('opencode: mcp alone emits opencode.json with no plugin or bridge', () => {
  const files = opencodeEmitter.emit(setupOf({ mcp: [mcpOf()] }));
  const config = JSON.parse(find(files, 'opencode.json')!.contents);
  expect(config.mcp).toBeDefined();
  expect(config.plugin).toBeUndefined();
  expect(find(files, '.opencode/plugins/lib/run-bash-hook.js')).toBeUndefined();
});

// ── Hardening: fine-grained path-scope WARN on Claude ─────────────────────
const AGENT_SCOPED = `---
id: planner
name: Planner
description: "plans"
tier: deep
capabilities: [read, write]
access:
  read: ["**"]
  write: ["docs/notes/**"]
  edit: ["docs/notes/**"]
---
body`;

const AGENT_PERMISSIVE = `---
id: eng
name: Eng
description: "eng"
tier: standard
capabilities: [read, write, edit]
access:
  read: ["**"]
  write: ["**"]
  edit: ["**"]
---
body`;

const AGENT_READONLY = `---
id: scout
name: Scout
description: "ro"
tier: fast
capabilities: [read, search]
access:
  read: ["**"]
  write: []
  edit: []
---
body`;

test('claude: fine-grained path scope (docs/notes/**) → lossy WARN', () => {
  const spy = spyOn(console, 'warn').mockImplementation(() => {});
  claudeEmitter.emit(setupOf({ agents: [parseAgent(AGENT_SCOPED, 'planner')] }));
  const msgs = spy.mock.calls.map((c) => String(c[0]));
  expect(msgs.some((m) => m.includes('planner') && m.includes('narrow path scope'))).toBe(true);
  expect(msgs.some((m) => m.includes('docs/notes/**'))).toBe(true);
  spy.mockRestore();
});

test('claude: permissive ["**"] and read-only [] → NO scope WARN', () => {
  const spy = spyOn(console, 'warn').mockImplementation(() => {});
  claudeEmitter.emit(setupOf({
    agents: [parseAgent(AGENT_PERMISSIVE, 'eng'), parseAgent(AGENT_READONLY, 'scout')],
  }));
  const msgs = spy.mock.calls.map((c) => String(c[0]));
  expect(msgs.some((m) => m.includes('narrow path scope'))).toBe(false);
  spy.mockRestore();
});

// ── Determinism / idempotence of the two aggregated configs ───────────────────
test('deterministic MCP emission (settings.json + opencode.json)', () => {
  const s = setupOf({ mcp: [mcpOf()], hooks: [hookOf()] });
  const spy = spyOn(console, 'warn').mockImplementation(() => {});
  expect(claudeEmitter.emit(s)).toEqual(claudeEmitter.emit(s));
  expect(opencodeEmitter.emit(s)).toEqual(opencodeEmitter.emit(s));
  spy.mockRestore();
});
