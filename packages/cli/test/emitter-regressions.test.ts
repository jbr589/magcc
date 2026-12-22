// Dogfooding: pins the IR/emitter fixes revealed by porting a real set of
// agents (fine-grained permissions, read-only-keeps-Bash, tools-only-if-read-only,
// targeted hooks + shared lib).
import { test, expect } from 'bun:test';
import {
  parseAgent, opencodePermission, effectiveCapabilities, isReadOnly,
  type Setup, type Hook, type HookLib,
} from '@jbr589/core';
import { claudeEmitter } from '@jbr589/emitter-claude-code';
import { opencodeEmitter } from '@jbr589/emitter-opencode';

const policy = { default_provider: 'github-copilot', tiers: { 'github-copilot': { fast: 'gh/haiku', standard: 'gh/sonnet' } } } as any;
const find = (files: { path: string }[], p: string) => files.find((f) => f.path === p) as any;

const RO = `---
id: reviewer-agent
description: "x"
tier: standard
capabilities: [read, write, edit, search, shell]
access:
  read: ["**"]
  write: []
  edit: []
---
body`;

const FULL = `---
id: engineer-agent
description: "x"
tier: standard
capabilities: [read, write, edit, search, shell]
access:
  read: ["**"]
  write: ["**"]
  edit: ["**"]
---
body`;

const SCOPED = `---
id: migration-agent
description: "x"
tier: standard
capabilities: [read, write, edit, search, shell]
access:
  read: ["**"]
  write: ["**/db/changelog/**", "**/entity/**.java"]
  edit: ["**/db/changelog/**", "**/entity/**.java"]
---
body`;

const setupOf = (md: string): Setup => ({ agents: [parseAgent(md, 'x')], policy } as any);

// ── A read-only agent KEEPS shell (Bash) ─────────────────────────────────────
test('read-only: effectiveCapabilities keeps shell (Bash), removes write/edit', () => {
  const a = parseAgent(RO, 'r');
  expect(isReadOnly(a)).toBe(true);
  expect(effectiveCapabilities(a)).toEqual(['read', 'search', 'shell']);
});

test('claude: read-only agent → tools includes Bash', () => {
  const f = find(claudeEmitter.emit(setupOf(RO)), '.claude/agents/reviewer-agent.md');
  expect(f.contents).toContain('tools: Read, Grep, Glob, Bash');
});

// ── `tools:` is emitted ONLY to restrict (read-only) ─────────────────────────
test('claude: full-access agent → NO tools line (all tools)', () => {
  const f = find(claudeEmitter.emit(setupOf(FULL)), '.claude/agents/engineer-agent.md');
  expect(f.contents).not.toContain('tools:');
});

test('claude: agent with a fine-grained path scope → NO tools + WARN (degraded scope)', () => {
  const warn = spyOnWarn();
  const f = find(claudeEmitter.emit(setupOf(SCOPED)), '.claude/agents/migration-agent.md');
  warn.restore();
  expect(f.contents).not.toContain('tools:');
  expect(warn.calls.some((m) => m.includes('narrow path scope'))).toBe(true);
});

// ── opencodePermission projects access onto the real permission object ────────
test('opencodePermission: read-only → the built-in tools outside its capabilities are denied', () => {
  expect(opencodePermission(parseAgent(RO, 'r'))).toEqual({
    write: 'deny', edit: 'deny', webfetch: 'deny', websearch: 'deny', task: 'deny', 'automation*': 'deny',
    execute: 'deny', 'opencode_worktree_*': 'deny', 'opencode_session_*': 'deny', browser: 'deny', 'browser_*': 'deny', classify: 'deny', 'generate_*': 'deny',
    cd: 'deny', 'machine_*': 'deny', 'opencode_artifact_*': 'deny',
  });
});

test('opencodePermission: read-only → denials only, never an allow that would lift a rule of the user', () => {
  for (const caps of ['[read]', '[read, search, shell, web]', '[]']) {
    const perm = opencodePermission(parseAgent(RO.replace(/capabilities: .*/, `capabilities: ${caps}`), 'r'))!;
    expect(new Set(Object.values(perm))).toEqual(new Set(['deny']));
  }
});

test('opencodePermission: full access → undefined (nothing to restrict)', () => {
  expect(opencodePermission(parseAgent(FULL, 'e'))).toBeUndefined();
});

test('opencodePermission: fine-grained scope → map { "*": deny, pattern: allow, … } (deny FIRST, the last matching rule wins)', () => {
  const perm = opencodePermission(parseAgent(SCOPED, 'm'))!;
  expect(perm.edit).toEqual({ '**/db/changelog/**': 'allow', '**/entity/**.java': 'allow', '*': 'deny', '/*': 'deny', '?:/*': 'deny' });
  expect(Object.keys(perm.edit as object)[0]).toBe('*');
});

test('opencode: scoped agent → frontmatter carries the permission block in YAML', () => {
  const f = find(opencodeEmitter.emit(setupOf(SCOPED)), '.opencode/agent/migration-agent.md');
  expect(f.contents).toContain('permission:');
  expect(f.contents).toContain('  edit:');
  expect(f.contents).toContain('    "**/db/changelog/**": allow');
  expect(f.contents).toContain('    "*": deny');
});

// ── `opencodePermission` variants for the `read` key (write/edit alone
// had a total-deny case and a scoped case) ──────────────────────────────────
const DENY_READ = `---
id: no-read-agent
description: "x"
tier: standard
capabilities: []
access:
  read: []
---
body`;

const SCOPED_READ = `---
id: scoped-read-agent
description: "x"
tier: standard
capabilities: [read]
access:
  read: ["docs/**", "README.md"]
---
body`;

test('opencodePermission: read: [] → { read: deny } (total deny on read)', () => {
  expect(opencodePermission(parseAgent(DENY_READ, 'r'))).toEqual({ read: 'deny' });
});

test('opencodePermission: scoped read → map { "*": deny, pattern: allow, … } (as for write/edit)', () => {
  const perm = opencodePermission(parseAgent(SCOPED_READ, 's'))!;
  expect(perm.read).toEqual({ 'docs/**': 'allow', 'README.md': 'allow', '*': 'deny', '*.env': 'deny', '*.env.*': 'deny' });
  expect(Object.keys(perm.read as object)[0]).toBe('*');
});

test('opencode: read-scoped agent → frontmatter carries the permission.read block in YAML', () => {
  const f = find(opencodeEmitter.emit(setupOf(SCOPED_READ)), '.opencode/agent/scoped-read-agent.md');
  expect(f.contents).toContain('permission:');
  expect(f.contents).toContain('  read:');
  expect(f.contents).toContain('    "docs/**": allow');
  expect(f.contents).toContain('    "README.md": allow');
  expect(f.contents).toContain('    "*": deny');
});

// ── Targeted hooks (claude-only) + shared Node library ────────────────────────
const hook = (id: string, targets?: string[]): Hook =>
  ({ id, description: 'd', event: 'pre-tool', match: ['write'], contract: 'block-on-exit-2', impl: 'export function evaluate() { return { block: false } }', targets });
const lib: HookLib = { name: 'session-key.mjs', contents: 'export function helper() {}' };
const hooksSetup = (): Setup =>
  ({ agents: [], policy, hooks: [hook('shared'), hook('claude-only', ['claude-code'])], hookLibs: [lib] } as any);

test('claude-only hook: emitted on the Claude side, ABSENT from the opencode plugins', () => {
  const claude = claudeEmitter.emit(hooksSetup());
  const oc = opencodeEmitter.emit(hooksSetup());
  expect(find(claude, '.claude/hooks/claude-only.mjs')).toBeDefined();
  expect(find(oc, '.opencode/plugins/claude-only.js')).toBeUndefined();
  expect(find(oc, '.opencode/plugins/shared.js')).toBeDefined();
});

test('shared Node library → emitted verbatim under .claude/hooks/lib/', () => {
  const f = find(claudeEmitter.emit(hooksSetup()), '.claude/hooks/lib/session-key.mjs');
  expect(f).toBeDefined();
  expect(f.contents).toBe('export function helper() {}');
});

// small local console.warn spy (spyOn is not imported from bun:test here)
function spyOnWarn() {
  const calls: string[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => { calls.push(a.map(String).join(' ')); };
  return { calls, restore: () => { console.warn = orig; } };
}
