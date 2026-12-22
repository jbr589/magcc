// CLI end to end: REAL idempotence on disk (never in the repository, always under a
// mkdtempSync(os.tmpdir())) + coverage of the exit codes (build OK = 0, check drift = 1).
// The CLI is driven in a subprocess (`src/bin.ts`), as a real user would.
import { test, expect, afterEach } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CLI = join(import.meta.dir, '..', 'src', 'bin.ts');

const POLICY = `default_provider = "anthropic"
[tiers.anthropic]
fast = "claude-haiku-4-5"
standard = "claude-sonnet-5"
deep = "claude-opus-4-8"
[tiers.github-copilot]
fast = "github-copilot/claude-haiku-4.5"
standard = "github-copilot/claude-sonnet-4.5"
[fallbacks.github-copilot]
deep = "standard"
`;

const AGENT = `---
id: demo-agent
description: "Demo e2e agent."
tier: standard
capabilities: [read, write, edit, shell, search]
access:
  read: ["**"]
  write: ["**"]
  edit: ["**"]
---
Demo body.`;

const COMMAND = `---
id: greet
description: "Greets."
tier: fast
capabilities: [read]
args:
  - { name: who, required: true }
---
Greets {{who}}.`;

// Never in the repository: always under os.tmpdir(). Cleaned up after each test.
const dirsToClean: string[] = [];

function mkFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), 'magcc-e2e-'));
  dirsToClean.push(dir);
  mkdirSync(join(dir, 'setup', 'agents'), { recursive: true });
  mkdirSync(join(dir, 'setup', 'commands'), { recursive: true });
  writeFileSync(join(dir, 'setup', 'model-policy.toml'), POLICY);
  writeFileSync(join(dir, 'setup', 'agents', 'demo-agent.md'), AGENT);
  writeFileSync(join(dir, 'setup', 'commands', 'greet.md'), COMMAND);
  return dir;
}

function freshDir(prefix = 'magcc-e2e-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirsToClean.push(dir);
  return dir;
}

function runCli(args: string[]): { exitCode: number; stdout: string; stderr: string } {
  const p = Bun.spawnSync(['bun', CLI, ...args]);
  return { exitCode: p.exitCode ?? -1, stdout: p.stdout.toString(), stderr: p.stderr.toString() };
}

afterEach(() => {
  while (dirsToClean.length) {
    const d = dirsToClean.pop()!;
    rmSync(d, { recursive: true, force: true });
  }
});

test('cli build warns of unsupported ask-user filters and emits no hook on those targets', () => {
  const dir = mkFixture();
  const hooks = join(dir, 'setup', 'hooks');
  mkdirSync(join(hooks, 'impl'), { recursive: true });
  writeFileSync(join(hooks, 'journal.toml'), 'event = "post-tool"\nmatch = ["ask-user"]\n');
  writeFileSync(join(hooks, 'impl', 'journal.mjs'), 'export function evaluate() {}');
  writeFileSync(join(hooks, 'invalid.toml'), 'event = "post-tool"\nmatch = ["ask-users"]\n');
  writeFileSync(join(hooks, 'impl', 'invalid.mjs'), 'export function evaluate() {}');

  const result = runCli(['build', dir]);
  expect(result.exitCode, result.stderr).toBe(0);
  const warnings = result.stderr.split('\n').filter((line) => line.includes('cannot express "hook:match:ask-user"'));
  expect(warnings).toHaveLength(2);
  for (const target of ['opencode', 'pi']) {
    expect(warnings.some((line) => line.startsWith(`WARN: target "${target}"`) && line.includes('hook "journal"'))).toBe(true);
  }
  const settings = JSON.parse(readFileSync(join(dir, '.claude', 'settings.json'), 'utf8'));
  expect(settings.hooks.PostToolUse).toHaveLength(1);
  expect(settings.hooks.PostToolUse[0].matcher).toMatch(/^[A-Za-z]+$/);
  expect(existsSync(join(dir, '.claude', 'hooks', 'journal.mjs'))).toBe(true);
  expect(existsSync(join(dir, '.claude', 'hooks', 'invalid.mjs'))).toBe(false);
  expect(existsSync(join(dir, '.opencode', 'plugins', 'journal.js'))).toBe(false);
  expect(existsSync(join(dir, '.pi', 'extensions', 'journal', 'index.ts'))).toBe(false);
});

// ── real build on disk ───────────────────────────────────────────────────
test('cli build: exit 0, emits the expected files on disk (never in the repository)', () => {
  const dir = mkFixture();
  const r = runCli(['build', dir]);
  expect(r.exitCode).toBe(0);
  expect(r.stdout).toContain('files emitted');
  expect(existsSync(join(dir, '.claude', 'agents', 'demo-agent.md'))).toBe(true);
  expect(existsSync(join(dir, '.opencode', 'agent', 'demo-agent.md'))).toBe(true);
  expect(existsSync(join(dir, '.claude', 'commands', 'greet.md'))).toBe(true);
  const claudeAgent = readFileSync(join(dir, '.claude', 'agents', 'demo-agent.md'), 'utf8');
  expect(claudeAgent).toContain('model: sonnet');
});

// ── check after build → parity, empty diff on the 2nd pass ───────────────
test('cli check after build: parity OK, exit 0 (empty diff on the 2nd pass)', () => {
  const dir = mkFixture();
  expect(runCli(['build', dir]).exitCode).toBe(0);
  const r = runCli(['check', dir]);
  expect(r.exitCode).toBe(0);
  expect(r.stdout).toContain('parity OK');
  expect(r.stderr).not.toContain('out of sync');
});

// ── real idempotence on disk (build x2 = identical bytes) ────────────────
test('cli build: real idempotence on disk (second build = byte-for-byte identical files)', () => {
  const dir = mkFixture();
  expect(runCli(['build', dir]).exitCode).toBe(0);
  const claude1 = readFileSync(join(dir, '.claude', 'agents', 'demo-agent.md'), 'utf8');
  const opencode1 = readFileSync(join(dir, '.opencode', 'agent', 'demo-agent.md'), 'utf8');
  const cmd1 = readFileSync(join(dir, '.claude', 'commands', 'greet.md'), 'utf8');
  expect(runCli(['build', dir]).exitCode).toBe(0);
  const claude2 = readFileSync(join(dir, '.claude', 'agents', 'demo-agent.md'), 'utf8');
  const opencode2 = readFileSync(join(dir, '.opencode', 'agent', 'demo-agent.md'), 'utf8');
  const cmd2 = readFileSync(join(dir, '.claude', 'commands', 'greet.md'), 'utf8');
  expect(claude2).toBe(claude1);
  expect(opencode2).toBe(opencode1);
  expect(cmd2).toBe(cmd1);
});

// ── check detects a fabricated drift → exit 1 ────────────────────────────
test('cli check: drift fabricated on disk → exit 1 + path reported on stderr', () => {
  const dir = mkFixture();
  expect(runCli(['build', dir]).exitCode).toBe(0);
  const target = join(dir, '.claude', 'agents', 'demo-agent.md');
  writeFileSync(target, readFileSync(target, 'utf8') + '\nDRIFT MANUEL\n');
  const r = runCli(['check', dir]);
  expect(r.exitCode).toBe(1);
  expect(r.stderr).toContain('out of sync');
  expect(r.stderr).toContain('.claude/agents/demo-agent.md');
});

// ── cross-emitter parity of `capabilities` (opencode allowlist still open) ──
// Same IR (command + agent with an allowlist): Claude really RESTRICTS the
// tools (allowed-tools:/tools:); opencode CANNOT express it (allowlist not
// implemented) → it must WARN that it cannot express «capabilities» for EACH
// of the two sources. This test fails if the WARN disappears without the opencode
// allowlist being implemented (the opencode assertion would then need strengthening).
const CAP_AGENT = `---
id: reviewer
description: "Read-only review."
tier: standard
capabilities: [read, search]
access:
  read: ["**"]
  write: []
  edit: []
---
Reviewer body.`;

const CAP_COMMAND = `---
id: summarize
description: "Summarises an input."
tier: standard
capabilities: [read]
args: []
---
Summarises.`;

function mkCapFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), 'magcc-e2e-cap-'));
  dirsToClean.push(dir);
  mkdirSync(join(dir, 'setup', 'agents'), { recursive: true });
  mkdirSync(join(dir, 'setup', 'commands'), { recursive: true });
  writeFileSync(join(dir, 'setup', 'model-policy.toml'), POLICY);
  writeFileSync(join(dir, 'setup', 'agents', 'reviewer.md'), CAP_AGENT);
  writeFileSync(join(dir, 'setup', 'commands', 'summarize.md'), CAP_COMMAND);
  return dir;
}

test('cli build: Claude really restricts capabilities (allowed-tools:/tools:), opencode WARNs for lack of being able to', () => {
  const dir = mkCapFixture();
  const r = runCli(['build', dir]);
  expect(r.exitCode).toBe(0);

  // Claude: the restriction is REALLY rendered (lossless).
  const claudeCmd = readFileSync(join(dir, '.claude', 'commands', 'summarize.md'), 'utf8');
  expect(claudeCmd).toContain('allowed-tools: Read');
  const claudeAgent = readFileSync(join(dir, '.claude', 'agents', 'reviewer.md'), 'utf8');
  expect(claudeAgent).toContain('tools: Read, Grep, Glob');

  // opencode: the allowlist is LOST — no allowed-tools, no tools:. The read-only agent is only
  // denied the built-in tools it does not name.
  const opencodeCmd = readFileSync(join(dir, '.opencode', 'command', 'summarize.md'), 'utf8');
  expect(opencodeCmd).not.toContain('allowed-tools');
  expect(opencodeCmd).not.toContain('tools:');
  const opencodeAgent = readFileSync(join(dir, '.opencode', 'agent', 'reviewer.md'), 'utf8');
  expect(opencodeAgent).toContain('  bash: deny\n');
  expect(opencodeAgent).not.toContain('allow');

  // The explicit-loss WARN must name BOTH sources — command AND agent.
  expect(r.stderr).toContain(
    'WARN: target "opencode" cannot express "capabilities" — command "summarize"',
  );
  expect(r.stderr).toContain(
    'WARN: target "opencode" cannot express "capabilities" — agent "reviewer"',
  );
});

// ── a pipeline with an unknown `ref` must FAIL THE EMISSION (not just the pure
// validatePipeline diagnostic, already covered by packages/core/test) — the CLI
// (emitPipelines) must throw before writing any file, with a non-zero code and
// the name of the pipeline + the faulty reference on stderr.
const PIPELINE_BAD_REF = `[pipeline]
id = "broken"
description = "pipeline with an unknown ref"

[[node]]
id = "start"
type = "start"
[[node]]
id = "work"
type = "agent"
ref = "ghost-agent"
[[node]]
id = "end"
type = "end"

[[edge]]
from = "start"
to = "work"
[[edge]]
from = "work"
to = "end"
`;

test('cli build: pipeline with an unknown ref → emission rejected (non-zero exit), NO file written', () => {
  const dir = mkdtempSync(join(tmpdir(), 'magcc-e2e-pipeline-'));
  dirsToClean.push(dir);
  mkdirSync(join(dir, 'setup', 'pipeline'), { recursive: true });
  writeFileSync(join(dir, 'setup', 'model-policy.toml'), POLICY);
  writeFileSync(join(dir, 'setup', 'pipeline', 'broken.toml'), PIPELINE_BAD_REF);
  const r = runCli(['build', dir]);
  expect(r.exitCode).not.toBe(0);
  expect(r.stderr).toContain('broken');
  expect(r.stderr).toContain('ghost-agent');
  // Hard error BEFORE writing: nothing was emitted on disk.
  expect(existsSync(join(dir, 'pipelines'))).toBe(false);
  expect(existsSync(join(dir, '.claude'))).toBe(false);
});

// ── agent "mcp: […]" — consumed by NO target → WARN on both ──
const MCP_BINDING_AGENT = `---
id: knowledge-agent
description: "Agent bound to an MCP server."
tier: standard
capabilities: [read]
mcp: [knowledge]
---
Body.`;

test('cli build: agent "mcp: [knowledge]" → WARN "agent:mcp-binding" for BOTH targets', () => {
  const dir = mkdtempSync(join(tmpdir(), 'magcc-e2e-mcpbind-'));
  dirsToClean.push(dir);
  mkdirSync(join(dir, 'setup', 'agents'), { recursive: true });
  writeFileSync(join(dir, 'setup', 'model-policy.toml'), POLICY);
  writeFileSync(join(dir, 'setup', 'agents', 'knowledge-agent.md'), MCP_BINDING_AGENT);
  const r = runCli(['build', dir]);
  expect(r.exitCode).toBe(0); // lossy WARN, not a hard error
  expect(r.stderr).toContain(
    'WARN: target "claude-code" cannot express "agent:mcp-binding" — agent "knowledge-agent"',
  );
  expect(r.stderr).toContain(
    'WARN: target "opencode" cannot express "agent:mcp-binding" — agent "knowledge-agent"',
  );
  expect(r.stderr).toContain('mcp: [knowledge]');
});

// ── event "stop" — Claude expresses it, opencode WARN+SKIP (IR-SPEC §7.1 "—") ─────
const STOP_HOOK_TOML = `id = "stop-hook"
description = "Hook sur stop."
event = "stop"
match = []
contract = "block-on-exit-2"`;

const STOP_HOOK_IMPL = 'export function evaluate() { return { block: false }; }';

test('cli build: hook event "stop" → WARN "event:stop" for opencode ONLY, never Claude', () => {
  const dir = mkdtempSync(join(tmpdir(), 'magcc-e2e-stop-'));
  dirsToClean.push(dir);
  mkdirSync(join(dir, 'setup', 'hooks', 'impl'), { recursive: true });
  writeFileSync(join(dir, 'setup', 'model-policy.toml'), POLICY);
  writeFileSync(join(dir, 'setup', 'hooks', 'stop-hook.toml'), STOP_HOOK_TOML);
  writeFileSync(join(dir, 'setup', 'hooks', 'impl', 'stop-hook.mjs'), STOP_HOOK_IMPL);
  const r = runCli(['build', dir]);
  expect(r.exitCode).toBe(0);
  expect(r.stderr).toContain('WARN: target "opencode" cannot express "event:stop" — hook "stop-hook"');
  expect(r.stderr).not.toContain('WARN: target "claude-code" cannot express "event:stop"');
  // Real effect on disk: Claude emits the hook (settings.json → Stop), opencode does not.
  expect(existsSync(join(dir, '.claude', 'hooks', 'stop-hook.mjs'))).toBe(true);
  const settings = JSON.parse(readFileSync(join(dir, '.claude', 'settings.json'), 'utf8'));
  expect(settings.hooks.Stop).toBeDefined();
  expect(existsSync(join(dir, '.opencode', 'plugins', 'stop-hook.js'))).toBe(false);
});

// ── event "session-end" — Claude expresses it (SessionEnd), opencode WARN+SKIP ───
// (IR-SPEC §7.1 "—", same treatment as "stop" above — "stop" is not reused, as it
// has the wrong semantics: "stop" = per turn, "session-end" = real end of session).
const SESSION_END_HOOK_TOML = `id = "session-end-hook"
description = "Hook sur session-end."
event = "session-end"
match = []
contract = "block-on-exit-2"`;

const SESSION_END_HOOK_IMPL = 'export function evaluate() { return { block: false }; }';

test('cli build: hook event "session-end" → WARN "event:session-end" for opencode ONLY, never Claude', () => {
  const dir = mkdtempSync(join(tmpdir(), 'magcc-e2e-session-end-'));
  dirsToClean.push(dir);
  mkdirSync(join(dir, 'setup', 'hooks', 'impl'), { recursive: true });
  writeFileSync(join(dir, 'setup', 'model-policy.toml'), POLICY);
  writeFileSync(join(dir, 'setup', 'hooks', 'session-end-hook.toml'), SESSION_END_HOOK_TOML);
  writeFileSync(join(dir, 'setup', 'hooks', 'impl', 'session-end-hook.mjs'), SESSION_END_HOOK_IMPL);
  const r = runCli(['build', dir]);
  expect(r.exitCode).toBe(0);
  expect(r.stderr).toContain(
    'WARN: target "opencode" cannot express "event:session-end" — hook "session-end-hook"',
  );
  expect(r.stderr).not.toContain('WARN: target "claude-code" cannot express "event:session-end"');
  // Real effect on disk: Claude emits the hook (settings.json → SessionEnd), opencode does not.
  expect(existsSync(join(dir, '.claude', 'hooks', 'session-end-hook.mjs'))).toBe(true);
  const settings = JSON.parse(readFileSync(join(dir, '.claude', 'settings.json'), 'utf8'));
  expect(settings.hooks.SessionEnd).toBeDefined();
  expect(existsSync(join(dir, '.opencode', 'plugins', 'session-end-hook.js'))).toBe(false);
});

// ── two sources declaring the SAME id → fail-fast collision ──────────────────
const AGENT_DUP_A = `---
id: dup-agent
description: "First file."
tier: standard
capabilities: [read]
---
Body A.`;

const AGENT_DUP_B = `---
id: dup-agent
description: "Second file, same id."
tier: standard
capabilities: [read]
---
Body B.`;

test('cli build: two agent files declaring the SAME id → fail-fast error naming both files (assertUniqueIds)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'magcc-e2e-dupid-'));
  dirsToClean.push(dir);
  mkdirSync(join(dir, 'setup', 'agents'), { recursive: true });
  writeFileSync(join(dir, 'setup', 'model-policy.toml'), POLICY);
  writeFileSync(join(dir, 'setup', 'agents', 'agent-a.md'), AGENT_DUP_A);
  writeFileSync(join(dir, 'setup', 'agents', 'agent-b.md'), AGENT_DUP_B);
  const r = runCli(['build', dir]);
  expect(r.exitCode).not.toBe(0);
  expect(r.stderr).toContain('dup-agent');
  expect(r.stderr).toContain('agent-a.md');
  expect(r.stderr).toContain('agent-b.md');
  expect(r.stderr).toContain('collision');
  expect(existsSync(join(dir, '.claude'))).toBe(false);
});

// ── collision of the EMITTED PATH between two DIFFERENT sources (hook vs lib) ─
// A hook id containing "/" ("lib/shared") used to be a path-collision risk: its
// body lived under `impl/lib/<x>.mjs`, the directory of the shared Node libs
// (`loadHookLibs` scans `impl/lib/*.mjs`), so the hook and the lib were emitted
// under the same target path `.claude/hooks/lib/<x>.mjs`. That cross-kind
// collision is now closed upstream: entity ids are validated at parse time, and
// "lib/shared" is outside the id vocabulary. The hook is therefore WARNed about
// (the WARN quotes the raw value) and falls back to the id derived from its file
// name ("shared-hook"); the shared lib keeps its own path. `assertNoPathCollisions`
// remains the safety net behind this validation.
const LIB_COLLIDE_HOOK_TOML = `id = "lib/shared"
description = "Hook whose id collides with a shared lib."
event = "pre-tool"
match = ["write"]
contract = "block-on-exit-2"`;

const SHARED_LIB_SRC = 'export function evaluate() { return { block: false }; }';

test('cli build: hook id "lib/shared" is refused at parse → WARN quoting it, hook falls back to "shared-hook", lib keeps lib/shared.mjs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'magcc-e2e-pathcol-'));
  dirsToClean.push(dir);
  mkdirSync(join(dir, 'setup', 'hooks', 'impl', 'lib'), { recursive: true });
  writeFileSync(join(dir, 'setup', 'model-policy.toml'), POLICY);
  writeFileSync(join(dir, 'setup', 'hooks', 'shared-hook.toml'), LIB_COLLIDE_HOOK_TOML);
  writeFileSync(join(dir, 'setup', 'hooks', 'impl', 'lib', 'shared.mjs'), SHARED_LIB_SRC);
  const r = runCli(['build', dir]);
  expect(r.exitCode).toBe(0);
  expect(r.stderr).toContain('WARN');
  expect(r.stderr).toContain('"lib/shared"');
  expect(r.stderr).not.toContain('emitted path collision');
  expect(existsSync(join(dir, '.claude', 'hooks', 'shared-hook.mjs'))).toBe(true);
  expect(readFileSync(join(dir, '.claude', 'hooks', 'lib', 'shared.mjs'), 'utf8')).toContain(SHARED_LIB_SRC);
});

// ── unrecognised edge condition → "dead edge" WARN, not an error ─
const PIPELINE_BAD_COND = `[pipeline]
id = "warn-cond"

[[node]]
id = "start"
type = "start"
[[node]]
id = "end"
type = "end"

[[edge]]
from = "start"
to = "end"
condition = "foo ~~ bar"
`;

test('cli build: unrecognised edge condition ("foo ~~ bar") → "dead edge" WARN, build still exits 0', () => {
  const dir = mkdtempSync(join(tmpdir(), 'magcc-e2e-cond-'));
  dirsToClean.push(dir);
  mkdirSync(join(dir, 'setup', 'pipeline'), { recursive: true });
  writeFileSync(join(dir, 'setup', 'model-policy.toml'), POLICY);
  writeFileSync(join(dir, 'setup', 'pipeline', 'warn-cond.toml'), PIPELINE_BAD_COND);
  const r = runCli(['build', dir]);
  expect(r.exitCode).toBe(0);
  expect(r.stderr).toContain('unrecognised condition "foo ~~ bar"');
  expect(r.stderr).toContain('dead edge');
  expect(existsSync(join(dir, 'pipelines', 'warn-cond.sh'))).toBe(true);
});

// ── hook body (.mjs) not found → WARN + EMPTY body emitted (no silent loss) ──
test('cli build: hook without impl/<id>.mjs → "body not found" WARN and hook emitted with an empty body', () => {
  const dir = mkdtempSync(join(tmpdir(), 'magcc-e2e-hook-'));
  dirsToClean.push(dir);
  mkdirSync(join(dir, 'setup', 'hooks', 'impl'), { recursive: true });
  writeFileSync(join(dir, 'setup', 'model-policy.toml'), POLICY);
  // Hook declaration WITHOUT the sibling impl/orphan-gate.mjs file → fail-open to be reported.
  writeFileSync(
    join(dir, 'setup', 'hooks', 'orphan-gate.toml'),
    'id = "orphan-gate"\nevent = "pre-tool"\nmatch = ["shell"]\n',
  );
  const r = runCli(['build', dir]);
  expect(r.exitCode).toBe(0);
  // Without a body, we WARN instead of losing it silently.
  expect(r.stderr).toContain('hook "orphan-gate"');
  expect(r.stderr).toContain('body not found');
  // The hook is still emitted on the Claude side (with an empty body) — settings.json present.
  expect(existsSync(join(dir, '.claude', 'settings.json'))).toBe(true);
});

// ── Cross-platform parity: CRLF sources → outputs IDENTICAL to those of an
// LF checkout. MEASURED defect (Windows clone, core.autocrlf=true): the hook
// bodies `impl/*.mjs` are copied VERBATIM into the outputs, so a CRLF checkout
// made `check` diverge on 16 files although no output had moved. The fix
// normalises at the I/O edge (`readSource`) — this test exercises it end to
// end, by the only observable route: two builds, same bytes.
test('cli build: CRLF sources produce outputs IDENTICAL to LF sources', () => {
  const HOOK_TOML = 'id = "eol-gate"\nevent = "pre-tool"\nmatch = ["write"]\nimpl = "impl/eol-gate.mjs"\n';
  const HOOK_IMPL = 'export function evaluate(payload) {\n  return { block: false };\n}\n';

  function buildWith(eol: 'lf' | 'crlf'): Map<string, string> {
    const dir = mkdtempSync(join(tmpdir(), `magcc-e2e-${eol}-`));
    dirsToClean.push(dir);
    const w = (rel: string, body: string) =>
      writeFileSync(join(dir, rel), eol === 'crlf' ? body.replace(/\n/g, '\r\n') : body);
    mkdirSync(join(dir, 'setup', 'agents'), { recursive: true });
    mkdirSync(join(dir, 'setup', 'hooks', 'impl'), { recursive: true });
    w(join('setup', 'model-policy.toml'), POLICY);
    w(join('setup', 'agents', 'demo-agent.md'), `${AGENT}\n`);
    w(join('setup', 'hooks', 'eol-gate.toml'), HOOK_TOML);
    w(join('setup', 'hooks', 'impl', 'eol-gate.mjs'), HOOK_IMPL);
    expect(runCli(['build', dir]).exitCode).toBe(0);
    const outs = ['.claude/agents/demo-agent.md', '.claude/hooks/eol-gate.mjs', '.claude/settings.json'];
    return new Map(outs.map((p) => [p, readFileSync(join(dir, ...p.split('/')), 'utf8')]));
  }

  const lf = buildWith('lf');
  const crlf = buildWith('crlf');
  for (const [path, contents] of lf) {
    expect(crlf.get(path)).toBe(contents);        // same bytes, whatever the checkout
    expect(crlf.get(path)).not.toContain('\r');   // and strictly LF, not CRLF « on both sides »
  }
});
