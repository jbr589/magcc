// WARN gate "a guardrail cites a symbol that cannot be found in the target repository" (§8.3).
// Real round trip through the CLI on disk (never in the repository,
// always under mkdtempSync(os.tmpdir())): this is the ONLY path that exercises the I/O of
// `warnGuardrailSymbolGaps` (reading `<dir>` to check that the cited symbols/paths
// exist). Same pattern as packages/cli/test/memory-lossy.test.ts:80-102.
import { test, expect, afterEach } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CLI = join(import.meta.dir, '..', 'src', 'bin.ts');

const POLICY = `default_provider = "anthropic"
[tiers.anthropic]
standard = "claude-sonnet-5"
`;

const dirsToClean: string[] = [];

function runCli(args: string[]): { exitCode: number; stdout: string; stderr: string } {
  const p = Bun.spawnSync(['bun', CLI, ...args]);
  return { exitCode: p.exitCode ?? -1, stdout: p.stdout.toString(), stderr: p.stderr.toString() };
}

afterEach(() => {
  while (dirsToClean.length) {
    const d = dirsToClean.pop()!;
    rmSync(d, { recursive: true, force: true });
  }
});

/**
 * Fixture with a single guardrail citing 4 tokens: `FooBar` (missing PascalCase symbol),
 * `bar_baz()` (missing function), `src/zz.py` (missing path) and `BazQux` (symbol that is PRESENT
 * in `src/ok.py`, see `withOkFile`).
 */
function mkFixture(withOkFile: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), 'magcc-guardrail-symbols-e2e-'));
  dirsToClean.push(dir);
  mkdirSync(join(dir, 'setup', 'memory', 'guardrails'), { recursive: true });
  writeFileSync(join(dir, 'setup', 'model-policy.toml'), POLICY);
  writeFileSync(
    join(dir, 'setup', 'memory', 'guardrails', 'fossile-rule.md'),
    '---\nid: fossile-rule\n---\n' +
      'Cite `FooBar`, `bar_baz()`, `src/zz.py` et `BazQux`.',
  );
  if (withOkFile) {
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'src', 'ok.py'), 'const x = BazQux\n');
  }
  return dir;
}

function mkFixtureNoGuardrail(): string {
  const dir = mkdtempSync(join(tmpdir(), 'magcc-guardrail-symbols-e2e-none-'));
  dirsToClean.push(dir);
  mkdirSync(join(dir, 'setup', 'agents'), { recursive: true });
  writeFileSync(join(dir, 'setup', 'model-policy.toml'), POLICY);
  writeFileSync(
    join(dir, 'setup', 'agents', 'demo.md'),
    '---\nid: demo\ndescription: "d"\ntier: standard\ncapabilities: [read]\n---\nbody',
  );
  return dir;
}

test('cli build: 3 missing tokens (2 symbols + 1 path) → 3 "not found" WARNs, no WARN for the present token, exit 0', () => {
  const dir = mkFixture(true);
  const r = runCli(['build', dir]);
  expect(r.exitCode).toBe(0);
  expect(r.stderr).toContain('guardrail "fossile-rule": symbol `FooBar` not found');
  expect(r.stderr).toContain('guardrail "fossile-rule": symbol `bar_baz()` not found');
  expect(r.stderr).toContain('guardrail "fossile-rule": symbol `src/zz.py` not found');
  expect(r.stderr).not.toContain('`BazQux`');
  expect(r.stderr).toContain('WARN: 3 symbol(s) not found in 1 guardrail(s).');
});

test('cli check: same 3 "not found" WARNs as build, exit 0 (zero drift)', () => {
  const dir = mkFixture(true);
  expect(runCli(['build', dir]).exitCode).toBe(0);
  const r = runCli(['check', dir]);
  expect(r.exitCode).toBe(0);
  expect(r.stdout).toContain('parity OK');
  expect(r.stderr).toContain('WARN: 3 symbol(s) not found in 1 guardrail(s).');
});

test('cli build: no guardrail in the setup → no "not found" WARN, exit 0', () => {
  const dir = mkFixtureNoGuardrail();
  const r = runCli(['build', dir]);
  expect(r.exitCode).toBe(0);
  expect(r.stderr).not.toContain('not found');
});

test('cli build: every cited token exists in the repository → 0 "not found" WARNs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'magcc-guardrail-symbols-e2e-ok-'));
  dirsToClean.push(dir);
  mkdirSync(join(dir, 'setup', 'memory', 'guardrails'), { recursive: true });
  writeFileSync(join(dir, 'setup', 'model-policy.toml'), POLICY);
  writeFileSync(
    join(dir, 'setup', 'memory', 'guardrails', 'ok-rule.md'),
    '---\nid: ok-rule\n---\nCite `AllGood` et `src/present.py`.',
  );
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src', 'present.py'), 'const AllGood = true\n');
  const r = runCli(['build', dir]);
  expect(r.exitCode).toBe(0);
  expect(r.stderr).not.toContain('not found');
});

// ─── `[guardrails] scan_extensions` (setup.toml): extra extensions of the symbol scan ───────────

/** Project whose only guardrail cites `FooBar`, defined ONLY in `src/mod.zzz` (not a default extension). */
function mkExtFixture(manifestToml: string | undefined): string {
  const dir = mkdtempSync(join(tmpdir(), 'magcc-guardrail-ext-e2e-'));
  dirsToClean.push(dir);
  mkdirSync(join(dir, 'setup', 'memory', 'guardrails'), { recursive: true });
  writeFileSync(join(dir, 'setup', 'model-policy.toml'), POLICY);
  writeFileSync(join(dir, 'setup', 'memory', 'guardrails', 'ext-rule.md'), '---\nid: ext-rule\n---\nCite `FooBar`.');
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src', 'mod.zzz'), 'FooBar = 1\n');
  if (manifestToml !== undefined) writeFileSync(join(dir, 'setup.toml'), manifestToml);
  return dir;
}

test('scan_extensions absent → defaults only: a symbol defined in an unknown extension is "not found"', () => {
  const r = runCli(['build', mkExtFixture(undefined)]);
  expect(r.exitCode).toBe(0);
  expect(r.stderr).toContain('guardrail "ext-rule": symbol `FooBar` not found');
});

test('scan_extensions set → the extension is scanned (symbol found, no WARN), on build AND check', () => {
  const dir = mkExtFixture('[guardrails]\nscan_extensions = [".zzz"]\n');
  const b = runCli(['build', dir]);
  expect(b.exitCode).toBe(0);
  expect(b.stderr).not.toContain('not found');
  const c = runCli(['check', dir]);
  expect(c.exitCode).toBe(0);
  expect(c.stderr).not.toContain('not found');
});

test('scan_extensions is ADDITIVE: a default extension is still scanned', () => {
  const dir = mkExtFixture('[guardrails]\nscan_extensions = [".other"]\n');
  writeFileSync(join(dir, 'src', 'also.py'), 'FooBar = 2\n');
  const r = runCli(['build', dir]);
  expect(r.exitCode).toBe(0);
  expect(r.stderr).not.toContain('not found');
});

test('scan_extensions: invalid entries → WARN + dropped (valid ones kept), exit 0', () => {
  const dir = mkExtFixture('[guardrails]\nscan_extensions = ["zzz", ".a/b", 3, "", ".zzz"]\n');
  const r = runCli(['build', dir]);
  expect(r.exitCode).toBe(0);
  for (const bad of ['"zzz"', '".a/b"', '3', '""']) {
    expect(r.stderr).toContain(`[guardrails] scan_extensions: ${bad} is not a valid extension`);
  }
  // the valid ".zzz" survived the filtering → the symbol is found
  expect(r.stderr).not.toContain('not found');
});

test('scan_extensions: not an array → WARN + ignored (defaults apply)', () => {
  const r = runCli(['build', mkExtFixture('[guardrails]\nscan_extensions = ".zzz"\n')]);
  expect(r.exitCode).toBe(0);
  expect(r.stderr).toContain('[guardrails] scan_extensions must be an array');
  expect(r.stderr).toContain('guardrail "ext-rule": symbol `FooBar` not found');
});
