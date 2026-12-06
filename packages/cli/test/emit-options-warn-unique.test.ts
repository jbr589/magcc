// The `setup.toml` manifest WARNs ([emit] targets / [emit] keep) are printed exactly ONCE per
// build: `resolveProjectSetup` loads the manifest, then the emit options from that SAME
// manifest (`loadEmitOptionsFrom`) — never a second `loadSetupManifest`.
import { test, expect, afterEach, spyOn } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveProjectSetup, loadEmitOptions } from '../src/project';

const POLICY = `default_provider = "anthropic"
[tiers.anthropic]
fast = "claude-haiku-4-5"
standard = "claude-sonnet-5"
deep = "claude-opus-4-8"
`;
const AGENT = `---
id: demo-agent
description: "Demo agent."
tier: standard
capabilities: [read]
---
Body.`;

const dirsToClean: string[] = [];
afterEach(() => {
  for (const d of dirsToClean.splice(0)) rmSync(d, { recursive: true, force: true });
});

function mkProject(): string {
  const dir = mkdtempSync(join(tmpdir(), 'magcc-warn-unique-'));
  dirsToClean.push(dir);
  mkdirSync(join(dir, 'setup', 'agents'), { recursive: true });
  writeFileSync(join(dir, 'setup', 'model-policy.toml'), POLICY);
  writeFileSync(join(dir, 'setup', 'agents', 'demo-agent.md'), AGENT);
  writeFileSync(
    join(dir, 'setup.toml'),
    '[emit]\ntargets = ["claude-code", "nope"]\nkeep = ["../x"]\n',
  );
  // An options file is present: the second load would happen on this path.
  writeFileSync(join(dir, 'emit-options.toml'), '[claude-code]\n');
  return dir;
}

function collectWarns(run: () => void): string[] {
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  const log = spyOn(console, 'log').mockImplementation(() => {});
  try {
    run();
    return warn.mock.calls.map((c) => String(c[0]));
  } finally {
    warn.mockRestore();
    log.mockRestore();
  }
}

test('resolveProjectSetup: each manifest WARN ([emit] targets, [emit] keep) is printed exactly once', () => {
  const dir = mkProject();
  const warns = collectWarns(() => resolveProjectSetup(dir));
  expect(warns.filter((w) => w.includes('[emit] targets'))).toHaveLength(1);
  expect(warns.filter((w) => w.includes('[emit] keep'))).toHaveLength(1);
});

test('loadEmitOptions (public export) stays self-contained: it loads the manifest itself, WARNs once', () => {
  const dir = mkProject();
  const warns = collectWarns(() => loadEmitOptions(dir));
  expect(warns.filter((w) => w.includes('[emit] targets'))).toHaveLength(1);
  expect(warns.filter((w) => w.includes('[emit] keep'))).toHaveLength(1);
});
