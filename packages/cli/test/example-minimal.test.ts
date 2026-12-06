// Check of `examples/minimal`: the public example is a complete neutral setup, its outputs are
// up to date (parity), carry the "generated" header, and emit no private pi settings.
import { test, expect } from 'bun:test';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { runCheck } from '../src/project';

const EXAMPLE = join(import.meta.dir, '..', '..', '..', 'examples', 'minimal');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

test('examples/minimal: zero-drift parity', () => {
  expect(runCheck(EXAMPLE)).toBe(0);
});

test('examples/minimal: agents on different tiers, a command, an .mjs hook, a guardrail', () => {
  const tiers = readdirSync(join(EXAMPLE, 'setup', 'agents')).map((f) =>
    /^tier: (\w+)$/m.exec(readFileSync(join(EXAMPLE, 'setup', 'agents', f), 'utf8'))?.[1]);
  expect(new Set(tiers).size).toBeGreaterThanOrEqual(3);
  expect(readdirSync(join(EXAMPLE, 'setup', 'commands')).length).toBeGreaterThanOrEqual(1);
  expect(existsSync(join(EXAMPLE, 'setup', 'hooks', 'impl', 'block-force-push.mjs'))).toBe(true);
  expect(readdirSync(join(EXAMPLE, 'setup', 'memory', 'guardrails')).length).toBeGreaterThanOrEqual(1);
});

test('examples/minimal: outputs for the three targets, generated header, no .pi/settings.json', () => {
  for (const dir of ['.claude', '.opencode', '.pi']) expect(existsSync(join(EXAMPLE, dir))).toBe(true);
  expect(existsSync(join(EXAMPLE, '.pi', 'settings.json'))).toBe(false);
  const agents = files(EXAMPLE).filter((f) => /\/\.(claude|opencode|pi)\/agents?\/.+\.md$/.test(f));
  expect(agents.length).toBe(9);
  for (const f of agents) {
    expect(readFileSync(f, 'utf8')).toContain('Generated from setup/agents/');
    expect(relative(EXAMPLE, f)).not.toContain('..');
  }
});
