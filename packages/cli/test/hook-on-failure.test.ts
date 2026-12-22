// `on_failure` of a hook (IR-SPEC §7): closed vocabulary `block`, projected as the demand
// `hook:on-failure-block`, which only a target able to block on a hook that cannot run declares.
import { test, expect } from 'bun:test';
import { parseHook, setupFeatureDemands, type Setup } from '@jbr589/core';
import { claudeEmitter } from '@jbr589/emitter-claude-code';
import { opencodeEmitter } from '@jbr589/emitter-opencode';
import { piEmitter } from '@jbr589/emitter-pi';

const TOML = 'id = "guard"\nevent = "pre-tool"\nmatch = ["shell"]\n';
const TOKEN = 'hook:on-failure-block';

function parsed(extra: string) {
  const calls: string[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => { calls.push(a.map(String).join(' ')); };
  try { return { hook: parseHook(TOML + extra, 'guard'), calls }; } finally { console.warn = orig; }
}

test('absent → no field, no WARN; "block" → kept', () => {
  const absent = parsed('');
  expect('onFailure' in absent.hook).toBe(false);
  expect(absent.calls).toEqual([]);
  const block = parsed('on_failure = "block"');
  expect(block.hook.onFailure).toBe('block');
  expect(block.calls).toEqual([]);
});

test.each(['"blok"', 'true', '["block"]', '""'])('%s is outside the vocabulary → WARN + dropped', (value) => {
  const { hook, calls } = parsed(`on_failure = ${value}`);
  expect('onFailure' in hook).toBe(false);
  expect(calls.length).toBe(1);
  expect(calls[0]).toContain('hook "guard"');
  expect(calls[0]).toContain('on_failure');
});

test.each(['onFailure', 'on-failure'])('the misspelled key %s → WARN: the guard would stay open without a word', (key) => {
  const { hook, calls } = parsed(`${key} = "block"`);
  expect('onFailure' in hook).toBe(false);
  expect(calls.length).toBe(1);
  expect(calls[0]).toContain('on_failure');
});

test('the demand exists only for a hook that declares it, restricted to its targets', () => {
  const demands = (extra: string) => setupFeatureDemands({ hooks: [parsed(extra).hook] } as unknown as Setup)
    .filter((d) => d.feature === TOKEN);
  expect(demands('')).toEqual([]);
  expect(demands('on_failure = "block"\ntargets = ["claude-code"]')).toEqual([
    expect.objectContaining({ source: 'hook "guard"', targets: ['claude-code'] }),
  ]);
});

test('only the target that can block on a hook that cannot run declares the token', () => {
  expect([claudeEmitter, opencodeEmitter, piEmitter].map((e) => e.capabilities().has(TOKEN))).toEqual([true, false, false]);
});
