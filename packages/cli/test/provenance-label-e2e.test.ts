// CLI end to end — provenance label (`[setup] base_label`). An entry inherited from a composed base
// names a DECLARED LABEL in its "generated" header instead of a `setup/…` path that does not exist in
// the project. Same discipline as `composition-e2e.test.ts`: real subprocess (the CLI is NEVER
// imported), every project is built under `mkdtempSync(os.tmpdir())`, never in the repository.
//
// The expected trees are written IN CLEAR below (never imported from `src/`, never read back from a
// previous build): they state what the emission must be.
//
//   (e) WITHOUT the key: the emitted tree is byte-for-byte the reference tree of the compiler before
//       the feature (the key is strictly opt-in);
//   (f) WITH the key: only the headers of the inherited entries and the guardrails files change, on
//       the three targets;
//   (g) the diagnostics: key without `extends`, invalid label, layering without a label;
//   (h) the three targets declare the `provenance-label` token: no "cannot express" WARN.
import { test, expect, describe, afterEach } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { claudeEmitter } from '@jbr589/emitter-claude-code';
import { opencodeEmitter } from '@jbr589/emitter-opencode';
import { piEmitter } from '@jbr589/emitter-pi';

const CLI = join(import.meta.dir, '..', 'src', 'bin.ts');

const dirsToClean: string[] = [];
afterEach(() => {
  while (dirsToClean.length) rmSync(dirsToClean.pop()!, { recursive: true, force: true });
});
function freshDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirsToClean.push(dir);
  return dir;
}

function runCli(args: string[]): { exitCode: number; stdout: string; stderr: string } {
  const p = Bun.spawnSync(['bun', CLI, ...args]);
  return { exitCode: p.exitCode ?? -1, stdout: p.stdout.toString(), stderr: p.stderr.toString() };
}
const warnLines = (stderr: string) => stderr.split('\n').filter((l) => l.startsWith('WARN:'));

/** Every file under `dir` (relative POSIX path → contents). */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const rec = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) rec(p);
      else out[relative(dir, p).split(sep).join('/')] = readFileSync(p, 'utf8');
    }
  };
  if (existsSync(dir)) rec(dir);
  return out;
}

// ── The project: a base carrying one entry of each kind, and a thin overlay ───────────────────
const POLICY = `default_provider = "anthropic"
[tiers.anthropic]
fast = "model-fast-1"
standard = "model-standard-1"
deep = "model-deep-1"
`;
const agentMd = (id: string, description: string, body: string) =>
  `---\nid: ${id}\ndescription: "${description}"\ntier: standard\ncapabilities: [read, search]\n---\n${body}\n`;

interface Project { base: string; proj: string; out: string }

/**
 * Base: agent `triage-agent`, command `greet`, hook `guard` (+ a shared hook lib), pipeline `flow`,
 * guardrail `base-rule`. Overlay: agent `own-agent` and guardrail `own-rule` (its OWN entries).
 * `manifestExtra` is appended to the `[setup]` table of the overlay `setup.toml`.
 */
function mkProject(manifestExtra = ''): Project {
  const root = freshDir('magcc-label-');
  const base = join(root, 'base');
  const proj = join(root, 'proj');
  const out = join(root, 'out');
  for (const d of ['agents', 'commands', 'hooks/impl/lib', 'pipeline', 'memory/guardrails']) {
    mkdirSync(join(base, d), { recursive: true });
  }
  mkdirSync(join(proj, 'setup', 'agents'), { recursive: true });
  mkdirSync(join(proj, 'setup', 'memory', 'guardrails'), { recursive: true });
  writeFileSync(join(base, 'model-policy.toml'), POLICY);
  writeFileSync(join(base, 'agents', 'triage-agent.md'),
    agentMd('triage-agent', 'Triage agent (inherited from the base).', 'Triage body.'));
  writeFileSync(join(base, 'commands', 'greet.md'),
    '---\nid: greet\ndescription: "Greets (inherited from the base)."\n---\nSay hello.\n');
  writeFileSync(join(base, 'hooks', 'guard.toml'),
    'id = "guard"\ndescription = "Blocks a forced push."\nevent = "pre-tool"\nmatch = ["shell"]\n' +
    'impl = "impl/guard.mjs"\ncontract = "block-on-exit-2"\n');
  writeFileSync(join(base, 'hooks', 'impl', 'guard.mjs'), 'export function evaluate() {\n  return { block: false };\n}\n');
  writeFileSync(join(base, 'hooks', 'impl', 'lib', 'util.mjs'), 'export const util = 1;\n');
  writeFileSync(join(base, 'pipeline', 'flow.toml'),
    '[pipeline]\nid = "flow"\ndescription = "Start to end."\n[[node]]\nid = "start"\ntype = "start"\n' +
    '[[node]]\nid = "end"\ntype = "end"\n[[edge]]\nfrom = "start"\nto = "end"\n');
  writeFileSync(join(base, 'memory', 'guardrails', 'base-rule.md'),
    '---\nid: base-rule\ntitle: "Base rule"\nseverity: important\napplies_to:\n  - "**"\n---\n\nThe base rule body.\n');
  writeFileSync(join(proj, 'setup', 'agents', 'own-agent.md'),
    agentMd('own-agent', 'Agent carried by the overlay only.', 'Own body.'));
  writeFileSync(join(proj, 'setup', 'memory', 'guardrails', 'own-rule.md'),
    '---\nid: own-rule\ntitle: "Own rule"\nseverity: important\n---\n\nThe own rule body.\n');
  writeFileSync(join(proj, 'setup.toml'), `[setup]\nextends = "${base}"\n${manifestExtra}\n[emit]\nout = "${out}"\n`);
  return { base, proj, out };
}

/** Builds the project, expects exit 0 and returns the emitted tree and the build output. */
function buildOk(p: Project) {
  const r = runCli(['build', p.proj]);
  expect(r.stderr).not.toMatch(/^\w*[Ee]rror: /m);
  expect(r.exitCode).toBe(0);
  return { tree: snapshot(p.out), ...r };
}

// ── The reference tree (what the compiler emitted before the feature) ─────────────────────────
/** A file as the emitters write it: the lines, each terminated by a newline. */
const L = (lines: string[]): string => `${lines.join('\n')}\n`;

const NO_LABEL: Record<string, string> = {
  '.claude/agents/own-agent.md': L([
    '---',
    'name: own-agent',
    'description: "Agent carried by the overlay only."',
    'model: sonnet',
    '---',
    '<!-- Generated from setup/agents/own-agent.md — do not edit by hand. -->',
    '',
    'Own body.',
  ]),
  '.claude/agents/triage-agent.md': L([
    '---',
    'name: triage-agent',
    'description: "Triage agent (inherited from the base)."',
    'model: sonnet',
    '---',
    '<!-- Generated from setup/agents/triage-agent.md — do not edit by hand. -->',
    '',
    'Triage body.',
  ]),
  '.claude/commands/greet.md': L([
    '---',
    'description: "Greets (inherited from the base)."',
    '---',
    '<!-- Generated from setup/commands/greet.md — do not edit by hand. -->',
    '',
    'Say hello.',
  ]),
  '.claude/hooks/guard.mjs': L([
    '// Generated from setup/hooks/impl/guard.mjs — do not edit by hand.',
    'export function evaluate() {',
    '  return { block: false };',
    '}',
  ]),
  '.claude/hooks/lib/util.mjs': L([
    'export const util = 1;',
  ]),
  '.claude/settings.json': L([
    '{',
    '  "hooks": {',
    '    "PreToolUse": [',
    '      {',
    '        "matcher": "Bash",',
    '        "hooks": [',
    '          {',
    '            "type": "command",',
    '            "command": "node \\"${CLAUDE_PROJECT_DIR}/.claude/hooks/guard.mjs\\""',
    '          }',
    '        ]',
    '      }',
    '    ]',
    '  }',
    '}',
  ]),
  '.gitattributes': L([
    '# Generated from the list of emitted outputs (magcc build) — do not edit by hand.',
    '#',
    '# Cross-platform zero-drift parity: `check` compares generated outputs BYTE',
    '# FOR BYTE. Without this neutralisation, a Windows checkout (`core.autocrlf=true`,',
    '# the Git for Windows default) materialises them as CRLF and `check` reports a',
    '# permanent drift on a diff invisible to the eye.',
    '#',
    '# `-text` (no conversion) rather than `text eol=lf`: equivalent on text,',
    '# but `eol=lf` corrupts a binary containing `0D 0A` — and the scope below',
    '# covers whole ROOTS. Scope: the outputs of THIS build, nothing more.',
    '',
    '.claude/** -text',
    '.opencode/** -text',
    '.pi/** -text',
    'pipelines/** -text',
    '.gitattributes -text',
    'AGENTS.md -text',
    'CLAUDE.md -text',
    'opencode.json -text',
  ]),
  '.opencode/agent/own-agent.md': L([
    '---',
    'description: "Agent carried by the overlay only."',
    'mode: subagent',
    '---',
    '<!-- Generated from setup/agents/own-agent.md — do not edit by hand. -->',
    '',
    'Own body.',
  ]),
  '.opencode/agent/triage-agent.md': L([
    '---',
    'description: "Triage agent (inherited from the base)."',
    'mode: subagent',
    '---',
    '<!-- Generated from setup/agents/triage-agent.md — do not edit by hand. -->',
    '',
    'Triage body.',
  ]),
  '.opencode/command/greet.md': L([
    '---',
    'description: "Greets (inherited from the base)."',
    '---',
    '<!-- Generated from setup/commands/greet.md — do not edit by hand. -->',
    '',
    'Say hello.',
  ]),
  '.opencode/hooks/guard.mjs': L([
    '// Generated from setup/hooks/impl/guard.mjs — do not edit by hand.',
    'export function evaluate() {',
    '  return { block: false };',
    '}',
  ]),
  '.opencode/hooks/lib/util.mjs': L([
    'export const util = 1;',
  ]),
  '.opencode/plugins/guard.js': L([
    '// Generated from setup/hooks/guard.toml — do not edit by hand.',
    '',
    'import { evaluate } from "../hooks/guard.mjs"',
    '',
    'const MATCH_TOOLS = new Set(["bash", "shell"])',
    '',
    'export const GuardPlugin = async ({ $ }) => {',
    '  return {',
    '    "tool.execute.before": async (input, output) => {',
    '      if (MATCH_TOOLS.size && !MATCH_TOOLS.has(input.tool)) return',
    '      const args = output?.args ?? {}',
    '      const filePath = args.file_path || args.filePath',
    '      const payload = {',
    '        tool_input: filePath ? { ...args, file_path: filePath } : { ...args },',
    '        tool_name: input.tool,',
    '        session_id: input.sessionID,',
    '      }',
    '      const v = evaluate(payload)',
    '      if (v.block) throw new Error(v.message || v.reason || "blocked by hook guard")',
    '    },',
    '  }',
    '}',
  ]),
  '.pi/APPEND_SYSTEM.md': L([
    '<!-- Generated from setup/memory/guardrails/ — do not edit by hand. -->',
    '',
    '## Base rule',
    '',
    '> severity: important · applies_to: **',
    '',
    'The base rule body.',
    '',
    '## Own rule',
    '',
    '> severity: important',
    '',
    'The own rule body.',
  ]),
  '.pi/agents/own-agent.md': L([
    '---',
    'name: own-agent',
    'description: "Agent carried by the overlay only."',
    'model: inherit',
    '---',
    '<!-- Generated from setup/agents/own-agent.md — do not edit by hand. -->',
    '',
    'Own body.',
  ]),
  '.pi/agents/triage-agent.md': L([
    '---',
    'name: triage-agent',
    'description: "Triage agent (inherited from the base)."',
    'model: inherit',
    '---',
    '<!-- Generated from setup/agents/triage-agent.md — do not edit by hand. -->',
    '',
    'Triage body.',
  ]),
  '.pi/extensions/guard/index.ts': L([
    '// Generated from setup/hooks/guard.toml — do not edit by hand.',
    '',
    'import { spawn } from "node:child_process"',
    'import { fileURLToPath } from "node:url"',
    'import { dirname, join } from "node:path"',
    '',
    'const HERE = dirname(fileURLToPath(import.meta.url))',
    'const GUARD = join(HERE, "..", "..", "magcc-hooks", "guard.mjs")',
    '',
    '/** path/file_path/filePath -- "path" is the REAL pi field (write/edit/read/grep/find),',
    ' * "file_path"/"filePath" are the historical Claude Code conventions of the existing',
    ' * .mjs bodies (setup/hooks/impl/*.mjs) -- best effort as long as no hook is pi-only. */',
    'function pathOf(input) {',
    '  return input && (input.path ?? input.file_path ?? input.filePath)',
    '}',
    '',
    'function runGuard(payload) {',
    '  return new Promise((resolve) => {',
    '    const child = spawn("node", [GUARD], { stdio: ["pipe", "pipe", "pipe"] })',
    '    let stderr = ""',
    '    child.stderr.on("data", (d) => { stderr += String(d) })',
    '    child.on("error", (e) => resolve({ code: 1, stderr: String(e) }))',
    '    child.on("close", (code) => resolve({ code: code ?? 0, stderr }))',
    '    child.stdin.write(JSON.stringify(payload))',
    '    child.stdin.end()',
    '  })',
    '}',
    '',
    'const MATCH_TOOLS = new Set(["bash"])',
    '',
    'export default function (pi) {',
    '  pi.on("tool_call", async (event, ctx) => {',
    '    if (MATCH_TOOLS.size && !MATCH_TOOLS.has(event.toolName)) return',
    '    const input = event.input ?? {}',
    '    const filePath = pathOf(input)',
    '    const payload = {',
    '      tool_input: filePath ? { ...input, file_path: filePath } : input,',
    '      tool_name: event.toolName,',
    '      session_id: ctx?.sessionManager?.getSessionId?.(),',
    '      cwd: ctx?.cwd,',
    '    }',
    '    const r = await runGuard(payload)',
    '    if (r.code === 2) return { block: true, reason: r.stderr.trim() || "blocked by guard" }',
    '  })',
    '}',
  ]),
  '.pi/magcc-hooks/guard.mjs': L([
    '// Generated from setup/hooks/impl/guard.mjs — do not edit by hand.',
    'export function evaluate() {',
    '  return { block: false };',
    '}',
  ]),
  '.pi/magcc-hooks/lib/util.mjs': L([
    'export const util = 1;',
  ]),
  '.pi/prompts/greet.md': L([
    '---',
    'description: "Greets (inherited from the base)."',
    '---',
    '<!-- Generated from setup/commands/greet.md — do not edit by hand. -->',
    '',
    'Say hello.',
  ]),
  'AGENTS.md': L([
    '<!-- Generated from setup/memory/guardrails/ — do not edit by hand. -->',
    '',
    '## Base rule',
    '',
    '> severity: important · applies_to: **',
    '',
    'The base rule body.',
    '',
    '## Own rule',
    '',
    '> severity: important',
    '',
    'The own rule body.',
  ]),
  'CLAUDE.md': L([
    '<!-- Generated from setup/memory/guardrails/ — do not edit by hand. -->',
    '',
    '## Base rule',
    '',
    '> severity: important · applies_to: **',
    '',
    'The base rule body.',
    '',
    '## Own rule',
    '',
    '> severity: important',
    '',
    'The own rule body.',
  ]),
  'opencode.json': L([
    '{',
    '  "$schema": "https://opencode.ai/config.json",',
    '  "plugin": [',
    '    ".opencode/plugins/guard.js"',
    '  ]',
    '}',
  ]),
  'pipelines/flow.json': L([
    '{',
    '  "id": "flow",',
    '  "description": "Start to end.",',
    '  "state": {},',
    '  "nodes": [',
    '    {',
    '      "id": "start",',
    '      "type": "start"',
    '    },',
    '    {',
    '      "id": "end",',
    '      "type": "end"',
    '    }',
    '  ],',
    '  "edges": [',
    '    {',
    '      "from": "start",',
    '      "to": "end"',
    '    }',
    '  ]',
    '}',
  ]),
  'pipelines/flow.sh': L([
    '#!/usr/bin/env bash',
    '# Generated from setup/pipeline/flow.toml — do not edit by hand.',
    '#',
    '# Pipeline driver: flow',
    '# Start to end.',
    '#',
    '# Execution plan (topological order from `start`):',
    '#   start → end',
    '#',
    '# WARNING: dispatch is a PLACEHOLDER. PIPELINE-IR §11 — EXECUTION is',
    '# OUT OF SCOPE. This driver DOCUMENTS and SEQUENCES the plan; a concrete harness',
    '# plugs each step into its agent/command (harness-specific dispatch).',
    '',
    'set -euo pipefail',
    '',
    'STATE_FILE="${STATE_FILE:-.magcc/pipeline-flow.state}"',
    'MAX_ITERS="${MAX_ITERS:-10}"   # bound of the loops (back edges)',
    'mkdir -p "$(dirname "$STATE_FILE")"',
    ': > "$STATE_FILE"   # (re)initialises the pipeline state',
    '',
    '# Reads a state variable (KEY=VALUE lines; last write wins).',
    'state_get() { grep -E "^$1=" "$STATE_FILE" 2>/dev/null | tail -n1 | cut -d= -f2- || true; }',
    '# A harness writes the state via:  echo "verdict=approved" >> "$STATE_FILE"',
    '',
    '# ─── Steps (work nodes) ──────────────────────────────────────────────────',
    '',
    '# ─── Graph execution ─────────────────────────────────────────────────────',
    'run_pipeline() {',
    '  echo "PHASE end → pipeline finished"',
    '}',
    '',
    'run_pipeline "$@"',
  ]),
};

/** The pi subagent runtime is a large static file: pinned by its length and digest. */
const PI_RUNTIME_PATH = '.pi/extensions/magcc-subagents/index.ts';
const PI_RUNTIME_LENGTH = 14870;
const PI_RUNTIME_SHA256 = 'c63d4b3b64588da1a62260a19791a74b92da6b2d8daba29ffc563687d6d05952';

/** The exact paths of the reference tree, runtime included. */
const NO_LABEL_PATHS = [...Object.keys(NO_LABEL), PI_RUNTIME_PATH].sort();

/** Asserts a built tree equals the reference tree `expected` (plus the pinned pi runtime), file by file. */
function expectTree(tree: Record<string, string>, expected: Record<string, string>) {
  const runtime = tree[PI_RUNTIME_PATH];
  expect(runtime, 'pi runtime emitted').toBeDefined();
  expect(runtime.length).toBe(PI_RUNTIME_LENGTH);
  expect(createHash('sha256').update(runtime).digest('hex')).toBe(PI_RUNTIME_SHA256);
  const { [PI_RUNTIME_PATH]: _r, ...rest } = tree;
  expect(Object.keys(rest).sort()).toEqual(Object.keys(expected).sort());
  for (const [path, contents] of Object.entries(expected)) expect(rest[path], path).toBe(contents);
}

/** Applies explicit header edits to a reference tree; each `from` must occur exactly once in its file. */
function applyEdits(tree: Record<string, string>, edits: Array<[path: string, from: string, to: string]>): Record<string, string> {
  const out = { ...tree };
  for (const [path, from, to] of edits) {
    expect(out[path], `${path} in the reference tree`).toBeDefined();
    expect(out[path].split(from).length - 1, `${path}: "${from}" occurs once`).toBe(1);
    out[path] = out[path].replace(from, () => to);
  }
  return out;
}

// ── The labelled tree: ONLY the headers of the inherited entries, and the guardrails files ────
const HTML = (src: string) => `<!-- Generated from ${src} — do not edit by hand. -->`;
const SLASH = (src: string) => `// Generated from ${src} — do not edit by hand.`;
const HASH = (src: string) => `# Generated from ${src} — do not edit by hand.`;
const GUARDRAILS_DEFAULT = HTML('setup/memory/guardrails/');
const GUARDRAILS_MIXED = HTML('setup/memory/guardrails/ + shared-base:memory/guardrails/');
const MARKER = '<!-- from shared-base:memory/guardrails/base-rule.md -->';

const CLAUDE_EDITS: Array<[string, string, string]> = [
  ['.claude/agents/triage-agent.md', HTML('setup/agents/triage-agent.md'), HTML('shared-base:agents/triage-agent.md')],
  ['.claude/commands/greet.md', HTML('setup/commands/greet.md'), HTML('shared-base:commands/greet.md')],
  ['.claude/hooks/guard.mjs', SLASH('setup/hooks/impl/guard.mjs'), SLASH('shared-base:hooks/impl/guard.mjs')],
  ['CLAUDE.md', GUARDRAILS_DEFAULT, GUARDRAILS_MIXED],
  ['CLAUDE.md', '## Base rule', `${MARKER}\n## Base rule`],
];
const OPENCODE_EDITS: Array<[string, string, string]> = [
  ['.opencode/agent/triage-agent.md', HTML('setup/agents/triage-agent.md'), HTML('shared-base:agents/triage-agent.md')],
  ['.opencode/command/greet.md', HTML('setup/commands/greet.md'), HTML('shared-base:commands/greet.md')],
  ['.opencode/hooks/guard.mjs', SLASH('setup/hooks/impl/guard.mjs'), SLASH('shared-base:hooks/impl/guard.mjs')],
  ['.opencode/plugins/guard.js', SLASH('setup/hooks/guard.toml'), SLASH('shared-base:hooks/guard.toml')],
  ['AGENTS.md', GUARDRAILS_DEFAULT, GUARDRAILS_MIXED],
  ['AGENTS.md', '## Base rule', `${MARKER}\n## Base rule`],
];
const PI_EDITS: Array<[string, string, string]> = [
  ['.pi/agents/triage-agent.md', HTML('setup/agents/triage-agent.md'), HTML('shared-base:agents/triage-agent.md')],
  ['.pi/prompts/greet.md', HTML('setup/commands/greet.md'), HTML('shared-base:commands/greet.md')],
  ['.pi/magcc-hooks/guard.mjs', SLASH('setup/hooks/impl/guard.mjs'), SLASH('shared-base:hooks/impl/guard.mjs')],
  ['.pi/extensions/guard/index.ts', SLASH('setup/hooks/guard.toml'), SLASH('shared-base:hooks/guard.toml')],
  ['.pi/APPEND_SYSTEM.md', GUARDRAILS_DEFAULT, GUARDRAILS_MIXED],
  ['.pi/APPEND_SYSTEM.md', '## Base rule', `${MARKER}\n## Base rule`],
];
const PIPELINE_EDITS: Array<[string, string, string]> = [
  ['pipelines/flow.sh', HASH('setup/pipeline/flow.toml'), HASH('shared-base:pipeline/flow.toml')],
];

/** The projection of each target: edits restricted to its files (the pipeline driver is target-agnostic). */
const TARGET_EDITS = {
  'claude-code': CLAUDE_EDITS,
  opencode: OPENCODE_EDITS,
  pi: PI_EDITS,
  'pipeline-driver': PIPELINE_EDITS,
} as const;
const ALL_EDITS = [...CLAUDE_EDITS, ...OPENCODE_EDITS, ...PI_EDITS, ...PIPELINE_EDITS];
const NO_LABEL_FILE_COUNT = NO_LABEL_PATHS.length;

// ── (e) WITHOUT the key: the tree is the reference tree, byte for byte ────────────────────────
describe('(e) without [setup] base_label the emitted tree is unchanged, byte for byte', () => {
  test('the whole tree (3 targets, pipeline driver, hook libs, .gitattributes) equals the reference tree', () => {
    const { tree } = buildOk(mkProject());
    expect(Object.keys(tree).sort()).toEqual(NO_LABEL_PATHS);
    expectTree(tree, NO_LABEL);
  });

  test('the headers of the inherited entries keep the default `setup/…` form', () => {
    const { tree } = buildOk(mkProject());
    expect(tree['.claude/agents/triage-agent.md']).toContain(HTML('setup/agents/triage-agent.md'));
    expect(tree['.opencode/hooks/guard.mjs']).toContain(SLASH('setup/hooks/impl/guard.mjs'));
    expect(tree['pipelines/flow.sh']).toContain(HASH('setup/pipeline/flow.toml'));
    expect(tree['CLAUDE.md'].split('\n')[0]).toBe(GUARDRAILS_DEFAULT);
    expect(tree['CLAUDE.md']).not.toContain('<!-- from ');
  });

  test('no diagnostic about the feature on a plain composition (neither a new WARN nor an unknown key)', () => {
    const { stderr } = buildOk(mkProject());
    expect(warnLines(stderr).filter((l) => /base.label/i.test(l))).toEqual([]);
  });

  test('`check` after `build`: parity OK', () => {
    const p = mkProject();
    buildOk(p);
    const r = runCli(['check', p.proj]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain('parity OK');
  });
});

// ── (f) WITH the key: only the inherited headers and the guardrails files change ──────────────
describe('(f) with [setup] base_label only the headers of the inherited entries change', () => {
  const LABEL = 'base_label = "shared-base"\n';

  test('the whole tree equals the reference tree with exactly the expected header and marker edits', () => {
    const { tree } = buildOk(mkProject(LABEL));
    expectTree(tree, applyEdits(NO_LABEL, ALL_EDITS));
  });

  for (const [target, edits] of Object.entries(TARGET_EDITS)) {
    test(`target ${target}: each inherited entry names the label, in its own comment style`, () => {
      const { tree } = buildOk(mkProject(LABEL));
      const expected = applyEdits(NO_LABEL, ALL_EDITS);
      expect(edits.length).toBeGreaterThan(0);
      for (const path of new Set(edits.map((e) => e[0]))) expect(tree[path], path).toBe(expected[path]);
    });
  }

  test('the entries carried by the overlay keep the default header', () => {
    const { tree } = buildOk(mkProject(LABEL));
    expect(tree['.claude/agents/triage-agent.md']).toContain('shared-base:agents/triage-agent.md'); // the label is in effect
    for (const p of ['.claude/agents/own-agent.md', '.opencode/agent/own-agent.md', '.pi/agents/own-agent.md']) {
      expect(tree[p], p).toContain(HTML('setup/agents/own-agent.md'));
      expect(tree[p], p).not.toContain('shared-base');
    }
  });

  test('every file that is not a header carrier is identical to the reference tree (JSON, hook libs, settings, runtime)', () => {
    const { tree } = buildOk(mkProject(LABEL));
    expect(tree['CLAUDE.md']).toContain(MARKER); // the label is in effect
    const touched = new Set(ALL_EDITS.map((e) => e[0]));
    const same = NO_LABEL_PATHS.filter((p) => !touched.has(p) && p !== PI_RUNTIME_PATH);
    expect(same).toContain('.claude/settings.json');
    expect(same).toContain('opencode.json');
    expect(same).toContain('pipelines/flow.json');
    expect(same).toContain('.claude/hooks/lib/util.mjs');
    for (const p of same) expect(tree[p], p).toBe(NO_LABEL[p]);
  });

  test('the label is a name, never a disk path: no emitted file carries the base directory', () => {
    const p = mkProject(LABEL);
    const { tree } = buildOk(p);
    expect(tree['CLAUDE.md']).toContain(MARKER); // the label is in effect
    expect(Object.keys(tree).length).toBe(NO_LABEL_FILE_COUNT);
    for (const [path, contents] of Object.entries(tree)) expect(contents, path).not.toContain(p.base);
  });

  test('`check` after `build`: parity OK, and a second build changes nothing', () => {
    const p = mkProject(LABEL);
    const first = buildOk(p).tree;
    expect(first['CLAUDE.md']).toContain(MARKER); // the label really is applied
    expect(runCli(['build', p.proj]).exitCode).toBe(0);
    expect(snapshot(p.out)).toEqual(first);
    const r = runCli(['check', p.proj]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain('parity OK');
  });
});

// ── (g) diagnostics, exact texts ──────────────────────────────────────────────────────────────
const INVALID_LABEL_WARN = (field: string, value: string) =>
  `WARN: ${field}: ${value} is not a valid base label ` +
  '(1 to 64 characters from A-Z, a-z, 0-9, "_" and "-", starting and ending with a letter or a digit, no "--") ' +
  '— dropped; headers keep the default form.';
const labelWarns = (stderr: string) => warnLines(stderr).filter((l) => /base.label/i.test(l));

/** A NON-composed project (no `extends`): its own `setup/` is the single setup. */
function mkPlainProject(manifest: string): { dir: string; manifestPath: string } {
  const dir = freshDir('magcc-label-plain-');
  mkdirSync(join(dir, 'setup', 'agents'), { recursive: true });
  writeFileSync(join(dir, 'setup', 'model-policy.toml'), POLICY);
  writeFileSync(join(dir, 'setup', 'agents', 'own-agent.md'), agentMd('own-agent', 'Agent of the project.', 'Own body.'));
  writeFileSync(join(dir, 'setup.toml'), manifest);
  return { dir, manifestPath: join(dir, 'setup.toml') };
}

describe('(g) diagnostics', () => {
  test('(b) a label without `extends` has no effect: one precise WARN, headers keep the default form', () => {
    const { dir, manifestPath } = mkPlainProject('[setup]\nbase_label = "shared-base"\n');
    const r = runCli(['build', dir]);
    expect(r.exitCode).toBe(0);
    expect(labelWarns(r.stderr)).toEqual([
      `WARN: ${manifestPath}: [setup] base_label has no effect without [setup] extends (nothing is composed) — ignored.`,
    ]);
    expect(readFileSync(join(dir, '.claude', 'agents', 'own-agent.md'), 'utf8'))
      .toContain(HTML('setup/agents/own-agent.md'));
  });

  test('(a) an invalid label: one precise WARN naming the manifest and the value, the tree is the reference tree', () => {
    const p = mkProject('base_label = "bad label"\n');
    const { tree, stderr } = buildOk(p);
    expect(labelWarns(stderr)).toEqual([INVALID_LABEL_WARN(`${join(p.proj, 'setup.toml')}: [setup] base_label`, '"bad label"')]);
    expectTree(tree, NO_LABEL);
  });

  test('(a) a label that is not a string is dropped with the same WARN, no hard error', () => {
    const p = mkProject('base_label = 42\n');
    const { tree, stderr } = buildOk(p);
    expect(labelWarns(stderr)).toEqual([INVALID_LABEL_WARN(`${join(p.proj, 'setup.toml')}: [setup] base_label`, '42')]);
    expectTree(tree, NO_LABEL);
  });

  test('(a) a path is not a label', () => {
    const p = mkProject('base_label = "../base"\n');
    const { tree, stderr } = buildOk(p);
    expect(labelWarns(stderr)).toEqual([INVALID_LABEL_WARN(`${join(p.proj, 'setup.toml')}: [setup] base_label`, '"../base"')]);
    expectTree(tree, NO_LABEL);
  });

  test('(c) layering without a label: one WARN counting the inherited entries and naming the first; sorties unchanged', () => {
    const { tree, stderr } = buildOk(mkProject('exclude = ["command:greet"]\n'));
    expect(labelWarns(stderr)).toEqual([
      'WARN: composition: no base label — inherited entries: 4 (first: "agent:triage-agent"); ' +
      'their "generated" header keeps the default "setup/" source, which names no file of this project — ' +
      'declare [setup] base_label.',
    ]);
    // the excluded command is gone, everything else is the reference tree (default headers)
    const expected = Object.fromEntries(Object.entries(NO_LABEL).filter(([p]) => !/greet\.md$/.test(p)));
    expectTree(tree, expected);
  });

  test('(a)+(c) layering with an invalid label: both WARNs, default headers', () => {
    const p = mkProject('exclude = ["command:greet"]\nbase_label = "bad label"\n');
    const { tree, stderr } = buildOk(p);
    expect(labelWarns(stderr).sort()).toEqual([
      'WARN: composition: no base label — inherited entries: 4 (first: "agent:triage-agent"); ' +
      'their "generated" header keeps the default "setup/" source, which names no file of this project — ' +
      'declare [setup] base_label.',
      INVALID_LABEL_WARN(`${join(p.proj, 'setup.toml')}: [setup] base_label`, '"bad label"'),
    ].sort());
    expect(tree['.claude/agents/triage-agent.md']).toContain(HTML('setup/agents/triage-agent.md'));
  });

  test('layering WITH a label: no label diagnostic, inherited headers labelled, the excluded entry absent', () => {
    const { tree, stderr } = buildOk(mkProject('exclude = ["command:greet"]\nbase_label = "shared-base"\n'));
    expect(labelWarns(stderr)).toEqual([]);
    const expected = Object.fromEntries(Object.entries(applyEdits(NO_LABEL, ALL_EDITS)).filter(([p]) => !/greet\.md$/.test(p)));
    // the greet edits were applied to files that are filtered out: the remaining files are what is compared
    expectTree(tree, expected);
  });
});

// ── (h) the token is declared by the three targets: no loss reported ──────────────────────────
describe('(h) the provenance-label token', () => {
  test('claude-code, opencode and pi each declare it in capabilities()', () => {
    expect(claudeEmitter.capabilities().has('provenance-label')).toBe(true);
    expect(opencodeEmitter.capabilities().has('provenance-label')).toBe(true);
    expect(piEmitter.capabilities().has('provenance-label')).toBe(true);
  });

  test('a labelled build on the three targets reports no capability gap and no unknown key', () => {
    const r = buildOk(mkProject('base_label = "shared-base"\n'));
    const warns = warnLines(r.stderr);
    expect(warns.filter((l) => l.includes('cannot express'))).toEqual([]);
    expect(warns.filter((l) => l.includes('provenance-label'))).toEqual([]);
    expect(warns.filter((l) => l.includes('unknown key'))).toEqual([]);
    expect(r.tree['CLAUDE.md']).toContain(MARKER); // the label is really in effect (the test is not vacuous)
  });
});
