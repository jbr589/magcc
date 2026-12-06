// hook-events.test.ts — CLOSED vocabulary `HookEvent` (§7.1). Same pattern as
// board-vocab.test.ts: (1) the exact seed, (2) the `isValidHookEvent` guard,
// (3) the `validateHookEvent` discipline (via `parseHook`) = WARN + fallback (never a
// silent cast), (4) the per-target mapping (`CLAUDE_EVENTS`/`OPENCODE_EVENTS`)
// and the canonical order (`HOOK_EVENT_ORDER`). PURE: no I/O; `console.warn` is
// captured as in the lossy-validation tests.
import { test, expect } from 'bun:test';
import {
  isValidHookEvent, parseHook,
  HOOK_EVENT_ORDER, CLAUDE_EVENTS, OPENCODE_EVENTS,
} from '@jbr589/core';

function spyOnWarn() {
  const calls: string[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => { calls.push(a.map(String).join(' ')); };
  return { calls, restore: () => { console.warn = orig; } };
}

// ── isValidHookEvent: the exact seed (6 events, session-end included) ─────────
test('isValidHookEvent: the 6 events of the closed vocabulary are valid', () => {
  for (const ev of ['session-start', 'prompt-submit', 'pre-tool', 'post-tool', 'stop', 'session-end'])
    expect(isValidHookEvent(ev)).toBe(true);
});

test('isValidHookEvent: a value outside the vocabulary is rejected (no silent drift)', () => {
  expect(isValidHookEvent('on-tuesday')).toBe(false);
  expect(isValidHookEvent('session-close')).toBe(false); // close to "session-end", but not in the table
});

// ── HOOK_EVENT_ORDER: canonical order, session-end last (after stop) ─────────
test('HOOK_EVENT_ORDER: "session-end" comes last, after "stop"', () => {
  expect(HOOK_EVENT_ORDER).toEqual([
    'session-start', 'prompt-submit', 'pre-tool', 'post-tool', 'stop', 'session-end',
  ]);
});

// ── CLAUDE_EVENTS: neutral → SessionEnd mapping ───────────────────────────────
test('CLAUDE_EVENTS: "session-end" → "SessionEnd"', () => {
  expect(CLAUDE_EVENTS['session-end']).toBe('SessionEnd');
});

// ── OPENCODE_EVENTS: "session-end" is a meaningful `null` token (not an
// oversight) — same treatment as "stop" (§7.1 "—"), NOT a recycling of "stop"
// (wrong semantics: "stop" = per turn, "session-end" = actual end of session).
test('OPENCODE_EVENTS: "session-end" is `null` (unsupported, meaningful token)', () => {
  expect(OPENCODE_EVENTS['session-end']).toBeNull();
  expect('session-end' in OPENCODE_EVENTS).toBe(true); // key present, not merely undefined
});

// ── validateHookEvent (via parseHook): "session-end" NEVER falls back + no WARN ─
const HOOK_SESSION_END = `id = "on-session-end"
description = "d"
event = "session-end"
match = []
contract = "block-on-exit-2"`;

test('parseHook: valid event "session-end" → kept as is, NO WARN emitted', () => {
  const warn = spyOnWarn();
  const h = parseHook(HOOK_SESSION_END, 'on-session-end');
  warn.restore();
  expect(h.event).toBe('session-end');
  expect(warn.calls).toEqual([]);
});

// ── The fallback message shows "session-end" in the vocabulary list ──────────
const HOOK_BAD_EVENT = `id = "weird"
description = "d"
event = "yesterday"
match = []
contract = "block-on-exit-2"`;

test('parseHook: event outside the vocabulary → the fallback message cites "session-end" in the displayed list', () => {
  const warn = spyOnWarn();
  const h = parseHook(HOOK_BAD_EVENT, 'weird');
  warn.restore();
  expect(h.event).toBe('pre-tool'); // fallback unchanged
  expect(warn.calls.some((c) => c.includes('session-end'))).toBe(true);
});
