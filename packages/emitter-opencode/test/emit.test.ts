// Isolated coverage of the opencode emitter (packages/emitter-opencode/src/index.ts).
// Goal: pin the IR→output TRANSLATION layer on the paths that `bun run check`
// (golden file on the repository's real setup) does not exercise — edge cases and
// lossy/WARN paths. Minimal in-memory setups built with the `parse*` functions of
// @jbr589/core (pattern of packages/cli/test/parse-lossy-validation.test.ts),
// assertions on the `EmittedFile[]` produced by `opencodeEmitter.emit(setup)`.
import { test, expect, describe } from 'bun:test';
import {
  parseAgent, parseCommand, parseHook, parsePolicy, parseMcp,
  type Setup, type Hook, type Memory, type ModelPolicy,
} from '@jbr589/core';
import { opencodeEmitter } from '@jbr589/emitter-opencode';

// Manual console.warn spy (see parse-lossy-validation.test.ts: bun:test's
// spyOn(console,'warn') proved unreliable in files with several sequential tests).
function spyOnWarn() {
  const calls: string[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => { calls.push(a.map(String).join(' ')); };
  return { calls, restore: () => { console.warn = orig; } };
}

const POLICY_GH = parsePolicy(`
default_provider = "github-copilot"
[tiers.github-copilot]
fast = "github-copilot/gpt-4o-mini"
standard = "github-copilot/claude-sonnet-4.5"
deep = "github-copilot/claude-opus-4.5"
`);

// Policy with NO "github-copilot" entry at all — reproduces a tier with no
// possible fallback (resolveModel WARNs, then falls back to
// `tiers['standard'] ?? 'inherit'`, here 'inherit' since there is not even a
// "standard"). Built by hand (not through parsePolicy) so as not to trigger a
// parse WARN unrelated to the case under test (parsePolicy already WARNs if
// "tiers" is missing/malformed).
const EMPTY_POLICY: ModelPolicy = { default_provider: 'github-copilot', tiers: {} };

function emptySetup(overrides: Partial<Setup>): Setup {
  return { agents: [], commands: [], policy: POLICY_GH, hooks: [], mcp: [], ...overrides } as Setup;
}

// ─── 1. tier → model (resolveModel, github-copilot provider) ─────────────────

describe('opencodeEmitter: agent tier → model (resolveModel)', () => {
  const AGENT_STANDARD = `---
id: reviewer
description: "Revoit le code"
tier: standard
capabilities: [read]
---
body`;

  test('tier "standard" with a policy entry → model resolved in the frontmatter', () => {
    const a = parseAgent(AGENT_STANDARD, 'reviewer');
    const setup = emptySetup({ agents: [a] });
    const [file] = opencodeEmitter.emit(setup);
    expect(file.path).toBe('.opencode/agent/reviewer.md');
    expect(file.contents).toContain('model: github-copilot/claude-sonnet-4.5');
  });

  const AGENT_INHERIT = `---
id: helper
description: "Aide"
tier: inherit
capabilities: [read]
---
body`;

  test('tier "inherit" → model field ABSENT from the frontmatter', () => {
    const a = parseAgent(AGENT_INHERIT, 'helper');
    const setup = emptySetup({ agents: [a] });
    const [file] = opencodeEmitter.emit(setup);
    expect(file.contents).not.toContain('model:');
  });

  const AGENT_FAST = `---
id: scout
description: "Scouts"
tier: fast
capabilities: [read]
---
body`;

  test('tier without a policy entry (provider missing) → WARN + model ABSENT (falls back to inherit)', () => {
    const warn = spyOnWarn();
    const a = parseAgent(AGENT_FAST, 'scout');
    const setup = emptySetup({ agents: [a], policy: EMPTY_POLICY });
    const [file] = opencodeEmitter.emit(setup);
    warn.restore();
    expect(file.contents).not.toContain('model:');
    expect(warn.calls.some((c) => c.includes('"fast"'))).toBe(true);
  });

  // 4th rung `apex` (§5): no code change expected on the opencode side (it goes
  // through `resolveModel(policy, 'github-copilot', tier)`, unchanged) — this
  // test PINS the fallback already in place rather than proving a new one:
  // `POLICY_GH` (above) has no "apex" entry nor any declared fallback for this
  // tier → same path as the "fast without policy" test just above (WARN + generic
  // `tiers['standard']` safety net), which EXISTS here (unlike `EMPTY_POLICY`) →
  // "standard" model rendered, NOT "inherit". Proof of the expected 0 drift on
  // `.opencode/`.
  test('tier "apex" (no fallback declared for this provider) → model: github-copilot/claude-sonnet-4.5 ("standard" fallback) + WARN naming the "apex" tier', () => {
    const warn = spyOnWarn();
    const a = parseAgent(`---
id: apex-agent
description: "Agent apex"
tier: apex
capabilities: [read]
---
body`, 'apex-agent');
    const setup = emptySetup({ agents: [a] });
    const [file] = opencodeEmitter.emit(setup);
    warn.restore();
    expect(file.contents).toContain('model: github-copilot/claude-sonnet-4.5');
    expect(file.contents).not.toContain('fable');
    expect(warn.calls.some((c) => c.includes('tier "apex"') && c.includes('github-copilot'))).toBe(true);
  });
});

describe('opencodeEmitter: command tier → model (resolveModel)', () => {
  const CMD_DEEP = `---
id: analyze
description: "Analyse"
tier: deep
args: []
---
Analyze this.`;

  test('command with tier "deep" and a policy entry → model resolved in the frontmatter', () => {
    const c = parseCommand(CMD_DEEP, 'analyze');
    const setup = emptySetup({ commands: [c] });
    const [file] = opencodeEmitter.emit(setup);
    expect(file.path).toBe('.opencode/command/analyze.md');
    expect(file.contents).toContain('model: github-copilot/claude-opus-4.5');
  });
});

// ─── 2. Native per-agent permissions (opencodePermission + renderPermissionYaml) ──
// opencode renders the path scope NATIVELY (unlike Claude Code): no path-scope
// WARN on the opencode side, just a faithfully rendered `permission:` block.

describe('opencodeEmitter: native per-agent permissions', () => {
  const AGENT_READONLY = `---
id: watcher
description: "Observe"
tier: standard
capabilities: [read]
access:
  write: []
  edit: []
---
body`;

  // The effect opencode gives a permission block: its rules in order, the LAST match wins (documented,
  // and read from `opencode debug agents` 2.5.1). `write` and `edit` are the same action there.
  function effect(contents: string, action: string, resource: string): string {
    const fm = Bun.YAML.parse(contents.split('---')[1]) as { permission?: Record<string, unknown> };
    let result = 'allow';
    for (const [key, value] of Object.entries(fm.permission ?? {})) {
      const name = key === 'write' ? 'edit' : key === 'bash' ? 'shell' : key === 'task' ? 'subagent' : key;
      const wild = (p: string, s: string) =>
        new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`).test(s);
      if (!wild(name, action)) continue;
      const rules = typeof value === 'string' ? { '*': value } : value as Record<string, string>;
      for (const [pattern, eff] of Object.entries(rules)) if (wild(pattern, resource)) result = eff;
    }
    return result;
  }
  const emitted = (src: string, id = 'watcher') =>
    opencodeEmitter.emit(emptySetup({ agents: [parseAgent(src, id)] }))[0].contents;

  test('read-only agent without the shell capability → no shell, no subagent, no edit; reads stay open', () => {
    const c = emitted(AGENT_READONLY);
    expect(effect(c, 'shell', 'echo x > trace.txt')).toBe('deny');
    expect(effect(c, 'subagent', 'general')).toBe('deny');
    expect(effect(c, 'automation.create', '*')).toBe('deny');
    expect(effect(c, 'edit', 'a.txt')).toBe('deny');
    expect(effect(c, 'read', 'src/a.ts')).toBe('allow');
  });

  // Code Mode (`execute`) reaches tools that ask for no permission; without it they are listed under these names.
  test('read-only agent → no Code Mode, no worktree, session, browser or generation tool; MCP stays open', () => {
    const c = emitted(AGENT_READONLY);
    for (const tool of ['execute', 'opencode_worktree_create', 'opencode_session_move', 'browser', 'browser_click', 'classify', 'generate_image',
      'cd', 'machine_copy', 'opencode_artifact_create'])
      expect([tool, effect(c, tool, '*')]).toEqual([tool, 'deny']);
    for (const tool of ['opencode_read_mcp_resource', 'docs_search', 'browsermcp_open']) expect([tool, effect(c, tool, '*')]).toEqual([tool, 'allow']);
  });

  test('a read scope does not reopen reading for a read-only agent without the read capability', () => {
    const c = emitted(AGENT_READONLY.replace('[read]', '[search]').replace('write: []', 'read: ["src/**"]\n  write: []'));
    expect(effect(c, 'read', 'src/a.ts')).toBe('deny');
  });

  test('read scope → reads inside, never a .env file it does not name, + WARN: searching is not limited by it', () => {
    const warn = spyOnWarn();
    const scoped = (list: string) => emitted(AGENT_READONLY.replace('[read]', '[read, search]').replace('write: []', `read: ${list}\n  write: []`));
    const [c, named] = [scoped('["src/**"]'), scoped('["src/.env"]')];
    warn.restore();
    expect(['src/a.ts', 'b.ts', 'src/.env', 'src/.env.local'].map((f) => effect(c, 'read', f))).toEqual(['allow', 'deny', 'deny', 'deny']);
    expect(effect(named, 'read', 'src/.env')).toBe('allow');
    expect(warn.calls.filter((m) => m.includes('read scope') && m.includes('search')).length).toBe(2);
  });

  test('naming one .env file opens that one only; a pattern that starts with "*" opens none → WARN', () => {
    const warn = spyOnWarn();
    const c = emitted(AGENT_READONLY.replace('write: []', 'read: ["src/**", ".env.example", "src/.environment/**", "**/*.env.ts"]\n  write: []'));
    warn.restore();
    expect(['.env.example', 'src/a.ts', 'src/.env', 'src/.environment/.env', 'src/a.env.ts', '/x/a.env.ts'].map((f) => effect(c, 'read', f)))
      .toEqual(['allow', 'allow', 'deny', 'deny', 'deny', 'deny']);
    expect(warn.calls.filter((m) => m.includes('.env') && m.includes('"**/*.env.ts"')).length).toBe(1);
  });

  test('a .env pattern that ends with a wildcard names the .env files too', () => {
    const warn = spyOnWarn();
    const c = emitted(AGENT_READONLY.replace('write: []', 'read: ["src/.env*", "**/.env*"]\n  write: []'));
    warn.restore();
    expect(['src/.env', 'src/.env.local', 'lib/.env', '/x/.env'].map((f) => effect(c, 'read', f))).toEqual(['allow', 'allow', 'deny', 'deny']);
    expect(warn.calls.filter((m) => m.includes('"**/.env*"')).length).toBe(1);
  });

  test('a pattern that starts with "*" stays inside the project (its "*" matches "/"), an absolute one is kept', () => {
    const warn = spyOnWarn();
    const c = emitted(AGENT_READONLY.replace('write: []', 'write: ["/srv/out/**", "**/*.test.ts"]').replace('edit: []', 'edit: ["/srv/out/**", "**/*.test.ts"]'));
    warn.restore();
    expect(['src/a.test.ts', '/etc/a.test.ts', 'C:/x/a.test.ts', '/srv/out/a.txt'].map((f) => effect(c, 'edit', f)))
      .toEqual(['allow', 'deny', 'deny', 'allow']);
  });

  test('a scope on one of write and edit limits the other too → WARN', () => {
    const warn = spyOnWarn();
    const c = emitted(AGENT_READONLY.replace('write: []', 'write: ["**"]').replace('edit: []', 'edit: ["docs/**"]'));
    warn.restore();
    expect(effect(c, 'edit', 'src/a.ts')).toBe('deny');
    expect(warn.calls.some((m) => m.includes('"watcher"') && m.includes('also limits write'))).toBe(true);
  });

  test('read-only agent with shell, search and web → those tools stay open, edits and subagents do not', () => {
    const c = emitted(AGENT_READONLY.replace('[read]', '[read, search, shell, web]'));
    for (const tool of ['read', 'shell', 'grep', 'glob', 'webfetch', 'websearch', 'external_directory'])
      expect([tool, effect(c, tool, 'x')]).toEqual([tool, 'allow']);
    for (const tool of ['edit', 'subagent', 'automation.create']) expect([tool, effect(c, tool, 'x')]).toEqual([tool, 'deny']);
  });

  test('read-only agent whose capabilities name no usable tool → floored to read + WARN (as on Claude Code)', () => {
    const warn = spyOnWarn();
    const c = emitted(AGENT_READONLY.replace('[read]', '[]'));
    warn.restore();
    expect(effect(c, 'read', 'a')).toBe('allow');
    expect(effect(c, 'shell', 'ls')).toBe('deny');
    expect(warn.calls.some((m) => m.includes('"watcher"') && m.includes('floored'))).toBe(true);
  });

  test('path scope → writes inside, denied elsewhere, and a WARN: the shell is not limited by it', () => {
    const warn = spyOnWarn();
    const c = emitted(AGENT_READONLY.replace('write: []', 'write: ["docs/plans/**"]').replace('edit: []', 'edit: ["docs/plans/**"]'));
    warn.restore();
    expect(effect(c, 'edit', 'docs/plans/a.md')).toBe('allow');
    expect(effect(c, 'edit', 'src/a.ts')).toBe('deny');
    expect(effect(c, 'edit', '/etc/x')).toBe('deny');
    expect(warn.calls.some((m) => m.includes('"watcher"') && m.includes('path scope') && m.includes('shell'))).toBe(true);
  });

  test('write and edit declare different scopes → only the common patterns, + WARN (one opencode action for both)', () => {
    const warn = spyOnWarn();
    const c = emitted(AGENT_READONLY.replace('write: []', 'write: ["a/**", "c/**"]').replace('edit: []', 'edit: ["b/**", "c/**"]'));
    const none = emitted(AGENT_READONLY.replace('edit: []', 'edit: ["b/**"]'));
    warn.restore();
    expect(['a/x', 'b/x', 'c/x'].map((f) => effect(c, 'edit', f))).toEqual(['deny', 'deny', 'allow']);
    expect(effect(none, 'edit', 'b/x')).toBe('deny');
    expect(warn.calls.filter((m) => m.includes('different scopes')).length).toBe(2);
    expect(warn.calls.filter((m) => m.includes('no pattern in common')).length).toBe(1);
  });

  test('the pattern "*" never opens the whole tree (opencode reads it as "everything")', () => {
    const warn = spyOnWarn();
    const c = emitted(AGENT_READONLY.replace('write: []', 'write: ["*"]').replace('edit: []', 'edit: ["*"]'));
    warn.restore();
    expect(effect(c, 'edit', 'src/a.ts')).toBe('deny');
    expect(warn.calls.some((m) => m.includes('"*"'))).toBe(true);
  });

  const AGENT_PATH_SCOPE = `---
id: scoped-editor
description: "Edits a scope"
tier: standard
capabilities: [read, edit]
access:
  edit: ["src/**/*.ts", "docs/**"]
---
body`;

  test('agent with a fine path scope (access.edit = globs) → permission: block as a {glob:action} map, quoted globs, 2-space indentation', () => {
    const a = parseAgent(AGENT_PATH_SCOPE, 'scoped-editor');
    const setup = emptySetup({ agents: [a] });
    const [file] = opencodeEmitter.emit(setup);
    expect(file.contents).toContain(
      'permission:\n  edit:\n    "*": deny\n    "src/**/*.ts": allow\n    "docs/**": allow',
    );
  });

  const AGENT_FULL_ACCESS = `---
id: full-agent
description: "Full access"
tier: standard
capabilities: [read, write, edit]
---
body`;

  test('full-access agent (no access field) → NO permission block', () => {
    const a = parseAgent(AGENT_FULL_ACCESS, 'full-agent');
    const setup = emptySetup({ agents: [a] });
    const [file] = opencodeEmitter.emit(setup);
    expect(file.contents).not.toContain('permission:');
  });
});

// ─── 2bis. Hook bodies opencode cannot load (no `evaluate` export) ────────────

describe('opencodeEmitter: hook body without an `evaluate` export → WARN', () => {
  const hook = (impl: string, extra = ''): Hook =>
    ({ ...parseHook(`id = "guard"\nevent = "pre-tool"\nmatch = ["shell"]\n${extra}`, 'guard'), impl });
  const warnings = (h: Hook) => {
    const warn = spyOnWarn();
    opencodeEmitter.emit(emptySetup({ hooks: [h] }));
    warn.restore();
    return warn.calls.filter((m) => m.includes('"guard"') && m.includes('evaluate'));
  };

  test.each([
    ['a script that only reads stdin', 'process.exit(2);\n'],
    ['a private function', 'function evaluate() {}\n'],
    ['a line comment', '// export function evaluate() {}\n'],
    ['a block comment', '/*\nexport function evaluate() {}\n*/\n'],
    ['exported under another name', 'export { evaluate as run };\n'],
    ['another name with the same start', 'export function evaluateAll() {}\n'],
  ])('%s → one WARN', (_label, impl) => { expect(warnings(hook(impl)).length).toBe(1); });

  test.each([
    ['function', 'export function evaluate(p) {}\n'],
    ['async function', 'const a = "**/*.ts";\nexport async function evaluate(p) {}\n'],
    ['const', 'export const evaluate = () => ({ block: false });\n'],
    ['list', 'export {\n  main,\n  evaluate,\n};\n'],
    ['renamed', 'export { check as evaluate };\n'],
    ['minified', 'var a=1;export{a as evaluate};'],
  ])('%s → no WARN', (_label, impl) => { expect(warnings(hook(impl))).toEqual([]); });

  test('a hook that does not target opencode → no WARN', () => {
    expect(warnings(hook('process.exit(2);\n', 'targets = ["claude-code"]'))).toEqual([]);
  });
});

// ─── 3. Command, arg substitution ($ARGUMENTS / $1..$n) ──────────────────────
// Same as Claude Code (opencode has no ${input:name} syntax) — this is
// precisely the mechanics factored into translateCommandBody.

describe('opencodeEmitter: command, arg substitution', () => {
  const CMD_SINGLE = `---
id: greet
description: "Greets"
args:
  - name: name
    required: true
---
Hello {{name}}!`;

  test('a single arg → {{x}} becomes $ARGUMENTS, no legend', () => {
    const c = parseCommand(CMD_SINGLE, 'greet');
    const setup = emptySetup({ commands: [c] });
    const [file] = opencodeEmitter.emit(setup);
    expect(file.contents).toContain('Hello $ARGUMENTS!');
    expect(file.contents).not.toContain('<!-- args:');
  });

  const CMD_MULTI = `---
id: connect
description: "Connects two things"
args:
  - name: a
    required: true
  - name: b
    required: true
---
Link {{a}} to {{b}}.`;

  test('several args → $1/$2 in order + legend "<!-- args: $1 = a, $2 = b -->"', () => {
    const c = parseCommand(CMD_MULTI, 'connect');
    const setup = emptySetup({ commands: [c] });
    const [file] = opencodeEmitter.emit(setup);
    expect(file.contents).toContain('Link $1 to $2.');
    expect(file.contents).toContain('<!-- args: $1 = a, $2 = b -->');
  });
});

// ─── 4. Lossy arg `default` → WARN (stable substrings, not the whole sentence) ──

describe('opencodeEmitter: lossy arg default → WARN', () => {
  const CMD_DEFAULT = `---
id: deploy
description: "Deploys"
args:
  - name: env
    required: false
    default: "staging"
---
Deploy to {{env}}.`;

  test('arg with a default → captured WARN (command id, arg id, default "<val>", loss) — not the whole sentence', () => {
    const warn = spyOnWarn();
    const c = parseCommand(CMD_DEFAULT, 'deploy');
    const setup = emptySetup({ commands: [c] });
    const [file] = opencodeEmitter.emit(setup);
    warn.restore();
    const hit = warn.calls.find((w) => w.includes('"deploy"'));
    expect(hit).toBeDefined();
    expect(hit).toContain('"env"');
    expect(hit).toContain('default "staging"');
    expect(hit).toContain('loss');
    // Losing the DEFAULT does not prevent the body's positional substitution.
    expect(file.contents).toContain('Deploy to $ARGUMENTS.');
  });
});

// ─── 5. Plugin wrapper (opencodePlugin) ───────────────────────────────────────

const IMPL_BODY = 'export function evaluate(p) { return { block: false } }\n';

const HOOK_PRETOOL_TOML = `id = "guard-write"
description = "Blocks writes outside the scope"
event = "pre-tool"
match = ["write"]
contract = "block-on-exit-2"`;

const HOOK_SESSION_START_TOML = `id = "greet-session"
description = "Greets at start-up"
event = "session-start"
match = []
contract = "block-on-exit-2"`;

describe('opencodeEmitter: plugin wrapper (tool hook pre-tool/post-tool)', () => {
  const hook: Hook = { ...parseHook(HOOK_PRETOOL_TOML, 'guard-write'), impl: IMPL_BODY };
  const setup = emptySetup({ hooks: [hook] });
  const files = opencodeEmitter.emit(setup);

  test('a .opencode/plugins/<id>.js file contains MATCH_TOOLS = new Set([...]) and imports evaluate from the canonical body', () => {
    const plugin = files.find((f) => f.path === '.opencode/plugins/guard-write.js');
    expect(plugin).toBeDefined();
    expect(plugin!.contents).toContain('const MATCH_TOOLS = new Set(["write"])');
    expect(plugin!.contents).toContain('import { evaluate } from "../hooks/guard-write.mjs"');
  });

  test('opencode 2.x module: default export with id `magcc-<hook id>` and setup, hook on execute.before', () => {
    const plugin = files.find((f) => f.path === '.opencode/plugins/guard-write.js');
    expect(plugin!.contents).toContain('export default {');
    expect(plugin!.contents).toContain('id: "magcc-guard-write"');
    expect(plugin!.contents).toContain('ctx.tool.hook("execute.before"');
  });

  test('.opencode/hooks/<id>.mjs present: canonical Node body + generated header', () => {
    const body = files.find((f) => f.path === '.opencode/hooks/guard-write.mjs');
    expect(body).toBeDefined();
    expect(body!.contents).toContain(IMPL_BODY.trim());
    expect(body!.contents).toContain('setup/hooks/impl/guard-write.mjs');
  });
});

describe('opencodeEmitter: plugin wrapper (generic-bus hook session-start)', () => {
  const hook: Hook = { ...parseHook(HOOK_SESSION_START_TOML, 'greet-session'), impl: IMPL_BODY };
  const setup = emptySetup({ hooks: [hook] });
  const files = opencodeEmitter.emit(setup);

  test('session-start → bus subscription on session.created (opencode 2.x)', () => {
    const plugin = files.find((f) => f.path === '.opencode/plugins/greet-session.js');
    expect(plugin).toBeDefined();
    expect(plugin!.contents).toContain('ctx.event.subscribe({ types: ["session.created"] })');
    expect(plugin!.contents).toContain('id: "magcc-greet-session"');
  });
});

describe('opencodeEmitter: hook plugins are discovered by opencode, not listed in opencode.json', () => {
  const hookA: Hook = { ...parseHook(HOOK_PRETOOL_TOML, 'guard-write'), impl: IMPL_BODY };
  const hookB: Hook = { ...parseHook(HOOK_SESSION_START_TOML, 'greet-session'), impl: IMPL_BODY };
  const setup = emptySetup({ hooks: [hookA, hookB] });
  const files = opencodeEmitter.emit(setup);

  test('one plugin file per hook, and no opencode.json without an MCP server', () => {
    expect(files.map((f) => f.path).filter((p) => p.startsWith('.opencode/plugins/')).sort()).toEqual([
      '.opencode/plugins/greet-session.js',
      '.opencode/plugins/guard-write.js',
    ]);
    expect(files.find((f) => f.path === 'opencode.json')).toBeUndefined();
  });
});

// ─── 6. Unsupported event skipped (§7.1): no file, NOT an emitter WARN ──
// The matching WARN comes from the capabilities() diff on the CLI side, not from the emitter.

describe('opencodeEmitter: unsupported event skipped (stop, session-end)', () => {
  const HOOK_STOP_TOML = `id = "cleanup"
description = "Nettoie en fin de session"
event = "stop"
match = []
contract = "block-on-exit-2"`;

  const HOOK_SESSION_END_TOML = `id = "wrapup"
description = "Bilan de fin de session"
event = "session-end"
match = []
contract = "block-on-exit-2"`;

  test('hook event "stop"/"session-end" → NO .opencode/ file emitted for this hook (filtered by OPENCODE_EVENTS === null)', () => {
    const hookStop: Hook = { ...parseHook(HOOK_STOP_TOML, 'cleanup'), impl: IMPL_BODY };
    const hookSessionEnd: Hook = { ...parseHook(HOOK_SESSION_END_TOML, 'wrapup'), impl: IMPL_BODY };
    const setup = emptySetup({ hooks: [hookStop, hookSessionEnd] });
    const files = opencodeEmitter.emit(setup);
    expect(files).toEqual([]);
    expect(files.some((f) => f.path.includes('cleanup'))).toBe(false);
    expect(files.some((f) => f.path.includes('wrapup'))).toBe(false);
  });
});

// ─── 7. MCP → opencode.json (opencodeMcpBlock) ────────────────────────────────

describe('opencodeEmitter: MCP → opencode.json', () => {
  const MCP_STDIO_TOML = `id = "files"
transport = "stdio"
command = ["node", "server.js"]
env = { TOKEN = "abc" }`;

  const MCP_HTTP_ENV_TOML = `id = "remote-api"
transport = "http"
url = "https://api.example.com"
env = { KEY = "v" }`;

  const MCP_HTTP_NO_ENV_TOML = `id = "public-api"
transport = "http"
url = "https://public.example.com"`;

  const mcpStdio = parseMcp(MCP_STDIO_TOML, 'files');
  const mcpHttpEnv = parseMcp(MCP_HTTP_ENV_TOML, 'remote-api');
  const mcpHttpNoEnv = parseMcp(MCP_HTTP_NO_ENV_TOML, 'public-api');

  test('stdio server → { type:"local", command, enabled:true, environment? }', () => {
    const setup = emptySetup({ mcp: [mcpStdio] });
    const [file] = opencodeEmitter.emit(setup);
    expect(file.path).toBe('opencode.json');
    const config = JSON.parse(file.contents);
    expect(config.mcp.files).toEqual({
      type: 'local', command: ['node', 'server.js'], enabled: true, environment: { TOKEN: 'abc' },
    });
  });

  test('http server WITH env → { type:"remote", url, enabled:true } (NO environment key) + WARN server/env/loss', () => {
    const warn = spyOnWarn();
    const setup = emptySetup({ mcp: [mcpHttpEnv] });
    const [file] = opencodeEmitter.emit(setup);
    warn.restore();
    const config = JSON.parse(file.contents);
    expect(config.mcp['remote-api']).toEqual({
      type: 'remote', url: 'https://api.example.com', enabled: true,
    });
    expect('environment' in config.mcp['remote-api']).toBe(false);
    const hit = warn.calls.find((w) => w.includes('"remote-api"'));
    expect(hit).toBeDefined();
    expect(hit).toContain('"env"');
    expect(hit).toContain('loss');
  });

  test('http server WITHOUT env → same "remote" shape, NO WARN', () => {
    const warn = spyOnWarn();
    const setup = emptySetup({ mcp: [mcpHttpNoEnv] });
    const [file] = opencodeEmitter.emit(setup);
    warn.restore();
    const config = JSON.parse(file.contents);
    expect(config.mcp['public-api']).toEqual({
      type: 'remote', url: 'https://public.example.com', enabled: true,
    });
    expect(warn.calls.length).toBe(0);
  });
});

// ─── 8. Guardrails memory → AGENTS.md (never in opencode.json instructions) ──

describe('opencodeEmitter: guardrails memory → AGENTS.md', () => {
  const MEMORY_WITH_GUARDRAILS: Memory = {
    guardrails: [{ id: 'no-io', title: "No I/O", body: 'The core stays pure.' }],
  };

  test('non-empty memory.guardrails → one AGENTS.md EmittedFile (generated header + rendered body)', () => {
    const setup = emptySetup({ memory: MEMORY_WITH_GUARDRAILS });
    const files = opencodeEmitter.emit(setup);
    const agentsMd = files.find((f) => f.path === 'AGENTS.md');
    expect(agentsMd).toBeDefined();
    expect(agentsMd!.contents).toContain('setup/memory/guardrails/');
    expect(agentsMd!.contents).toContain("## No I/O");
    expect(agentsMd!.contents).toContain('The core stays pure.');
  });

  test('no guardrail (memory missing) → NO AGENTS.md emitted', () => {
    const setup = emptySetup({});
    const files = opencodeEmitter.emit(setup);
    expect(files.some((f) => f.path === 'AGENTS.md')).toBe(false);
  });

  test('memory.guardrails = [] (present but empty) → NO AGENTS.md emitted', () => {
    const setup = emptySetup({ memory: { guardrails: [] } });
    const files = opencodeEmitter.emit(setup);
    expect(files.some((f) => f.path === 'AGENTS.md')).toBe(false);
  });

  test('AGENTS.md coexists with opencode.json (mcp) WITHOUT ever listing the guardrails under "instructions"', () => {
    const mcpStdio = parseMcp('id = "files"\ntransport = "stdio"\ncommand = ["node", "server.js"]', 'files');
    const setup = emptySetup({ mcp: [mcpStdio], memory: MEMORY_WITH_GUARDRAILS });
    const files = opencodeEmitter.emit(setup);
    expect(files.some((f) => f.path === 'AGENTS.md')).toBe(true);
    const configFile = files.find((f) => f.path === 'opencode.json');
    expect(configFile).toBeDefined();
    const config = JSON.parse(configFile!.contents);
    expect(config.instructions).toBeUndefined();
    expect(JSON.stringify(config)).not.toContain('AGENTS.md');
  });
});

// ─── 9. effort (§5.1): explicit LOSS, never rendered on the opencode side ────
// opencode has no neutral effort field: its unknown keys go out as
// provider-specific model options → cannot be translated neutrally. Loss
// contract: `'effort'` must stay ABSENT from capabilities() (the CLI WARNs via
// the setupFeatureDemands diff, see packages/core/src/resolve.ts).
describe('opencodeEmitter: effort — loss contract (capabilities())', () => {
  test('capabilities() does NOT contain the "effort" token (no neutral effort field on the opencode side)', () => {
    expect(opencodeEmitter.capabilities().has('effort')).toBe(false);
  });
});

// ─── openai provider (policy declares `[tiers.openai]`) ──────────────────────

describe('opencodeEmitter: provider chosen by the policy', () => {
  const POLICY_OPENAI = parsePolicy(`
default_provider = "anthropic"
[tiers.anthropic]
standard = "claude-sonnet-5-5"
[tiers.github-copilot]
standard = "github-copilot/claude-sonnet-4.5"
[tiers.openai]
fast = "gpt-6.2-sol-fast"
standard = "gpt-6.2-sol"
`);
  const agent = (tier: string) => parseAgent(`---
id: a
description: "d"
tier: ${tier}
capabilities: [read]
---
body`, 'a');

  test('a policy with `[tiers.openai]` resolves agents to the bare id prefixed with `openai/` (not github-copilot)', () => {
    const [file] = opencodeEmitter.emit(emptySetup({ agents: [agent('fast')], policy: POLICY_OPENAI }));
    expect(file.contents).toContain('model: openai/gpt-6.2-sol-fast\n');
    expect(file.contents).not.toContain('github-copilot');
  });

  test('a tier absent from `[tiers.openai]` falls back to "standard" with a WARN naming openai', () => {
    const warn = spyOnWarn();
    try {
      const [file] = opencodeEmitter.emit(emptySetup({ agents: [agent('deep')], policy: POLICY_OPENAI }));
      expect(file.contents).toContain('model: openai/gpt-6.2-sol\n');
      expect(warn.calls.some((c) => c.includes('tier "deep"') && c.includes('openai'))).toBe(true);
    } finally { warn.restore(); }
  });

  test('a policy without `[tiers.openai]` keeps the legacy github-copilot resolution', () => {
    const [file] = opencodeEmitter.emit(emptySetup({ agents: [agent('standard')] }));
    expect(file.contents).toContain('model: github-copilot/claude-sonnet-4.5\n');
  });
});
