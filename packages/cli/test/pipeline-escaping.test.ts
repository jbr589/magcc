// PERMANENT hardening of the Pipeline driver's escaping (`bashDq` /
// `bashCommentFlatten` in renderPipelineDriverSh, core/src/index.ts). A state
// value containing a bash command substitution (`$(...)`), a backtick,
// and a multi-line `description` MUST NEVER produce unexpected executable
// bash in the emitted driver — only inert literal text.
// This file fails if `bashDq`/`bashCommentFlatten` are removed or weakened.
import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parsePipeline, validatePipeline, emitPipelineDriver, type Setup } from '@jbr589/core';

const setupOf = (): Setup => ({
  agents: [], commands: [], hooks: [], mcp: [], pipelines: [],
  policy: { default_provider: 'anthropic', tiers: { anthropic: { standard: 'claude-sonnet-5' } } },
});

// Deliberately hostile state value: command substitution + backtick.
// Deliberately multi-line `description` (the TOML `"""..."""` carries a real \n).
const PIPELINE_TOML = `[pipeline]
id = "escape-test"
description = """Line 1
Line 2 with a snag"""

[state]
payload = { type = "string", default = "$(echo INJECTED) \`echo BACKTICK_INJECTED\`" }

[[node]]
id = "start"
type = "start"
[[node]]
id = "end"
type = "end"

[[edge]]
from = "start"
to = "end"
`;

const pipeline = () => parsePipeline(PIPELINE_TOML, 'escape-test');
const shOf = (): string => emitPipelineDriver(pipeline()).find((f) => f.path.endsWith('.sh'))!.contents;

// ── The .sh driver escapes the command substitution + the backtick ───────────
test('.sh driver: $(...) and backtick in a state value are emitted as an escaped LITERAL (never executable)', () => {
  const sh = shOf();
  // EXACT escaped form produced by bashDq (\, ", `, $ neutralised in order):
  // `\$(echo INJECTED) \`echo BACKTICK_INJECTED\`` inside an `echo "...">>`.
  expect(sh).toContain('echo "payload=\\$(echo INJECTED) \\`echo BACKTICK_INJECTED\\`" >> "$STATE_FILE"');
  // Never the BARE (unescaped) form, which would be executable if bashDq disappeared.
  expect(sh).not.toContain('echo "payload=$(echo INJECTED)');
});

// ── The multi-line description becomes ONE SINGLE comment (never bare code) ───
test('.sh driver: multi-line description flattened into ONE SINGLE `#` comment (bashCommentFlatten)', () => {
  const sh = shOf();
  expect(sh).toContain('# Line 1 Line 2 with a snag');
  // No raw line holding the second line of the description that would escape the comment
  // (it would then be interpreted as a full bash command).
  const rawEscapee = sh.split('\n').find((l) => l.trim() === 'Line 2 with a snag');
  expect(rawEscapee).toBeUndefined();
});

// ── Proof by real execution: the driver runs, the state it writes stays inert ─
test('.sh driver actually run (bash): the $(...) / backtick value lands INERT in the state file (proof that nothing was executed)', () => {
  const sh = shOf();
  const dir = mkdtempSync(join(tmpdir(), 'magcc-pipeline-escape-'));
  const stateFile = join(dir, 'state');
  try {
    const proc = Bun.spawnSync(['bash', '-c', sh], {
      env: { ...process.env, STATE_FILE: stateFile },
    });
    expect(proc.exitCode).toBe(0);
    const stateContent = readFileSync(stateFile, 'utf8');
    // Value reproduced AS IS (no substitution took place on write).
    expect(stateContent).toContain('payload=$(echo INJECTED) `echo BACKTICK_INJECTED`');
    // If bashDq were removed, bash would EXECUTE the substitutions on write and the
    // state file would contain the executed result instead of the literal text.
    expect(stateContent).not.toContain('payload=INJECTED BACKTICK_INJECTED');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── bash -n: the driver stays syntactically valid despite the hostile values ──
test('.sh driver: stays syntactically valid (bash -n) despite the hostile values', () => {
  const sh = shOf();
  const proc = Bun.spawnSync(['bash', '-n', '/dev/stdin'], { stdin: Buffer.from(sh) });
  expect(proc.exitCode).toBe(0);
});

// ── validatePipeline: a node id outside the charset is rejected (fail-fast) ───
test('validatePipeline: a node id outside the allowed charset (space/`!`) is rejected', () => {
  const bad = PIPELINE_TOML.replace('id = "end"\ntype = "end"', 'id = "bad id!"\ntype = "end"')
    .replace('to = "end"', 'to = "bad id!"');
  const problems = validatePipeline(parsePipeline(bad, 'x'), setupOf());
  expect(problems.some((p) => p.includes('outside the allowed charset') && p.includes('bad id!'))).toBe(true);
});

// ── Complement: `pipeline.id` itself outside the charset — not only node
// ids. A hostile `pipeline.id` also feeds the emitted bash driver (name of the
// state file `.magcc/pipeline-<id>.state`, comments, path `pipelines/<id>.sh`)
// — a `\n` or a `../` must be rejected just like a node id.
// Fails if the `PIPELINE_IDENT_RE.test(pipeline.id)` line disappears from `validatePipeline`.
test('validatePipeline: a pipeline.id containing a "\\n" is REJECTED ("pipeline id outside the charset")', () => {
  const bad = PIPELINE_TOML.replace('id = "escape-test"', 'id = "escape\\ntest"');
  const parsed = parsePipeline(bad, 'x');
  expect(parsed.id).toContain('\n'); // the TOML \n produces a real line break in the id
  const problems = validatePipeline(parsed, setupOf());
  expect(problems.some((p) => p.includes('pipeline id outside the allowed charset'))).toBe(true);
});

test('validatePipeline: a pipeline.id such as "../../tmp/x" (path traversal) is REJECTED', () => {
  const bad = PIPELINE_TOML.replace('id = "escape-test"', 'id = "../../tmp/x"');
  const problems = validatePipeline(parsePipeline(bad, 'x'), setupOf());
  expect(problems.some((p) => p.includes('pipeline id outside the allowed charset') && p.includes('../../tmp/x'))).toBe(true);
});

// ── The real CLI build fails (throws before writing) on a hostile pipeline.id ──
// `validatePipeline` alone is a pure diagnostic; it is `emitPipelines` (CLI,
// packages/cli/src/project.ts) that must turn this diagnostic into a HARD error
// before anything is written to disk. The CLI is driven as a subprocess, like
// packages/cli/test/cli-e2e.test.ts (the CLI module runs a command on
// load according to process.argv — never imported directly from a test).
test('cli build: pipeline.id outside the charset ("../../tmp/x") → emission rejected (non-zero exit), NO file written', () => {
  const dir = mkdtempSync(join(tmpdir(), 'magcc-pipeline-id-'));
  try {
    mkdirSync(join(dir, 'setup', 'pipeline'), { recursive: true });
    writeFileSync(join(dir, 'setup', 'model-policy.toml'),
      'default_provider = "anthropic"\n[tiers.anthropic]\nstandard = "claude-sonnet-5"\n');
    writeFileSync(join(dir, 'setup', 'pipeline', 'hostile.toml'), PIPELINE_TOML.replace(
      'id = "escape-test"', 'id = "../../tmp/x"',
    ));
    const cli = join(import.meta.dir, '..', 'src', 'bin.ts');
    const proc = Bun.spawnSync(['bun', cli, 'build', dir]);
    expect(proc.exitCode).not.toBe(0);
    const stderr = proc.stderr.toString();
    expect(stderr).toContain('outside the allowed charset');
    expect(existsSync(join(dir, 'pipelines'))).toBe(false);
    expect(existsSync(join(dir, '.claude'))).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
