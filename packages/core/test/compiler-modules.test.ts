// "core = compiler modules" guard: pins the CLOSED LIST of the files of `packages/core/src` and
// `packages/cli/src`, and forbids any import of a Node module (`node:*`, nor its bare form `fs`,
// `path`…) in `packages/core/src` (pure core, no I/O). NOT frozen
// test: it lives with the code and is updated along with it.
//
// Adding a module to the core = an architecture decision: add it HERE at the same time, after
// classifying the module as a "compiler" module. A module that is not part of the compiler
// lives outside these two packages, never here.
import { describe, test, expect } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join, relative, resolve, sep } from 'node:path';

const ROOT = resolve(import.meta.dir, '..', '..', '..');
const CORE_SRC = join(ROOT, 'packages', 'core', 'src');
const CLI_SRC = join(ROOT, 'packages', 'cli', 'src');

/** The eleven "compiler" modules + the `index.ts` barrel. */
const CORE_MODULES = [
  'command-body.ts',
  'deps.ts',
  'emit-helpers.ts',
  'gitattributes.ts',
  'guardrail-symbols.ts',
  'index.ts',
  'ir-types.ts',
  'output-ownership.ts',
  'parse.ts',
  'pipeline-driver.ts',
  'pipeline.ts',
  'resolve.ts',
];

/** The six files of `packages/cli/src`. */
const CLI_MODULES = ['bin.ts', 'index.ts', 'pipeline-run.ts', 'project.ts', 'run.ts', 'version.ts'];

/** Files under `dir` (`/`-relative paths), recursive, sorted. */
function listFiles(dir: string): string[] {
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

/** Strips block and line comments (the headers cite `node:fs` in order to forbid it). */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
}

/** Specifiers of `import … from '…'`, `import '…'`, `export … from '…'`, `import('…')`, `require('…')`. */
function specifiers(src: string): string[] {
  const code = stripComments(src);
  const out: string[] = [];
  const res = [
    /\b(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/g,
    /\bimport\s*['"]([^'"]+)['"]/g,
    /\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const re of res) for (const m of code.matchAll(re)) out.push(m[1]!);
  return out;
}

const BARE_BUILTINS = new Set(builtinModules);
const isNodeBuiltin = (s: string) => s.startsWith('node:') || BARE_BUILTINS.has(s.split('/')[0]!);

describe('closed list of the compiler modules', () => {
  test('packages/core/src = the compiler modules + index.ts, nothing else', () => {
    expect(listFiles(CORE_SRC)).toEqual([...CORE_MODULES].sort());
  });

  test('packages/cli/src = the six CLI files, nothing else', () => {
    expect(listFiles(CLI_SRC)).toEqual([...CLI_MODULES].sort());
  });
});

describe('pure core: no Node module import in packages/core/src', () => {
  test('the import scanner recognises each form and ignores comments', () => {
    const sample = [
      "import { a } from 'node:fs';",
      'import {\n  b,\n} from "path";',
      "import 'node:os';",
      "const m = await import('fs/promises');",
      "const r = require('child_process');",
      "export * from 'node:url';",
      "// import x from 'node:net'",
      "/* import y from 'node:tls' */",
      "import { z } from './ir-types';",
    ].join('\n');
    const specs = specifiers(sample);
    expect(specs.sort()).toEqual(['./ir-types', 'child_process', 'fs/promises', 'node:fs', 'node:os', 'node:url', 'path']);
    expect(specs.filter(isNodeBuiltin).sort()).toEqual(['child_process', 'fs/promises', 'node:fs', 'node:os', 'node:url', 'path']);
  });

  test('the scan does see imports in core (the guard is not vacuous)', () => {
    const all = listFiles(CORE_SRC).flatMap((f) => specifiers(readFileSync(join(CORE_SRC, f), 'utf8')));
    expect(all.length).toBeGreaterThan(10);
    expect(all).toContain('./ir-types');
  });

  test('no node:* import (nor bare form fs, path, …) in the core modules', () => {
    const hits = listFiles(CORE_SRC)
      .filter((f) => /\.m?[jt]s$/.test(f))
      .flatMap((f) =>
        specifiers(readFileSync(join(CORE_SRC, f), 'utf8'))
          .filter(isNodeBuiltin)
          .map((s) => `packages/core/src/${f} → ${s}`),
      );
    expect(hits).toEqual([]);
  });
});
