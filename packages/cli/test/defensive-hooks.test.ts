// Defensive hooks: neutral IR, one canonical Node body, per-target wrappers.
import { test, expect } from 'bun:test';
import {
  parseHook, parsePolicy, CLAUDE_EVENTS, OPENCODE_EVENTS,
  type Setup, type Hook,
} from '@jbr589/core';
import { claudeEmitter, claudeMatcher } from '@jbr589/emitter-claude-code';
import { opencodeEmitter } from '@jbr589/emitter-opencode';

const policy = parsePolicy(`
default_provider = "anthropic"
[tiers.anthropic]
standard = "claude-sonnet-5"
[tiers.github-copilot]
standard = "github-copilot/claude-sonnet-4.5"
`);

const TOML = `id          = "protect-generated"
description = "Refuses to edit a generated file."
event       = "pre-tool"
match       = ["write", "edit"]
impl        = "impl/protect-generated.mjs"
contract    = "block-on-exit-2"`;

const NODE_IMPL = `export function evaluate(payload) {
  return { block: false, message: "canonical body" };
}`;

const hookOf = (): Hook => ({ ...parseHook(TOML, 'x'), impl: NODE_IMPL });
const setupOf = (hooks: Hook[]): Setup => ({ agents: [], commands: [], policy, hooks });
const find = (fs: { path: string }[], path: string) => fs.find((f) => f.path === path);

// ── Parsing: impl stays empty (pure core), neutral fields correct ─────────────
test('parseHook: neutral declaration, empty impl (the core stays pure)', () => {
  const h = parseHook(TOML, 'x');
  expect(h.id).toBe('protect-generated');
  expect(h.event).toBe('pre-tool');
  expect(h.match).toEqual(['write', 'edit']);
  expect(h.contract).toBe('block-on-exit-2');
  expect(h.impl).toBe('');
});

// ── Neutral → per-target event mapping ────────────────────────────────────────
test('neutral event mapping → Claude / opencode', () => {
  expect(CLAUDE_EVENTS['session-start']).toBe('SessionStart');
  expect(CLAUDE_EVENTS['prompt-submit']).toBe('UserPromptSubmit');
  expect(CLAUDE_EVENTS['pre-tool']).toBe('PreToolUse');
  expect(CLAUDE_EVENTS['post-tool']).toBe('PostToolUse');
  expect(CLAUDE_EVENTS['stop']).toBe('Stop');
  expect(OPENCODE_EVENTS['pre-tool']).toBe('tool.execute.before');
});

test('claudeMatcher: ["write","edit"] → "Edit|Write" (dedupe + sort)', () => {
  expect(claudeMatcher(['write', 'edit'])).toBe('Edit|Write');
  expect(claudeMatcher(['write'])).toBe('Write');
});

// ── Claude: canonical Node body + "generated" header on line 1 ────────────────
test('claude: canonical .mjs emitted, generated header on line 1 (slash comment)', () => {
  const script = find(claudeEmitter.emit(setupOf([hookOf()])), '.claude/hooks/protect-generated.mjs')!;
  const lines = script.contents.split('\n');
  expect(lines[0]).toBe(
    '// Generated from setup/hooks/impl/protect-generated.mjs — do not edit by hand.',
  );
  expect(lines[0]).not.toContain('#!/bin/bash');
  expect(script.contents).toContain('export function evaluate(payload)');
  expect(script.contents).toContain('canonical body');
});

// ── Claude: aggregated settings.json with the PreToolUse entry ────────────────
test('claude: settings.json carries PreToolUse with matcher + node command', () => {
  const settings = find(claudeEmitter.emit(setupOf([hookOf()])), '.claude/settings.json')!;
  const json = JSON.parse(settings.contents);
  const entry = json.hooks.PreToolUse[0];
  expect(entry.matcher).toBe('Edit|Write');
  expect(entry.hooks[0]).toEqual({
    type: 'command',
    command: 'node "${CLAUDE_PROJECT_DIR}/.claude/hooks/protect-generated.mjs"',
  });
});

// BRACED placeholder, not a bare `$VAR`: on Windows without Git for Windows, Claude Code
// runs hooks through PowerShell, where `$CLAUDE_PROJECT_DIR` is an UNDEFINED variable
// ($null) — the path would shrink to "/.claude/hooks/…" and the guardrail would silently
// become inoperative (fail-open, see ADR-003). The braced form is substituted by the
// harness itself before anything reaches the shell. Explicit NEGATIVE assertion: this
// is the easy regression (a `${}` slipping back to `$` during a template refactor).
test('claude: the hook command NEVER uses the bare $VAR form (PowerShell fail-open)', () => {
  const settings = find(claudeEmitter.emit(setupOf([hookOf()])), '.claude/settings.json')!;
  const command = JSON.parse(settings.contents).hooks.PreToolUse[0].hooks[0].command as string;
  expect(command).toContain('${CLAUDE_PROJECT_DIR}');
  // `"${CLAUDE_PROJECT_DIR}"` does not CONTAIN the substring `$CLAUDE_PROJECT_DIR`
  // (the brace comes in between): the assertion therefore does tell the two forms apart.
  expect(command).not.toContain('$CLAUDE_PROJECT_DIR');
});

test('claude: zero hooks → no settings.json', () => {
  const files = claudeEmitter.emit(setupOf([]));
  expect(find(files, '.claude/settings.json')).toBeUndefined();
});

// ── opencode: JS plugin imports the canonical Node body IN PROCESS ────────────
test('opencode: thin JS plugin imports evaluate() + opencode.json plugin array', () => {
  const files = opencodeEmitter.emit(setupOf([hookOf()]));
  const plugin = find(files, '.opencode/plugins/protect-generated.js')!;
  // Canonical Node body OWNED by opencode: no more cross-target coupling to the
  // Claude emitter's output (.claude/hooks/) — a hook with targets: ["opencode"]
  // works even if the Claude emitter emitted nothing.
  expect(plugin.contents).toContain(
    'import { evaluate } from "../hooks/protect-generated.mjs"',
  );
  expect(plugin.contents).not.toContain('.claude/hooks/');
  const body = find(files, '.opencode/hooks/protect-generated.mjs')!;
  expect(body.contents).toContain('export function evaluate(payload)');
  expect(body.contents).toContain('canonical body');
  expect(plugin.contents).toContain('"tool.execute.before"');
  expect(plugin.contents).toContain('ProtectGeneratedPlugin');
  expect(plugin.contents).toContain(
    'if (v.block) throw new Error(v.message || v.reason || "blocked by hook protect-generated")',
  );
  // filter on the matched tools (write/edit)
  expect(plugin.contents).toContain('"edit"');
  expect(plugin.contents).toContain('"write"');
  // no more bash bridge: no sub-process spawn, no reference to run-bash-hook
  expect(plugin.contents).not.toContain('runBashHook');
  expect(plugin.contents).not.toContain('run-bash-hook');

  const config = JSON.parse(find(files, 'opencode.json')!.contents);
  expect(config.$schema).toBe('https://opencode.ai/config.json');
  expect(config.plugin).toContain('.opencode/plugins/protect-generated.js');
});

test('opencode: zero hooks → no opencode.json', () => {
  const files = opencodeEmitter.emit(setupOf([]));
  expect(find(files, 'opencode.json')).toBeUndefined();
});

// ── NON-tool branches of the opencode wrapper (session-start / prompt-submit) ─
// `opencodePlugin` (emitter-opencode) has 3 forms depending on the event: tool
// (pre/post-tool, covered above), generic bus filtered by `event.type`
// (session-start → busType="session.created"), and a NAMED hook with no
// filter (prompt-submit → "chat.message", already scoped by opencode itself).
// These last two forms are exercised here.
const sessionHook = (): Hook => ({
  id: 'session-hook', description: 'd', event: 'session-start', match: [],
  contract: 'block-on-exit-2', impl: 'export function evaluate() { return { block: false } }',
});
const promptHook = (): Hook => ({
  id: 'prompt-hook', description: 'd', event: 'prompt-submit', match: [],
  contract: 'block-on-exit-2', impl: 'export function evaluate() { return { block: false } }',
});

test('opencode: session-start hook → generic "event" bus wrapper filtered by event.type === "session.created"', () => {
  const plugin = find(opencodeEmitter.emit(setupOf([sessionHook()])), '.opencode/plugins/session-hook.js')!;
  expect(plugin.contents).toContain('"event": async ({ event }) => {');
  expect(plugin.contents).toContain('if (event?.type !== "session.created") return');
  expect(plugin.contents).toContain('const v = evaluate(event)');
  // NO filter on tool/file_path (reserved for the pre/post-tool branch).
  expect(plugin.contents).not.toContain('MATCH_TOOLS');
  expect(plugin.contents).not.toContain('file_path');
});

test('opencode: prompt-submit hook → NAMED "chat.message" hook wrapper (already scoped by opencode, no filter)', () => {
  const plugin = find(opencodeEmitter.emit(setupOf([promptHook()])), '.opencode/plugins/prompt-hook.js')!;
  expect(plugin.contents).toContain('"chat.message": async (input) => {');
  expect(plugin.contents).toContain('const payload = input ?? {}');
  expect(plugin.contents).toContain('const v = evaluate(payload)');
  // Neither a bus-type filter (reserved for session-start) nor a tool filter.
  expect(plugin.contents).not.toContain('event?.type');
  expect(plugin.contents).not.toContain('MATCH_TOOLS');
});

// ── event "stop": supported by Claude, NOT by opencode (no equivalent) ────────
// `OPENCODE_EVENTS['stop']` is `null` (not `undefined`): it is a MEANINGFUL
// token ("this vocabulary exists but has no equivalent"), not an oversight. The
// opencode emitter must WARN+SKIP this hook rather than hang it on the generic
// bus key (which would make it fire on EVERY event); Claude, which supports
// "stop" natively, must keep emitting it normally.
const stopHook = (): Hook => ({
  id: 'stop-hook', description: 'd', event: 'stop', match: [],
  contract: 'block-on-exit-2', impl: 'export function evaluate() { return { block: false } }',
});

test('OPENCODE_EVENTS is null for "stop" (meaningful token, not an oversight)', () => {
  expect(OPENCODE_EVENTS['stop']).toBeNull();
});

test('claude: does emit the "stop" hook under the "Stop" key of settings.json', () => {
  const files = claudeEmitter.emit(setupOf([stopHook()]));
  expect(find(files, '.claude/hooks/stop-hook.mjs')).toBeDefined();
  const settings = JSON.parse(find(files, '.claude/settings.json')!.contents);
  expect(settings.hooks.Stop).toBeDefined();
  expect(settings.hooks.Stop[0].hooks[0].command).toContain('stop-hook.mjs');
});

test('opencode: WARN+SKIP the "stop" hook — ABSENT from the plugin array AND no file emitted for it', () => {
  const files = opencodeEmitter.emit(setupOf([stopHook()]));
  expect(find(files, '.opencode/plugins/stop-hook.js')).toBeUndefined();
  expect(find(files, '.opencode/hooks/stop-hook.mjs')).toBeUndefined();
  // With NO other hook/mcp, opencode.json itself has nothing to carry.
  expect(find(files, 'opencode.json')).toBeUndefined();
});

test('"stop" hook mixed with a "pre-tool" hook → opencode emits ONLY the pre-tool (stop still dropped)', () => {
  const files = opencodeEmitter.emit(setupOf([stopHook(), hookOf()]));
  const config = JSON.parse(find(files, 'opencode.json')!.contents);
  expect(config.plugin).toEqual(['.opencode/plugins/protect-generated.js']);
  expect(config.plugin).not.toContain('.opencode/plugins/stop-hook.js');
});

// ── event "session-end": supported by Claude, NOT by opencode (no equivalent) ──
// Same treatment as "stop" above: `OPENCODE_EVENTS['session-end']` is `null`
// (meaningful token, not an oversight). NOT a recycling of "stop" (wrong
// semantics: "stop" = per turn, "session-end" = the real end of a Claude Code session).
test('neutral event mapping → Claude / opencode (session-end)', () => {
  expect(CLAUDE_EVENTS['session-end']).toBe('SessionEnd');
  expect(OPENCODE_EVENTS['session-end']).toBeNull();
});

const sessionEndHook = (): Hook => ({
  id: 'session-end-hook', description: 'd', event: 'session-end', match: [],
  contract: 'block-on-exit-2', impl: 'export function evaluate() { return { block: false } }',
});

test('claude: does emit the "session-end" hook under the "SessionEnd" key of settings.json', () => {
  const files = claudeEmitter.emit(setupOf([sessionEndHook()]));
  expect(find(files, '.claude/hooks/session-end-hook.mjs')).toBeDefined();
  const settings = JSON.parse(find(files, '.claude/settings.json')!.contents);
  expect(settings.hooks.SessionEnd).toBeDefined();
  expect(settings.hooks.SessionEnd[0].hooks[0].command).toContain('session-end-hook.mjs');
});

test('opencode: WARN+SKIP the "session-end" hook — ABSENT from the plugin array AND no file emitted for it', () => {
  const files = opencodeEmitter.emit(setupOf([sessionEndHook()]));
  expect(find(files, '.opencode/plugins/session-end-hook.js')).toBeUndefined();
  expect(find(files, '.opencode/hooks/session-end-hook.mjs')).toBeUndefined();
  expect(find(files, 'opencode.json')).toBeUndefined();
});

test('"session-end" hook mixed with a "pre-tool" hook → opencode emits ONLY the pre-tool', () => {
  const files = opencodeEmitter.emit(setupOf([sessionEndHook(), hookOf()]));
  const config = JSON.parse(find(files, 'opencode.json')!.contents);
  expect(config.plugin).toEqual(['.opencode/plugins/protect-generated.js']);
  expect(config.plugin).not.toContain('.opencode/plugins/session-end-hook.js');
});

// ── Determinism ──────────────────────────────────────────────────────────────
test('deterministic hook emission on both targets', () => {
  const s = setupOf([hookOf()]);
  expect(claudeEmitter.emit(s)).toEqual(claudeEmitter.emit(s));
  expect(opencodeEmitter.emit(s)).toEqual(opencodeEmitter.emit(s));
});
