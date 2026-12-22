// ISOLATED coverage of the Claude Code emitter (packages/emitter-claude-code/src/index.ts).
// Targets the IR→output TRANSLATION layer on the paths that `bun run check`
// (golden file on the repository's real setup) does NOT exercise: edge cases and
// lossy/WARN paths. Does not re-test the re-emission of the real setup (already covered by check).
//
// Input pattern: minimal Setups built in memory through the `parse*` functions of
// @jbr589/core (see packages/cli/test/parse-lossy-validation.test.ts). WARNs are captured
// with the MANUAL spy (bun:test's spyOn(console,'warn') proved unreliable
// when run sequentially — see parse-lossy-validation.test.ts:16, slash-commands.test.ts:27).
import { describe, test, expect } from 'bun:test';
import {
  parseAgent, parseCommand, parseHook, parsePolicy,
  type Setup, type Hook, type Guardrail, type Memory,
} from '@jbr589/core';
import { claudeEmitter, claudeMatcher } from '@jbr589/emitter-claude-code';

test('ask-user is a hook-only matcher for AskUserQuestion', () => {
  expect(claudeMatcher(['ask-user'])).toBe('AskUserQuestion');
  expect(claudeEmitter.capabilities().has('hook:match:ask-user')).toBe(true);
});

function spyOnWarn() {
  const calls: string[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => { calls.push(a.map(String).join(' ')); };
  return { calls, restore: () => { console.warn = orig; } };
}

const policy = parsePolicy(`
default_provider = "anthropic"
[tiers.anthropic]
standard = "claude-sonnet-5"
`);

// Policy with a default effort per tier (§5.1) — distinct from `policy` (no
// `efforts` table) so as not to change the behaviour of tests 1-10 above.
const policyWithEfforts = parsePolicy(`
default_provider = "anthropic"
[tiers.anthropic]
standard = "claude-sonnet-5"
deep = "claude-opus-4-8"
[efforts.anthropic]
standard = "high"
deep = "xhigh"
`);

// Policy with the 4th rung `apex` (§5) — modelled on
// `policyWithEfforts` + a direct `apex` entry (no fallback hop to
// exercise here: the fallback semantics themselves are already pinned on the core side,
// `packages/core/test/effort.test.ts`). Serves ONLY to pin the rendering of
// `alias()` + `resolveEffort` for this tier on the Claude Code side.
const policyWithApex = parsePolicy(`
default_provider = "anthropic"
[tiers.anthropic]
standard = "claude-sonnet-5"
deep = "claude-opus-4-8"
apex = "claude-fable-5"
[efforts.anthropic]
standard = "high"
deep = "xhigh"
apex = "xhigh"
`);

/** Minimal setup, completed by overrides — avoids repeating the 7 fields in every test. */
function setupOf(overrides: Partial<Setup>): Setup {
  return {
    agents: [], commands: [], policy, hooks: [], hookLibs: [], mcp: [], pipelines: [],
    ...overrides,
  };
}

// ─── 1. tier → model (alias) ──────────────────────────────────────────────────
describe('1. tier → model (alias)', () => {
  test('tier "fast" → model: haiku', () => {
    const a = parseAgent(`---
id: fast-agent
description: "d"
tier: fast
capabilities: [read]
---
Body.`, 'fast-agent');
    const [f] = claudeEmitter.emit(setupOf({ agents: [a] }));
    expect(f.contents).toContain('model: haiku');
  });

  test('tier "standard" → model: sonnet', () => {
    const a = parseAgent(`---
id: standard-agent
description: "d"
tier: standard
capabilities: [read]
---
Body.`, 'standard-agent');
    const [f] = claudeEmitter.emit(setupOf({ agents: [a] }));
    expect(f.contents).toContain('model: sonnet');
  });

  test('tier "deep" → model: opus', () => {
    const a = parseAgent(`---
id: deep-agent
description: "d"
tier: deep
capabilities: [read]
---
Body.`, 'deep-agent');
    const [f] = claudeEmitter.emit(setupOf({ agents: [a] }));
    expect(f.contents).toContain('model: opus');
  });

  test('tier "apex" → model: fable (case added to the alias() switch — PITFALL: without it, `default: return null` would make this tier pass for "inherit" and silently drop the "model:" line)', () => {
    const a = parseAgent(`---
id: apex-agent
description: "d"
tier: apex
capabilities: [read]
---
Body.`, 'apex-agent');
    const [f] = claudeEmitter.emit(setupOf({ agents: [a] }));
    expect(f.contents).toContain('model: fable');
  });

  test('tier "inherit" → model field MISSING from the frontmatter (lossless, alias() returns null)', () => {
    const a = parseAgent(`---
id: inherit-agent
description: "d"
tier: inherit
capabilities: [read]
---
Body.`, 'inherit-agent');
    const [f] = claudeEmitter.emit(setupOf({ agents: [a] }));
    expect(f.contents).not.toContain('model:');
  });
});

// ─── 2. capabilities → tools (command, claudeToolsForCapabilities) ───────────
describe('2. capabilities → tools (command)', () => {
  test('command with "mcp:knowledge" + "read" → allowed-tools: Read, mcp__knowledge__*', () => {
    const c = parseCommand(`---
id: search-kb
description: "d"
capabilities: [read, "mcp:knowledge"]
args: []
---
Search the knowledge base.`, 'search-kb');
    const [f] = claudeEmitter.emit(setupOf({ commands: [c] }));
    expect(f.contents).toContain('allowed-tools: Read, mcp__knowledge__*');
  });

  test('command without a capability → no allowed-tools line', () => {
    const c = parseCommand(`---
id: plain-cmd
description: "d"
args: []
---
Does something.`, 'plain-cmd');
    const [f] = claudeEmitter.emit(setupOf({ commands: [c] }));
    expect(f.contents).not.toContain('allowed-tools');
  });
});

// ─── 3. Read-only agent vs full access (tools:) ──────────────────────────────
describe('3. Read-only agent vs full access', () => {
  test('read-only agent with an empty resolved allowlist → tools: floored to Read + explicit WARN, never full access', () => {
    const a = parseAgent(`---
id: write-only
description: "d"
tier: standard
capabilities: [write, edit]
access:
  write: []
  edit: []
---
Body.`, 'write-only');
    const warn = spyOnWarn();
    let f;
    try { [f] = claudeEmitter.emit(setupOf({ agents: [a] })); } finally { warn.restore(); }
    expect(f.contents).toContain('tools: Read\n');
    expect(warn.calls.some((c) => c.includes('"write-only"') && c.includes('floored'))).toBe(true);
  });

  test('read-only agent (access.write=[] and edit=[]) → tools: allowlist WITHOUT Write/Edit, Bash kept', () => {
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
    const [f] = claudeEmitter.emit(setupOf({ agents: [a] }));
    expect(f.contents).toContain('tools: Read, Bash');
    expect(f.contents).not.toContain('Write');
    expect(f.contents).not.toContain('Edit');
  });

  test('full-access agent (no access declared) → no tools: line', () => {
    const a = parseAgent(`---
id: full-agent
description: "d"
tier: standard
capabilities: [read, write, edit, shell]
---
Full-access body.`, 'full-agent');
    const [f] = claudeEmitter.emit(setupOf({ agents: [a] }));
    expect(f.contents).not.toContain('tools:');
  });
});

// ─── 4. Lossy path scope (warnPathScope) ─────────────────────────────────────
describe('4. Lossy path scope (warnPathScope)', () => {
  test('fine-grained access.write (["src/**"]) → WARN "fine-grained path scope" + agent id, and no tools: (scope degraded)', () => {
    const a = parseAgent(`---
id: fine-write-agent
description: "d"
tier: standard
capabilities: [read, write]
access:
  write: ["src/**"]
  edit: []
---
Narrow scope body.`, 'fine-write-agent');
    const warn = spyOnWarn();
    const [f] = claudeEmitter.emit(setupOf({ agents: [a] }));
    warn.restore();
    expect(warn.calls.some((c) =>
      c.includes('narrow path scope') && c.includes('"fine-write-agent"'),
    )).toBe(true);
    expect(f.contents).not.toContain('tools:');
  });

  test('access.write/edit = ["**"] (permissive) → NO WARN', () => {
    const a = parseAgent(`---
id: permissive-agent
description: "d"
tier: standard
capabilities: [read, write, edit]
access:
  write: ["**"]
  edit: ["**"]
---
Permissive body.`, 'permissive-agent');
    const warn = spyOnWarn();
    claudeEmitter.emit(setupOf({ agents: [a] }));
    warn.restore();
    expect(warn.calls.length).toBe(0);
  });

  test('access.write/edit = [] (read-only) → NO path-scope WARN (degradation via tools:, not warnPathScope)', () => {
    const a = parseAgent(`---
id: empty-scope-agent
description: "d"
tier: standard
capabilities: [read]
access:
  write: []
  edit: []
---
Body.`, 'empty-scope-agent');
    const warn = spyOnWarn();
    claudeEmitter.emit(setupOf({ agents: [a] }));
    warn.restore();
    expect(warn.calls.length).toBe(0);
  });
});

// ─── 5. Command: arg substitution ────────────────────────────────────────────
describe('5. Command: arg substitution', () => {
  test('a single arg → {{x}} becomes $ARGUMENTS, no legend', () => {
    const c = parseCommand(`---
id: single-cmd
description: "d"
args:
  - { name: query, required: true }
---
Search: {{query}}`, 'single-cmd');
    const [f] = claudeEmitter.emit(setupOf({ commands: [c] }));
    expect(f.contents).toContain('Search: $ARGUMENTS');
    expect(f.contents).not.toContain('{{query}}');
    expect(f.contents).not.toContain('<!-- args');
  });

  test('several args → {{a}}/{{b}} → $1/$2 in order + legend', () => {
    const c = parseCommand(`---
id: multi-cmd
description: "d"
args:
  - { name: a, required: true }
  - { name: b, required: false }
---
Combine {{a}} et {{b}}.`, 'multi-cmd');
    const [f] = claudeEmitter.emit(setupOf({ commands: [c] }));
    expect(f.contents).toContain('Combine $1 et $2.');
    expect(f.contents).toContain('<!-- args: $1 = a, $2 = b -->');
  });
});

// ─── 6. Lossy arg default ─────────────────────────────────────────────────────
describe('6. Lossy arg default', () => {
  test('arg with a default → WARN (command id, arg id, default "<val>", loss) — stable substrings, not the target sentence', () => {
    // Command id WITHOUT the word "default" (avoids a false positive on
    // the `.not.toContain('default')` assertion further down, which would match
    // its own file name rather than a real leak of the default).
    const c = parseCommand(`---
id: scoped-cmd
description: "d"
args:
  - { name: scope, required: false, default: "module" }
---
Utilise {{scope}}.`, 'scoped-cmd');
    const warn = spyOnWarn();
    const [f] = claudeEmitter.emit(setupOf({ commands: [c] }));
    warn.restore();
    const warned = warn.calls.some((w) =>
      w.includes('"scoped-cmd"') && w.includes('"scope"')
      && w.includes('default "module"') && w.includes('loss'),
    );
    expect(warned).toBe(true);
    // The default is never emitted silently in the output (EXPLICIT loss, not a leak).
    expect(f.contents).not.toContain('default');
    expect(f.contents).not.toContain('module');
  });
});

// ─── 7. hooks block → .claude/settings.json ──────────────────────────────────
describe('7. hooks block → .claude/settings.json', () => {
  const HOOK_PRE_TOML = `id = "guard-write"
description = "d"
event = "pre-tool"
match = ["write", "edit"]
contract = "block-on-exit-2"`;

  const HOOK_STOP_TOML = `id = "wrap-up"
description = "d"
event = "stop"
match = []
contract = "block-on-exit-2"`;

  const hookPre: Hook = {
    ...parseHook(HOOK_PRE_TOML, 'guard-write'),
    impl: 'export function evaluate() { return { block: false }; }',
  };
  const hookStop: Hook = {
    ...parseHook(HOOK_STOP_TOML, 'wrap-up'),
    impl: 'export function evaluate() { return { block: false }; }',
  };

  test('one .mjs per hook under .claude/hooks/, containing the Node body', () => {
    const files = claudeEmitter.emit(setupOf({ hooks: [hookPre, hookStop] }));
    const preFile = files.find((f) => f.path === '.claude/hooks/guard-write.mjs');
    const stopFile = files.find((f) => f.path === '.claude/hooks/wrap-up.mjs');
    expect(preFile).toBeDefined();
    expect(stopFile).toBeDefined();
    expect(preFile!.contents).toContain('export function evaluate()');
  });

  test('settings.json: hooks keyed by CLAUDE_EVENTS, CANONICAL ORDER (HOOK_EVENT_ORDER) even when declared in reverse order', () => {
    // hooks declared as [stop, pre-tool]: the output order must follow HOOK_EVENT_ORDER
    // (pre-tool before stop), NOT the order of the input array.
    const files = claudeEmitter.emit(setupOf({ hooks: [hookStop, hookPre] }));
    const settings = JSON.parse(files.find((f) => f.path === '.claude/settings.json')!.contents);
    expect(Object.keys(settings.hooks)).toEqual(['PreToolUse', 'Stop']);
    expect(settings.hooks.PreToolUse[0].hooks[0].command).toContain('guard-write.mjs');
    expect(settings.hooks.Stop[0].hooks[0].command).toContain('wrap-up.mjs');
  });

  test('matcher present only when match is non-empty', () => {
    const files = claudeEmitter.emit(setupOf({ hooks: [hookPre, hookStop] }));
    const settings = JSON.parse(files.find((f) => f.path === '.claude/settings.json')!.contents);
    expect(settings.hooks.PreToolUse[0].matcher).toBe('Edit|Write');
    expect(settings.hooks.Stop[0].matcher).toBeUndefined();
  });

  test('on_failure = "block" → "onFailure": "block" on that hook only', () => {
    const guard: Hook = { ...parseHook(`${HOOK_PRE_TOML}\non_failure = "block"`, 'guard-write'), impl: hookPre.impl };
    const files = claudeEmitter.emit(setupOf({ hooks: [guard, hookStop] }));
    const settings = JSON.parse(files.find((f) => f.path === '.claude/settings.json')!.contents);
    expect(settings.hooks.PreToolUse[0].hooks[0].onFailure).toBe('block');
    expect('onFailure' in settings.hooks.Stop[0].hooks[0]).toBe(false);
  });

  test('on_failure = "block" on an event that cannot be blocked → WARN naming the hook and the event', () => {
    const warn = spyOnWarn();
    claudeEmitter.emit(setupOf({ hooks: [{ ...hookStop, onFailure: 'block' }, { ...hookPre, onFailure: 'block' }] }));
    warn.restore();
    const hits = warn.calls.filter((m) => m.includes('on_failure'));
    expect(hits.length).toBe(1);
    expect(hits[0]).toContain('"wrap-up"');
    expect(hits[0]).toContain('"stop"');
  });
});

// ─── 8. MCP → .mcp.json ───────────────────────────────────────────────────────
describe('8. MCP → .mcp.json', () => {
  test('stdio server → { type:"stdio", command, args }, http server → { type:"http", url }, root key mcpServers', () => {
    const stdio = { id: 'search', transport: 'stdio' as const, command: ['node', 'server.mjs'] };
    const http = { id: 'docs', transport: 'http' as const, url: 'https://example.com/mcp' };
    const files = claudeEmitter.emit(setupOf({ mcp: [stdio, http] }));
    const mcpFile = files.find((f) => f.path === '.mcp.json');
    expect(mcpFile).toBeDefined();
    const parsed = JSON.parse(mcpFile!.contents);
    expect(Object.keys(parsed)).toEqual(['mcpServers']);
    expect(parsed.mcpServers.search).toEqual({ type: 'stdio', command: 'node', args: ['server.mjs'] });
    expect(parsed.mcpServers.docs).toEqual({ type: 'http', url: 'https://example.com/mcp' });
  });

  test('no MCP server → no .mcp.json', () => {
    const files = claudeEmitter.emit(setupOf({}));
    expect(files.find((f) => f.path === '.mcp.json')).toBeUndefined();
  });
});

// ─── 9. Memory guardrails → CLAUDE.md ─────────────────────────────────────────
describe('9. Memory guardrails → CLAUDE.md', () => {
  test('non-empty memory.guardrails → CLAUDE.md EmittedFile (generated header + body)', () => {
    const guardrail: Guardrail = {
      id: 'no-secrets',
      title: 'No secrets',
      severity: 'critical',
      body: 'Never commit a secret.',
    };
    const memory: Memory = { guardrails: [guardrail] };
    const files = claudeEmitter.emit(setupOf({ memory }));
    const claudeMd = files.find((f) => f.path === 'CLAUDE.md');
    expect(claudeMd).toBeDefined();
    expect(claudeMd!.contents).toContain('Generated from setup/memory/guardrails/');
    expect(claudeMd!.contents).toContain('## No secrets');
    expect(claudeMd!.contents).toContain('Never commit a secret.');
  });

  test('without a guardrail (memory missing) → CLAUDE.md MISSING', () => {
    const files = claudeEmitter.emit(setupOf({}));
    expect(files.find((f) => f.path === 'CLAUDE.md')).toBeUndefined();
  });
});

// ─── 10. Generated header (agent + command) ───────────────────────────────────
describe('10. Generated header', () => {
  test('emitted agent → header "Generated from setup/agents/<id>.md"', () => {
    const a = parseAgent(`---
id: header-agent
description: "d"
tier: standard
capabilities: [read]
---
Body.`, 'header-agent');
    const [f] = claudeEmitter.emit(setupOf({ agents: [a] }));
    expect(f.contents).toContain('Generated from setup/agents/header-agent.md — do not edit by hand.');
  });

  test('emitted command → header "Generated from setup/commands/<id>.md"', () => {
    const c = parseCommand(`---
id: header-cmd
description: "d"
args: []
---
Body.`, 'header-cmd');
    const [f] = claudeEmitter.emit(setupOf({ commands: [c] }));
    expect(f.contents).toContain('Generated from setup/commands/header-cmd.md — do not edit by hand.');
  });
});

// ─── 11. effort → "effort" field (resolveEffort, §5.1) ───────────────────────
// Claude Code expresses effort natively: `resolveEffort(policy, provider, tier,
// declared)` fixes the frontmatter order (`model` before `effort`).
describe('11. effort → native effort field', () => {
  test('agent tier "deep" + [efforts.anthropic] deep="xhigh" → emits "model: opus" THEN "effort: xhigh"', () => {
    const a = parseAgent(`---
id: deep-agent
description: "d"
tier: deep
capabilities: [read]
---
Body.`, 'deep-agent');
    const [f] = claudeEmitter.emit(setupOf({ agents: [a], policy: policyWithEfforts }));
    expect(f.contents).toContain('model: opus\neffort: xhigh');
  });

  test('agent tier "inherit" → emits NEITHER model: NOR effort: (even with a rich policy default)', () => {
    const a = parseAgent(`---
id: inherit-effort-agent
description: "d"
tier: inherit
capabilities: [read]
---
Body.`, 'inherit-effort-agent');
    const [f] = claudeEmitter.emit(setupOf({ agents: [a], policy: policyWithEfforts }));
    expect(f.contents).not.toContain('model:');
    expect(f.contents).not.toContain('effort:');
  });

  test('agent with "effort: inherit" declared, tier "standard" (policy default "high") → cancels the default, NO effort:', () => {
    const a = parseAgent(`---
id: cancel-effort-agent
description: "d"
tier: standard
effort: inherit
capabilities: [read]
---
Body.`, 'cancel-effort-agent');
    const [f] = claudeEmitter.emit(setupOf({ agents: [a], policy: policyWithEfforts }));
    expect(f.contents).toContain('model: sonnet');
    expect(f.contents).not.toContain('effort:');
  });

  test('command tier "deep" + policy with an effort default → emits "model: opus" THEN "effort: xhigh"', () => {
    const c = parseCommand(`---
id: deep-cmd
description: "d"
tier: deep
args: []
---
Body.`, 'deep-cmd');
    const [f] = claudeEmitter.emit(setupOf({ commands: [c], policy: policyWithEfforts }));
    expect(f.contents).toContain('model: opus\neffort: xhigh');
  });

  test('command with "effort: inherit" declared → cancels the policy default, NO effort:', () => {
    const c = parseCommand(`---
id: cancel-effort-cmd
description: "d"
tier: standard
effort: inherit
args: []
---
Body.`, 'cancel-effort-cmd');
    const [f] = claudeEmitter.emit(setupOf({ commands: [c], policy: policyWithEfforts }));
    expect(f.contents).toContain('model: sonnet');
    expect(f.contents).not.toContain('effort:');
  });

  test('agent tier "apex" + [efforts.anthropic] apex="xhigh" → emits "model: fable" THEN "effort: xhigh"', () => {
    const a = parseAgent(`---
id: apex-effort-agent
description: "d"
tier: apex
capabilities: [read]
---
Body.`, 'apex-effort-agent');
    const [f] = claudeEmitter.emit(setupOf({ agents: [a], policy: policyWithApex }));
    expect(f.contents).toContain('model: fable\neffort: xhigh');
  });

  test('capabilities() contains the "effort" token (native rendering, 0 WARNs expected)', () => {
    expect(claudeEmitter.capabilities().has('effort')).toBe(true);
  });

  test('capabilities() is exactly this set ("apex" adds no token: it is a value of the existing "tier" vocabulary, not a feature; "provenance-label" is the token of IR-SPEC §11bis.11)', () => {
    expect([...claudeEmitter.capabilities()].sort()).toEqual([
      'access:readonly', 'agent', 'capabilities', 'command', 'effort',
      'event:post-tool', 'event:pre-tool', 'event:prompt-submit', 'event:session-end',
      'event:session-start', 'event:stop', 'hooks', 'mcp', 'memory:guardrails', 'provenance-label', 'tier',
      'hook:on-failure-block', 'hook:match:ask-user', 'hook:match:launch-agent', 'hook:match:invoke-skill', 'hook:match:enter-worktree',
    ].sort());
  });
});
