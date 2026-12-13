// hook-targets.test.ts — `Hook.targets` follows the closed-vocabulary rule (CLAUDE.md
// "WARN + drop, never a silent cast"): an id outside the table is DROPPED with an explicit
// WARN on the `console.warn` diagnostics channel. The table (emitter ids) lives on the CLI
// side and is passed as a parameter: the core stays pure (no I/O, no dependency on emitters).
import { test, expect } from 'bun:test';
import { parseHook } from '@jbr589/core';

const KNOWN = ['claude-code', 'opencode', 'pi'];

function spyOnWarn() {
  const calls: string[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => { calls.push(a.map(String).join(' ')); };
  return { calls, restore: () => { console.warn = orig; } };
}

const hook = (targets: string) => `id = "h"
description = "d"
event = "pre-tool"
match = []
contract = "block-on-exit-2"
${targets}`;

test('targets: every id in the table → kept as is, NO WARN', () => {
  const warn = spyOnWarn();
  const h = parseHook(hook('targets = ["claude-code", "pi"]'), 'h', KNOWN);
  warn.restore();
  expect(h.targets).toEqual(['claude-code', 'pi']);
  expect(warn.calls).toEqual([]);
});

test('targets: a typo ("Pi", "claude_code") is DROPPED with an explicit WARN naming it and the valid ids', () => {
  const warn = spyOnWarn();
  const h = parseHook(hook('targets = ["claude-code", "Pi", "claude_code"]'), 'h', KNOWN);
  warn.restore();
  expect(h.targets).toEqual(['claude-code']);
  expect(warn.calls).toHaveLength(2);
  expect(warn.calls[0]).toContain('WARN');
  expect(warn.calls[0]).toContain('hook "h"');
  expect(warn.calls[0]).toContain('"Pi"');
  expect(warn.calls[0]).toContain('claude-code, opencode, pi');
  expect(warn.calls[1]).toContain('"claude_code"');
});

test('targets: ALL ids unknown → empty list (hook targets no emitter) + WARN, never a silent cast', () => {
  const warn = spyOnWarn();
  const h = parseHook(hook('targets = ["py"]'), 'h', KNOWN);
  warn.restore();
  expect(h.targets).toEqual([]);
  expect(warn.calls.some((c) => c.includes('"py"'))).toBe(true);
});

test('targets: a non-string entry is dropped with a WARN', () => {
  const warn = spyOnWarn();
  const h = parseHook(hook('targets = ["pi", 3]'), 'h', KNOWN);
  warn.restore();
  expect(h.targets).toEqual(['pi']);
  expect(warn.calls).toHaveLength(1);
  expect(warn.calls[0]).toContain('3');
});

test('targets: not a list ("pi" instead of ["pi"]) → WARN + no target kept', () => {
  const warn = spyOnWarn();
  const h = parseHook(hook('targets = "pi"'), 'h', KNOWN);
  warn.restore();
  expect(h.targets).toEqual([]);
  expect(warn.calls).toHaveLength(1);
  expect(warn.calls[0]).toContain('not a list');
});

test('targets: absent → undefined (all targets), NO WARN', () => {
  const warn = spyOnWarn();
  const h = parseHook(hook(''), 'h', KNOWN);
  warn.restore();
  expect(h.targets).toBeUndefined();
  expect(warn.calls).toEqual([]);
});

test('targets: no table passed → only the FORM is validated (core knows no emitter id)', () => {
  const warn = spyOnWarn();
  const h = parseHook(hook('targets = ["whatever", 3]'), 'h');
  warn.restore();
  expect(h.targets).toEqual(['whatever']);
  expect(warn.calls).toHaveLength(1);
});
