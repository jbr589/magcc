// `setup.toml` closed vocabulary (IR-SPEC §11bis.4).
// Same discipline as `composition-e2e.test.ts`: real subprocess (the CLI is NEVER imported),
// every project lives under `mkdtempSync(os.tmpdir())`, never in the repository.
//
// Contract judged here:
//   J13  a table or a key outside the vocabulary → WARN + dropped, the build still succeeds
//        (never a silent cast: a typo must not change the output unnoticed);
//   J14  a wrong type on a STRUCTURAL key (`extends`, `out`, `options` not a string, `targets`
//        not an array) → hard error, exit ≠ 0, nothing emitted;
//   J15  `exclude`, `overrides`, `keep` not an array → WARN, key ignored; a non-string entry of
//        `targets` → WARN + dropped;
//   J16  `exclude` / `overrides` without `extends` → WARN (no effect outside composition);
//   J17  (non-regression) a manifest with only known keys → NO WARN at all;
//   J23  `[setup] extends = ""` → exactly ONE WARN, and the emitted output is the one of the
//        same project without an `extends` key (an empty value composes nothing).
//
// Message convention the implementation must follow (every diagnostic goes through
// `console.warn` / an `Error`, so it reaches stderr): the diagnostic names the manifest key in
// the form `[<table>] <key>` (e.g. `[setup] exclude`, `[emit] targets`); an unknown table is
// named `[<table>]`.
import { test, expect, describe, afterEach } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';

const CLI = join(import.meta.dir, '..', 'src', 'bin.ts');

const POLICY = `default_provider = "anthropic"
[tiers.anthropic]
fast = "claude-haiku-4-5"
standard = "claude-sonnet-5"
deep = "claude-opus-4-8"
`;

const agent = (id: string, body: string) =>
  `---\nid: ${id}\ndescription: "Test agent ${id}."\ntier: standard\n---\n${body}\n`;

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
function freshDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

/** A disposable base: policy + `scout-agent` + `reviewer-agent` (no capabilities: no lossy WARN). */
function mkBase(): string {
  const dir = freshDir('magcc-manifest-base-');
  mkdirSync(join(dir, 'agents'), { recursive: true });
  writeFileSync(join(dir, 'model-policy.toml'), POLICY);
  writeFileSync(join(dir, 'agents', 'scout-agent.md'), agent('scout-agent', 'Scout body (base).'));
  writeFileSync(join(dir, 'agents', 'reviewer-agent.md'), agent('reviewer-agent', 'Reviewer body (base).'));
  return dir;
}

interface Project { dir: string; out: string; base: string }

/**
 * A project whose `setup.toml` is `manifest(base, out)`. `composed` adds an overlay that REPLACES
 * `reviewer-agent` and ADDS `docwriter-agent`; otherwise the project is a plain single setup.
 */
function mkProject(manifest: (base: string, out: string) => string, composed = true): Project {
  const base = mkBase();
  const out = freshDir('magcc-manifest-out-');
  const dir = freshDir('magcc-manifest-proj-');
  mkdirSync(join(dir, 'setup', 'agents'), { recursive: true });
  writeFileSync(join(dir, 'setup', 'agents', 'docwriter-agent.md'), agent('docwriter-agent', 'Docwriter body (overlay).'));
  if (composed) {
    writeFileSync(join(dir, 'setup', 'agents', 'reviewer-agent.md'), agent('reviewer-agent', 'Reviewer body (overlay).'));
  } else {
    writeFileSync(join(dir, 'setup', 'model-policy.toml'), POLICY);
  }
  writeFileSync(join(dir, 'setup.toml'), manifest(base, out));
  return { dir, out, base };
}

function runCli(args: string[]): { exitCode: number; stdout: string; stderr: string } {
  const p = Bun.spawnSync(['bun', CLI, ...args]);
  return { exitCode: p.exitCode ?? -1, stdout: p.stdout.toString(), stderr: p.stderr.toString() };
}
const warnLines = (stderr: string) => stderr.split('\n').filter((l) => l.startsWith('WARN:'));
/** The hard-error diagnostic: Bun prints an uncaught throw as `error: <message>` (or `TypeError: …`). */
const errorLines = (stderr: string) => stderr.split('\n').filter((l) => /^\w*[Ee]rror: /.test(l));

// ── J13 ───────────────────────────────────────────────────────────────────────────────────
describe('J13 — a table or a key outside the vocabulary: WARN + dropped, the build succeeds', () => {
  test('an unknown table is named in a WARN', () => {
    const p = mkProject(() => `[no-such-table]\nanything = 1\n`, false);
    const r = runCli(['build', p.dir]);
    expect(r.exitCode).toBe(0);
    expect(warnLines(r.stderr).some((l) => l.includes('[no-such-table]'))).toBe(true);
    expect(existsSync(join(p.dir, '.claude', 'agents', 'docwriter-agent.md'))).toBe(true);
  });

  test('a table named after an Object.prototype member is still unknown', () => {
    const p = mkProject(() => `[constructor]\nanything = 1\n`, false);
    const r = runCli(['build', p.dir]);
    expect(r.exitCode).toBe(0);
    expect(warnLines(r.stderr).some((l) => l.includes('[constructor]'))).toBe(true);
  });

  test('an unknown key of each known table is named in a WARN', () => {
    const p = mkProject(() =>
      `[setup]\nno-such-key-setup = 1\n\n[emit]\nno-such-key-emit = 1\n\n[guardrails]\nno-such-key-guardrails = 1\n`, false);
    const r = runCli(['build', p.dir]);
    expect(r.exitCode).toBe(0);
    const warns = warnLines(r.stderr);
    expect(warns.some((l) => l.includes('[setup] no-such-key-setup'))).toBe(true);
    expect(warns.some((l) => l.includes('[emit] no-such-key-emit'))).toBe(true);
    expect(warns.some((l) => l.includes('[guardrails] no-such-key-guardrails'))).toBe(true);
  });

  test('the typo is DROPPED, not honoured: `target` (for `targets`) restricts nothing', () => {
    const p = mkProject(() => `[emit]\ntarget = ["claude-code"]\n`, false);
    const r = runCli(['build', p.dir]);
    expect(r.exitCode).toBe(0);
    expect(warnLines(r.stderr).some((l) => l.includes('[emit] target'))).toBe(true);
    expect(existsSync(join(p.dir, '.claude'))).toBe(true);
    expect(existsSync(join(p.dir, '.opencode'))).toBe(true); // the 3 default targets, the typo had no effect
  });

  test('`check` reports the same WARN (the manifest is read by every command)', () => {
    const p = mkProject(() => `[no-such-table]\nanything = 1\n`, false);
    expect(runCli(['build', p.dir]).exitCode).toBe(0);
    const r = runCli(['check', p.dir]);
    expect(r.exitCode).toBe(0);
    expect(warnLines(r.stderr).some((l) => l.includes('[no-such-table]'))).toBe(true);
  });
});

// ── J14 ───────────────────────────────────────────────────────────────────────────────────
describe('J14 — a wrong type on a structural key is a hard error', () => {
  const cases: { key: string; manifest: string }[] = [
    { key: '[setup] extends', manifest: `[setup]\nextends = 5\n` },
    { key: '[emit] out', manifest: `[emit]\nout = 5\n` },
    { key: '[emit] options', manifest: `[emit]\noptions = 5\n` },
    { key: '[emit] targets', manifest: `[emit]\ntargets = "claude-code"\n` },
  ];
  // The LAW: a FALSE value is never read as "absent". 0.1.x folded `false`, `0` and `""` onto the
  // default; they are now refused like any other wrong type.
  const falsy: { key: string; manifest: string }[] = [
    { key: '[setup] extends', manifest: `[setup]\nextends = false\n` },
    { key: '[emit] out', manifest: `[emit]\nout = 0\n` },
    { key: '[emit] options', manifest: `[emit]\noptions = false\n` },
    { key: '[emit] targets', manifest: `[emit]\ntargets = ""\n` },
    { key: '[emit] targets', manifest: `[emit]\ntargets = false\n` },
  ];
  for (const c of falsy) {
    test(`${c.key}, a false value (${c.manifest.trim().split('\n')[1]}) is refused, never read as absent`, () => {
      const p = mkProject(() => c.manifest, false);
      for (const cmd of ['build', 'check']) {
        const r = runCli([cmd, p.dir]);
        expect(r.exitCode).not.toBe(0);
        expect(errorLines(r.stderr).some((l) => l.includes(c.key))).toBe(true);
      }
      expect(existsSync(join(p.dir, '.claude'))).toBe(false);
      expect(existsSync(join(p.dir, '.opencode'))).toBe(false);
    });
  }
  for (const c of cases) {
    test(`${c.key} of the wrong type → exit ≠ 0, the key is named, nothing emitted`, () => {
      const p = mkProject(() => c.manifest, false);
      const r = runCli(['build', p.dir]);
      expect(r.exitCode).not.toBe(0);
      // the message itself names the key (not a source excerpt or a stack frame Bun prints around it)
      expect(errorLines(r.stderr).some((l) => l.includes(c.key))).toBe(true);
      expect(existsSync(join(p.dir, '.claude'))).toBe(false);
      expect(existsSync(join(p.dir, '.opencode'))).toBe(false);
    });

    test(`${c.key} of the wrong type: \`check\` refuses too`, () => {
      const p = mkProject(() => c.manifest, false);
      const r = runCli(['check', p.dir]);
      expect(r.exitCode).not.toBe(0);
      expect(errorLines(r.stderr).some((l) => l.includes(c.key))).toBe(true);
    });
  }
});

// ── J15 ───────────────────────────────────────────────────────────────────────────────────
describe('J15 — `exclude` / `overrides` / `keep` not an array, non-string `targets` entry', () => {
  test('`exclude` not an array → WARN, key ignored (the entry is still emitted)', () => {
    const p = mkProject((base, out) => `[setup]\nextends = "${base}"\nexclude = "agent:scout-agent"\n\n[emit]\nout = "${out}"\n`);
    const r = runCli(['build', p.dir]);
    expect(r.exitCode).toBe(0);
    expect(warnLines(r.stderr).some((l) => l.includes('[setup] exclude'))).toBe(true);
    expect(existsSync(join(p.out, '.claude', 'agents', 'scout-agent.md'))).toBe(true);
  });

  test('`overrides` not an array → WARN, key ignored: strict mode stays OFF (undeclared REPLACE is silent)', () => {
    const p = mkProject((base, out) => `[setup]\nextends = "${base}"\noverrides = "agent:reviewer-agent"\n\n[emit]\nout = "${out}"\n`);
    const r = runCli(['build', p.dir]);
    expect(r.exitCode).toBe(0);
    const warns = warnLines(r.stderr);
    expect(warns.some((l) => l.includes('[setup] overrides'))).toBe(true);
    expect(warns.some((l) => l.includes('agent:reviewer-agent'))).toBe(false);
  });

  test('`keep` not an array → WARN, key ignored', () => {
    const p = mkProject(() => `[emit]\nkeep = "notes/KEEP.md"\n`, false);
    const r = runCli(['build', p.dir]);
    expect(r.exitCode).toBe(0);
    expect(warnLines(r.stderr).some((l) => l.includes('[emit] keep'))).toBe(true);
  });

  test('a non-string entry of `targets` → WARN + dropped, the valid target is still built', () => {
    const p = mkProject(() => `[emit]\ntargets = ["claude-code", 5]\n`, false);
    const r = runCli(['build', p.dir]);
    expect(r.exitCode).toBe(0);
    expect(warnLines(r.stderr).some((l) => l.includes('[emit] targets'))).toBe(true);
    expect(existsSync(join(p.dir, '.claude', 'agents', 'docwriter-agent.md'))).toBe(true);
    expect(existsSync(join(p.dir, '.opencode'))).toBe(false);
  });

  test('`targets` holding ONLY non-strings is still refused (never an empty output)', () => {
    const p = mkProject(() => `[emit]\ntargets = [5, 6]\n`, false);
    const r = runCli(['build', p.dir]);
    expect(r.exitCode).not.toBe(0);
    expect(existsSync(join(p.dir, '.claude'))).toBe(false);
  });

  test('malformed references inside `exclude` are WARNed and dropped, the valid ones apply', () => {
    const p = mkProject((base, out) =>
      `[setup]\nextends = "${base}"\nexclude = ["agent:scout-agent", "no-colon-ref", 7]\n\n[emit]\nout = "${out}"\n`);
    const r = runCli(['build', p.dir]);
    expect(r.exitCode).toBe(0);
    const warns = warnLines(r.stderr);
    expect(warns.some((l) => l.includes('no-colon-ref'))).toBe(true);
    expect(existsSync(join(p.out, '.claude', 'agents', 'scout-agent.md'))).toBe(false); // the valid exclusion applied
    expect(existsSync(join(p.out, '.claude', 'agents', 'reviewer-agent.md'))).toBe(true);
  });
});

// ── J16 ───────────────────────────────────────────────────────────────────────────────────
describe('J16 — `exclude` / `overrides` without `extends` warn (no effect outside composition)', () => {
  for (const key of ['exclude', 'overrides']) {
    test(`[setup] ${key} without extends → WARN naming the key and \`extends\`; the build succeeds`, () => {
      const p = mkProject(() => `[setup]\n${key} = ["agent:scout-agent"]\n`, false);
      const r = runCli(['build', p.dir]);
      expect(r.exitCode).toBe(0);
      const hit = warnLines(r.stderr).filter((l) => l.includes(`[setup] ${key}`));
      expect(hit.length).toBeGreaterThan(0);
      expect(hit.some((l) => l.includes('extends'))).toBe(true);
      expect(existsSync(join(p.dir, '.claude', 'agents', 'docwriter-agent.md'))).toBe(true);
    });
  }
});

// ── J17 ───────────────────────────────────────────────────────────────────────────────────
describe('J17 — non-regression: a manifest with only known keys produces NO WARN', () => {
  test('every known key, valid values → stderr carries no WARN, build and check pass', () => {
    const p = mkProject((base, out) => [
      '[setup]',
      `extends = "${base}"`,
      'exclude = ["agent:scout-agent"]',
      'overrides = ["agent:reviewer-agent"]',
      '',
      '[emit]',
      `out = "${out}"`,
      'targets = ["claude-code"]', // one target: the other two warn about tiers the policy does not map
      'keep = ["notes/KEEP.md"]',
      'options = "emit-options.toml"',
      '',
      '[guardrails]',
      'scan_extensions = [".kt"]',
      '',
    ].join('\n'));
    writeFileSync(join(p.dir, 'emit-options.toml'), '# no option set\n');
    const b = runCli(['build', p.dir]);
    expect(b.exitCode).toBe(0);
    expect(warnLines(b.stderr)).toEqual([]);
    // `check` warns when the output is not in a git repository (orphan detection): give it one.
    expect(Bun.spawnSync(['git', '-C', p.out, 'init', '-q']).exitCode).toBe(0);
    const c = runCli(['check', p.dir]);
    expect(c.exitCode).toBe(0);
    expect(warnLines(c.stderr)).toEqual([]);
  });

  test('the common minimal composed manifest (`extends` + `out`) stays silent', () => {
    const p = mkProject((base, out) => `[setup]\nextends = "${base}"\n\n[emit]\nout = "${out}"\ntargets = ["claude-code"]\n`);
    const r = runCli(['build', p.dir]);
    expect(r.exitCode).toBe(0);
    expect(warnLines(r.stderr)).toEqual([]);
  });
});

// ── J23 ───────────────────────────────────────────────────────────────────────────────────
describe('J23 — an empty `[setup] extends` is reported once and composes nothing', () => {
  /** Every file under `dir` (relative POSIX path → contents). */
  function snapshot(dir: string): Map<string, string> {
    const out = new Map<string, string>();
    const rec = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) rec(p);
        else out.set(relative(dir, p).split(sep).join('/'), readFileSync(p, 'utf8'));
      }
    };
    if (existsSync(dir)) rec(dir);
    return out;
  }
  const manifest = (setupLines: string) => (_base: string, out: string) =>
    `${setupLines}\n[emit]\nout = "${out}"\ntargets = ["claude-code"]\n`;

  test('exactly one WARN, with the exact text, naming the manifest path', () => {
    const p = mkProject(manifest('[setup]\nextends = ""\n'), false);
    const r = runCli(['build', p.dir]);
    expect(r.exitCode).toBe(0);
    expect(warnLines(r.stderr)).toEqual([
      `WARN: ${join(p.dir, 'setup.toml')}: [setup] extends: empty value — ignored (nothing is composed).`,
    ]);
  });

  test('the emitted output is identical to the same project without the `extends` key', () => {
    const withEmpty = mkProject(manifest('[setup]\nextends = ""\n'), false);
    const without = mkProject(manifest('[setup]\n'), false);
    expect(runCli(['build', withEmpty.dir]).exitCode).toBe(0);
    expect(runCli(['build', without.dir]).exitCode).toBe(0);
    const a = snapshot(withEmpty.out);
    expect(a.size).toBeGreaterThan(0);
    expect(a).toEqual(snapshot(without.out));
  });

  test('the same project without the key stays silent (the WARN is about the empty value only)', () => {
    const p = mkProject(manifest('[setup]\n'), false);
    expect(warnLines(runCli(['build', p.dir]).stderr)).toEqual([]);
  });

  test('`check` after `build` reports the same single WARN and 0 drift', () => {
    const p = mkProject(manifest('[setup]\nextends = ""\n'), false);
    expect(runCli(['build', p.dir]).exitCode).toBe(0);
    expect(Bun.spawnSync(['git', '-C', p.out, 'init', '-q']).exitCode).toBe(0);
    const c = runCli(['check', p.dir]);
    expect(c.exitCode).toBe(0);
    expect(warnLines(c.stderr)).toHaveLength(1);
    expect(warnLines(c.stderr)[0]).toContain('[setup] extends: empty value');
  });
});
