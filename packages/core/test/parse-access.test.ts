// parse-access.test.ts — `parseAgent` validates `access` at parse time instead of casting it
// (`access: fm.access as Access | undefined`): a malformed block is WARNed about and dropped,
// never propagated to emission. Same WARN + drop discipline as `validateCapabilities`.
// PURE: no I/O; `console.warn` is captured manually (same spy as parse-policy.test.ts).
import { test, expect } from 'bun:test';
import { parseAgent } from '@jbr589/core';

function spyOnWarn() {
  const calls: string[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => { calls.push(a.map(String).join(' ')); };
  return { calls, restore: () => { console.warn = orig; } };
}

function agentWith(accessYaml: string) {
  const warn = spyOnWarn();
  try {
    const agent = parseAgent(`---\nid: a1\n${accessYaml}---\nbody\n`, 'a1');
    return { agent, warns: warn.calls };
  } finally {
    warn.restore();
  }
}

test('parseAgent: access absent → undefined, no WARN', () => {
  const { agent, warns } = agentWith('');
  expect(agent.access).toBeUndefined();
  expect(warns).toEqual([]);
});

test('parseAgent: valid access is kept as is, no WARN', () => {
  const { agent, warns } = agentWith('access:\n  read: ["**"]\n  write: []\n  edit: ["docs/**"]\n');
  expect(agent.access).toEqual({ read: ['**'], write: [], edit: ['docs/**'] });
  expect(warns).toEqual([]);
});

test('parseAgent: access {read: ["**"]} alone is valid, no WARN', () => {
  const { agent, warns } = agentWith('access:\n  read: ["**"]\n');
  expect(agent.access).toEqual({ read: ['**'] });
  expect(warns).toEqual([]);
});

test('parseAgent: `write:` empty in YAML (null) → WARN, key dropped, other keys kept', () => {
  const { agent, warns } = agentWith('access:\n  read: ["**"]\n  write:\n  edit: []\n');
  expect(agent.access).toEqual({ read: ['**'], edit: [] });
  expect(agent.access && 'write' in agent.access).toBe(false);
  expect(warns).toHaveLength(1);
  expect(warns[0]).toContain('WARN:');
  expect(warns[0]).toContain('access.write');
});

test('parseAgent: `write: "**"` (a string) → WARN, key dropped', () => {
  const { agent, warns } = agentWith('access:\n  read: ["**"]\n  write: "**"\n');
  expect(agent.access).toEqual({ read: ['**'] });
  expect(warns.some((w) => w.includes('access.write'))).toBe(true);
});

test('parseAgent: `access: "read"` (a string) → WARN, whole block dropped', () => {
  const { agent, warns } = agentWith('access: read\n');
  expect(agent.access).toBeUndefined();
  expect(warns).toHaveLength(1);
  expect(warns[0]).toContain('"access"');
});

test('parseAgent: `access:` empty (null) and `access: [..]` (a list) → WARN, dropped', () => {
  for (const y of ['access:\n', 'access: ["read"]\n']) {
    const { agent, warns } = agentWith(y);
    expect(agent.access).toBeUndefined();
    expect(warns).toHaveLength(1);
  }
});

test('parseAgent: `read: [1]` (non-string entries) → WARN, key dropped', () => {
  const { agent, warns } = agentWith('access:\n  read: [1]\n  write: []\n');
  expect(agent.access).toEqual({ write: [] });
  expect(warns.some((w) => w.includes('read is not a list of strings'))).toBe(true);
});
