// Output-path guard (D1 + D2): an entity `id` read from a setup source must never make
// `magcc build` write outside the output folder, nor read a hook body outside `setup/hooks/impl/`.
// Rules pinned here (independently of the implementation):
//   - `resolveOutputPath(outBase, relPath)` returns the absolute path for a path that stays under
//     `outBase`, and throws for any path that resolves outside it (leading `..`, absolute path);
//   - an agent / hook declaring `id: ../../../x` falls back on its file-derived id (WARN naming
//     the raw value), so nothing is written outside the project and the entity is still emitted;
//   - an entity whose file-derived id is itself invalid is dropped with a WARN, the build exits 0.
// `--prune` is deliberately not covered end to end: `git ls-files` run from `outBase` never
// returns a `..` path, so that guard is defence in depth only (unit-covered above).
// Every test works inside a `mkdtemp` folder, removed in `afterAll`.
import { describe, test, expect, afterAll } from 'bun:test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import * as project from '../src/project';

const BIN = resolve(import.meta.dir, '..', 'src', 'bin.ts');
const FIXTURE = join(import.meta.dir, 'fixtures', 'neutral-setup');

const tmpDirs: string[] = [];
afterAll(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});
function freshDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}

/** Every file (POSIX path relative to `dir`) under `dir`, recursive. */
function listAll(dir: string): string[] {
  const out: string[] = [];
  const rec = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) rec(p);
      else out.push(relative(dir, p).split(sep).join('/'));
    }
  };
  if (existsSync(dir)) rec(dir);
  return out.sort();
}

/**
 * `<tmp>/sandbox/proj` holding a minimal setup (model policy + one valid reader agent, copied from
 * the neutral fixture) plus `extra` files (path relative to `proj/setup`). Everything outside
 * `<tmp>/sandbox/proj` is where an escaping write would land (the traversal ids climb 3-4 levels).
 */
function sandboxProject(extra: Record<string, string>): { root: string; sandbox: string; proj: string } {
  const root = freshDir('magcc-guard-');
  const sandbox = join(root, 'sandbox');
  const proj = join(sandbox, 'proj');
  mkdirSync(join(proj, 'setup', 'agents'), { recursive: true });
  cpSync(join(FIXTURE, 'setup', 'model-policy.toml'), join(proj, 'setup', 'model-policy.toml'));
  cpSync(join(FIXTURE, 'setup', 'agents', 'reader.md'), join(proj, 'setup', 'agents', 'reader.md'));
  for (const [rel, contents] of Object.entries(extra)) {
    const abs = join(proj, 'setup', rel);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, contents);
  }
  return { root, sandbox, proj };
}

function build(proj: string): { exitCode: number; stdout: string; stderr: string } {
  const home = freshDir('magcc-guard-home-');
  const p = Bun.spawnSync(['bun', BIN, 'build', proj], {
    env: { ...process.env, HOME: home, USERPROFILE: home },
  });
  return { exitCode: p.exitCode ?? -1, stdout: p.stdout.toString(), stderr: p.stderr.toString() };
}

describe('resolveOutputPath', () => {
  const base = resolve('/work/out');

  test('returns the absolute path for a path that stays under outBase', () => {
    expect(project.resolveOutputPath(base, 'a/b.md')).toBe(join(base, 'a', 'b.md'));
  });

  test('a ".." that stays inside outBase is accepted', () => {
    expect(project.resolveOutputPath(base, 'a/../b.md')).toBe(join(base, 'b.md'));
  });

  test.each(['../x', 'a/../../x', '/etc/x', '../out-sibling/x'])('throws for %p (resolves outside outBase)', (rel) => {
    expect(() => project.resolveOutputPath(base, rel)).toThrow();
  });
});

describe('build: traversal ids never leave the project', () => {
  test('agent `id: ../../../escaped-marker` writes nothing outside proj and is emitted under its file name', () => {
    const { root, proj } = sandboxProject({
      'agents/evil.md': '---\nid: ../../../escaped-marker\ndescription: "d"\ntier: fast\ncapabilities: [read]\n---\nbody\n',
    });
    const r = build(proj);
    expect(r.exitCode).toBe(0);
    // Sweep everything outside proj: no file at all (the PoC drops `escaped-marker.md` there).
    expect(listAll(root).filter((p) => !p.startsWith('sandbox/proj/'))).toEqual([]);
    // The raw id never reaches an emitted path.
    expect(listAll(proj).filter((p) => p.includes('escaped-marker'))).toEqual([]);
    expect(existsSync(join(proj, '.claude', 'agents', 'evil.md'))).toBe(true);
    expect(r.stderr).toContain('escaped-marker');
  });

  test('hook `id = "../../../../witness"` never makes the build read a body outside setup/hooks/impl', () => {
    const { root, sandbox, proj } = sandboxProject({
      'hooks/evil.toml': 'id = "../../../../witness"\ndescription = "d"\nevent = "pre-tool"\nmatch = ["shell"]\ncontract = "block-on-exit-2"\n',
      'hooks/impl/evil.mjs': '// legitimate body of evil\nexport function evaluate() { return { block: false }; }\n',
    });
    // Witness body placed OUTSIDE the setup (a reachable `impl/../../../../witness.mjs`).
    writeFileSync(join(sandbox, 'witness.mjs'), '// WITNESS-BODY-MARKER\n');
    const r = build(proj);
    expect(r.exitCode).toBe(0);
    // The witness body is not copied anywhere: not into the project outputs, not outside either.
    const leaked = listAll(root).filter((p) => !p.startsWith('sandbox/proj/setup/'))
      .filter((p) => p !== 'sandbox/witness.mjs' && readFileSync(join(root, p), 'utf8').includes('WITNESS-BODY-MARKER'));
    expect(leaked).toEqual([]);
    // Nothing was written outside proj (only the planted witness itself sits there).
    expect(listAll(root).filter((p) => !p.startsWith('sandbox/proj/'))).toEqual(['sandbox/witness.mjs']);
    expect(r.stderr).toContain('witness');
  });

  test('`agents/Bad Name.md` without `id`: entity dropped with a WARN, build exits 0, others still emitted', () => {
    const { proj } = sandboxProject({
      'agents/Bad Name.md': '---\ndescription: "d"\ntier: fast\ncapabilities: [read]\n---\nbody\n',
    });
    const r = build(proj);
    expect(r.exitCode).toBe(0);
    expect(listAll(proj).filter((p) => !p.startsWith('setup/') && p.includes('Bad Name'))).toEqual([]);
    expect(existsSync(join(proj, '.claude', 'agents', 'reader.md'))).toBe(true);
    expect(r.stderr).toContain('Bad Name');
  });
});
