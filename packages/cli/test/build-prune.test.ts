// CLI end to end — detection + removal of ORPHANED outputs. Gap closed: `bun run build` used to
// be purely ADDITIVE and `bun run check` blind to orphans — when the pi emitter changed its
// output path (`.pi/hooks/` → `.pi/magcc-hooks/`), the old directory stayed on disk, TRACKED,
// invisible to `git status` (unchanged) and to `check` (0 drift) alike. A manual clean-up was
// then needed (`git rm -r .pi/hooks`).
//
// Same discipline as `composition-e2e.test.ts`: a real subprocess — the CLI is NEVER
// imported (its root module runs a command on load according to `process.argv`) — and
// everything on disk under `mkdtempSync(os.tmpdir())`, NEVER inside the repository.
//
// Covers the 6 minimal cases:
//   1. a file once emitted, now orphaned ⇒ detected and NAMED (`check`);
//   2. the same ⇒ removed in destructive mode (`build --prune`), NOT in the default mode
//      (`build` alone) nor with `--dry-run`;
//   3. a legitimate file not emitted UNDER an output tree, but IGNORED (`.gitignore`) ⇒
//      never a candidate, never removed (`git ls-files` excludes it by construction);
//   4. the project root is NEVER an owned tree: an arbitrary file at the root
//      (`README.md`) survives, whereas THIS SAME build really emits `CLAUDE.md`/`AGENTS.md`
//      at the root (guardrail);
//   5. `outBase` outside a git repository ⇒ detection UNAVAILABLE (explicit WARN), 0 candidates,
//      exit code unchanged — never a fallback to a raw filesystem walk;
//   6. no-op: a project with no orphan ⇒ 0 detections, 0 removals, exit code unchanged.
import { test, expect, afterEach } from 'bun:test';
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CLI = join(import.meta.dir, '..', 'src', 'bin.ts');

const POLICY = `default_provider = "anthropic"
[tiers.anthropic]
fast = "claude-haiku-4-5"
standard = "claude-sonnet-5"
deep = "claude-opus-4-8"
`;

const REVIEWER = `---
id: reviewer-agent
description: "Read-only review (prune fixture)."
tier: standard
capabilities: [read, search]
access:
  read: ["**"]
  write: []
  edit: []
---
Reviewer body.`;

const GUARDRAIL = `---
id: demo-rule
title: "Demo rule (prune fixture)"
severity: important
---
Rule body — triggers CLAUDE.md/AGENTS.md at the root (T1 always-loaded).`;

// Never inside the repository: always under os.tmpdir(). Cleaned up after each test.
const dirsToClean: string[] = [];

function freshDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirsToClean.push(dir);
  return dir;
}

afterEach(() => {
  while (dirsToClean.length) {
    const d = dirsToClean.pop()!;
    rmSync(d, { recursive: true, force: true });
  }
});

/** Minimal but complete setup: 1 agent + 1 guardrail — emits `.claude/**`, `.opencode/**`,
 * `.pi/**` (3 owned roots) AND `CLAUDE.md`/`AGENTS.md` at the root (REAL files emitted
 * outside any owned root — see case 4). */
function mkProject(dir: string): void {
  mkdirSync(join(dir, 'setup', 'agents'), { recursive: true });
  mkdirSync(join(dir, 'setup', 'memory', 'guardrails'), { recursive: true });
  writeFileSync(join(dir, 'setup', 'model-policy.toml'), POLICY);
  writeFileSync(join(dir, 'setup', 'agents', 'reviewer-agent.md'), REVIEWER);
  writeFileSync(join(dir, 'setup', 'memory', 'guardrails', 'demo-rule.md'), GUARDRAIL);
}

function runCli(args: string[]): { exitCode: number; stdout: string; stderr: string } {
  const p = Bun.spawnSync(['bun', CLI, ...args]);
  return { exitCode: p.exitCode ?? -1, stdout: p.stdout.toString(), stderr: p.stderr.toString() };
}

function git(dir: string, args: string[]): string {
  return execFileSync('git', args, {
    encoding: 'utf8',
    cwd: dir,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

/** THROWAWAY git repository in a tmpdir, local identity (never the machine's global config) —
 * `git add -A && git commit` of the CURRENT state of the directory (source + emitted output). */
function gitInitAndCommit(dir: string, subject: string): void {
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.email', 'test@example.invalid']);
  git(dir, ['config', 'user.name', 'Test']);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', subject]);
}

// ── (1) orphan detected and NAMED (`check`, never any removal) ───────────────
test('cli check: a file once emitted, now orphaned under an owned root ⇒ detected and named, never removed', () => {
  const dir = freshDir('magcc-prune-detect-');
  mkProject(dir);
  expect(runCli(['build', dir]).exitCode).toBe(0);

  // Simulates the real incident: the former pi output path (`.pi/hooks/…`, before the move to
  // `.pi/extensions/…`/`.pi/agents/…`) stays on disk, tracked — the CURRENT build no longer emits it.
  const orphanPath = join(dir, '.pi', 'hooks', 'session-start.mjs');
  mkdirSync(join(dir, '.pi', 'hooks'), { recursive: true });
  writeFileSync(orphanPath, '// former hook, abandoned path\n');
  gitInitAndCommit(dir, 'initial state (orphan already present, as on the real repository)');

  const r = runCli(['check', dir]);
  expect(r.exitCode).not.toBe(0);
  expect(r.stderr).toContain('orphan output(s)');
  expect(r.stderr).toContain('.pi/hooks/session-start.mjs');
  expect(r.stdout).not.toContain('parity OK'); // the overall verdict is never printed on failure
  expect(existsSync(orphanPath)).toBe(true); // `check` NEVER removes anything
});

// ── (2) removal: destructive mode only, never by default nor with --dry-run ──
test('cli build --prune: orphan removed in destructive mode; survives `build` alone and `--dry-run`', () => {
  const dir = freshDir('magcc-prune-delete-');
  mkProject(dir);
  expect(runCli(['build', dir]).exitCode).toBe(0);

  const orphanPath = join(dir, '.pi', 'hooks', 'session-start.mjs');
  mkdirSync(join(dir, '.pi', 'hooks'), { recursive: true });
  writeFileSync(orphanPath, '// former hook, abandoned path\n');
  gitInitAndCommit(dir, 'initial state (orphan already present)');

  // Default mode (no --prune): historical behaviour, purely additive — the orphan survives.
  const rPlain = runCli(['build', dir]);
  expect(rPlain.exitCode).toBe(0);
  expect(existsSync(orphanPath)).toBe(true);

  // --dry-run: lists without removing anything.
  const rDry = runCli(['build', dir, '--prune', '--dry-run']);
  expect(rDry.exitCode).toBe(0);
  expect(rDry.stdout).toContain('.pi/hooks/session-start.mjs');
  expect(rDry.stdout).toContain('nothing removed');
  expect(existsSync(orphanPath)).toBe(true);

  // Destructive mode: removed by `rm` (not `git rm` — the file stays committed on the git
  // side, only the disk changes), reported on stdout.
  const rPrune = runCli(['build', dir, '--prune']);
  expect(rPrune.exitCode).toBe(0);
  expect(rPrune.stdout).toContain('.pi/hooks/session-start.mjs');
  expect(existsSync(orphanPath)).toBe(false);
  // The files ACTUALLY emitted by this build, for their part, survive `--prune`.
  expect(existsSync(join(dir, '.claude', 'agents', 'reviewer-agent.md'))).toBe(true);
});

// ── (3) legitimate IGNORED file under an output tree ⇒ never a candidate ─────
test('cli check/build --prune: legitimate file not emitted but IGNORED (.gitignore) under an owned root ⇒ never a candidate', () => {
  const dir = freshDir('magcc-prune-ignored-');
  mkProject(dir);
  expect(runCli(['build', dir]).exitCode).toBe(0);

  // Real pattern of the repository: `.claude/settings.local.json` exists, is never emitted, and is
  // gitignored — `git ls-files` excludes it BY CONSTRUCTION (no allowlist to maintain here).
  writeFileSync(join(dir, '.gitignore'), '.claude/settings.local.json\n');
  const ignoredPath = join(dir, '.claude', 'settings.local.json');
  writeFileSync(ignoredPath, '{"legit":"not emitted, never a candidate"}\n');
  gitInitAndCommit(dir, 'initial state (legitimate ignored file present)');

  const r = runCli(['check', dir]);
  expect(r.exitCode).toBe(0);
  expect(r.stdout).toContain('parity OK');
  expect(r.stderr).not.toContain('orphan');
  expect(r.stderr).not.toContain('settings.local.json');

  const rPrune = runCli(['build', dir, '--prune']);
  expect(rPrune.exitCode).toBe(0);
  expect(rPrune.stdout).toContain('0 orphan output');
  expect(existsSync(ignoredPath)).toBe(true); // never removed
});

// ── (4) the project root is NEVER an owned tree ──────────────────────────────
test('cli build --prune: an arbitrary file at the root survives, whereas this build ACTUALLY emits CLAUDE.md/AGENTS.md at the root', () => {
  const dir = freshDir('magcc-prune-root-');
  mkProject(dir);
  expect(runCli(['build', dir]).exitCode).toBe(0);
  // Checks the test's assumption: THIS build does emit files at the root.
  expect(existsSync(join(dir, 'CLAUDE.md'))).toBe(true);
  expect(existsSync(join(dir, 'AGENTS.md'))).toBe(true);

  const readmePath = join(dir, 'README.md');
  writeFileSync(readmePath, '# toy project\n');
  gitInitAndCommit(dir, 'initial state (README at the root, never emitted)');

  const r = runCli(['check', dir]);
  expect(r.exitCode).toBe(0);
  expect(r.stdout).toContain('parity OK');
  expect(r.stderr).not.toContain('README.md');

  const rPrune = runCli(['build', dir, '--prune']);
  expect(rPrune.exitCode).toBe(0);
  expect(rPrune.stdout).toContain('0 orphan output');
  expect(existsSync(readmePath)).toBe(true);
  expect(existsSync(join(dir, 'CLAUDE.md'))).toBe(true);
  expect(existsSync(join(dir, 'AGENTS.md'))).toBe(true);
});

// ── (5) `outBase` outside a git repository ⇒ detection UNAVAILABLE, never a fallback ──
test('cli check/build --prune: outBase outside a git repository ⇒ explicit WARN, 0 candidates, exit code unchanged, nothing removed', () => {
  const dir = freshDir('magcc-prune-nogit-');
  mkProject(dir);
  expect(runCli(['build', dir]).exitCode).toBe(0);
  // Deliberately NO `git init` here: `dir` is not (inside) a git repository.

  const r = runCli(['check', dir]);
  expect(r.exitCode).toBe(0); // 0 drift, detection unavailable ≠ orphan — never a failure
  expect(r.stdout).toContain('parity OK');
  expect(r.stderr).toContain('WARN');
  expect(r.stderr).toContain('outside a git repository');
  expect(r.stderr).not.toContain('orphan output(s)'); // never a false orphan verdict

  const rPrune = runCli(['build', dir, '--prune']);
  expect(rPrune.exitCode).toBe(0);
  expect(rPrune.stderr).toContain('outside a git repository');
  // Nothing was removed: every file actually emitted survives.
  expect(existsSync(join(dir, '.claude', 'agents', 'reviewer-agent.md'))).toBe(true);
  expect(existsSync(join(dir, 'CLAUDE.md'))).toBe(true);
});

// ── (6) no-op: project with no orphan ⇒ 0 detections, 0 removals ─────────────
test('cli check/build --prune: project with no orphan ⇒ 0 detections, 0 removals, exit code unchanged, git tree intact', () => {
  const dir = freshDir('magcc-prune-noop-');
  mkProject(dir);
  expect(runCli(['build', dir]).exitCode).toBe(0);
  gitInitAndCommit(dir, 'initial state (no orphan)');

  const r = runCli(['check', dir]);
  expect(r.exitCode).toBe(0);
  expect(r.stdout).toContain('parity OK');
  expect(r.stderr).not.toContain('orphan');

  const rPrune = runCli(['build', dir, '--prune']);
  expect(rPrune.exitCode).toBe(0);
  expect(rPrune.stdout).toContain('0 orphan output');

  // Git tree intact: no removal, nothing new either.
  const status = git(dir, ['status', '--porcelain']);
  expect(status.trim()).toBe('');
});
