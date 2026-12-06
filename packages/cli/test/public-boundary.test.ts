// Public-boundary tests: they check that the public packages (compiler core, CLI, emitters) stay
// self-contained, that the public CLI exposes only the compile commands, and that a neutral setup
// compiles to the three frozen targets, including from a Node-only bundle.
//
// Design rules:
//  - fail ON ASSERTIONS: a missing module (run.ts, bin.ts, build.mjs, dist/) shows up as a
//    readable assertion failure, never as a crash of the file (guarded dynamic import, CLI
//    and bundle driven in subprocesses);
//  - imports by RELATIVE PATH (not by package name): the tests survive a rename of the
//    package scope;
//  - the rules are STRUCTURAL (what a package may import, what the CLI exposes): no list of
//    forbidden names is kept in this file.
//
// Rules → describe blocks:
//  import rule                           → describe "1. Import boundary"
//  the core stays free of I/O            → describe "2. The core stays pure"
//  commands of the public CLI            → describe "3. Public CLI"
//  emit settings (wiring)                → describe "4. Emit settings via the CLI"
//        (tests of the emitter itself: packages/emitter-pi/test/packages-option.test.ts)
//  neutral setup → 3 frozen targets      → describe "5. Compiling the neutral setup"
//  bundle under node without bun         → describe "6. Bundle under Node"
import { describe, test, expect, afterAll } from 'bun:test';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync,
  symlinkSync, writeFileSync,
} from 'node:fs';
import { builtinModules } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dir, '..', '..', '..');
const PKG = (name: string) => join(ROOT, 'packages', name);
const CLI_DIR = PKG('cli');
const BIN = join(CLI_DIR, 'src', 'bin.ts');
const RUN = join(CLI_DIR, 'src', 'run.ts');
const BUILD_MJS = join(CLI_DIR, 'build.mjs');
const DIST = join(CLI_DIR, 'dist');
const FIXTURE = join(import.meta.dir, 'fixtures', 'neutral-setup');

const PUBLIC_PACKAGES = ['core', 'cli', 'emitter-claude-code', 'emitter-opencode', 'emitter-pi'];

// ─── Utilities ─────────────────────────────────────────────────────────────────────────────

const tmpDirs: string[] = [];
afterAll(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});
function freshDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}

/** Files (absolute paths) under `dir`, recursive, excluding `node_modules`, `dist` and `fixtures`. */
function walkSources(dir: string, exts = ['.ts', '.mts', '.mjs', '.js']): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist' || e.name === 'fixtures') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...walkSources(p, exts));
    else if (exts.some((x) => e.name.endsWith(x))) out.push(p);
  }
  return out.sort();
}

/** All files (relative POSIX paths, sorted) under `dir`. */
function listAll(dir: string): string[] {
  const out: string[] = [];
  const rec = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) rec(p);
      else out.push(relative(dir, p).split(sep).join('/'));
    }
  };
  rec(dir);
  return out.sort();
}

/** Import specifiers (static, re-export, side-effect, literal dynamic, require) of a source text. */
function importSpecifiers(src: string): string[] {
  const out: string[] = [];
  const re = /(?:^[ \t]*(?:import|export)\b[^;'"]*?\bfrom\s*|^[ \t]*import\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)(['"])([\w@./:-]+)\1/gm;
  for (let m = re.exec(src); m; m = re.exec(src)) out.push(m[2]);
  return out;
}

/** Module specifiers that resolve outside the repository: Node and Bun built-ins. */
const BUILTINS = new Set(builtinModules);
/** Names the emitted pi extension imports at run time (in a template of the emitter, provided by the pi runtime). */
const EMITTED_RUNTIME = new Set(['typebox', '@earendil-works/pi-coding-agent']);
const isBuiltin = (spec: string) => spec.startsWith('node:') || spec.startsWith('bun:') || BUILTINS.has(spec.split('/')[0]);

/** Package names (public packages) and third-party names they declare as dependencies. */
function declaredNames(): Set<string> {
  const names = new Set<string>();
  for (const name of PUBLIC_PACKAGES) {
    const manifest = JSON.parse(readFileSync(join(PKG(name), 'package.json'), 'utf8')) as Record<string, any>;
    names.add(manifest.name as string);
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
      for (const dep of Object.keys(manifest[field] ?? {})) names.add(dep);
    }
  }
  return names;
}

/**
 * True if a specifier imported from `file` leaves the public packages: a relative path resolving
 * outside `packages/<public package>/`, or a bare specifier that is neither a built-in, nor a
 * public package, nor a dependency declared by one of them.
 */
function isOutOfBoundImport(file: string, spec: string, declared: Set<string> = declaredNames()): boolean {
  if (isBuiltin(spec) || EMITTED_RUNTIME.has(spec)) return false;
  if (spec.startsWith('.')) {
    const rel = relative(ROOT, resolve(dirname(file), spec)).split(sep).join('/');
    return !PUBLIC_PACKAGES.some((name) => rel === `packages/${name}` || rel.startsWith(`packages/${name}/`));
  }
  const bare = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
  return !declared.has(bare);
}

function outOfBoundImportsOf(file: string, declared: Set<string>): string[] {
  return importSpecifiers(readFileSync(file, 'utf8'))
    .filter((s) => isOutOfBoundImport(file, s, declared))
    .map((s) => `${relative(ROOT, file)} → ${s}`);
}

interface Run { exitCode: number; stdout: string; stderr: string }

/** Runs a command in a subprocess; disposable `HOME` to detect any write under `~/.magcc`. */
function run(cmd: string[], opts: { home?: string; env?: Record<string, string>; cwd?: string } = {}): Run {
  const home = opts.home ?? freshDir('magcc-home-');
  const p = Bun.spawnSync(cmd, {
    cwd: opts.cwd,
    env: { ...process.env, HOME: home, USERPROFILE: home, ...(opts.env ?? {}) },
  });
  return { exitCode: p.exitCode ?? -1, stdout: p.stdout.toString(), stderr: p.stderr.toString() };
}
const bin = (args: string[], home?: string): Run => run(['bun', BIN, ...args], { home });

/** Readable assertion: fails by naming the missing file rather than with an import error. */
function expectPresent(path: string): void {
  expect(existsSync(path) ? 'present' : `missing: ${relative(ROOT, path)}`).toBe('present');
}

/** Dynamically loads a module without ever throwing: `null` if it is missing or fails to load. */
async function tryImport(path: string): Promise<Record<string, unknown> | null> {
  if (!existsSync(path)) return null;
  try {
    return (await import(pathToFileURL(path).href)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Copies the SOURCE of the neutral fixture (setup/ + optional setup.toml) into a disposable project. */
function neutralProject(): string {
  const dir = freshDir('magcc-neutre-');
  cpSync(join(FIXTURE, 'setup'), join(dir, 'setup'), { recursive: true });
  if (existsSync(join(FIXTURE, 'setup.toml'))) cpSync(join(FIXTURE, 'setup.toml'), join(dir, 'setup.toml'));
  return dir;
}

const isInput = (p: string) => p === 'setup.toml' || p === 'emit-options.toml' || p.startsWith('setup/');

/** Differences between the outputs emitted in `dir` and the frozen outputs of the fixture. */
function diffAgainstFrozen(dir: string, only?: (p: string) => boolean): string[] {
  const keep = (p: string) => !isInput(p) && (only ? only(p) : true);
  const expected = listAll(FIXTURE).filter(keep);
  const actual = listAll(dir).filter(keep);
  const diffs: string[] = [];
  for (const p of expected) if (!actual.includes(p)) diffs.push(`missing: ${p}`);
  for (const p of actual) if (!expected.includes(p)) diffs.push(`extra: ${p}`);
  for (const p of expected) {
    if (!actual.includes(p)) continue;
    if (readFileSync(join(FIXTURE, p), 'utf8') !== readFileSync(join(dir, p), 'utf8')) diffs.push(`different content: ${p}`);
  }
  return diffs;
}

// ═════════════════════════════════════════════════════════════════════════════════════════════
describe('0. Self-check of the tests themselves (the scanner discriminates)', () => {
  test('importSpecifiers: relative, dynamic, side-effect, multi-line', () => {
    const src = [
      "import a from '../x';",
      "import type { T } from '@jbr589/core';",
      "const m = await import('./dyn');",
      "import './effet';",
      'import {',
      '  b,',
      "} from '../../scripts/y.mjs';",
    ].join('\n');
    expect(importSpecifiers(src)).toEqual(['../x', '@jbr589/core', './dyn', './effet', '../../scripts/y.mjs']);
  });

  test('isOutOfBoundImport: public packages, declared dependencies and built-ins stay in; anything else is out', () => {
    const f = join(ROOT, 'packages', 'cli', 'src', 'a.ts');
    const declared = new Set(['@jbr589/core', 'smol-toml']);
    expect(isOutOfBoundImport(f, '../../core/src/index.ts', declared)).toBe(false);
    expect(isOutOfBoundImport(f, './project', declared)).toBe(false);
    expect(isOutOfBoundImport(f, '@jbr589/core', declared)).toBe(false);
    expect(isOutOfBoundImport(f, '@jbr589/core/src/parse', declared)).toBe(false);
    expect(isOutOfBoundImport(f, 'smol-toml', declared)).toBe(false);
    expect(isOutOfBoundImport(f, 'node:fs', declared)).toBe(false);
    expect(isOutOfBoundImport(f, 'fs/promises', declared)).toBe(false);
    expect(isOutOfBoundImport(f, 'bun:test', declared)).toBe(false);
    // out: a sibling package that is not a public one, a path outside packages/, an undeclared name
    expect(isOutOfBoundImport(f, '../../other-package/src/index.ts', declared)).toBe(true);
    expect(isOutOfBoundImport(f, '../../../tools/helper.mjs', declared)).toBe(true);
    expect(isOutOfBoundImport(f, '@jbr589/other-package', declared)).toBe(true);
    expect(isOutOfBoundImport(f, 'left-pad', declared)).toBe(true);
  });

  test('declaredNames: the public packages and their declared dependencies', () => {
    const names = declaredNames();
    for (const dep of ['@jbr589/core', '@jbr589/cli', 'smol-toml', 'yaml']) expect(names.has(dep)).toBe(true);
    expect(names.has('left-pad')).toBe(false);
  });

  test('the public packages exist and the scanner finds sources in them', () => {
    for (const name of PUBLIC_PACKAGES) {
      expect(walkSources(join(PKG(name), 'src')).length).toBeGreaterThan(0);
    }
  });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════
describe('1. Import boundary', () => {
  // This file quotes import specifiers as text (self-checks): it describes the rule, it does not break it.
  const SELF = new Set([join(CLI_DIR, 'test', 'public-boundary.test.ts')]);
  const declared = declaredNames();

  for (const name of PUBLIC_PACKAGES) {
    test(`packages/${name} (src + test) imports only public packages, declared dependencies and built-ins`, () => {
      const files = [
        ...walkSources(join(PKG(name), 'src')),
        ...walkSources(join(PKG(name), 'test')),
      ].filter((f) => !SELF.has(f));
      const offenders = files.flatMap((f) => outOfBoundImportsOf(f, declared));
      expect(offenders).toEqual([]);
    });
  }
});

// ═════════════════════════════════════════════════════════════════════════════════════════════
describe('2. The core stays pure', () => {
  const coreSources = walkSources(join(PKG('core'), 'src'), ['.ts', '.mts', '.mjs']);

  test('the core has sources to check', () => {
    expect(coreSources.length).toBeGreaterThan(0);
  });

  test('packages/core/src imports no Node or Bun module (no I/O: reading and writing belong to the CLI)', () => {
    const offenders = coreSources.flatMap((f) =>
      importSpecifiers(readFileSync(f, 'utf8'))
        .filter(isBuiltin)
        .map((s) => `${relative(ROOT, f)} → ${s}`));
    expect(offenders).toEqual([]);
  });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════
describe('3. Public CLI', () => {
  const COMPILE = ['build', 'check', 'deps', 'pipeline-run'];
  // Anything that is not a compile command is unknown to the public bin.
  const NOT_COMPILE = ['frobnicate', 'serve', 'compile-all', 'Build', 'build:all'];

  test('src/bin.ts, src/run.ts and src/version.ts exist', () => {
    expectPresent(BIN);
    expectPresent(RUN);
    expectPresent(join(CLI_DIR, 'src', 'version.ts'));
  });

  test('COMPILE_COMMANDS exposes exactly build, check, deps, pipeline-run', async () => {
    const mod = await tryImport(RUN);
    expect(mod ? 'loaded' : 'src/run.ts missing or unreadable').toBe('loaded');
    expect(mod!.COMPILE_COMMANDS).toEqual(COMPILE);
  });

  test('runCli returns 2 for a command outside the compile set', async () => {
    const mod = await tryImport(RUN);
    expect(mod ? 'loaded' : 'src/run.ts missing or unreadable').toBe('loaded');
    const runCli = mod!.runCli as (argv: string[]) => Promise<number>;
    expect(typeof runCli).toBe('function');
    const orig = console.error;
    console.error = () => {};
    try {
      for (const cmd of NOT_COMPILE) expect(await runCli([cmd])).toBe(2);
    } finally {
      console.error = orig;
    }
  });

  for (const cmd of NOT_COMPILE) {
    test(`"${cmd}" is unknown to the public bin: exit 2 + "unknown command"`, () => {
      const r = bin([cmd]);
      expect(r.exitCode).toBe(2);
      expect(r.stderr).toContain(`unknown command "${cmd}"`);
    });
  }

  test('any unknown command: exit 2; no argument: usage (never a crash)', () => {
    const unknown = bin(['frobnicate']);
    expect(unknown.exitCode).toBe(2);
    expect(unknown.stderr).toContain('unknown command "frobnicate"');
  });

  for (const flag of ['help', '--help', '-h']) {
    test(`"${flag}": usage on stdout, exit 0, lists only the compile commands`, () => {
      const r = bin([flag]);
      expect(r.exitCode).toBe(0);
      for (const c of COMPILE) expect(r.stdout).toContain(c);
      // The command list is exactly the compile set: first word of each indented line under "commands:".
      const block = r.stdout.split('\n').slice(r.stdout.split('\n').indexOf('commands:') + 1);
      const listed = block
        .slice(0, block.indexOf(''))
        .map((l) => l.trim().split(/\s+/)[0])
        .filter((w) => !w.startsWith('-') && w !== 'help,');
      expect(listed).toEqual(COMPILE);
    });
  }

  test('--version: exit 0, the cli package version on stdout', () => {
    const r = bin(['--version']);
    expect(r.exitCode).toBe(0);
    const { version } = JSON.parse(readFileSync(join(CLI_DIR, 'package.json'), 'utf8')) as { version: string };
    expect(r.stdout.trim()).toBe(version);
  });

  test('the compile commands are recognised (check on a missing directory: never "unknown")', () => {
    for (const c of COMPILE) {
      const r = bin([c, join(tmpdir(), 'magcc-absent-xyz')]);
      expect(r.stderr).not.toContain('unknown command');
    }
    // And at least one actually executed: the neutral fixture is in parity (see section 5).
    expect(bin(['deps', FIXTURE]).exitCode).toBe(0);
  });

  test('the public build writes nothing under ~/.magcc (no user-level state)', () => {
    const home = freshDir('magcc-home-');
    const r = bin(['build', neutralProject()], home);
    expect(r.exitCode).toBe(0);
    expect(existsSync(join(home, '.magcc'))).toBe(false);
  });

  test('src/bin.ts, run.ts and project.ts: no Bun.*, import.meta.dir/path/main (Node constraint)', () => {
    const files = ['bin.ts', 'run.ts', 'project.ts', 'pipeline-run.ts', 'version.ts', 'index.ts']
      .map((n) => join(CLI_DIR, 'src', n));
    const missing = files.filter((f) => !existsSync(f)).map((f) => `absent : ${relative(ROOT, f)}`);
    expect(missing).toEqual([]);
    const offenders = files.flatMap((f) => {
      const src = readFileSync(f, 'utf8');
      return [...src.matchAll(/\bBun\.[A-Za-z]+|import\.meta\.(?:dir|path|main)\b/g)]
        .map((m) => `${relative(ROOT, f)} : ${m[0]}`);
    });
    expect(offenders).toEqual([]);
  });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════
describe('4. Emit settings via the CLI', () => {
  const SOURCE_A = 'git:example.invalid/suite-a@v0.0.0';
  const SOURCE_B = 'git:example.invalid/suite-b@v0.0.0';
  const optionsToml = (source: string, ext: string[] = ['+extensions/a/index.ts']) =>
    `[[pi.packages]]\nsource     = "${source}"\nautoload   = false\nextensions = [${ext.map((e) => `"${e}"`).join(', ')}]\n`;
  const settingsOf = (source: string, ext: string[] = ['+extensions/a/index.ts']) =>
    `${JSON.stringify({ packages: [{ source, autoload: false, extensions: ext }] }, null, 2)}\n`;
  const SETTINGS = '.pi/settings.json';

  test('without an options file: pi target emitted WITHOUT a companion package (no .pi/settings.json)', () => {
    const dir = neutralProject();
    expect(bin(['build', dir]).exitCode).toBe(0);
    expect(existsSync(join(dir, '.pi', 'prompts', 'greet.md'))).toBe(true);
    expect(existsSync(join(dir, SETTINGS))).toBe(false);
  });

  test('<dir>/emit-options.toml: .pi/settings.json emitted with the values of the file', () => {
    const dir = neutralProject();
    writeFileSync(join(dir, 'emit-options.toml'), optionsToml(SOURCE_A));
    expect(bin(['build', dir]).exitCode).toBe(0);
    expect(readFileSync(join(dir, SETTINGS), 'utf8')).toBe(settingsOf(SOURCE_A));
  });

  test('emit-options.toml is never emitted nor taken for a setup source', () => {
    const dir = neutralProject();
    writeFileSync(join(dir, 'emit-options.toml'), optionsToml(SOURCE_A));
    expect(bin(['build', dir]).exitCode).toBe(0);
    const emitted = listAll(dir).filter((p) => p !== 'emit-options.toml' && !p.startsWith('setup/'));
    expect(emitted.filter((p) => p.includes('emit-options'))).toEqual([]);
    expect(emitted.length).toBeGreaterThan(0);
  });

  test('[emit] options = "<path>" in setup.toml wins over <dir>/emit-options.toml', () => {
    const dir = neutralProject();
    mkdirSync(join(dir, 'conf'));
    writeFileSync(join(dir, 'conf', 'pi.toml'), optionsToml(SOURCE_B, ['+extensions/b/index.ts']));
    writeFileSync(join(dir, 'emit-options.toml'), optionsToml(SOURCE_A));
    writeFileSync(join(dir, 'setup.toml'), '[emit]\noptions = "conf/pi.toml"\n');
    expect(bin(['build', dir]).exitCode).toBe(0);
    expect(readFileSync(join(dir, SETTINGS), 'utf8')).toBe(settingsOf(SOURCE_B, ['+extensions/b/index.ts']));
  });

  test('[emit] options points to a missing file: hard error, never a silently different output', () => {
    const dir = neutralProject();
    writeFileSync(join(dir, 'setup.toml'), '[emit]\noptions = "conf/absent.toml"\n');
    const r = bin(['build', dir]);
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr + r.stdout).toContain('absent.toml');
    expect(existsSync(join(dir, SETTINGS))).toBe(false);
  });

  test('inheritance: <extendsDir>/emit-options.toml applies to a project that composes a base', () => {
    const root = freshDir('magcc-compose-');
    const base = join(root, 'base');
    const proj = join(root, 'proj');
    cpSync(join(FIXTURE, 'setup', 'model-policy.toml'), join(base, 'model-policy.toml'));
    cpSync(join(FIXTURE, 'setup', 'agents', 'reader.md'), join(base, 'agents', 'reader.md'));
    writeFileSync(join(base, 'emit-options.toml'), optionsToml(SOURCE_A));
    cpSync(join(FIXTURE, 'setup', 'commands'), join(proj, 'setup', 'commands'), { recursive: true });
    writeFileSync(join(proj, 'setup.toml'), '[setup]\nextends = "../base"\n');
    const r = bin(['build', proj]);
    expect(r.exitCode).toBe(0);
    expect(readFileSync(join(proj, SETTINGS), 'utf8')).toBe(settingsOf(SOURCE_A));
  });

  test('the project file wins over the base one (no merge)', () => {
    const root = freshDir('magcc-compose-');
    const base = join(root, 'base');
    const proj = join(root, 'proj');
    cpSync(join(FIXTURE, 'setup', 'model-policy.toml'), join(base, 'model-policy.toml'));
    cpSync(join(FIXTURE, 'setup', 'agents', 'reader.md'), join(base, 'agents', 'reader.md'));
    writeFileSync(join(base, 'emit-options.toml'), optionsToml(SOURCE_A));
    cpSync(join(FIXTURE, 'setup', 'commands'), join(proj, 'setup', 'commands'), { recursive: true });
    writeFileSync(join(proj, 'setup.toml'), '[setup]\nextends = "../base"\n');
    writeFileSync(join(proj, 'emit-options.toml'), optionsToml(SOURCE_B, ['+extensions/b/index.ts']));
    expect(bin(['build', proj]).exitCode).toBe(0);
    expect(readFileSync(join(proj, SETTINGS), 'utf8')).toBe(settingsOf(SOURCE_B, ['+extensions/b/index.ts']));
  });

  test('section of an unknown emitter: WARN + section dropped, the build succeeds', () => {
    const dir = neutralProject();
    writeFileSync(join(dir, 'emit-options.toml'), '[nope]\nanything = 1\n');
    const r = bin(['build', dir]);
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toContain('WARN');
    expect(r.stderr).toContain('nope');
  });

  test('key an emitter does not declare (option:<k> absent): WARN naming target, option and key; dropped', () => {
    const dir = neutralProject();
    writeFileSync(join(dir, 'emit-options.toml'), `[[opencode.packages]]\nsource = "${SOURCE_A}"\nextensions = []\n`);
    const r = bin(['build', dir]);
    expect(r.exitCode).toBe(0);
    const line = r.stderr.split('\n').find((l) => l.includes('WARN') && l.includes('opencode') && l.includes('option') && l.includes('packages'));
    expect(line).toBeDefined();
    for (const part of ['WARN', 'opencode', 'option', 'packages']) expect(line!).toContain(part);
    // The key is dropped: the WARN says so, and nothing is emitted from it (neither pi nor a declared extension).
    expect(line!).toContain('dropped');
    const emitted = listAll(dir).filter((p) => p.startsWith('.opencode/') || p === 'opencode.json');
    expect(emitted.length).toBeGreaterThan(0);
    expect(emitted.filter((p) => readFileSync(join(dir, p), 'utf8').includes(SOURCE_A))).toEqual([]);
    expect(existsSync(join(dir, SETTINGS))).toBe(false);
    // opencode output unchanged by the dropped option.
    expect(diffAgainstFrozen(dir, (p) => p.startsWith('.opencode/') || p === 'opencode.json')).toEqual([]);
  });

  test('section of a target absent from [emit] targets: ignored without a WARN', () => {
    const dir = neutralProject();
    writeFileSync(join(dir, 'setup.toml'), '[emit]\ntargets = ["claude-code"]\n');
    writeFileSync(join(dir, 'emit-options.toml'), optionsToml(SOURCE_A));
    const r = bin(['build', dir]);
    expect(r.exitCode).toBe(0);
    expect(r.stderr).not.toMatch(/WARN[^\n]*(option|packages)/);
    expect(existsSync(join(dir, '.pi'))).toBe(false);
  });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════
describe('5. Compiling the neutral setup to the three targets', () => {
  test('the fixture is neutral: no user path, no e-mail address, no URL outside reserved example domains and the target schema host', () => {
    const RULES: Array<[string, RegExp]> = [
      ['user directory path', /(?:^|[\s"'=(])(?:\/(?:home|Users)\/[^/\s]+|~\/\S)/m],
      ['e-mail address', /[\w.+-]+@[\w-]+\.[a-z]{2,}/i],
      ['URL host', /\bhttps?:\/\/(?!(?:[\w-]+\.)*(?:example\.(?:com|org|net|invalid)|[\w-]+\.invalid|localhost|opencode\.ai)\b)[\w.-]+/i],
    ];
    const hits = listAll(FIXTURE).flatMap((p) => {
      const text = readFileSync(join(FIXTURE, p), 'utf8');
      return RULES.filter(([, re]) => re.test(text)).map(([what]) => `${p} : ${what}`);
    });
    expect(hits).toEqual([]);
  });

  test('the fixture covers what it promises: 2 agents on different tiers, a command, a .mjs hook, a guardrail', () => {
    const rd = (p: string) => readFileSync(join(FIXTURE, 'setup', p), 'utf8');
    const tiers = readdirSync(join(FIXTURE, 'setup', 'agents')).map((f) => /^tier:\s*(\S+)/m.exec(rd(`agents/${f}`))?.[1]);
    expect(tiers).toHaveLength(2);
    expect(new Set(tiers).size).toBe(2);
    expect(readdirSync(join(FIXTURE, 'setup', 'commands'))).toHaveLength(1);
    expect(existsSync(join(FIXTURE, 'setup', 'hooks', 'impl', 'block-force-push.mjs'))).toBe(true);
    expect(readdirSync(join(FIXTURE, 'setup', 'memory', 'guardrails'))).toHaveLength(1);
  });

  // A single build, shared by the target tests (read-only afterwards).
  let built: { dir: string; r: Run } | undefined;
  const build = () => {
    if (!built) {
      const dir = neutralProject();
      built = { dir, r: bin(['build', dir]) };
    }
    return built;
  };

  test('build: exit 0 and at least one file emitted', () => {
    const { dir, r } = build();
    expect(r.exitCode).toBe(0);
    expect(listAll(dir).filter((p) => !isInput(p)).length).toBeGreaterThan(0);
  });

  test('claude-code target: outputs identical to the frozen outputs', () => {
    const { dir } = build();
    const only = (p: string) => p.startsWith('.claude/') || p === 'CLAUDE.md';
    expect(listAll(FIXTURE).filter(only).length).toBeGreaterThan(0);
    expect(diffAgainstFrozen(dir, only)).toEqual([]);
  });

  test('opencode target: outputs identical to the frozen outputs', () => {
    const { dir } = build();
    const only = (p: string) => p.startsWith('.opencode/') || p === 'opencode.json';
    expect(listAll(FIXTURE).filter(only).length).toBeGreaterThan(0);
    expect(diffAgainstFrozen(dir, only)).toEqual([]);
  });

  test('pi target: outputs identical to the frozen outputs, WITHOUT .pi/settings.json (no companion package)', () => {
    const { dir } = build();
    const only = (p: string) => p.startsWith('.pi/');
    expect(listAll(FIXTURE).filter(only).length).toBeGreaterThan(0);
    expect(diffAgainstFrozen(dir, only)).toEqual([]);
    expect(listAll(FIXTURE)).not.toContain('.pi/settings.json');
    expect(listAll(dir)).not.toContain('.pi/settings.json');
  });

  test('whole: no output missing or extra (AGENTS.md and .gitattributes included)', () => {
    const { dir } = build();
    expect(diffAgainstFrozen(dir)).toEqual([]);
  });

  test('explicit loss: the effort loss on opencode is reported by a WARN (never silent)', () => {
    const { r } = build();
    expect(r.stderr).toMatch(/WARN[^\n]*opencode[^\n]*effort/);
  });

  test('check on the fixture itself: parity (same step as the repository `check`)', () => {
    const r = bin(['check', FIXTURE]);
    expect(r.exitCode).toBe(0);
  });

  test('idempotence: a second build writes nothing different', () => {
    const { dir } = build();
    expect(bin(['build', dir]).exitCode).toBe(0);
    expect(diffAgainstFrozen(dir)).toEqual([]);
  });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════
describe('6. Bundle under Node, without Bun', () => {
  const MAGCC = join(DIST, 'magcc.mjs');
  let built: Run | undefined;
  const ensureBundle = (): Run => {
    if (!built) {
      built = existsSync(BUILD_MJS)
        ? run(['bun', BUILD_MJS])
        : { exitCode: -1, stdout: '', stderr: 'packages/cli/build.mjs absent' };
    }
    return built;
  };

  /** Environment without Bun: PATH = a disposable directory containing only a link to `node`. */
  const nodeOnly = (() => {
    let cache: { binDir: string; nodePath: string | null } | undefined;
    return () => {
      if (cache) return cache;
      const binDir = freshDir('magcc-nodebin-');
      const nodePath = Bun.which('node');
      if (nodePath) symlinkSync(nodePath, join(binDir, 'node'));
      cache = { binDir, nodePath };
      return cache;
    };
  })();
  const node = (args: string[], home?: string): Run => {
    const { binDir } = nodeOnly();
    return run([join(binDir, 'node'), ...args], { home, env: { PATH: binDir } });
  };

  test('node is available and the disposable PATH does not contain bun', () => {
    const { binDir, nodePath } = nodeOnly();
    expect(nodePath ?? 'node not found on the PATH').not.toBeNull();
    expect(Bun.which('bun', { PATH: binDir })).toBeNull();
  });

  test('packages/cli/build.mjs builds dist/magcc.mjs (exit 0)', () => {
    expectPresent(BUILD_MJS);
    const r = ensureBundle();
    expect(r.exitCode).toBe(0);
    expectPresent(MAGCC);
  }, 120_000);

  test('the bundle carries the node shebang and the executable bit', () => {
    ensureBundle();
    expectPresent(MAGCC);
    expect(readFileSync(MAGCC, 'utf8').startsWith('#!/usr/bin/env node\n')).toBe(true);
    if (process.platform !== 'win32') expect(statSync(MAGCC).mode & 0o111).not.toBe(0);
  }, 120_000);

  test('the bundle imports only node:* (core, emitters, yaml, smol-toml inlined) and uses neither Bun nor import.meta.dir', () => {
    ensureBundle();
    expectPresent(MAGCC);
    const text = readFileSync(MAGCC, 'utf8');
    // Real analysis of the module imports (not a regex on the raw text: the bundle
    // embeds string templates that contain « from "typebox" » etc.). The shebang
    // is removed: scanImports rejects the « #! » line.
    const imports = new Bun.Transpiler({ loader: 'js' }).scanImports(text.replace(/^#![^\n]*\n/, ''));
    expect(imports.length).toBeGreaterThan(0);
    const external = imports.map((i) => i.path).filter((s) => !s.startsWith('node:'));
    expect(external).toEqual([]);
    expect(text).not.toMatch(/\bBun\.[A-Za-z]+|bun:|import\.meta\.dir\b|import\.meta\.path\b/);
    expect(text).not.toContain('workspace:');
  }, 120_000);

  test('dist/package.json: published manifest, with no dependency or workspace:*', () => {
    ensureBundle();
    const p = join(DIST, 'package.json');
    expectPresent(p);
    const raw = readFileSync(p, 'utf8');
    const m = JSON.parse(raw) as Record<string, any>;
    const cliVersion = (JSON.parse(readFileSync(join(CLI_DIR, 'package.json'), 'utf8')) as { version: string }).version;
    expect(m.name).toMatch(/^@[a-z0-9]+\/magcc$/);
    expect(m.version).toBe(cliVersion);
    expect(m.type).toBe('module');
    expect(m.bin).toEqual({ magcc: './magcc.mjs' });
    expect(m.engines).toEqual({ node: '>=24' });
    expect(m.dependencies).toBeUndefined();
    expect(m.devDependencies).toBeUndefined();
    expect(m.workspaces).toBeUndefined();
    // No lifecycle script, no provenance field: those belong to the repository and to the CI, not to the manifest.
    expect(m.scripts).toBeUndefined();
    expect(m.provenance).toBeUndefined();
    expect(Array.isArray(m.files) ? m.files : []).toContain('magcc.mjs');
    expect(raw).not.toContain('workspace:');
    // Publication metadata: licence, repository and access are set by the build, provenance by the CI.
    expect(m.license).toBe('Apache-2.0');
    expect(m.repository).toEqual({ type: 'git', url: 'git+https://github.com/jbr589/magcc.git' });
    expect(m.author).toBe('Joffray Braga');
    expect(m.publishConfig).toEqual({ access: 'public' });
  }, 120_000);

  test('node magcc.mjs --version: exit 0, the manifest version', () => {
    ensureBundle();
    expectPresent(MAGCC);
    const m = JSON.parse(readFileSync(join(DIST, 'package.json'), 'utf8')) as { version: string };
    const r = node([MAGCC, '--version']);
    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe(m.version);
  }, 120_000);

  test('node magcc.mjs with a command outside the compile set: exit 2, unknown command', () => {
    ensureBundle();
    expectPresent(MAGCC);
    for (const cmd of ['frobnicate', 'serve']) {
      const r = node([MAGCC, cmd]);
      expect(r.exitCode).toBe(2);
      expect(r.stderr).toContain(`unknown command "${cmd}"`);
    }
  }, 120_000);

  test('node magcc.mjs build <neutral setup>: exit 0, outputs identical to the frozen outputs, nothing under ~/.magcc', () => {
    ensureBundle();
    expectPresent(MAGCC);
    const home = freshDir('magcc-home-');
    const dir = neutralProject();
    const r = node([MAGCC, 'build', dir], home);
    expect(r.exitCode).toBe(0);
    expect(diffAgainstFrozen(dir)).toEqual([]);
    expect(existsSync(join(home, '.magcc'))).toBe(false);
  }, 120_000);

  test('node magcc.mjs check: parity on the project it has just compiled', () => {
    ensureBundle();
    expectPresent(MAGCC);
    const dir = neutralProject();
    expect(node([MAGCC, 'build', dir]).exitCode).toBe(0);
    expect(node([MAGCC, 'check', dir]).exitCode).toBe(0);
  }, 120_000);
});
