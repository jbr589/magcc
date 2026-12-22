// ISOLATED coverage of packages/emitter-pi/src/agents.ts.
// Pattern: packages/emitter-claude-code/test/emit.test.ts — minimal `Setup`s built
// in memory through the `parse*` functions of @jbr589/core, MANUAL spy on `console.warn` (the
// `spyOn` of bun:test proved unreliable when run sequentially, see the
// parse-lossy-validation tests in packages/cli/test).
//
// Test file dedicated to agents (`hooks.test.ts` covers hooks, separately).
import { describe, test, expect, afterEach, afterAll } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseAgent, parsePolicy, type Setup } from '@jbr589/core';
import { emitPiAgents, AGENT_TOKENS } from '../src/agents';

function spyOnWarn() {
  const calls: string[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => { calls.push(a.map(String).join(' ')); };
  return { calls, restore: () => { console.warn = orig; } };
}

// Policy modelled on `setup/model-policy.toml` (provider "deepseek", PROVIDER fixed): only two
// tiers (no direct "deep") + deep→standard fallback, standard/deep efforts declared, "fast"
// deliberately absent from both tables (same convention as the real file).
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

// Variant with the 4th rung `apex` (IR-SPEC §5): NO code change expected on the pi side
// (`resolveModel`/`resolveEffort`, unmodified) — only an `apex = "deep"` fallback is added to
// `[fallbacks.deepseek]` (the same chain the real `setup/model-policy.toml` carries).
// `[tiers.deepseek]` and `[efforts.deepseek]` stay DELIBERATELY unchanged (no "apex" entry nor
// direct "deep" entry under `tiers`: guarantees the model lands on the same "standard" safety
// net as the "deep" tier does today).
const policyWithApex = parsePolicy(`
default_provider = "deepseek"
[tiers.deepseek]
fast = "deepseek-v4-flash"
standard = "deepseek-v4-pro"
[efforts.deepseek]
standard = "high"
deep = "xhigh"
[fallbacks.deepseek]
deep = "standard"
apex = "deep"
`);

/** Minimal Setup, completed by overrides — avoids repeating the 7 fields in every test. */
function setupOf(overrides: Partial<Setup>): Setup {
  return {
    agents: [], commands: [], policy, hooks: [], hookLibs: [], mcp: [], pipelines: [],
    ...overrides,
  };
}

// ─── 1. AGENT_TOKENS ───────────────────────────────────────────────────────────
describe('1. AGENT_TOKENS', () => {
  test('contains exactly agent/tier/effort/capabilities/access:readonly, never access:path-scope', () => {
    expect([...AGENT_TOKENS].sort()).toEqual(
      ['access:readonly', 'agent', 'capabilities', 'effort', 'tier'].sort(),
    );
    expect(AGENT_TOKENS.has('access:path-scope')).toBe(false);
  });
});

// ─── 2. Read-only agent: restricted allowlist, shell kept ─────────────────────
describe('2. Read-only agent (access.write=[] and edit=[])', () => {
  test('capabilities resolving to no pi tool ([web]) → tools: floored to read + explicit WARN, never full access', () => {
    const a = parseAgent(`---
id: web-only
description: "d"
tier: standard
capabilities: [web]
access:
  write: []
  edit: []
---
Body.`, 'web-only');
    const warn = spyOnWarn();
    let f;
    try { [f] = emitPiAgents(setupOf({ agents: [a] })); } finally { warn.restore(); }
    expect(f.contents).toContain('tools: read\n');
    expect(warn.calls.some((c) => c.includes('"web-only"') && c.includes('floored'))).toBe(true);
  });

  test('tools: read, grep, find, bash — write/edit ABSENT, "search" translated to grep+find', () => {
    const a = parseAgent(`---
id: readonly-agent
description: "d"
tier: standard
capabilities: [read, write, edit, search, shell]
access:
  write: []
  edit: []
---
Readonly body.`, 'readonly-agent');
    const [f] = emitPiAgents(setupOf({ agents: [a] }));
    expect(f.contents).toContain('tools: read, grep, find, bash');
    expect(f.contents).not.toContain('write');
    expect(f.contents).not.toContain('edit,');
  });

  test('full-access agent (access.write=["**"]) → NO tools: line', () => {
    const a = parseAgent(`---
id: full-agent
description: "d"
tier: standard
capabilities: [read, write, edit, shell]
access:
  write: ["**"]
  edit: ["**"]
---
Full-access body.`, 'full-agent');
    const [f] = emitPiAgents(setupOf({ agents: [a] }));
    expect(f.contents).not.toContain('tools:');
  });

  test('capability "web" (no native pi tool) → silently absent from the allowlist', () => {
    const a = parseAgent(`---
id: web-agent
description: "d"
tier: standard
capabilities: [read, web]
access:
  write: []
  edit: []
---
Body.`, 'web-agent');
    const [f] = emitPiAgents(setupOf({ agents: [a] }));
    const toolsLine = f.contents.split('\n').find((l) => l.startsWith('tools:'));
    expect(toolsLine).toBe('tools: read');
  });
});

// ─── 3. Tier "inherit": no model pin ───────────────────────────────────────────
describe('3. Tier "inherit"', () => {
  test('tier: inherit → "model:" field ABSENT from the frontmatter (lossless)', () => {
    const a = parseAgent(`---
id: inherit-agent
description: "d"
tier: inherit
capabilities: [read]
---
Body.`, 'inherit-agent');
    const [f] = emitPiAgents(setupOf({ agents: [a] }));
    expect(f.contents).not.toContain('model:');
  });

  test('tier: standard → "model: deepseek-v4-pro" + "thinking: high" (policy via resolveEffort)', () => {
    const a = parseAgent(`---
id: standard-agent
description: "d"
tier: standard
capabilities: [read]
---
Body.`, 'standard-agent');
    const [f] = emitPiAgents(setupOf({ agents: [a] }));
    expect(f.contents).toContain('model: deepseek-v4-pro');
    expect(f.contents).toContain('thinking: high');
  });

  test('tier: fast → "model: deepseek-v4-flash", NO "thinking:" field (absent from the efforts table)', () => {
    const a = parseAgent(`---
id: fast-agent
description: "d"
tier: fast
capabilities: [read]
---
Body.`, 'fast-agent');
    const [f] = emitPiAgents(setupOf({ agents: [a] }));
    expect(f.contents).toContain('model: deepseek-v4-flash');
    expect(f.contents).not.toContain('thinking:');
  });

  test('tier: deep → policy fallback to "standard": "model: deepseek-v4-pro" + "thinking: xhigh" (direct entry)', () => {
    const a = parseAgent(`---
id: deep-agent
description: "d"
tier: deep
capabilities: [read]
---
Body.`, 'deep-agent');
    const warn = spyOnWarn();
    const [f] = emitPiAgents(setupOf({ agents: [a] }));
    warn.restore();
    expect(f.contents).toContain('model: deepseek-v4-pro');
    expect(f.contents).toContain('thinking: xhigh');
    // The fallback WARN comes from resolveModel (generic, already covered elsewhere) — not
    // from the code under test here: just check that no exception was thrown.
    expect(warn.calls.some((c) => c.includes('fallback "standard"'))).toBe(true);
  });

  // 4th rung `apex` (IR-SPEC §5): this test PINS the rendering, it proves no new code on the
  // pi side. `resolveModel`/`resolveEffort` are not coupled (IR-SPEC §5.1): the model falls
  // back to the generic "standard" safety net (the "apex → deep" hop fails, `tiers.deepseek`
  // has no "deep") while the effort follows the declared "apex → deep" hop and finds
  // `efforts.deepseek.deep = "xhigh"` — EXACTLY what the "deep" tier already produces today
  // for this provider (see the committed `.pi/agents/architect-agent.md`:
  // `model: deepseek-v4-pro` + `thinking: xhigh`), proof of the zero drift expected on
  // `.pi/agents/` for agents that move to `tier: apex`. No literal `fable`/`apex` may leak
  // into the pi rendering (cross-target neutrality).
  test('tier: apex → "model: deepseek-v4-pro" + "thinking: xhigh" (identical to the current rendering of the "deep" tier for this provider), WARN naming "apex"', () => {
    // Id deliberately WITHOUT the word "apex" (unlike the other tests of this block): the
    // assertion below checks that NO "apex" leaks into the rendering — an "apex-agent" id
    // would give a false negative through `name:`/the header.
    const a = parseAgent(`---
id: top-agent
description: "d"
tier: apex
capabilities: [read]
---
Body.`, 'top-agent');
    const warn = spyOnWarn();
    const [f] = emitPiAgents(setupOf({ agents: [a], policy: policyWithApex }));
    warn.restore();
    expect(f.contents).toContain('model: deepseek-v4-pro');
    expect(f.contents).toContain('thinking: xhigh');
    expect(f.contents).not.toContain('fable');
    expect(f.contents).not.toContain('apex');
    expect(warn.calls.some((c) => c.includes('tier "apex"') && c.includes('deepseek'))).toBe(true);
  });
});

// ─── 4. Fine-grained path scope: dedicated WARN, token absent ──────────────────
describe('4. Lossy fine-grained path scope (warnPathScope)', () => {
  test('access.write/edit = ["docs/**"] → dedicated target WARN for "pi", scope dropped', () => {
    const a = parseAgent(`---
id: scoped-agent
description: "d"
tier: standard
capabilities: [read, write, edit]
access:
  write: ["docs/**"]
  edit: ["docs/**"]
---
Body.`, 'scoped-agent');
    const warn = spyOnWarn();
    emitPiAgents(setupOf({ agents: [a] }));
    warn.restore();
    expect(warn.calls).toContain(
      'WARN: target "pi": agent "scoped-agent": narrow path scope on write/edit ' +
      '(["docs/**"], ["docs/**"]) has no per-agent equivalent in pi (the "pi -p" spawn has no ' +
      'path-scope option) → scope dropped (degrades; same mitigation as Claude Code in a later ' +
      'version: a global path-guard hook).',
    );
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
    emitPiAgents(setupOf({ agents: [a] }));
    warn.restore();
    expect(warn.calls.length).toBe(0);
  });

  test('access.write/edit = ["**"] (full access) → NO path-scope WARN', () => {
    const a = parseAgent(`---
id: wide-scope-agent
description: "d"
tier: standard
capabilities: [read, write, edit]
access:
  write: ["**"]
  edit: ["**"]
---
Body.`, 'wide-scope-agent');
    const warn = spyOnWarn();
    emitPiAgents(setupOf({ agents: [a] }));
    warn.restore();
    expect(warn.calls.length).toBe(0);
  });
});

// ─── 5. Path, "generated" header, determinism ──────────────────────────────────
describe('5. Output path, generated header, determinism', () => {
  test('path ".pi/agents/<id>.md" + generated header pointing to "setup/agents/<id>.md"', () => {
    const a = parseAgent(`---
id: some-agent
description: "d"
tier: standard
capabilities: [read]
---
Body.`, 'some-agent');
    const [f] = emitPiAgents(setupOf({ agents: [a] }));
    expect(f.path).toBe('.pi/agents/some-agent.md');
    expect(f.contents).toContain(
      '<!-- Generated from setup/agents/some-agent.md — do not edit by hand. -->',
    );
  });

  test('agents emitted SORTED by id, whatever the input order', () => {
    const z = parseAgent(`---
id: z-agent
description: "d"
tier: standard
capabilities: [read]
---
Z.`, 'z-agent');
    const b = parseAgent(`---
id: b-agent
description: "d"
tier: standard
capabilities: [read]
---
B.`, 'b-agent');
    const files = emitPiAgents(setupOf({ agents: [z, b] }));
    const agentPaths = files.filter((f) => f.path.startsWith('.pi/agents/')).map((f) => f.path);
    expect(agentPaths).toEqual(['.pi/agents/b-agent.md', '.pi/agents/z-agent.md']);
  });

  test('two consecutive emit() calls on the same Setup → IDENTICAL contents (determinism)', () => {
    const a = parseAgent(`---
id: det-agent
description: "d"
tier: deep
capabilities: [read, write, edit, search, shell]
access:
  write: []
  edit: []
---
Body.`, 'det-agent');
    const setup = setupOf({ agents: [a] });
    const run1 = emitPiAgents(setup);
    const run2 = emitPiAgents(setup);
    expect(run1).toEqual(run2);
  });
});

// ─── 6. Spawn extension: emitted once per setup, never orphaned ────────────────
describe('6. Spawn extension (.pi/extensions/magcc-subagents/index.ts)', () => {
  test('setup WITHOUT agents → no file emitted (neither definitions nor an orphan extension)', () => {
    expect(emitPiAgents(setupOf({}))).toEqual([]);
  });

  test('setup with agents → the extension is emitted ONLY ONCE, generated header naming the published package', () => {
    const a = parseAgent(`---
id: some-agent
description: "d"
tier: standard
capabilities: [read]
---
Body.`, 'some-agent');
    const files = emitPiAgents(setupOf({ agents: [a] }));
    const ext = files.filter((f) => f.path === '.pi/extensions/magcc-subagents/index.ts');
    expect(ext.length).toBe(1);
    expect(ext[0]!.contents.split('\n')[0]).toBe(
      '// Generated from @jbr589/magcc (emitter-pi) — do not edit by hand.',
    );
    expect(ext[0]!.contents).toContain('pi.registerTool');
    expect(ext[0]!.contents).not.toContain('pi-subagents'); // zero third-party npm dependency
  });

  test('self-contained: the emitted extension never points at the compiler repository (law, scans the emitted file)', () => {
    // The consuming project holds only the generated output, never the compiler's source
    // tree: a comment citing a compiler file, doc section or ADR would dangle there.
    const a = parseAgent(`---
id: some-agent
description: "d"
tier: standard
capabilities: [read]
---
Body.`, 'some-agent');
    const files = emitPiAgents(setupOf({ agents: [a] }));
    const ext = files.find((f) => f.path === '.pi/extensions/magcc-subagents/index.ts')!;
    const forbidden: RegExp[] = [
      /packages\//,
      /source repository/,
      /BACKEND-CONTRACT/,
      /IR-SPEC/,
      /section \d/i,
      /ADR-\d/,
    ];
    for (const re of forbidden) {
      expect(re.test(ext.contents), `emitted extension matches ${re}`).toBe(false);
    }
  });

  test('hardened extension: timeout, throw/details contract, zero rejected status field, zero ~/.magcc', () => {
    const a = parseAgent(`---
id: some-agent
description: "d"
tier: standard
capabilities: [read]
---
Body.`, 'some-agent');
    const files = emitPiAgents(setupOf({ agents: [a] }));
    const ext = files.find((f) => f.path === '.pi/extensions/magcc-subagents/index.ts')!;

    // (a) explicit timeout (setTimeout + `settled` guard) — deterministic emitted value,
    // overridable at run time through an environment variable, NEVER by reading a
    // machine-local registry. The kill MECHANISM (child alone vs process group) is NOT
    // checked here by string matching — a `toContain('proc.kill("SIGKILL")')` would be a
    // false safety net (the win32 fallback of the `killGroup` helper still contains that
    // substring without the group behaviour being exercised): proof of the GROUP kill is
    // derived by real execution, section 7 below.
    expect(ext.contents).toContain('setTimeout');
    expect(ext.contents).toContain('DEFAULT_TIMEOUT_MS');
    expect(ext.contents).toContain('MAGCC_SUBAGENT_TIMEOUT_MS');
    expect(ext.contents).not.toContain('.magcc');

    // (b) AgentToolResult contract: throw on the error paths (unknown agent, exit code ≠ 0,
    // timeout), structured {content, details} on the success path, and NO trace of the status
    // field rejected by the 0.83.0 contract (silently ignored by the pi runtime if present —
    // an explicit success criterion).
    expect(ext.contents).toContain('throw new Error');
    expect(ext.contents).toContain('details: { agent: params.agent, exitCode, timeoutMs, timeoutSource: source }');
    expect(ext.contents).toContain('Promise<AgentToolResult<unknown>>');
    expect(ext.contents).not.toContain('isError');
  });
});

// ─── 7. GROUP kill on timeout: proof DERIVED by real execution ──────────────────
//
// Fixes a measured defect (kill of the child ALONE: a grandchild launched by the child's
// bash tool survives a `proc.kill("SIGKILL")` on the child only).
// Rather than checking an implementation substring (false safety net — the name of a
// syscall is NOT proof of behaviour), we materialise the EMITTED literal as is under a
// temporary directory, run it for real with a fake `pi` shim on the PATH that spawns a
// real long-lived grandchild, and check that this grandchild is DEAD after the timeout —
// a recipe tried out beforehand.
//
// Second case (end-to-end proof): the group kill alone is NOT ENOUGH. The bash tool of pi
// spawns EVERY command with `detached: true` (`<pi package>/dist/core/tools/bash.js:56`):
// the grandchild launched by the CHILD AGENT's bash tool lives in a SESSION separate from
// that child (distinct sid measured: child 196476, grandchild 196623) — `process.kill(-pid, …)`
// structurally cannot reach it, whatever the group. Hence the second case below, which
// reproduces this behaviour through `setsid` (same structural mechanism: fork + `setsid()` +
// exec, see `man setsid`) rather than through a shell `sleep &` (which stays in the same
// group/session as the shim, see the first case).
//
// What this proof does NOT cover (documented here rather than assumed): that the REAL `pi`
// does spawn its grandchildren in the same process group as itself (precondition of the
// group kill) — measured on a real pi, but outside the end-to-end scope of this file.
describe('7. Group kill on timeout (derived proof, real execution of the emitted literal)', () => {
  const savedPath = process.env.PATH;
  const savedTimeout = process.env.MAGCC_SUBAGENT_TIMEOUT_MS;

  afterEach(() => {
    if (savedPath === undefined) delete process.env.PATH;
    else process.env.PATH = savedPath;
    if (savedTimeout === undefined) delete process.env.MAGCC_SUBAGENT_TIMEOUT_MS;
    else process.env.MAGCC_SUBAGENT_TIMEOUT_MS = savedTimeout;
  });

  /** "pi" shim whose grandchild stays in the SAME group/session as the shim (`&` job in sh
   * without job control) — the group kill alone is enough to reach it. */
  const shimSameGroup = (markerPath: string): string =>
    `#!/bin/sh\nsleep 30 &\necho $! > ${markerPath}\nsleep 30\n`;

  /** "pi" shim whose grandchild is spawned through \`setsid\` — a SESSION separate from the
   * shim, an exact structural reproduction of the measured behaviour of pi's bash tool
   * (\`detached: true\`, \`<pi package>/dist/core/tools/bash.js:56\`: fork + setsid() + exec).
   * The group kill (\`process.kill(-pid, …)\`) can NOT reach it — only the /proc descent
   * (\`killDescendants\`) can. */
  const shimSeparateSession = (markerPath: string): string =>
    `#!/bin/sh\nsetsid sleep 30 &\necho $! > ${markerPath}\nsleep 30\n`;

  /** Materialises the EMITTED extension + a minimal agent under a temporary directory, with
   * stubs for the TWO virtual modules that pi itself provides at run time (`typebox`,
   * `@earendil-works/pi-coding-agent` — never present in the repository's node_modules, see
   * the header of the source file) and a fake `pi` shim on the PATH — produced by `buildShim` —
   * that spawns a LONG-LIVED grandchild and then sleeps in turn — never the real `pi`. */
  function materialize(buildShim: (markerPath: string) => string): { root: string; markerPath: string } {
    const a = parseAgent(`---
id: probe-agent
description: "d"
tier: standard
capabilities: [read]
---
Body.`, 'probe-agent');
    const files = emitPiAgents(setupOf({ agents: [a] }));
    const ext = files.find((f) => f.path === '.pi/extensions/magcc-subagents/index.ts')!;
    const agentMd = files.find((f) => f.path === '.pi/agents/probe-agent.md')!;

    const root = mkdtempSync(join(tmpdir(), 'pi-subagent-killgroup-'));
    mkdirSync(join(root, '.pi/extensions/magcc-subagents'), { recursive: true });
    mkdirSync(join(root, '.pi/agents'), { recursive: true });
    writeFileSync(join(root, ext.path), ext.contents);
    writeFileSync(join(root, agentMd.path), agentMd.contents);

    mkdirSync(join(root, 'node_modules/typebox'), { recursive: true });
    writeFileSync(
      join(root, 'node_modules/typebox/package.json'),
      JSON.stringify({ name: 'typebox', version: '0.0.0', main: 'index.ts' }),
    );
    writeFileSync(
      join(root, 'node_modules/typebox/index.ts'),
      'export const Type = { Object: (s) => s, String: (o) => o };\n',
    );
    mkdirSync(join(root, 'node_modules/@earendil-works/pi-coding-agent'), { recursive: true });
    writeFileSync(
      join(root, 'node_modules/@earendil-works/pi-coding-agent/package.json'),
      JSON.stringify({ name: '@earendil-works/pi-coding-agent', version: '0.0.0', main: 'index.ts' }),
    );
    writeFileSync(
      join(root, 'node_modules/@earendil-works/pi-coding-agent/index.ts'),
      'export const noop = 0;\n',
    );

    const binDir = join(root, 'bin');
    mkdirSync(binDir, { recursive: true });
    const markerPath = join(root, 'gs.pid');
    writeFileSync(join(binDir, 'pi'), buildShim(markerPath));
    chmodSync(join(binDir, 'pi'), 0o755);
    process.env.PATH = `${binDir}:${process.env.PATH ?? ''}`;

    return { root, markerPath };
  }

  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  /** Bounded polling rather than an arbitrary fixed delay: robust on slow machines without
   * artificially inflating the test duration on fast ones. */
  async function waitUntilDead(pid: number, maxMs: number): Promise<boolean> {
    const start = Date.now();
    while (Date.now() - start < maxMs) {
      if (!alive(pid)) return true;
      await new Promise((r) => setTimeout(r, 25));
    }
    return !alive(pid);
  }

  /** Body shared by the two cases (same group / separate session): materialises, runs until
   * the timeout, waits for the marker written by the grandchild, checks its death. Factored
   * out so that the two tests differ ONLY in the shim (the parameter that carries the whole
   * proof), never in the assertion protocol. */
  async function probeTimeoutKillsGrandchild(buildShim: (markerPath: string) => string): Promise<void> {
    const { root, markerPath } = materialize(buildShim);
    process.env.MAGCC_SUBAGENT_TIMEOUT_MS = '400';

    const mod: any = await import(join(root, '.pi/extensions/magcc-subagents/index.ts'));
    let tool: any = null;
    mod.default({ registerTool: (t: any) => { tool = t; } });
    expect(tool?.name).toBe('subagent');

    let rejected: unknown;
    try {
      await tool.execute('id', { agent: 'probe-agent', task: 't' }, undefined, () => {}, { cwd: root });
    } catch (e) {
      rejected = e;
    }
    expect(rejected).toBeInstanceOf(Error);
    expect((rejected as Error).message).toContain('timeout after');

    // The shim writes the grandchild's PID AFTER its own start: wait for the marker
    // before testing liveness, rather than using a fixed sleep.
    const markerDeadline = Date.now() + 2000;
    while (!existsSync(markerPath) && Date.now() < markerDeadline) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(existsSync(markerPath)).toBe(true);
    const grandchildPid = Number(readFileSync(markerPath, 'utf-8').trim());
    expect(Number.isFinite(grandchildPid)).toBe(true);

    const dead = await waitUntilDead(grandchildPid, 2000);
    if (!dead) {
      // Defensive clean-up if the next assertion fails (regression): do not leave an
      // orphan process behind a red test.
      try {
        process.kill(grandchildPid, 'SIGKILL');
      } catch {
        // already dead in the meantime — harmless.
      }
    }
    expect(dead).toBe(true);
  }

  test('timeout → the GRANDCHILD spawned by the fake "pi" (not only the direct child) is killed', async () => {
    await probeTimeoutKillsGrandchild(shimSameGroup);
  }, 10000);

  // Second case: the grandchild is spawned in a separate SESSION (setsid), as pi's bash tool
  // really does (`detached: true`, bash.js:56) — the group kill alone does NOT reach it, only
  // the /proc descent (killDescendants) can. This case must be RED before killDescendants was
  // added (it pins the regression) and GREEN after.
  test('timeout → the GRANDCHILD spawned in a separate SESSION (setsid, reproduction of bash.js:56) is also killed', async () => {
    await probeTimeoutKillsGrandchild(shimSeparateSession);
  }, 10000);
});

// ─── 8. The task reaches `pi` on STDIN, never as an argument (I-8, D7) ───────────────
// A task read as an argument can be taken for an option (`--tools=write,bash` would widen the
// child's tool list, `-x` is rejected) or for a file to attach (`@/path`). The emitted runtime
// therefore writes the task to the child's standard input (closed after the write) and never
// puts it in argv. Rules pinned here: the shim `pi` below records argv (one argument per line)
// and then reads stdin to EOF into two files of a temporary folder (removed in `afterAll`).
describe('8. Task transmitted on stdin (derived proof, real execution of the emitted literal)', () => {
  const savedPath = process.env.PATH;
  const savedTimeout = process.env.MAGCC_SUBAGENT_TIMEOUT_MS;
  const roots: string[] = [];

  afterEach(() => {
    if (savedPath === undefined) delete process.env.PATH;
    else process.env.PATH = savedPath;
    if (savedTimeout === undefined) delete process.env.MAGCC_SUBAGENT_TIMEOUT_MS;
    else process.env.MAGCC_SUBAGENT_TIMEOUT_MS = savedTimeout;
  });
  afterAll(() => {
    while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
  });

  /** Shim that records argv and stdin. With `readStdin = false` it exits 0 without reading stdin. */
  const recordingShim = (argvPath: string, stdinPath: string, readStdin: boolean): string =>
    `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > '${argvPath}'\n` +
    (readStdin ? `cat > '${stdinPath}'\n` : `: > '${stdinPath}'\n`) +
    `echo shim-done\n`;

  /** Emits the extension + one agent into a temp project, puts the shim on the PATH, loads the tool. */
  async function setUpTool(readStdin: boolean) {
    const a = parseAgent(`---
id: probe-agent
description: "d"
tier: standard
capabilities: [read]
---
Body.`, 'probe-agent');
    const files = emitPiAgents(setupOf({ agents: [a] }));
    const ext = files.find((f) => f.path === '.pi/extensions/magcc-subagents/index.ts')!;
    const agentMd = files.find((f) => f.path === '.pi/agents/probe-agent.md')!;

    const root = mkdtempSync(join(tmpdir(), 'pi-subagent-stdin-'));
    roots.push(root);
    mkdirSync(join(root, '.pi/extensions/magcc-subagents'), { recursive: true });
    mkdirSync(join(root, '.pi/agents'), { recursive: true });
    writeFileSync(join(root, ext.path), ext.contents);
    writeFileSync(join(root, agentMd.path), agentMd.contents);
    for (const [pkg, body] of [
      ['typebox', 'export const Type = { Object: (s) => s, String: (o) => o };\n'],
      ['@earendil-works/pi-coding-agent', 'export const noop = 0;\n'],
    ] as const) {
      mkdirSync(join(root, 'node_modules', pkg), { recursive: true });
      writeFileSync(join(root, 'node_modules', pkg, 'package.json'), JSON.stringify({ name: pkg, version: '0.0.0', main: 'index.ts' }));
      writeFileSync(join(root, 'node_modules', pkg, 'index.ts'), body);
    }
    const argvPath = join(root, 'argv.txt');
    const stdinPath = join(root, 'stdin.txt');
    const binDir = join(root, 'bin');
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(binDir, 'pi'), recordingShim(argvPath, stdinPath, readStdin));
    chmodSync(join(binDir, 'pi'), 0o755);
    process.env.PATH = `${binDir}:${process.env.PATH ?? ''}`;
    // A shim that never sees EOF on stdin would hang: the timeout turns that into a failure.
    process.env.MAGCC_SUBAGENT_TIMEOUT_MS = '8000';

    const mod: any = await import(join(root, '.pi/extensions/magcc-subagents/index.ts'));
    let tool: any = null;
    mod.default({ registerTool: (t: any) => { tool = t; } });
    const run = (task: string) => tool.execute('id', { agent: 'probe-agent', task }, undefined, () => {}, { cwd: root });
    return { run, argvPath, stdinPath };
  }

  test.each(['--tools=write,bash', '@/etc/hostname', '-x hello'])(
    'task %p: absent from argv, delivered whole on stdin (stdin closed, so the shim terminates)',
    async (task) => {
      const { run, argvPath, stdinPath } = await setUpTool(true);
      await run(task);
      const argv = readFileSync(argvPath, 'utf-8').split('\n');
      expect(argv).not.toContain(task);
      expect(readFileSync(argvPath, 'utf-8')).not.toContain(task);
      expect(readFileSync(stdinPath, 'utf-8')).toBe(task);
    },
    15000,
  );

  test('a 1 MiB task is delivered intact on stdin', async () => {
    const { run, argvPath, stdinPath } = await setUpTool(true);
    const task = '0123456789abcdef\n'.repeat(65536).slice(0, 1024 * 1024);
    expect(task.length).toBe(1024 * 1024);
    await run(task);
    const got = readFileSync(stdinPath, 'utf-8');
    expect(got.length).toBe(task.length);
    expect(got === task).toBe(true);
    expect(readFileSync(argvPath, 'utf-8').length).toBeLessThan(1000);
  }, 15000);

  test('pi exiting 0 without reading stdin (1 MiB task): no uncaught exception, the result is returned', async () => {
    const { run } = await setUpTool(false);
    const task = 'z'.repeat(1024 * 1024);
    const uncaught: unknown[] = [];
    const onUncaught = (e: unknown) => { uncaught.push(e); };
    process.on('uncaughtException', onUncaught);
    try {
      const result = await run(task);
      expect(result.content[0].text).toContain('shim-done');
      // Let a late EPIPE on the stdin socket surface before checking.
      await new Promise((r) => setTimeout(r, 200));
    } finally {
      process.off('uncaughtException', onUncaught);
    }
    expect(uncaught).toEqual([]);
  }, 15000);

  test.each([['empty', ''], ['blank', '   ']])(
    'the %s task is refused with an explicit error, and pi is never launched',
    async (_label, task) => {
      const { run, argvPath } = await setUpTool(true);
      let err: unknown;
      try {
        await run(task);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toMatch(/task/i);
      expect(existsSync(argvPath)).toBe(false);
    },
    15000,
  );
});
