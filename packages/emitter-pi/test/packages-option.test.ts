// Tests of the "package setting" of the pi emitter: the emitter carries no package value of its
// own (no source URL, no extension path) and emits only what an emission option supplies.
//
// Rules: imports by RELATIVE PATH (survives a rename of the package scope); red ON
// ASSERTIONS (never on a broken import: the type `PiPackageOption` is only imported with
// `import type`, erased at run time). The file → option wiring (`emit-options.toml`,
// inheritance, section WARN) is tested on the CLI side: packages/cli/test/public-boundary.test.ts.
//
// Table of rules → tests:
//  no package value in the emitter           → describe « 1. No package value »
//  option:packages + emission of the setting → describe « 2. Setting supplied »
//  no setting, invalid entries               → describe « 3. No setting / invalid entry »
//  IR neutrality                             → describe « 4. IR neutrality »
import { describe, test, expect } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseAgent, parseCommand, parsePolicy } from '../../core/src/index.ts';
import type { Setup } from '../../core/src/index.ts';
import { piEmitter } from '../src/index.ts';
import type { PiPackageOption } from '../src/index.ts';

const ROOT = resolve(import.meta.dir, '..', '..', '..');
const SRC = join(import.meta.dir, '..', 'src');
const SETTINGS = '.pi/settings.json';

function spyOnWarn() {
  const calls: string[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => { calls.push(a.map(String).join(' ')); };
  return { calls, restore: () => { console.warn = orig; } };
}

const policy = parsePolicy(`
default_provider = "deepseek"
[tiers.deepseek]
fast = "deepseek-fast-1"
standard = "deepseek-standard-1"
[fallbacks.deepseek]
deep = "standard"
`);

function demoSetup(): Setup {
  const agent = parseAgent(`---
id: demo-agent
description: "Demo agent."
tier: standard
capabilities: [read]
access:
  read: ["**"]
---
Demo body.`, 'demo-agent');
  const command = parseCommand(`---
id: greet
description: "Greets."
args:
  - { name: who, required: true }
---
Greets {{who}}.`, 'greet');
  return { agents: [agent], commands: [command], policy, hooks: [], hookLibs: [], mcp: [], pipelines: [] };
}

/** Emits with the given options (the 2nd parameter is the emission-options contract). */
type EmitWith = (setup: Setup, options?: Record<string, unknown>) => { path: string; contents: string }[];
const emit = piEmitter.emit as unknown as EmitWith;

const FAKE = 'git:example.invalid/suite@v0.0.0';
const settingsOf = (packages: unknown[]) => `${JSON.stringify({ packages }, null, 2)}\n`;
const settingsFile = (files: { path: string; contents: string }[]) => files.find((f) => f.path === SETTINGS);

function srcFiles(): { path: string; text: string }[] {
  return readdirSync(SRC)
    .filter((n) => n.endsWith('.ts'))
    .map((n) => ({ path: `packages/emitter-pi/src/${n}`, text: readFileSync(join(SRC, n), 'utf8') }));
}

// ═════════════════════════════════════════════════════════════════════════════════════════════
describe('1. No package value in packages/emitter-pi/src', () => {
  /** Shapes of a package value that must come from the options, never from the emitter: source URL, extension path. */
  const PACKAGE_VALUE_PATTERNS: [string, RegExp][] = [
    ['http(s) or ssh URL', /\b(?:https?|ssh):\/\//],
    ['git source (git:<host>/…)', /\bgit:[\w.-]+[/:]/],
    ['package extension entry (+extensions/<name>)', /\+extensions\/[\w-]+/],
  ];

  test('the scanner finds the emitter sources (the test is not vacuous)', () => {
    expect(srcFiles().length).toBeGreaterThanOrEqual(4);
  });

  for (const [label, re] of PACKAGE_VALUE_PATTERNS) {
    test(`no occurrence: ${label}`, () => {
      const hits = srcFiles().flatMap(({ path, text }) =>
        text.split('\n').flatMap((line, i) => (re.test(line) ? [`${path}:${i + 1} : ${line.trim().slice(0, 100)}`] : [])));
      expect(hits).toEqual([]);
    });
  }

  test('the patterns do discriminate (self-check)', () => {
    const samples = ['git:example.invalid/suite@v0.0.0', '+extensions/a/index.ts'];
    for (const sample of samples) expect(PACKAGE_VALUE_PATTERNS.some(([, re]) => re.test(sample))).toBe(true);
    expect(PACKAGE_VALUE_PATTERNS.some(([, re]) => re.test('const options = {}; // plain code'))).toBe(false);
  });

  test('no package constant exported by the emitter', async () => {
    const mod = (await import('../src/index.ts')) as Record<string, unknown>;
    expect(Object.keys(mod).filter((k) => /PACKAGE|SOURCE|URL|EXTENSIONS/i.test(k))).toEqual([]);
  });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════
describe('2. Setting supplied: the emitter emits the values of the setting', () => {
  test('capabilities() declares the option:packages token (explicit lossy)', () => {
    expect(piEmitter.capabilities().has('option:packages')).toBe(true);
  });

  test('options.packages → .pi/settings.json with exactly these values', () => {
    const packages: PiPackageOption[] = [{
      source: FAKE, autoload: false, extensions: ['+extensions/a/index.ts', '+extensions/b/index.ts'],
    }];
    const f = settingsFile(emit(demoSetup(), { packages }));
    expect(f?.contents).toBe(settingsOf([{
      source: FAKE, autoload: false, extensions: ['+extensions/a/index.ts', '+extensions/b/index.ts'],
    }]));
  });

  test('fixed key order source, autoload, extensions — whatever the order supplied', () => {
    const reversed = { extensions: ['+x'], autoload: false, source: FAKE };
    const f = settingsFile(emit(demoSetup(), { packages: [reversed] }));
    expect(f?.contents).toBe(settingsOf([{ source: FAKE, autoload: false, extensions: ['+x'] }]));
  });

  test('autoload omitted → key absent; autoload true kept', () => {
    const f1 = settingsFile(emit(demoSetup(), { packages: [{ source: FAKE, extensions: [] }] }));
    expect(f1?.contents).toBe(settingsOf([{ source: FAKE, extensions: [] }]));
    const f2 = settingsFile(emit(demoSetup(), { packages: [{ source: FAKE, autoload: true, extensions: ['+e'] }] }));
    expect(f2?.contents).toBe(settingsOf([{ source: FAKE, autoload: true, extensions: ['+e'] }]));
  });

  test('several packages: all emitted, in the order given', () => {
    const a = { source: 'git:example.invalid/a@v1', extensions: ['+a'] };
    const b = { source: 'git:example.invalid/b@v1', autoload: false, extensions: ['+b'] };
    const f = settingsFile(emit(demoSetup(), { packages: [a, b] }));
    expect(f?.contents).toBe(settingsOf([a, b]));
  });

  test('deterministic: two identical emissions, and the other files are unchanged by the setting', () => {
    const opts = { packages: [{ source: FAKE, extensions: ['+e'] }] };
    const first = emit(demoSetup(), opts);
    const second = emit(demoSetup(), opts);
    expect(second).toEqual(first);
    const others = (files: { path: string }[]) => files.filter((f) => f.path !== SETTINGS);
    expect(others(first)).toEqual(others(emit(demoSetup())));
  });

  test('the emitted file holds valid JSON content, ending with a newline', () => {
    const f = settingsFile(emit(demoSetup(), { packages: [{ source: FAKE, extensions: ['+e'] }] }));
    expect(f).toBeDefined();
    expect(f!.contents.endsWith('\n')).toBe(true);
    expect(JSON.parse(f!.contents).packages).toHaveLength(1);
  });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════
describe('3. No setting / invalid entry', () => {
  test('without options: no .pi/settings.json, the rest of the target is emitted', () => {
    const files = emit(demoSetup());
    expect(settingsFile(files)).toBeUndefined();
    expect(files.some((f) => f.path.startsWith('.pi/prompts/'))).toBe(true);
    expect(files.some((f) => f.path.startsWith('.pi/agents/'))).toBe(true);
  });

  test('empty options ({} or packages: []): no .pi/settings.json', () => {
    expect(settingsFile(emit(demoSetup(), {}))).toBeUndefined();
    expect(settingsFile(emit(demoSetup(), { packages: [] }))).toBeUndefined();
  });

  const INVALID: [string, unknown][] = [
    ['source vide', { source: '', extensions: [] }],
    ['non-string source', { source: 42, extensions: [] }],
    ['extensions not a list', { source: FAKE, extensions: '+e' }],
    ['extensions containing a non-string', { source: FAKE, extensions: ['+e', 3] }],
    ['non-boolean autoload', { source: FAKE, autoload: 'yes', extensions: [] }],
    ['entry not an object', 'git:example.invalid/x'],
  ];
  for (const [label, entry] of INVALID) {
    test(`invalid entry (${label}): explicit WARN + entry dropped, no .pi/settings.json if nothing is left`, () => {
      const w = spyOnWarn();
      try {
        const files = emit(demoSetup(), { packages: [entry] });
        expect(settingsFile(files)).toBeUndefined();
        expect(w.calls.some((c) => c.includes('WARN') && c.includes('packages'))).toBe(true);
      } finally { w.restore(); }
    });
  }

  test('valid + invalid mix: the invalid one is dropped with a WARN, the valid one is emitted', () => {
    const w = spyOnWarn();
    try {
      const good = { source: FAKE, extensions: ['+e'] };
      const files = emit(demoSetup(), { packages: [{ source: '', extensions: [] }, good] });
      expect(settingsFile(files)?.contents).toBe(settingsOf([good]));
      expect(w.calls.filter((c) => c.includes('WARN')).length).toBeGreaterThanOrEqual(1);
    } finally { w.restore(); }
  });

  test('options.packages that is not a list: never throws, no .pi/settings.json', () => {
    const w = spyOnWarn();
    try {
      expect(settingsFile(emit(demoSetup(), { packages: 'oups' }))).toBeUndefined();
    } finally { w.restore(); }
  });

  test('a valid entry produces no WARN', () => {
    const w = spyOnWarn();
    try {
      emit(demoSetup(), { packages: [{ source: FAKE, autoload: false, extensions: ['+e'] }] });
      expect(w.calls.filter((c) => c.includes('packages'))).toEqual([]);
    } finally { w.restore(); }
  });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════
describe('4. IR neutrality', () => {
  const irTypes = readFileSync(join(ROOT, 'packages', 'core', 'src', 'ir-types.ts'), 'utf8');

  test('the Emitter contract carries emit(setup, options?: EmitterOptions)', () => {
    const iface = /export interface Emitter \{[\s\S]*?\n\}/.exec(irTypes)?.[0] ?? '';
    expect(iface).toMatch(/emit\(setup: Setup, options\?: EmitterOptions\): EmittedFile\[\]/);
  });

  test('EmitterOptions is a bag of neutral keys: Readonly<Record<string, unknown>>', () => {
    expect(irTypes).toMatch(/export type EmitterOptions\s*=\s*Readonly<Record<string,\s*unknown>>/);
  });

  test('no field of Setup / SetupRaw carries the setting (packages, extensions, suite) nor a harness name', () => {
    const bodies = ['Setup', 'SetupRaw'].map((n) => new RegExp(`export interface ${n}(?: extends \\w+)? \\{[\\s\\S]*?\\n\\}`).exec(irTypes)?.[0] ?? '');
    expect(bodies.every((b) => b.length > 0)).toBe(true);
    for (const b of bodies) {
      const fields = [...b.matchAll(/^\s{2}(\w+)\??:/gm)].map((m) => m[1]);
      expect(fields.length).toBeGreaterThan(0);
      expect(fields.filter((k) => /package|extension|suite|claude|opencode/i.test(k) || /^pi($|[A-Z_])/.test(k))).toEqual([]);
    }
  });

  test('no key of the setting appears in the neutral sources (a setup/ at the repository root if there is one, the neutral fixture)', () => {
    const roots = [
      join(ROOT, 'setup'),
      join(ROOT, 'packages', 'cli', 'test', 'fixtures', 'neutral-setup', 'setup'),
    ].filter(existsSync);
    expect(roots.length).toBeGreaterThan(0);
    const files = (d: string): string[] => readdirSync(d, { withFileTypes: true })
      .flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : [join(d, e.name)]));
    const RE = /option:packages|emit-options|pi[._-]?packages|\[\[pi\./i;
    const hits = roots.flatMap(files)
      .filter((p) => RE.test(readFileSync(p, 'utf8')))
      .map((p) => p.slice(ROOT.length + 1));
    expect(hits).toEqual([]);
  });
});
