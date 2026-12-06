// ISOLATED coverage of packages/emitter-pi/src/hooks.ts.
// Pattern: packages/emitter-claude-code/test/emit.test.ts §7 (hooks block) — minimal `Setup`s
// built in memory through the `parse*` functions of @jbr589/core.
//
// Test file dedicated to hooks (`agents.test.ts` covers agents, separately).
//
// This test covers emission through `targets: ["pi"]` hooks built in memory.
import { describe, test, expect } from 'bun:test';
import { dirname, join } from 'node:path';
import { parseHook, parsePolicy, HOOK_EVENT_ORDER, type Setup, type Hook } from '@jbr589/core';
import { emitPiHooks, HOOK_TOKENS } from '../src/hooks';

// emitPiHooks never consults `policy` (no model/effort in a hook): minimal policy, just to
// satisfy the `Setup` type.
const policy = parsePolicy('default_provider = "x"\n[tiers.x]\nstandard = "m"\n');

/** Minimal Setup, completed by overrides — avoids repeating the 7 fields in every test. */
function setupOf(overrides: Partial<Setup>): Setup {
  return {
    agents: [], commands: [], policy, hooks: [], hookLibs: [], mcp: [], pipelines: [],
    ...overrides,
  };
}

/** Hook `targets: ["pi"]` with a fake `impl` body (never read by `emitPiHooks`, which only
 * copies it over with a header — pattern of `hookPre`/`hookStop` in
 * emitter-claude-code/test/emit.test.ts). */
function piHook(overrides: Partial<Hook> & { toml: string; id: string }): Hook {
  const { toml, id, ...rest } = overrides;
  return {
    ...parseHook(toml, id),
    impl: 'export function evaluate() { return { block: false }; }',
    targets: ['pi'],
    ...rest,
  };
}

// ─── 1. HOOK_TOKENS ────────────────────────────────────────────────────────────
describe('1. HOOK_TOKENS', () => {
  test('contains "hooks" + the SIX event:* tokens (all have a native pi carrier, unlike opencode)', () => {
    expect([...HOOK_TOKENS].sort()).toEqual(
      ['hooks', ...HOOK_EVENT_ORDER.map((ev) => `event:${ev}`)].sort(),
    );
  });
});

// ─── 2. Applicability (targetsPi) ──────────────────────────────────────────────
describe('2. Applicability (targets)', () => {
  test('hook targets: ["pi"] → .mjs AND extension emitted', () => {
    const h = piHook({
      toml: 'id = "guard-write"\ndescription = "d"\nevent = "pre-tool"\nmatch = ["write"]\ncontract = "block-on-exit-2"',
      id: 'guard-write',
    });
    const files = emitPiHooks(setupOf({ hooks: [h] }));
    expect(files.find((f) => f.path === '.pi/magcc-hooks/guard-write.mjs')).toBeDefined();
    expect(files.find((f) => f.path === '.pi/extensions/guard-write/index.ts')).toBeDefined();
  });

  test('hook targets: ["claude-code"] → NO file emitted on the pi side', () => {
    const h = piHook({
      toml: 'id = "claude-only"\ndescription = "d"\nevent = "pre-tool"\nmatch = []\ncontract = "block-on-exit-2"',
      id: 'claude-only',
      targets: ['claude-code'],
    });
    expect(emitPiHooks(setupOf({ hooks: [h] }))).toEqual([]);
  });

  test('hook without "targets" (absent = all targets) → emitted on the pi side', () => {
    const h = piHook({
      toml: 'id = "no-targets"\ndescription = "d"\nevent = "stop"\nmatch = []\ncontract = "block-on-exit-2"',
      id: 'no-targets',
      targets: undefined,
    });
    const files = emitPiHooks(setupOf({ hooks: [h] }));
    expect(files.find((f) => f.path === '.pi/magcc-hooks/no-targets.mjs')).toBeDefined();
  });

  test('setup without any hook applicable to pi → []', () => {
    expect(emitPiHooks(setupOf({}))).toEqual([]);
  });
});

// ─── 3. Canonical .mjs body + generated header ─────────────────────────────────
describe('3. Canonical .mjs body', () => {
  test('.pi/magcc-hooks/<id>.mjs contains the "generated" header (pointing to setup/hooks/impl/<id>.mjs) then the impl body verbatim', () => {
    const h = piHook({
      toml: 'id = "guard-write"\ndescription = "d"\nevent = "pre-tool"\nmatch = ["write"]\ncontract = "block-on-exit-2"',
      id: 'guard-write',
    });
    const files = emitPiHooks(setupOf({ hooks: [h] }));
    const mjs = files.find((f) => f.path === '.pi/magcc-hooks/guard-write.mjs')!;
    expect(mjs.contents).toContain(
      '// Generated from setup/hooks/impl/guard-write.mjs — do not edit by hand.',
    );
    expect(mjs.contents).toContain('export function evaluate()');
  });
});

// ─── 4. Extension wrapper: path + header + pi event ─────────────────────────────
describe('4. Extension wrapper', () => {
  test('path ".pi/extensions/<id>/index.ts" + header pointing to "setup/hooks/<id>.toml"', () => {
    const h = piHook({
      toml: 'id = "guard-write"\ndescription = "d"\nevent = "pre-tool"\nmatch = []\ncontract = "block-on-exit-2"',
      id: 'guard-write',
    });
    const [, ext] = emitPiHooks(setupOf({ hooks: [h] }));
    expect(ext!.path).toBe('.pi/extensions/guard-write/index.ts');
    expect(ext!.contents).toContain(
      '// Generated from setup/hooks/guard-write.toml — do not edit by hand.',
    );
  });

  const EVENT_TABLE: Array<[string, string, string]> = [
    ['session-start', 'session_start', 'sess-start-hook'],
    ['prompt-submit', 'before_agent_start', 'prompt-hook'],
    ['pre-tool', 'tool_call', 'pre-tool-hook'],
    ['post-tool', 'tool_result', 'post-tool-hook'],
    ['stop', 'agent_settled', 'stop-hook'],
    ['session-end', 'session_shutdown', 'session-end-hook'],
  ];

  for (const [neutral, piEvent, id] of EVENT_TABLE) {
    test(`event "${neutral}" -> pi.on("${piEvent}", ...)`, () => {
      const h = piHook({
        toml: `id = "${id}"\ndescription = "d"\nevent = "${neutral}"\nmatch = []\ncontract = "block-on-exit-2"`,
        id,
      });
      const [, ext] = emitPiHooks(setupOf({ hooks: [h] }));
      expect(ext!.contents).toContain(`pi.on(${JSON.stringify(piEvent)}`);
    });
  }
});

// ─── 5. Verdict per event: the mechanism pi ACTUALLY consults ───────────────────
describe('5. Verdict per event (real block vs. best-effort)', () => {
  test('pre-tool (tool_call): the ONLY case of a real block -> return { block: true, reason }', () => {
    const h = piHook({
      toml: 'id = "guard-write"\ndescription = "d"\nevent = "pre-tool"\nmatch = []\ncontract = "block-on-exit-2"',
      id: 'guard-write',
    });
    const [, ext] = emitPiHooks(setupOf({ hooks: [h] }));
    expect(ext!.contents).toContain('return { block: true, reason:');
    expect(ext!.contents).not.toContain('throw new Error');
  });

  test('post-tool (tool_result): action already executed -> patch { isError: true, content: [...] }, never a block', () => {
    const h = piHook({
      toml: 'id = "post-hook"\ndescription = "d"\nevent = "post-tool"\nmatch = []\ncontract = "block-on-exit-2"',
      id: 'post-hook',
    });
    const [, ext] = emitPiHooks(setupOf({ hooks: [h] }));
    expect(ext!.contents).toContain('isError: true');
    expect(ext!.contents).not.toContain('block: true');
  });

  test('prompt-submit (before_agent_start): no "block" field in BeforeAgentStartEventResult -> visible message only', () => {
    const h = piHook({
      toml: 'id = "prompt-hook"\ndescription = "d"\nevent = "prompt-submit"\nmatch = []\ncontract = "block-on-exit-2"',
      id: 'prompt-hook',
    });
    const [, ext] = emitPiHooks(setupOf({ hooks: [h] }));
    expect(ext!.contents).toContain('display: true');
    expect(ext!.contents).not.toContain('block: true');
  });

  for (const [neutral, id] of [['session-start', 'sess-hook'], ['stop', 'stop-hook'], ['session-end', 'end-hook']] as const) {
    test(`${neutral}: return value ignored by runner.js::emit() -> throw (logged as an ExtensionError, not a real block)`, () => {
      const h = piHook({
        toml: `id = "${id}"\ndescription = "d"\nevent = "${neutral}"\nmatch = []\ncontract = "block-on-exit-2"`,
        id,
      });
      const [, ext] = emitPiHooks(setupOf({ hooks: [h] }));
      expect(ext!.contents).toContain('throw new Error(');
      expect(ext!.contents).not.toContain('block: true');
    });
  }
});

// ─── 6. match -> pi tools (piMatchTools) ───────────────────────────────────────
describe('6. neutral match -> real pi tools', () => {
  test('["write","edit"] -> MATCH_TOOLS = new Set(["edit","write"]) (deduplicated + alphabetical sort)', () => {
    const h = piHook({
      toml: 'id = "guard-write"\ndescription = "d"\nevent = "pre-tool"\nmatch = ["write", "edit"]\ncontract = "block-on-exit-2"',
      id: 'guard-write',
    });
    const [, ext] = emitPiHooks(setupOf({ hooks: [h] }));
    expect(ext!.contents).toContain('const MATCH_TOOLS = new Set(["edit", "write"])');
  });

  test('["search"] -> ["find","grep"] (a neutral capability may cover several real pi tools)', () => {
    const h = piHook({
      toml: 'id = "guard-search"\ndescription = "d"\nevent = "post-tool"\nmatch = ["search"]\ncontract = "block-on-exit-2"',
      id: 'guard-search',
    });
    const [, ext] = emitPiHooks(setupOf({ hooks: [h] }));
    expect(ext!.contents).toContain('const MATCH_TOOLS = new Set(["find", "grep"])');
  });

  test('["web"] (no native pi tool): literal PASSTHROUGH -- never a generic catch-all (known pitfall)', () => {
    const h = piHook({
      toml: 'id = "guard-web"\ndescription = "d"\nevent = "pre-tool"\nmatch = ["web"]\ncontract = "block-on-exit-2"',
      id: 'guard-web',
    });
    const [, ext] = emitPiHooks(setupOf({ hooks: [h] }));
    // "web" passes as is: it will NEVER match a real event.toolName ("read"|"bash"|
    // "edit"|"write"|"grep"|"find"|"ls"), hence never an accidental match-all.
    expect(ext!.contents).toContain('const MATCH_TOOLS = new Set(["web"])');
  });

  test('match: [] -> empty MATCH_TOOLS -> NO filter (same convention as Claude Code/opencode)', () => {
    const h = piHook({
      toml: 'id = "guard-all"\ndescription = "d"\nevent = "pre-tool"\nmatch = []\ncontract = "block-on-exit-2"',
      id: 'guard-all',
    });
    const [, ext] = emitPiHooks(setupOf({ hooks: [h] }));
    expect(ext!.contents).toContain('const MATCH_TOOLS = new Set([])');
  });
});

// ─── 7. hookLibs: verbatim, no header, sorted by name ──────────────────────────
describe('7. hookLibs', () => {
  test('emitted under .pi/magcc-hooks/lib/<name>, VERBATIM content (no generated header)', () => {
    const h = piHook({
      toml: 'id = "guard-write"\ndescription = "d"\nevent = "pre-tool"\nmatch = []\ncontract = "block-on-exit-2"',
      id: 'guard-write',
    });
    const files = emitPiHooks(setupOf({
      hooks: [h],
      hookLibs: [{ name: 'session-key.mjs', contents: 'export const x = 1;\n' }],
    }));
    const lib = files.find((f) => f.path === '.pi/magcc-hooks/lib/session-key.mjs');
    expect(lib).toBeDefined();
    expect(lib!.contents).toBe('export const x = 1;\n');
  });

  test('without a hook applicable to pi -> no lib emitted (no orphan file)', () => {
    const files = emitPiHooks(setupOf({
      hookLibs: [{ name: 'session-key.mjs', contents: 'export const x = 1;\n' }],
    }));
    expect(files).toEqual([]);
  });
});

// ─── 8. Determinism ─────────────────────────────────────────────────────────────
describe('8. Determinism', () => {
  test('hooks emitted grouped by HOOK_EVENT_ORDER then sorted by id (independent of the input order)', () => {
    const stopHook = piHook({
      toml: 'id = "z-stop"\ndescription = "d"\nevent = "stop"\nmatch = []\ncontract = "block-on-exit-2"',
      id: 'z-stop',
    });
    const preHookB = piHook({
      toml: 'id = "b-pre"\ndescription = "d"\nevent = "pre-tool"\nmatch = []\ncontract = "block-on-exit-2"',
      id: 'b-pre',
    });
    const preHookA = piHook({
      toml: 'id = "a-pre"\ndescription = "d"\nevent = "pre-tool"\nmatch = []\ncontract = "block-on-exit-2"',
      id: 'a-pre',
    });
    const files = emitPiHooks(setupOf({ hooks: [stopHook, preHookB, preHookA] }));
    const mjsPaths = files.filter((f) => f.path.startsWith('.pi/magcc-hooks/') && f.path.endsWith('.mjs'))
      .map((f) => f.path);
    // pre-tool (a-pre, b-pre) before stop (z-stop): HOOK_EVENT_ORDER, NOT the input order.
    expect(mjsPaths).toEqual(['.pi/magcc-hooks/a-pre.mjs', '.pi/magcc-hooks/b-pre.mjs', '.pi/magcc-hooks/z-stop.mjs']);
  });

  test('two consecutive emitPiHooks() calls on the same Setup -> IDENTICAL contents', () => {
    const h = piHook({
      toml: 'id = "det-hook"\ndescription = "d"\nevent = "pre-tool"\nmatch = ["write", "edit"]\ncontract = "block-on-exit-2"',
      id: 'det-hook',
    });
    const setup = setupOf({ hooks: [h] });
    const run1 = emitPiHooks(setup);
    const run2 = emitPiHooks(setup);
    expect(run1).toEqual(run2);
  });
});

// ─── 9. Derived GUARD (.pi/magcc-hooks/, not .pi/hooks/) ───
describe('9. GUARD derived from the path actually emitted', () => {
  test('the GUARD computed in the wrapper points, through relative join/".." segments, to the .mjs actually emitted for the same id', () => {
    const h = piHook({
      toml: 'id = "guard-derive"\ndescription = "d"\nevent = "pre-tool"\nmatch = []\ncontract = "block-on-exit-2"',
      id: 'guard-derive',
    });
    const files = emitPiHooks(setupOf({ hooks: [h] }));
    const ext = files.find((f) => f.path === '.pi/extensions/guard-derive/index.ts')!;
    const mjs = files.find((f) => f.path.endsWith('/guard-derive.mjs'))!;

    // Extracts the "const GUARD = join(HERE, ...)" line from the EMITTED wrapper (not a
    // hand-copied string: if `hooks.ts` changes the number of ".." or the directory name,
    // this test detects it by re-resolving the path, not by comparing two frozen literals).
    const guardLine = ext.contents.split('\n').find((l) => l.trimStart().startsWith('const GUARD ='));
    expect(guardLine).toBeDefined();
    const args = guardLine!.match(/join\(HERE, (.+)\)$/)?.[1];
    expect(args).toBeDefined();
    const joinArgs = JSON.parse(`[${args}]`) as string[];

    // HERE = dirname(<emitted path of the wrapper>), under a shared simulated root -- the same
    // `join`/`dirname` function (node:path) as the runtime body, not a reimplementation.
    const ROOT = '/repo';
    const HERE = dirname(join(ROOT, ext.path));
    const resolvedGuard = join(HERE, ...joinArgs);
    expect(resolvedGuard).toBe(join(ROOT, mjs.path));
  });
});
