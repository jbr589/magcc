// ISOLATED coverage of packages/emitter-pi/src/index.ts (the whole of piEmitter). Pattern:
// packages/emitter-claude-code/test/emit.test.ts — minimal `Setup`s built in memory through
// the `parse*` functions of @jbr589/core, MANUAL spy on `console.warn` (the `spyOn` of
// bun:test proved unreliable when run sequentially, see the parse-lossy-validation and
// slash-commands tests in packages/cli/test).
//
// `hooks.test.ts`/`agents.test.ts` already cover `emitPiHooks`/`emitPiAgents` IN
// ISOLATION (direct import from `../src/hooks`/`../src/agents`). This file targets the
// `piEmitter` layer itself: commands (never tested elsewhere), `capabilities()`,
// tier-1 memory, the AGENTS.md/CLAUDE.md non-regression, and determinism at the level of
// the public entry point (aggregation of commands+memory+hooks+agents).
import { describe, test, expect } from 'bun:test';
import {
  parseAgent, parseCommand, parseHook, parsePolicy, HOOK_EVENT_ORDER,
  type Setup, type Hook, type Guardrail, type Memory,
} from '@jbr589/core';
import { piEmitter } from '../src/index';

function spyOnWarn() {
  const calls: string[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => { calls.push(a.map(String).join(' ')); };
  return { calls, restore: () => { console.warn = orig; } };
}

// Policy modelled on setup/model-policy.toml (provider "deepseek", PROVIDER of ./index.ts).
const policy = parsePolicy(`
default_provider = "deepseek"
[tiers.deepseek]
fast = "deepseek-v4-flash"
standard = "deepseek-v4-pro"
[efforts.deepseek]
standard = "high"
deep = "xhigh"
[fallbacks.deepseek]
deep = "standard"
`);

/** Minimal Setup, completed by overrides — avoids repeating the 7 fields in every test. */
function setupOf(overrides: Partial<Setup>): Setup {
  return {
    agents: [], commands: [], policy, hooks: [], hookLibs: [], mcp: [], pipelines: [],
    ...overrides,
  };
}

// ─── 1. Commands: argument-hint, native default, unknown token, 0/1/n args ───────
describe('1. Commands', () => {
  test('0 args → no argument-hint line in the frontmatter', () => {
    const c = parseCommand(`---
id: zero-arg
description: "d"
args: []
---
Body without arg.`, 'zero-arg');
    const [f] = piEmitter.emit(setupOf({ commands: [c] }));
    expect(f.contents).not.toContain('argument-hint');
  });

  test('1 required arg → argument-hint: "<name>"', () => {
    const c = parseCommand(`---
id: one-arg
description: "d"
args:
  - { name: query, required: true }
---
Search {{query}}.`, 'one-arg');
    const [f] = piEmitter.emit(setupOf({ commands: [c] }));
    expect(f.contents).toContain('argument-hint: "<query>"');
  });

  test('n args (required + optional) → argument-hint in declared order, "<a> [b]"', () => {
    const c = parseCommand(`---
id: n-args
description: "d"
args:
  - { name: a, required: true }
  - { name: b, required: false }
---
Combine {{a}} et {{b}}.`, 'n-args');
    const [f] = piEmitter.emit(setupOf({ commands: [c] }));
    expect(f.contents).toContain('argument-hint: "<a> [b]"');
  });

  test('a single arg with a default → ${ARGUMENTS:-default} (native substitution, NOT $1), NO loss WARN', () => {
    const c = parseCommand(`---
id: single-default
description: "d"
args:
  - { name: scope, required: false, default: "module" }
---
Utilise {{scope}}.`, 'single-default');
    const warn = spyOnWarn();
    const [f] = piEmitter.emit(setupOf({ commands: [c] }));
    warn.restore();
    expect(f.contents).toContain('Utilise ${ARGUMENTS:-module}.');
    expect(warn.calls.length).toBe(0);
  });

  test('positional arg (n args) with a default → ${1:-default} (NOT ${ARGUMENTS:-…}), NO loss WARN', () => {
    const c = parseCommand(`---
id: positional-default
description: "d"
args:
  - { name: scope, required: false, default: "module" }
  - { name: extra, required: true }
---
Utilise {{scope}} et {{extra}}.`, 'positional-default');
    const warn = spyOnWarn();
    const [f] = piEmitter.emit(setupOf({ commands: [c] }));
    warn.restore();
    expect(f.contents).toContain('Utilise ${1:-module} et $2.');
    expect(warn.calls.length).toBe(0);
  });

  test('unknown {{token}} (absent from "args") → left intact, never substituted', () => {
    const c = parseCommand(`---
id: unknown-token
description: "d"
args:
  - { name: query, required: true }
---
Cherche {{query}} dans {{scope}}.`, 'unknown-token');
    const [f] = piEmitter.emit(setupOf({ commands: [c] }));
    expect(f.contents).toContain('Cherche $ARGUMENTS dans {{scope}}.');
  });

  test('generated header pointing to setup/commands/<id>.md present', () => {
    const c = parseCommand(`---
id: header-cmd
description: "d"
args: []
---
Body.`, 'header-cmd');
    const [f] = piEmitter.emit(setupOf({ commands: [c] }));
    expect(f.path).toBe('.pi/prompts/header-cmd.md');
    expect(f.contents).toContain(
      '<!-- Generated from setup/commands/header-cmd.md — do not edit by hand. -->',
    );
  });
});

// ─── 2. Lossy commands: tier/effort/capabilities with no carrier ─────────────────
describe('2. Lossy commands (warnCommandUnsupportedFields)', () => {
  test('command "tier: deep" → verbatim WARN naming "tier", no model/effort in the output', () => {
    const c = parseCommand(`---
id: deep-cmd
description: "d"
tier: deep
args: []
---
Body.`, 'deep-cmd');
    const warn = spyOnWarn();
    const [f] = piEmitter.emit(setupOf({ commands: [c], policy }));
    warn.restore();
    expect(warn.calls).toContain(
      'WARN: target "pi": command "deep-cmd" carries tier/effort with no equivalent in a ' +
      'prompt template → loss (no model/effort/tool allowlist can be pinned in a pure ' +
      'text expansion; rendered for AGENTS, never for a command).',
    );
    expect(f.contents).not.toContain('model:');
    expect(f.contents).not.toContain('effort:');
  });

  test('command "capabilities: [read, shell]" (tier absent) → verbatim WARN naming "capabilities" only', () => {
    const c = parseCommand(`---
id: cap-cmd
description: "d"
capabilities: [read, shell]
args: []
---
Body.`, 'cap-cmd');
    const warn = spyOnWarn();
    piEmitter.emit(setupOf({ commands: [c], policy }));
    warn.restore();
    expect(warn.calls).toContain(
      'WARN: target "pi": command "cap-cmd" carries capabilities with no equivalent in a ' +
      'prompt template → loss (no model/effort/tool allowlist can be pinned in a pure ' +
      'text expansion; rendered for AGENTS, never for a command).',
    );
  });

  test('command "tier: inherit" (without capabilities) → NO WARN (inherit = no loss)', () => {
    const c = parseCommand(`---
id: inherit-cmd
description: "d"
tier: inherit
args: []
---
Body.`, 'inherit-cmd');
    const warn = spyOnWarn();
    piEmitter.emit(setupOf({ commands: [c], policy }));
    warn.restore();
    expect(warn.calls.length).toBe(0);
  });

  test('plain command (none of these 3 fields) → NO WARN', () => {
    const c = parseCommand(`---
id: plain-cmd
description: "d"
args: []
---
Body.`, 'plain-cmd');
    const warn = spyOnWarn();
    piEmitter.emit(setupOf({ commands: [c], policy }));
    warn.restore();
    expect(warn.calls.length).toBe(0);
  });
});

// ─── 3. Agents (via piEmitter) ────────────────────────────────────────────────
describe('3. Agents', () => {
  test('read-only agent (access.write=[] and edit=[]) → restricted allowlist WITHOUT write/edit, "bash" (shell) kept', () => {
    const a = parseAgent(`---
id: readonly-agent
description: "d"
tier: standard
capabilities: [read, write, edit, shell]
access:
  write: []
  edit: []
---
Readonly body.`, 'readonly-agent');
    const [f] = piEmitter.emit(setupOf({ agents: [a], policy }));
    expect(f.contents).toContain('tools: read, bash');
    expect(f.contents).not.toContain('write');
    expect(f.contents).not.toContain('edit,');
  });

  test('tier "inherit" → NO model pin ("model:" field absent)', () => {
    const a = parseAgent(`---
id: inherit-agent
description: "d"
tier: inherit
capabilities: [read]
---
Body.`, 'inherit-agent');
    const [f] = piEmitter.emit(setupOf({ agents: [a], policy }));
    expect(f.contents).not.toContain('model:');
  });

  test('effort resolved from the policy (tier "standard" → policy default "high") when nothing is declared on the agent', () => {
    const a = parseAgent(`---
id: policy-effort-agent
description: "d"
tier: standard
capabilities: [read]
---
Body.`, 'policy-effort-agent');
    const [f] = piEmitter.emit(setupOf({ agents: [a], policy }));
    expect(f.contents).toContain('thinking: high');
  });

  test('effort DECLARED on the agent ("low") OVERRIDES the policy default ("high") for the same tier', () => {
    const a = parseAgent(`---
id: declared-effort-agent
description: "d"
tier: standard
effort: low
capabilities: [read]
---
Body.`, 'declared-effort-agent');
    const [f] = piEmitter.emit(setupOf({ agents: [a], policy }));
    expect(f.contents).toContain('thinking: low');
    expect(f.contents).not.toContain('thinking: high');
  });

  test('effort DECLARED "inherit" OVERRIDES the policy default → NO "thinking:" field', () => {
    const a = parseAgent(`---
id: cancel-effort-agent
description: "d"
tier: standard
effort: inherit
capabilities: [read]
---
Body.`, 'cancel-effort-agent');
    const [f] = piEmitter.emit(setupOf({ agents: [a], policy }));
    expect(f.contents).toContain('model: deepseek-v4-pro');
    expect(f.contents).not.toContain('thinking:');
  });

  test('fine-grained path scope (access.write=["src/**"]) → dedicated WARN + "access:path-scope" token ABSENT from capabilities()', () => {
    const a = parseAgent(`---
id: fine-scope-agent
description: "d"
tier: standard
capabilities: [read, write]
access:
  write: ["src/**"]
  edit: []
---
Body.`, 'fine-scope-agent');
    const warn = spyOnWarn();
    piEmitter.emit(setupOf({ agents: [a], policy }));
    warn.restore();
    expect(warn.calls.some((c) =>
      c.includes('target "pi"') && c.includes('agent "fine-scope-agent"')
      && c.includes('narrow path scope'),
    )).toBe(true);
    expect(piEmitter.capabilities().has('access:path-scope')).toBe(false);
  });
});

/** Hook `targets: ["pi"]` with a fake `impl` body (only ever read to be copied over
 * with a header) — pattern of `piHook` in `hooks.test.ts`. */
function piHook(overrides: Partial<Hook> & { toml: string; id: string }): Hook {
  const { toml, id, ...rest } = overrides;
  return {
    ...parseHook(toml, id),
    impl: 'export function evaluate() { return { block: false }; }',
    targets: ['pi'],
    ...rest,
  };
}

// ─── 4. Hooks (via piEmitter) ─────────────────────────────────────────────────
describe('4. Hooks', () => {
  test('hook targets: ["pi"] → emitted (.mjs + extension) via piEmitter.emit', () => {
    const h = piHook({
      toml: 'id = "guard-write"\ndescription = "d"\nevent = "pre-tool"\nmatch = ["write"]\ncontract = "block-on-exit-2"',
      id: 'guard-write',
    });
    const files = piEmitter.emit(setupOf({ hooks: [h] }));
    expect(files.find((f) => f.path === '.pi/magcc-hooks/guard-write.mjs')).toBeDefined();
    expect(files.find((f) => f.path === '.pi/extensions/guard-write/index.ts')).toBeDefined();
  });

  test('hook targets: ["claude-code"] → NO file on the pi side (neither .mjs nor extension)', () => {
    const h = piHook({
      toml: 'id = "claude-only"\ndescription = "d"\nevent = "pre-tool"\nmatch = []\ncontract = "block-on-exit-2"',
      id: 'claude-only',
      targets: ['claude-code'],
    });
    const files = piEmitter.emit(setupOf({ hooks: [h] }));
    expect(files.find((f) => f.path.startsWith('.pi/magcc-hooks/'))).toBeUndefined();
    expect(files.find((f) => f.path.startsWith('.pi/extensions/claude-only'))).toBeUndefined();
  });

  test('match ["write","edit"] → translated to MATCH_TOOLS = new Set(["edit", "write"]) in the extension', () => {
    const h = piHook({
      toml: 'id = "guard-write"\ndescription = "d"\nevent = "pre-tool"\nmatch = ["write", "edit"]\ncontract = "block-on-exit-2"',
      id: 'guard-write',
    });
    const files = piEmitter.emit(setupOf({ hooks: [h] }));
    const ext = files.find((f) => f.path === '.pi/extensions/guard-write/index.ts')!;
    expect(ext.contents).toContain('const MATCH_TOOLS = new Set(["edit", "write"])');
  });

  test('capabilities() contains "hooks" + the SIX event:* tokens (all have a native pi carrier)', () => {
    const caps = piEmitter.capabilities();
    expect(caps.has('hooks')).toBe(true);
    for (const ev of HOOK_EVENT_ORDER) expect(caps.has(`event:${ev}`)).toBe(true);
  });

  test('.pi/magcc-hooks/<id>.mjs prefixed with the "generated" header', () => {
    const h = piHook({
      toml: 'id = "guard-write"\ndescription = "d"\nevent = "pre-tool"\nmatch = []\ncontract = "block-on-exit-2"',
      id: 'guard-write',
    });
    const files = piEmitter.emit(setupOf({ hooks: [h] }));
    const mjs = files.find((f) => f.path === '.pi/magcc-hooks/guard-write.mjs')!;
    expect(mjs.contents.startsWith(
      '// Generated from setup/hooks/impl/guard-write.mjs — do not edit by hand.',
    )).toBe(true);
  });

  test('hookLibs emitted under .pi/magcc-hooks/lib/<name>, WITHOUT a generated header (verbatim content)', () => {
    const h = piHook({
      toml: 'id = "guard-write"\ndescription = "d"\nevent = "pre-tool"\nmatch = []\ncontract = "block-on-exit-2"',
      id: 'guard-write',
    });
    const files = piEmitter.emit(setupOf({
      hooks: [h],
      hookLibs: [{ name: 'session-key.mjs', contents: 'export const x = 1;\n' }],
    }));
    const lib = files.find((f) => f.path === '.pi/magcc-hooks/lib/session-key.mjs');
    expect(lib).toBeDefined();
    expect(lib!.contents).toBe('export const x = 1;\n');
    expect(lib!.contents).not.toContain('Generated');
  });
});

// ─── 5. Tier-1 memory (guardrails → .pi/APPEND_SYSTEM.md) ──────────────────────
describe('5. Tier-1 memory', () => {
  test('guardrails SORTED by id (reversed input order) + severity/applies_to annotation rendered', () => {
    const gA: Guardrail = {
      id: 'a-first',
      title: 'First',
      severity: 'important',
      applies_to: ['packages/core/**'],
      body: 'Body A.',
    };
    const gZ: Guardrail = { id: 'z-last', title: 'Last', severity: 'critical', body: 'Body Z.' };
    const memory: Memory = { guardrails: [gZ, gA] };
    const files = piEmitter.emit(setupOf({ memory }));
    const appendSystem = files.find((f) => f.path === '.pi/APPEND_SYSTEM.md')!;
    expect(appendSystem).toBeDefined();
    expect(appendSystem.contents).toContain('Generated from setup/memory/guardrails/');
    expect(appendSystem.contents).toContain('## First');
    expect(appendSystem.contents).toContain('> severity: important · applies_to: packages/core/**');
    expect(appendSystem.contents).toContain('## Last');
    // "a-first" (severity important) appears BEFORE "z-last" (severity critical): sorted
    // by id, not by severity, not by input order (declared [z, a] above).
    expect(appendSystem.contents.indexOf('## First')).toBeLessThan(appendSystem.contents.indexOf('## Last'));
  });

  test('memory absent → NO .pi/APPEND_SYSTEM.md', () => {
    const files = piEmitter.emit(setupOf({}));
    expect(files.find((f) => f.path === '.pi/APPEND_SYSTEM.md')).toBeUndefined();
  });

  test('memory.guardrails = [] (no guardrail) → NO .pi/APPEND_SYSTEM.md', () => {
    const files = piEmitter.emit(setupOf({ memory: { guardrails: [] } }));
    expect(files.find((f) => f.path === '.pi/APPEND_SYSTEM.md')).toBeUndefined();
  });

  test('non-regression: piEmitter NEVER emits "AGENTS.md" nor "CLAUDE.md" (hard collision with the other two targets)', () => {
    const guardrail: Guardrail = { id: 'no-secrets', title: 'No secrets', severity: 'critical', body: 'Never commit a secret.' };
    const a = parseAgent(`---
id: some-agent
description: "d"
tier: standard
capabilities: [read]
---
Body.`, 'some-agent');
    const c = parseCommand(`---
id: some-cmd
description: "d"
args: []
---
Body.`, 'some-cmd');
    const h = piHook({
      toml: 'id = "some-hook"\ndescription = "d"\nevent = "pre-tool"\nmatch = []\ncontract = "block-on-exit-2"',
      id: 'some-hook',
    });
    const files = piEmitter.emit(setupOf({
      agents: [a], commands: [c], hooks: [h], memory: { guardrails: [guardrail] }, policy,
    }));
    expect(files.find((f) => f.path === 'AGENTS.md')).toBeUndefined();
    expect(files.find((f) => f.path === 'CLAUDE.md')).toBeUndefined();
  });
});

// ─── 6. Determinism (the whole of piEmitter.emit) ─────────────────────────────
describe('6. Determinism', () => {
  test('two consecutive emit() calls on the same Setup → IDENTICAL contents', () => {
    const a = parseAgent(`---
id: det-agent
description: "d"
tier: standard
capabilities: [read, write]
access:
  write: []
  edit: []
---
Body.`, 'det-agent');
    const c = parseCommand(`---
id: det-cmd
description: "d"
args:
  - { name: x, required: true, default: "y" }
---
Utilise {{x}}.`, 'det-cmd');
    const h = piHook({
      toml: 'id = "det-hook"\ndescription = "d"\nevent = "pre-tool"\nmatch = ["write"]\ncontract = "block-on-exit-2"',
      id: 'det-hook',
    });
    const guardrail: Guardrail = { id: 'g1', severity: 'info', body: 'Body.' };
    const setup = setupOf({
      agents: [a], commands: [c], hooks: [h], memory: { guardrails: [guardrail] }, policy,
    });
    const run1 = piEmitter.emit(setup);
    const run2 = piEmitter.emit(setup);
    expect(run1).toEqual(run2);
  });

  test('the order of emitted files does not depend on the input order (agents/commands/hooks permuted)', () => {
    const a1 = parseAgent(`---
id: agent-b
description: "d"
tier: standard
capabilities: [read]
---
B.`, 'agent-b');
    const a2 = parseAgent(`---
id: agent-a
description: "d"
tier: standard
capabilities: [read]
---
A.`, 'agent-a');
    const setupInOrder = setupOf({ agents: [a2, a1], policy });
    const setupReversed = setupOf({ agents: [a1, a2], policy });
    const filesInOrder = piEmitter.emit(setupInOrder).map((f) => f.path);
    const filesReversed = piEmitter.emit(setupReversed).map((f) => f.path);
    expect(filesInOrder).toEqual(filesReversed);
    expect(filesInOrder).toEqual([
      '.pi/agents/agent-a.md', '.pi/agents/agent-b.md', '.pi/extensions/magcc-subagents/index.ts',
    ]);
  });
});

// ─── 6bis. `.pi/settings.json`: `packages` emission option ───────────────────────────────
// The setting is an emission option (token `option:packages`), never a constant of the
// emitter: without an option, no file; with an option, a bare JSON (no "generated" header,
// same pattern as `.claude/settings.json`) whose values are the ones supplied. Detailed
// cases: `packages-option.test.ts`.
describe('6bis. .pi/settings.json (packages emission option)', () => {
  const FAKE = 'git:example.invalid/suite@v0.0.0';

  test('without an option: never emitted, even on an empty setup', () => {
    const files = piEmitter.emit(setupOf({}));
    expect(files.find((f) => f.path === '.pi/settings.json')).toBeUndefined();
  });

  test('with an option: supplied delta entry, bare JSON without a "generated" header', () => {
    const packages = [{ source: FAKE, autoload: false, extensions: ['+extensions/a/index.ts'] }];
    const files = piEmitter.emit(setupOf({}), { packages });
    const settings = files.find((f) => f.path === '.pi/settings.json')!;
    expect(settings.contents).toBe(`${JSON.stringify({ packages }, null, 2)}\n`);
    expect(settings.contents).not.toContain('Generated');
    expect(settings.contents.startsWith('{')).toBe(true);
  });

  test('capabilities() declares option:packages (explicit lossy)', () => {
    expect(piEmitter.capabilities().has('option:packages')).toBe(true);
  });
});

// ─── 7. Non-regression: no path under .pi/hooks/ nor .pi/tools/ ───────────────
// Finding: `.pi/hooks/` makes pi believe that a remnant of its old hooks system is left
// (blocking warning at interactive start-up, migrations.js checkDeprecatedExtensionDirs);
// `.pi/tools/` is the other deprecated name observed on the same mechanism. This test keeps
// either from coming back, whatever the content of the setup (hooks + hookLibs + agents +
// commands, everything piEmitter knows how to emit).
describe('7. Non-regression .pi/hooks/ and .pi/tools/', () => {
  test('no file emitted by piEmitter has a path starting with ".pi/hooks/" nor ".pi/tools/"', () => {
    const a = parseAgent(`---
id: full-agent
description: "d"
tier: standard
capabilities: [read]
---
Body.`, 'full-agent');
    const c = parseCommand(`---
id: full-cmd
description: "d"
args: []
---
Body.`, 'full-cmd');
    const h = piHook({
      toml: 'id = "full-hook"\ndescription = "d"\nevent = "pre-tool"\nmatch = ["write"]\ncontract = "block-on-exit-2"',
      id: 'full-hook',
    });
    const guardrail: Guardrail = { id: 'g1', severity: 'info', body: 'Body.' };
    const files = piEmitter.emit(setupOf({
      agents: [a],
      commands: [c],
      hooks: [h],
      hookLibs: [{ name: 'session-key.mjs', contents: 'export const x = 1;\n' }],
      memory: { guardrails: [guardrail] },
      policy,
    }));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      expect(f.path.startsWith('.pi/hooks/')).toBe(false);
      expect(f.path.startsWith('.pi/tools/')).toBe(false);
    }
  });
});
