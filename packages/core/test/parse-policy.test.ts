// parse-policy.test.ts — `parsePolicy` no longer blindly casts the TOML
// (`return parseToml(toml) as unknown as ModelPolicy`) — same WARN + fallback discipline as
// `validateHookEvent`/`validateCapabilities` (see hook-events.test.ts, same spy pattern).
// PURE: no I/O; `console.warn` is captured manually (bun:test's spyOn(console,'warn') proved
// unreliable here, see the identical comment in the CLI tests).
import { test, expect } from 'bun:test';
import { parsePolicy } from '@jbr589/core';

function spyOnWarn() {
  const calls: string[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => { calls.push(a.map(String).join(' ')); };
  return { calls, restore: () => { console.warn = orig; } };
}

const VALID_POLICY = `
default_provider = "anthropic"
[tiers.anthropic]
fast = "claude-haiku-4-5"
standard = "claude-sonnet-5"
deep = "claude-opus-4-8"
`;

// ── (a) valid TOML → identical object, NO WARN (non-regression) ──────────────
test('parsePolicy: valid TOML → default_provider and tiers kept as is, no WARN', () => {
  const warn = spyOnWarn();
  const policy = parsePolicy(VALID_POLICY);
  warn.restore();
  expect(policy).toEqual({
    default_provider: 'anthropic',
    tiers: {
      anthropic: {
        fast: 'claude-haiku-4-5',
        standard: 'claude-sonnet-5',
        deep: 'claude-opus-4-8',
      },
    },
  });
  expect(warn.calls).toEqual([]);
});

// ── (b) `tiers` missing → fallback `{ tiers: {} }` + WARN ─────────────────────
test('parsePolicy: "tiers" missing → fallback {} + WARN emitted', () => {
  const warn = spyOnWarn();
  const policy = parsePolicy(`default_provider = "anthropic"`);
  warn.restore();
  expect(policy.tiers).toEqual({});
  expect(warn.calls.some((c) => c.includes('"tiers"'))).toBe(true);
});

test('parsePolicy: "tiers" present but not an object (e.g. a list) → fallback {} + WARN emitted', () => {
  const warn = spyOnWarn();
  const policy = parsePolicy(`default_provider = "anthropic"\ntiers = ["nope"]`);
  warn.restore();
  expect(policy.tiers).toEqual({});
  expect(warn.calls.some((c) => c.includes('"tiers"'))).toBe(true);
});

// ── (c) `default_provider` missing → kept as is (undefined) + WARN ───────────
test('parsePolicy: "default_provider" missing → kept as is (no provider fabricated) + WARN', () => {
  const warn = spyOnWarn();
  const policy = parsePolicy(`
[tiers.anthropic]
standard = "claude-sonnet-5"
`);
  warn.restore();
  expect(policy.default_provider).toBeUndefined();
  expect(policy.tiers).toEqual({ anthropic: { standard: 'claude-sonnet-5' } });
  expect(warn.calls.some((c) => c.includes('"default_provider"'))).toBe(true);
});

test('parsePolicy: empty "default_provider" → WARN emitted', () => {
  const warn = spyOnWarn();
  parsePolicy(`default_provider = ""\n[tiers.anthropic]\nstandard = "x"`);
  warn.restore();
  expect(warn.calls.some((c) => c.includes('"default_provider"'))).toBe(true);
});

// ── configurable `owner`: the WARN message cites the owner passed, not a fixed default ─
test('parsePolicy: the WARN message cites the "owner" passed as second argument', () => {
  const warn = spyOnWarn();
  parsePolicy(`default_provider = "anthropic"`, 'overlay/model-policy.toml');
  warn.restore();
  expect(warn.calls.some((c) => c.includes('overlay/model-policy.toml'))).toBe(true);
});

// ── (d) optional `efforts` table (§5.1) ──────────────────────────────────────
test('parsePolicy: "efforts" missing → policy.efforts undefined, NO WARN (optional table)', () => {
  const warn = spyOnWarn();
  const policy = parsePolicy(VALID_POLICY);
  warn.restore();
  expect(policy.efforts).toBeUndefined();
  expect(warn.calls).toEqual([]);
});

test('parsePolicy: valid "efforts" (two tiers) → kept as is, no WARN', () => {
  const warn = spyOnWarn();
  const policy = parsePolicy(`
default_provider = "anthropic"
[tiers.anthropic]
standard = "claude-sonnet-5"
deep = "claude-opus-4-8"
[efforts.anthropic]
standard = "high"
deep = "xhigh"
`);
  warn.restore();
  expect(policy.efforts).toEqual({ anthropic: { standard: 'high', deep: 'xhigh' } });
  expect(warn.calls).toEqual([]);
});

test('parsePolicy: "efforts" present but not an object → WARN + fallback undefined (not {})', () => {
  const warn = spyOnWarn();
  const policy = parsePolicy(`default_provider = "anthropic"\nefforts = "nope"\n[tiers.anthropic]\nstandard = "x"`);
  warn.restore();
  expect(policy.efforts).toBeUndefined();
  expect(warn.calls.some((c) => c.includes('"efforts"'))).toBe(true);
});

test('parsePolicy: invalid leaf in "[efforts.anthropic]" → WARN + key dropped, valid keys kept', () => {
  const warn = spyOnWarn();
  const policy = parsePolicy(`
default_provider = "anthropic"
[tiers.anthropic]
standard = "claude-sonnet-5"
deep = "claude-opus-4-8"
[efforts.anthropic]
standard = "high"
deep = "trop-fort"
`);
  warn.restore();
  expect(policy.efforts?.anthropic).toEqual({ standard: 'high' });
  expect(warn.calls.some((c) => c.includes('"trop-fort"'))).toBe(true);
});

// ── (e) 4th rung `apex` (§5): the `efforts` table must let it through ─────────
// PITFALL covered here: `validateEfforts` used to filter the tier keys against a list
// RE-ENUMERATED by hand (`fast|standard|deep`). Without the fix, `apex = "xhigh"`
// is dropped AT PARSE time and the build succeeds while emitting NO `effort:` for the
// apex agents — a SILENT degradation, exactly what the no-silent-loss principle forbids.
test('parsePolicy: "[efforts.<provider>] apex" survives parsing (4th rung), no WARN', () => {
  const warn = spyOnWarn();
  const policy = parsePolicy(`
default_provider = "anthropic"
[tiers.anthropic]
standard = "claude-sonnet-5"
deep = "claude-opus-5"
apex = "claude-fable-5"
[efforts.anthropic]
standard = "medium"
deep = "high"
apex = "xhigh"
`);
  warn.restore();
  expect(policy.tiers.anthropic?.apex).toBe('claude-fable-5');
  expect(policy.efforts?.anthropic).toEqual({ standard: 'medium', deep: 'high', apex: 'xhigh' });
  expect(warn.calls).toEqual([]);
});

test('parsePolicy: bogus tier key in "[efforts.<provider>]" still dropped + WARN naming provider AND tier', () => {
  const warn = spyOnWarn();
  const policy = parsePolicy(`
default_provider = "anthropic"
[tiers.anthropic]
standard = "claude-sonnet-5"
[efforts.anthropic]
standard = "medium"
ultra = "max"
inherit = "high"
`);
  warn.restore();
  // `ultra` outside the vocabulary AND `inherit` (a tier with no model pin ⇒ never an effort default).
  expect(policy.efforts?.anthropic).toEqual({ standard: 'medium' });
  expect(warn.calls.some((c) => c.includes('efforts.anthropic') && c.includes('"ultra"'))).toBe(true);
  expect(warn.calls.some((c) => c.includes('efforts.anthropic') && c.includes('"inherit"'))).toBe(true);
});
