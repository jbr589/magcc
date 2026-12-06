// warnReadOnlyIntent — advisory lint (IR-SPEC §6.2): a RESOLVED agent that declares `access`,
// grants no write/edit right, but leaves `write` and/or `edit` undeclared is NOT read-only.
// Observed through the real CLI on a temporary project (never in the repository, always under
// mkdtempSync(os.tmpdir())): the function is internal, only its stderr EFFECT is observable.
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
  while (dirsToClean.length) rmSync(dirsToClean.pop()!, { recursive: true, force: true });
});

/** Project with the given agent files (`name → markdown`) and, optionally, base files (`setup/bases/`). */
function mkProject(agents: Record<string, string>, bases: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'magcc-readonly-intent-'));
  dirsToClean.push(dir);
  mkdirSync(join(dir, 'setup', 'agents'), { recursive: true });
  writeFileSync(join(dir, 'setup', 'model-policy.toml'), POLICY);
  for (const [name, md] of Object.entries(agents)) writeFileSync(join(dir, 'setup', 'agents', `${name}.md`), md);
  if (Object.keys(bases).length > 0) mkdirSync(join(dir, 'setup', 'bases'), { recursive: true });
  for (const [name, md] of Object.entries(bases)) writeFileSync(join(dir, 'setup', 'bases', `${name}.md`), md);
  return dir;
}

const agentMd = (id: string, access: string, extra = '') =>
  `---\nid: ${id}\ndescription: "d"\ntier: standard\ncapabilities: [read]\n${extra}${access}---\nBody.\n`;

const WARN_RE = /WARN: agent "([^"]+)": access grants no write\/edit/g;

function flagged(stderr: string): string[] {
  return [...stderr.matchAll(WARN_RE)].map((m) => m[1]);
}

test('build: `read` only → literal WARN naming write and edit; exit 0', () => {
  const dir = mkProject({ r: agentMd('r', 'access:\n  read: ["**"]\n') });
  const r = runCli(['build', dir]);
  expect(r.exitCode).toBe(0);
  expect(r.stderr).toContain(
    'WARN: agent "r": access grants no write/edit but leaves write and edit undeclared ' +
    '→ NOT read-only (writes allowed on every target); declare write: [] and edit: [] for read-only, ' +
    'or write: ["**"] and edit: ["**"] for full access.',
  );
});

test('build: only `edit` undeclared → names `edit` alone', () => {
  const dir = mkProject({ r: agentMd('r', 'access:\n  read: ["**"]\n  write: []\n') });
  const r = runCli(['build', dir]);
  expect(r.stderr).toContain('leaves edit undeclared');
});

test('check: the same WARN is printed after a build; exit code stays 0 (no drift)', () => {
  const dir = mkProject({ r: agentMd('r', 'access:\n  read: ["**"]\n') });
  expect(runCli(['build', dir]).exitCode).toBe(0);
  const c = runCli(['check', dir]);
  expect(c.exitCode).toBe(0);
  expect(flagged(c.stderr)).toEqual(['r']);
});

test('no WARN for read-only, fine scope, full access, absent access', () => {
  const dir = mkProject({
    ro: agentMd('ro', 'access:\n  read: ["**"]\n  write: []\n  edit: []\n'),
    fine: agentMd('fine', 'access:\n  write: ["docs/**"]\n'),
    full: agentMd('full', 'access:\n  read: ["**"]\n  write: ["**"]\n  edit: ["**"]\n'),
    none: agentMd('none', ''),
  });
  const b = runCli(['build', dir]);
  expect(b.exitCode).toBe(0);
  expect(flagged(b.stderr)).toEqual([]);
  expect(flagged(runCli(['check', dir]).stderr)).toEqual([]);
});

test('malformed values never crash the build: WARN at parse, then treated as undeclared', () => {
  const dir = mkProject({
    n: agentMd('n', 'access:\n  read: ["**"]\n  write:\n'),
    s: agentMd('s', 'access:\n  read: ["**"]\n  write: "**"\n'),
  });
  const b = runCli(['build', dir]);
  expect(b.exitCode).toBe(0);
  expect(b.stderr).toContain('access.write is not a list of strings');
  expect(flagged(b.stderr).sort()).toEqual(['n', 's']);
});

test('extends: child {read} over a base {write: [], edit: []} → NO WARN (resolved agent is read-only)', () => {
  const dir = mkProject(
    { kid: agentMd('kid', 'access:\n  read: ["**"]\n', 'extends: base\n') },
    { base: agentMd('base', 'access:\n  write: []\n  edit: []\n') },
  );
  const b = runCli(['build', dir]);
  expect(b.exitCode).toBe(0);
  expect(flagged(b.stderr)).toEqual([]);
  expect(flagged(runCli(['check', dir]).stderr)).toEqual([]);
});
