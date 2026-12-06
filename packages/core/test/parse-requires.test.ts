// parse-requires.test.ts — `Hook.requires` (DECLARED coupling): SHAPE validation at parse time.
// Same pattern as hook-events.test.ts (WARN + drop, never a silent cast — CLAUDE.md).
// PURE: `console.warn` captured.
import { test, expect } from 'bun:test';
import { parseHook, parseDepRef } from '@jbr589/core';

function spyOnWarn() {
  const calls: string[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => { calls.push(a.map(String).join(' ')); };
  return { calls, restore: () => { console.warn = orig; } };
}

// ── parseDepRef (shape, pure) ──────────────────────────────────────────────────
test('parseDepRef: valid shape "<kind>:<id>" → DepRef', () => {
  expect(parseDepRef('hook:plan-gate')).toEqual({ kind: 'hook', id: 'plan-gate' });
  expect(parseDepRef('mcp:docs-mcp')).toEqual({ kind: 'mcp', id: 'docs-mcp' });
});

test('parseDepRef: kind outside the vocabulary → null', () => {
  expect(parseDepRef('widget:x')).toBeNull();
});

test('parseDepRef: malformed shape (no separator, empty id) → null', () => {
  expect(parseDepRef('bogus')).toBeNull();
  expect(parseDepRef('agent:')).toBeNull();
});

// ── parseHook: well-formed requires (2 items) ─────────────────────────────────
const HOOK_REQUIRES_OK = `id = "plan-gate"
description = "d"
event = "pre-tool"
match = []
contract = "block-on-exit-2"
requires = ["hook:a", "command:b"]`;

test('parseHook: requires = ["hook:a", "command:b"] → 2 DepRefs kept, no WARN', () => {
  const warn = spyOnWarn();
  const h = parseHook(HOOK_REQUIRES_OK, 'plan-gate');
  warn.restore();
  expect(h.requires).toEqual([{ kind: 'hook', id: 'a' }, { kind: 'command', id: 'b' }]);
  expect(warn.calls).toEqual([]);
});

// ── parseHook: malformed items dropped + WARN, valid ones kept ───────────────
const HOOK_REQUIRES_MIXED = `id = "plan-gate"
description = "d"
event = "pre-tool"
match = []
contract = "block-on-exit-2"
requires = ["hook:a", "bogus", "agent:", "widget:x"]`;

test('parseHook: malformed items ("bogus", "agent:", "widget:x") dropped + one WARN each, "hook:a" kept', () => {
  const warn = spyOnWarn();
  const h = parseHook(HOOK_REQUIRES_MIXED, 'plan-gate');
  warn.restore();
  expect(h.requires).toEqual([{ kind: 'hook', id: 'a' }]);
  expect(warn.calls).toHaveLength(3);
  expect(warn.calls.every((c) => c.includes('outside the vocabulary'))).toBe(true);
  expect(warn.calls.some((c) => c.includes('"bogus"'))).toBe(true);
  expect(warn.calls.some((c) => c.includes('"agent:"'))).toBe(true);
  expect(warn.calls.some((c) => c.includes('"widget:x"'))).toBe(true);
});

// ── parseHook: missing requires → tolerated (undefined, no noisy empty array) ──
const HOOK_NO_REQUIRES = `id = "plain-hook"
description = "d"
event = "pre-tool"
match = []
contract = "block-on-exit-2"`;

test('parseHook: missing requires → undefined (not set), no WARN', () => {
  const warn = spyOnWarn();
  const h = parseHook(HOOK_NO_REQUIRES, 'plain-hook');
  warn.restore();
  expect(h.requires).toBeUndefined();
  expect(warn.calls).toEqual([]);
});

// ── parseHook: requires is not a list → WARN + ignored ───────────────────────
const HOOK_REQUIRES_NOT_ARRAY = `id = "plain-hook"
description = "d"
event = "pre-tool"
match = []
contract = "block-on-exit-2"
requires = "hook:a"`;

test('parseHook: non-array requires (bare string) → WARN + ignored (undefined)', () => {
  const warn = spyOnWarn();
  const h = parseHook(HOOK_REQUIRES_NOT_ARRAY, 'plain-hook');
  warn.restore();
  expect(h.requires).toBeUndefined();
  expect(warn.calls.some((c) => c.includes('"requires" is not a list'))).toBe(true);
});

// ── parseHook: duplicated requires → dropped + WARN (a single edge per reference) ──
const HOOK_REQUIRES_DUP = `id = "plan-gate"
description = "d"
event = "pre-tool"
match = []
contract = "block-on-exit-2"
requires = ["hook:a", "hook:a", "command:b"]`;

test('parseHook: duplicated requires ("hook:a" ×2) → only 1 kept + duplicate WARN, "command:b" intact', () => {
  const warn = spyOnWarn();
  const h = parseHook(HOOK_REQUIRES_DUP, 'plan-gate');
  warn.restore();
  expect(h.requires).toEqual([{ kind: 'hook', id: 'a' }, { kind: 'command', id: 'b' }]);
  expect(warn.calls).toHaveLength(1);
  expect(warn.calls[0]).toContain('duplicated');
});
