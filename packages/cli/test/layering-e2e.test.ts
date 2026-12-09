// CLI end to end — layering: `exclude`, `overrides`, wider `extends` pool
// (IR-SPEC §11bis.10). Same discipline as `composition-e2e.test.ts`: real subprocess (the CLI is
// NEVER imported), every project is a COPY under `mkdtempSync(os.tmpdir())`, never emitted into
// the repository.
//
//   J18  on a copy of `fixtures/composition/layered/overlay`, `build` leaves NO trace of the
//        excluded entries in the 3 targets; the refined agent is merged; `check` → 0 drift;
//   J19  (non-regression) `check fixtures/composition/overlay` stays at 0 drift with NO new WARN;
//   J20  excluding a hook lib an emitted hook still imports → exit ≠ 0, the message names the
//        hook and the lib.
import { test, expect, describe, afterEach } from 'bun:test';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';

const ROOT = resolve(import.meta.dir, '..', '..', '..');
const CLI = join(import.meta.dir, '..', 'src', 'bin.ts');
const COMPOSITION = join(ROOT, 'fixtures', 'composition');

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
function freshDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

function runCli(args: string[]): { exitCode: number; stdout: string; stderr: string } {
  const p = Bun.spawnSync(['bun', CLI, ...args]);
  return { exitCode: p.exitCode ?? -1, stdout: p.stdout.toString(), stderr: p.stderr.toString() };
}
const warnLines = (stderr: string) => stderr.split('\n').filter((l) => l.startsWith('WARN:'));
const errorLines = (stderr: string) => stderr.split('\n').filter((l) => /^\w*[Ee]rror: /.test(l));

/** Every file under `dir` (relative POSIX path → contents). */
function snapshot(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const rec = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) rec(p);
      else out.set(relative(dir, p).split(sep).join('/'), readFileSync(p, 'utf8'));
    }
  };
  if (existsSync(dir)) rec(dir);
  return out;
}

/** Vocabulary of the layering diagnostics: none of it may appear on a setup that does not layer. */
const LAYERING_VOCAB = /overrid|exclu|undeclared|\bpool\b|collision|unknown (table|key)|setup\.toml/i;

// ── J18 ───────────────────────────────────────────────────────────────────────────────────
describe('J18 — build of the layered fixture: excluded entries leave no trace, refinement is merged', () => {
  /** A COPY of the fixture, keeping the `../../base` and `../out` relative layout. */
  function copyOfLayered(): { overlay: string; out: string } {
    const root = freshDir('magcc-layered-');
    cpSync(join(COMPOSITION, 'base'), join(root, 'base'), { recursive: true });
    cpSync(join(COMPOSITION, 'layered', 'overlay'), join(root, 'layered', 'overlay'), { recursive: true });
    return { overlay: join(root, 'layered', 'overlay'), out: join(root, 'layered', 'out') };
  }

  test('the build succeeds on the layered composition and emits the 3 targets', () => {
    const { overlay, out } = copyOfLayered();
    const r = runCli(['build', overlay]);
    expect(r.stderr).not.toMatch(/^\w*[Ee]rror: /m);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain('composition:');
    for (const p of ['.claude/agents/reviewer-agent.md', '.opencode/agent/reviewer-agent.md', '.pi/agents/reviewer-agent.md']) {
      expect(existsSync(join(out, p)), p).toBe(true);
    }
  });

  test('the excluded AGENT is emitted on no target', () => {
    const { overlay, out } = copyOfLayered();
    expect(runCli(['build', overlay]).exitCode).toBe(0);
    for (const p of ['.claude/agents/scout-agent.md', '.opencode/agent/scout-agent.md', '.pi/agents/scout-agent.md']) {
      expect(existsSync(join(out, p)), p).toBe(false);
    }
    expect(existsSync(join(out, '.claude', 'agents', 'triage-agent.md'))).toBe(true); // its child is
  });

  test('the excluded COMMAND is emitted on no target', () => {
    const { overlay, out } = copyOfLayered();
    expect(runCli(['build', overlay]).exitCode).toBe(0);
    for (const p of ['.claude/commands/commit-message.md', '.opencode/command/commit-message.md', '.pi/prompts/commit-message.md']) {
      expect(existsSync(join(out, p)), p).toBe(false);
    }
    expect(existsSync(join(out, '.claude', 'commands', 'idea.md'))).toBe(true); // a sibling is kept
  });

  test('the excluded GUARDRAIL appears in neither CLAUDE.md nor AGENTS.md; its sibling does', () => {
    const { overlay, out } = copyOfLayered();
    expect(runCli(['build', overlay]).exitCode).toBe(0);
    for (const f of ['CLAUDE.md', 'AGENTS.md']) {
      const text = readFileSync(join(out, f), 'utf8');
      expect(text, f).not.toContain('commit-message-convention');
      expect(text, f).not.toContain('the why before the what');
      expect(text, f).toContain('Explicit delegation cap');
    }
  });

  test('no emitted file, anywhere, carries a trace of an excluded entry', () => {
    const { overlay, out } = copyOfLayered();
    expect(runCli(['build', overlay]).exitCode).toBe(0);
    const files = snapshot(out);
    expect(files.size).toBeGreaterThan(0);
    for (const [path, text] of files) {
      expect(path, path).not.toContain('scout-agent');
      expect(path, path).not.toContain('commit-message');
      expect(text, path).not.toContain('Cheap read-only agent: triage'); // the excluded agent's own description
      expect(text, path).not.toContain('commit-message'); // command id, guardrail id
    }
  });

  test('the refined agent is merged: inherited preamble + its own section; the replaced agent is the overlay one', () => {
    const { overlay, out } = copyOfLayered();
    expect(runCli(['build', overlay]).exitCode).toBe(0);
    for (const p of ['.claude/agents/triage-agent.md', '.opencode/agent/triage-agent.md', '.pi/agents/triage-agent.md']) {
      const text = readFileSync(join(out, p), 'utf8');
      expect(text, p).toContain('cheap read-only agent (base)'); // preamble inherited from the EXCLUDED parent
      expect(text, p).toContain('## Triage output'); // section added by the refinement
      expect(text, p).not.toContain('extends'); // directive consumed
    }
    const reviewer = readFileSync(join(out, '.claude', 'agents', 'reviewer-agent.md'), 'utf8');
    expect(reviewer).toContain('layered overlay, REPLACES the base');
    expect(reviewer).not.toContain('Confidentiality'); // a section of the base version
    // A base agent that is neither excluded nor replaced is emitted as before.
    expect(existsSync(join(out, '.claude', 'agents', 'engineer-agent.md'))).toBe(true);
  });

  test('a declared REPLACE and valid exclusions produce no layering WARN', () => {
    const { overlay } = copyOfLayered();
    const r = runCli(['build', overlay]);
    expect(r.exitCode).toBe(0);
    expect(warnLines(r.stderr).filter((l) => LAYERING_VOCAB.test(l))).toEqual([]);
  });

  test('`check` after `build`: 0 drift, and a second build is stable', () => {
    const { overlay, out } = copyOfLayered();
    expect(runCli(['build', overlay]).exitCode).toBe(0);
    const first = snapshot(out);
    expect(runCli(['build', overlay]).exitCode).toBe(0);
    expect([...snapshot(out)]).toEqual([...first]);
    const r = runCli(['check', overlay]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain('parity OK');
  });

  test('`check` catches drift on an emitted file', () => {
    const { overlay, out } = copyOfLayered();
    expect(runCli(['build', overlay]).exitCode).toBe(0);
    const f = join(out, '.claude', 'agents', 'triage-agent.md');
    writeFileSync(f, `${readFileSync(f, 'utf8')}drift\n`);
    const r = runCli(['check', overlay]);
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr).toContain('triage-agent.md');
  });
});

// ── J19 ───────────────────────────────────────────────────────────────────────────────────
describe('J19 — non-regression: the existing composition fixture is untouched by layering', () => {
  test('`check fixtures/composition/overlay` stays at 0 drift', () => {
    const r = runCli(['check', join(COMPOSITION, 'overlay')]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain('parity OK');
  });

  test('…and emits NO layering diagnostic (it has neither `exclude` nor `overrides`)', () => {
    const r = runCli(['check', join(COMPOSITION, 'overlay')]);
    expect(r.exitCode).toBe(0);
    const warns = warnLines(r.stderr);
    expect(warns.length).toBeGreaterThan(0); // the fixture does warn about lossy features: the filter below is not vacuous
    expect(warns.filter((l) => LAYERING_VOCAB.test(l))).toEqual([]);
  });
});

describe('J19 — non-regression, continued', () => {
  const POLICY = `default_provider = "anthropic"\n[tiers.anthropic]\nfast = "m-fast"\nstandard = "m-standard"\ndeep = "m-deep"\n`;
  const agent = (id: string, body: string, extra = '') =>
    `---\nid: ${id}\ndescription: "Agent ${id}."\ntier: standard\n${extra}---\n${body}\n`;

  /** A composed project: base agent `helper` AND a `bases/helper` entry (same id), a child that extends it. */
  function mkAmbiguous(manifestExtra: string): { dir: string; out: string } {
    const base = freshDir('magcc-ambig-base-');
    mkdirSync(join(base, 'agents'), { recursive: true });
    mkdirSync(join(base, 'bases'), { recursive: true });
    writeFileSync(join(base, 'model-policy.toml'), POLICY);
    writeFileSync(join(base, 'agents', 'helper.md'), agent('helper', 'Helper body (agent).'));
    writeFileSync(join(base, 'agents', 'reviewer-agent.md'), agent('reviewer-agent', 'Reviewer body (base).'));
    writeFileSync(join(base, 'bases', 'helper.md'), agent('helper', '## Role\n\nHelper role (bases pool).'));
    const dir = freshDir('magcc-ambig-proj-');
    const out = freshDir('magcc-ambig-out-');
    mkdirSync(join(dir, 'setup', 'agents'), { recursive: true });
    writeFileSync(join(dir, 'setup', 'agents', 'child.md'), agent('child', '## More\n\nMore.', 'extends: helper\n'));
    writeFileSync(join(dir, 'setup', 'agents', 'reviewer-agent.md'), agent('reviewer-agent', 'Reviewer body (overlay).'));
    writeFileSync(
      join(dir, 'setup.toml'),
      `[setup]\nextends = "${base}"\n${manifestExtra}\n[emit]\nout = "${out}"\ntargets = ["claude-code"]\n`,
    );
    return { dir, out };
  }

  test('without `exclude` nor `overrides` the pool is NOT widened: an ambiguous id resolves to `bases/`, silently', () => {
    const p = mkAmbiguous('');
    const r = runCli(['build', p.dir]);
    expect(r.exitCode).toBe(0);
    expect(warnLines(r.stderr)).toEqual([]);
    expect(readFileSync(join(p.out, '.claude', 'agents', 'child.md'), 'utf8')).toContain('Helper role (bases pool)');
  });

  test('the fixture REPLACEs two base agents silently: no WARN names `agent:<id>` (strict mode is opt-in)', () => {
    const r = runCli(['check', join(COMPOSITION, 'overlay')]);
    expect(r.exitCode).toBe(0);
    const warns = warnLines(r.stderr).join('\n');
    expect(warns).not.toContain('agent:engineer-agent');
    expect(warns).not.toContain('agent:reviewer-agent');
  });

  test('the same ambiguity WITH layering (`exclude = []`) and an `extends` targeting it is a hard error', () => {
    const p = mkAmbiguous('exclude = []\n');
    const r = runCli(['build', p.dir]);
    expect(r.exitCode).not.toBe(0);
    expect(errorLines(r.stderr).some((l) => l.includes('helper'))).toBe(true);
  });
});

describe('J21 — the manifest drives the layering mode through the CLI', () => {
  const POLICY = `default_provider = "anthropic"\n[tiers.anthropic]\nfast = "m-fast"\nstandard = "m-standard"\ndeep = "m-deep"\n`;
  const agent = (id: string, body: string) => `---\nid: ${id}\ndescription: "Agent ${id}."\ntier: standard\n---\n${body}\n`;

  /** Base `reviewer-agent`, overlay REPLACES it; the manifest carries `extra` in `[setup]`. */
  function mk(extra: string): string {
    const base = freshDir('magcc-wire-base-');
    mkdirSync(join(base, 'agents'), { recursive: true });
    writeFileSync(join(base, 'model-policy.toml'), POLICY);
    writeFileSync(join(base, 'agents', 'reviewer-agent.md'), agent('reviewer-agent', 'Reviewer body (base).'));
    const dir = freshDir('magcc-wire-proj-');
    const out = freshDir('magcc-wire-out-');
    mkdirSync(join(dir, 'setup', 'agents'), { recursive: true });
    writeFileSync(join(dir, 'setup', 'agents', 'reviewer-agent.md'), agent('reviewer-agent', 'Reviewer body (overlay).'));
    writeFileSync(join(dir, 'setup.toml'), `[setup]\nextends = "${base}"\n${extra}\n[emit]\nout = "${out}"\ntargets = ["claude-code"]\n`);
    return dir;
  }

  test('`overrides = []` alone switches strict mode on: the undeclared REPLACE is named', () => {
    const r = runCli(['build', mk('overrides = []\n')]);
    expect(r.exitCode).toBe(0);
    expect(warnLines(r.stderr).some((l) => l.includes('agent:reviewer-agent'))).toBe(true);
  });

  test('`overrides = ["agent:reviewer-agent"]` declares it: silence', () => {
    const r = runCli(['build', mk('overrides = ["agent:reviewer-agent"]\n')]);
    expect(r.exitCode).toBe(0);
    expect(warnLines(r.stderr)).toEqual([]);
  });

  test('`exclude = []` alone does NOT switch strict mode on: REPLACE stays silent', () => {
    const r = runCli(['build', mk('exclude = []\n')]);
    expect(r.exitCode).toBe(0);
    expect(warnLines(r.stderr)).toEqual([]);
  });

  test('a dead `exclude` reference reaches the user through the CLI', () => {
    const r = runCli(['build', mk('exclude = ["agent:ghost-agent"]\n')]);
    expect(r.exitCode).toBe(0);
    expect(warnLines(r.stderr).some((l) => l.includes('agent:ghost-agent'))).toBe(true);
  });

  test('a dead `exclude` reference costs exactly one WARN line', () => {
    const r = runCli(['build', mk('exclude = ["agent:ghost-agent"]\n')]);
    expect(r.exitCode).toBe(0);
    expect(warnLines(r.stderr).filter((l) => l.includes('agent:ghost-agent'))).toHaveLength(1);
  });

  for (const spaced of [' agent:reviewer-agent', 'agent: reviewer-agent', 'agent:reviewer-agent ']) {
    test(`\`exclude = [${JSON.stringify(spaced)}]\` is never taken in silence: exactly one WARN, the entry is still emitted`, () => {
      const dir = mk(`exclude = [${JSON.stringify(spaced)}]\n`);
      const r = runCli(['build', dir]);
      expect(r.exitCode).toBe(0);
      expect(warnLines(r.stderr)).toHaveLength(1);
      expect(warnLines(r.stderr)[0]).toContain('reviewer-agent');
      const out = /^out = "(.*)"$/m.exec(readFileSync(join(dir, 'setup.toml'), 'utf8'))![1];
      expect(readFileSync(join(out, '.claude', 'agents', 'reviewer-agent.md'), 'utf8')).toContain('Reviewer body (overlay).');
    });
  }
});

// ── J20 ───────────────────────────────────────────────────────────────────────────────────
describe('J20 — excluding a hook lib that an emitted hook still imports is refused', () => {
  const POLICY = `default_provider = "anthropic"\n[tiers.anthropic]\nfast = "m-fast"\nstandard = "m-standard"\ndeep = "m-deep"\n`;
  const AGENT = `---\nid: worker\ndescription: "Worker."\ntier: standard\n---\nWorker body.\n`;
  const HOOK_TOML = (id: string, impl: string) =>
    `id = "${id}"\ndescription = "Test hook ${id}."\nevent = "pre-tool"\nmatch = ["shell"]\nimpl = "impl/${impl}"\ncontract = "block-on-exit-2"\ntargets = ["claude-code"]\n`;

  /** A base with hook `guard` (imports `./lib/shared-lib.mjs`), hook `plain` (imports nothing), 2 libs. */
  function mkProject(exclude: string[]): { dir: string; out: string } {
    const base = freshDir('magcc-lib-base-');
    mkdirSync(join(base, 'agents'), { recursive: true });
    mkdirSync(join(base, 'hooks', 'impl', 'lib'), { recursive: true });
    writeFileSync(join(base, 'model-policy.toml'), POLICY);
    writeFileSync(join(base, 'agents', 'worker.md'), AGENT);
    writeFileSync(join(base, 'hooks', 'guard.toml'), HOOK_TOML('guard', 'guard.mjs'));
    writeFileSync(join(base, 'hooks', 'plain.toml'), HOOK_TOML('plain', 'plain.mjs'));
    writeFileSync(
      join(base, 'hooks', 'impl', 'guard.mjs'),
      "import { key } from './lib/shared-lib.mjs';\nprocess.exit(key() ? 0 : 2);\n",
    );
    writeFileSync(join(base, 'hooks', 'impl', 'plain.mjs'), 'process.exit(0);\n');
    writeFileSync(join(base, 'hooks', 'impl', 'lib', 'shared-lib.mjs'), 'export const key = () => true;\n');
    writeFileSync(join(base, 'hooks', 'impl', 'lib', 'spare-lib.mjs'), 'export const spare = () => 1;\n');

    const dir = freshDir('magcc-lib-proj-');
    const out = freshDir('magcc-lib-out-');
    mkdirSync(join(dir, 'setup', 'agents'), { recursive: true });
    writeFileSync(join(dir, 'setup', 'agents', 'extra.md'), `---\nid: extra\ndescription: "Extra."\ntier: standard\n---\nExtra body.\n`);
    writeFileSync(
      join(dir, 'setup.toml'),
      `[setup]\nextends = "${base}"\nexclude = [${exclude.map((e) => `"${e}"`).join(', ')}]\n\n[emit]\nout = "${out}"\ntargets = ["claude-code"]\n`,
    );
    return { dir, out };
  }

  test('lib excluded while an emitted hook imports it → exit ≠ 0, the message names the hook and the lib', () => {
    const p = mkProject(['hookLib:shared-lib.mjs']);
    const r = runCli(['build', p.dir]);
    expect(r.exitCode).not.toBe(0);
    const msg = errorLines(r.stderr).find((l) => l.includes('shared-lib.mjs'));
    expect(msg).toBeDefined();
    expect(msg!).toContain('guard');
  });

  test('the refused build emits nothing', () => {
    const p = mkProject(['hookLib:shared-lib.mjs']);
    runCli(['build', p.dir]);
    expect(existsSync(join(p.out, '.claude'))).toBe(false);
  });

  test('`check` refuses it too', () => {
    const p = mkProject(['hookLib:shared-lib.mjs']);
    const r = runCli(['check', p.dir]);
    expect(r.exitCode).not.toBe(0);
    expect(errorLines(r.stderr).some((l) => l.includes('shared-lib.mjs') && l.includes('guard'))).toBe(true);
  });

  test('lib excluded and imported by no hook → the build succeeds and the lib is not emitted', () => {
    const p = mkProject(['hookLib:spare-lib.mjs']);
    const r = runCli(['build', p.dir]);
    expect(r.exitCode).toBe(0);
    const files = [...snapshot(p.out).keys()];
    expect(files.some((f) => f.endsWith('shared-lib.mjs'))).toBe(true);
    expect(files.some((f) => f.endsWith('spare-lib.mjs'))).toBe(false);
  });

  test('the importing hook is excluded together with its lib → the build succeeds, neither is emitted', () => {
    const p = mkProject(['hook:guard', 'hookLib:shared-lib.mjs']);
    const r = runCli(['build', p.dir]);
    expect(r.exitCode).toBe(0);
    const files = [...snapshot(p.out).keys()];
    expect(files.some((f) => f.includes('guard'))).toBe(false);
    expect(files.some((f) => f.endsWith('shared-lib.mjs'))).toBe(false);
    expect(files.some((f) => f.includes('plain'))).toBe(true);
  });
});
