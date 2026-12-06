// warnEffortPolicyCoverage — dedicated explicit loss for the effort table.
// The Claude Code emitter resolves the MODEL via `alias(tier)` (independent of the policy)
// but the EFFORT via `resolveEffort(policy, policy.default_provider, …)` — and
// `setupFeatureDemands` is keyed on that SAME `default_provider`. If `default_provider`
// names a provider that is ABSENT from `[efforts.*]`, `resolveEffort` returns `undefined`
// for EVERY entity: `setupFeatureDemands` then projects NO "effort" demand
// and `warnCapabilityGaps` has NOTHING to report — a completely silent loss without
// this dedicated guard. Checked here with a real round trip through the CLI on disk (same
// pattern as `memory-lossy.test.ts`: never in the repository, always under
// mkdtempSync(os.tmpdir())), because `warnEffortPolicyCoverage` is an internal function
// that the CLI does not export — only its EFFECT (a WARN on stderr) is observable from outside.
import { test, expect, afterEach } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CLI = join(import.meta.dir, '..', 'src', 'bin.ts');

function runCli(args: string[]): { exitCode: number; stdout: string; stderr: string } {
  const p = Bun.spawnSync(['bun', CLI, ...args]);
  return { exitCode: p.exitCode ?? -1, stdout: p.stdout.toString(), stderr: p.stderr.toString() };
}

const dirsToClean: string[] = [];

function mkFixture(policyToml: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'magcc-effort-policy-lossy-'));
  dirsToClean.push(dir);
  mkdirSync(join(dir, 'setup'), { recursive: true });
  writeFileSync(join(dir, 'setup', 'model-policy.toml'), policyToml);
  return dir;
}

afterEach(() => {
  while (dirsToClean.length) {
    const d = dirsToClean.pop()!;
    rmSync(d, { recursive: true, force: true });
  }
});

test('default_provider COVERED by [efforts.<provider>] → NO coverage WARN', () => {
  const dir = mkFixture(`default_provider = "anthropic"
[tiers.anthropic]
standard = "claude-sonnet-5"
[efforts.anthropic]
standard = "high"
`);
  const r = runCli(['build', dir]);
  expect(r.exitCode).toBe(0);
  expect(r.stderr).not.toContain('absent de [efforts.*]');
});

test('default_provider ABSENT from [efforts.*] (table declared and otherwise non-empty) → literal WARN', () => {
  const dir = mkFixture(`default_provider = "github-copilot"
[tiers.anthropic]
standard = "claude-sonnet-5"
[tiers.github-copilot]
standard = "github-copilot/gpt-5.1"
[efforts.anthropic]
standard = "high"
`);
  const r = runCli(['build', dir]);
  expect(r.exitCode).toBe(0); // advisory WARN, never a build failure
  expect(r.stderr).toContain(
    'WARN: policy: default_provider "github-copilot" missing from [efforts.*] ' +
    '(covered providers: anthropic) → no effort will be emitted for this setup.',
  );
});

test('no [efforts.*] table declared anywhere → NO coverage WARN (a policy without efforts is legal)', () => {
  const dir = mkFixture(`default_provider = "anthropic"
[tiers.anthropic]
standard = "claude-sonnet-5"
`);
  const r = runCli(['build', dir]);
  expect(r.exitCode).toBe(0);
  expect(r.stderr).not.toContain('absent de [efforts.*]');
});
