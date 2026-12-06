// Generated-file header judge: the exact text of the header that every emitted file carries,
// in the three comment styles, in the `.gitattributes` output, in the bash pipeline driver and
// in every emitter output that can hold a comment. The expectations below are LITERAL strings
// (never derived from the code under test): a changed dash, a dropped full stop or a reworded
// phrase turns this file red.
//
// Pure in-memory test: no disk access, no CLI. The emitters are imported by relative path
// because `@jbr589/core` does not depend on them (they are all packages of the same repository).
import { describe, test, expect } from 'bun:test';
import {
  generatedHeader, generatedHeaderFor, gitattributesContents, emitPipelineDriver,
  parseAgent, parseCommand, parseHook, parseGuardrail, parseMemory, parsePipeline, parsePolicy,
  type EmittedFile, type Setup,
} from '@jbr589/core';
import { claudeEmitter } from '../../emitter-claude-code/src/index';
import { opencodeEmitter } from '../../emitter-opencode/src/index';
import { piEmitter } from '../../emitter-pi/src/index';

// ─── Shared in-memory setup ───────────────────────────────────────────────────

const policy = parsePolicy('default_provider = "x"\n[tiers.x]\nstandard = "m"\n');

const agent = parseAgent(
  '---\nid: a1\ndescription: "An agent."\ntier: standard\ncapabilities: [read]\n---\nBody of the agent.',
  'a1',
);
const command = parseCommand(
  '---\nid: c1\ndescription: "A command."\ncapabilities: [read]\nargs: []\n---\nBody of the command.',
  'c1',
);
const hook = {
  ...parseHook(
    'id = "h1"\ndescription = "A hook."\nevent = "pre-tool"\nmatch = ["shell"]\ncontract = "block-on-exit-2"',
    'h1',
  ),
  impl: 'export function evaluate() { return { block: false }; }',
};
const guardrail = parseGuardrail(
  '---\nid: g1\ntitle: "A rule"\nseverity: important\napplies_to: ["**"]\n---\nBody of the rule.',
  'g1',
);

const setup: Setup = {
  agents: [agent], commands: [command], policy, hooks: [hook], hookLibs: [], mcp: [], pipelines: [],
  memory: parseMemory([guardrail]),
};

/** Silences the lossy-feature warnings the emitters print on stderr (not under test here). */
function emitQuietly(emit: () => EmittedFile[]): EmittedFile[] {
  const original = console.warn;
  console.warn = () => {};
  try {
    return emit();
  } finally {
    console.warn = original;
  }
}

function fileOf(files: EmittedFile[], path: string): EmittedFile {
  const f = files.find((x) => x.path === path);
  expect(f, `emitted file ${path}`).toBeDefined();
  return f!;
}

// ─── 1. Helpers: exact text of the header ─────────────────────────────────────

describe('1. generatedHeader / generatedHeaderFor: exact text', () => {
  test('generatedHeader(id) defaults to the agents directory', () => {
    expect(generatedHeader('x')).toBe('<!-- Generated from setup/agents/x.md — do not edit by hand. -->');
  });

  test('generatedHeader(id, "commands") points at the commands directory', () => {
    expect(generatedHeader('x', 'commands')).toBe(
      '<!-- Generated from setup/commands/x.md — do not edit by hand. -->',
    );
  });

  test('generatedHeaderFor: html style', () => {
    expect(generatedHeaderFor('SRC', 'html')).toBe('<!-- Generated from SRC — do not edit by hand. -->');
  });

  test('generatedHeaderFor: hash style', () => {
    expect(generatedHeaderFor('SRC', 'hash')).toBe('# Generated from SRC — do not edit by hand.');
  });

  test('generatedHeaderFor: slash style', () => {
    expect(generatedHeaderFor('SRC', 'slash')).toBe('// Generated from SRC — do not edit by hand.');
  });

  test('the dash is the em dash U+2014 with exactly one space on each side, and nothing trails the full stop', () => {
    const line = generatedHeaderFor('SRC', 'hash');
    expect(line.includes(' — ')).toBe(true);
    expect(line.includes('–')).toBe(false); // no en dash
    expect(line.includes(' -- ')).toBe(false); // no ASCII substitute
    expect(line.endsWith('hand.')).toBe(true);
  });

  test('the source is interpolated verbatim, once', () => {
    const line = generatedHeaderFor('setup/some dir/file.toml', 'slash');
    expect(line.split('setup/some dir/file.toml').length - 1).toBe(1);
  });
});

// ─── 2. .gitattributes ────────────────────────────────────────────────────────

describe('2. gitattributesContents: header line and explanatory block', () => {
  const out = gitattributesContents(['.claude/agents/x.md', 'CLAUDE.md'])!;
  const lines = out.split('\n');

  test('first line is the hash-style header naming the list of emitted outputs', () => {
    expect(lines[0]).toBe('# Generated from the list of emitted outputs (magcc build) — do not edit by hand.');
  });

  test('the explanatory block is the normative text, line for line (9 lines)', () => {
    expect(lines.slice(1, 10)).toEqual([
      '#',
      '# Cross-platform zero-drift parity: `check` compares generated outputs BYTE',
      '# FOR BYTE. Without this neutralisation, a Windows checkout (`core.autocrlf=true`,',
      '# the Git for Windows default) materialises them as CRLF and `check` reports a',
      '# permanent drift on a diff invisible to the eye.',
      '#',
      '# `-text` (no conversion) rather than `text eol=lf`: equivalent on text,',
      '# but `eol=lf` corrupts a binary containing `0D 0A` — and the scope below',
      '# covers whole ROOTS. Scope: the outputs of THIS build, nothing more.',
    ]);
  });

  test('a blank line separates the block from the pattern lines, which are unchanged', () => {
    expect(lines[10]).toBe('');
    expect(lines.slice(11)).toEqual(['.claude/** -text', '.gitattributes -text', 'CLAUDE.md -text', '']);
  });
});

// ─── 3. Bash pipeline driver ──────────────────────────────────────────────────

describe('3. emitPipelineDriver: header of the bash driver', () => {
  const pipeline = parsePipeline(
    [
      '[pipeline]', 'id = "demo"', 'description = "A pipeline."', '',
      '[[node]]', 'id = "start"', 'type = "start"',
      '[[node]]', 'id = "end"', 'type = "end"', '',
      '[[edge]]', 'from = "start"', 'to = "end"', '',
    ].join('\n'),
    'demo',
  );
  const sh = emitPipelineDriver(pipeline).find((f) => f.path === 'pipelines/demo.sh')!;

  test('line 1 is the shebang and line 2 is the hash-style header naming the pipeline source', () => {
    const lines = sh.contents.split('\n');
    expect(lines[0]).toBe('#!/usr/bin/env bash');
    expect(lines[1]).toBe('# Generated from setup/pipeline/demo.toml — do not edit by hand.');
  });
});

// ─── 4. Emitters: every output that can hold a comment ────────────────────────

const AGENT_HEADER = '<!-- Generated from setup/agents/a1.md — do not edit by hand. -->';
const COMMAND_HEADER = '<!-- Generated from setup/commands/c1.md — do not edit by hand. -->';
const GUARDRAILS_HEADER = '<!-- Generated from setup/memory/guardrails/ — do not edit by hand. -->';
const HOOK_BODY_HEADER = '// Generated from setup/hooks/impl/h1.mjs — do not edit by hand.';
const HOOK_DECLARATION_HEADER = '// Generated from setup/hooks/h1.toml — do not edit by hand.';
const SUBAGENT_RUNTIME_HEADER =
  '// Generated from packages/emitter-pi/src/subagent-runtime.ts — do not edit by hand.';

describe('4. emitters: exact header in every output with comments', () => {
  test('claude-code: agent, command, guardrails and hook body', () => {
    const files = emitQuietly(() => claudeEmitter.emit(setup));
    expect(fileOf(files, '.claude/agents/a1.md').contents.split('\n')).toContain(AGENT_HEADER);
    expect(fileOf(files, '.claude/commands/c1.md').contents.split('\n')).toContain(COMMAND_HEADER);
    expect(fileOf(files, 'CLAUDE.md').contents.split('\n')[0]).toBe(GUARDRAILS_HEADER);
    expect(fileOf(files, '.claude/hooks/h1.mjs').contents.split('\n')[0]).toBe(HOOK_BODY_HEADER);
  });

  test('opencode: agent, command, guardrails, hook body and plugin wrapper', () => {
    const files = emitQuietly(() => opencodeEmitter.emit(setup));
    expect(fileOf(files, '.opencode/agent/a1.md').contents.split('\n')).toContain(AGENT_HEADER);
    expect(fileOf(files, '.opencode/command/c1.md').contents.split('\n')).toContain(COMMAND_HEADER);
    expect(fileOf(files, 'AGENTS.md').contents.split('\n')[0]).toBe(GUARDRAILS_HEADER);
    expect(fileOf(files, '.opencode/hooks/h1.mjs').contents.split('\n')[0]).toBe(HOOK_BODY_HEADER);
    expect(fileOf(files, '.opencode/plugins/h1.js').contents.split('\n')[0]).toBe(HOOK_DECLARATION_HEADER);
  });

  test('pi: agent, prompt, guardrails, hook body and extension, sub-agent extension', () => {
    const files = emitQuietly(() => piEmitter.emit(setup));
    expect(fileOf(files, '.pi/agents/a1.md').contents.split('\n')).toContain(AGENT_HEADER);
    expect(fileOf(files, '.pi/prompts/c1.md').contents.split('\n')).toContain(COMMAND_HEADER);
    expect(fileOf(files, '.pi/APPEND_SYSTEM.md').contents.split('\n')[0]).toBe(GUARDRAILS_HEADER);
    expect(fileOf(files, '.pi/magcc-hooks/h1.mjs').contents.split('\n')[0]).toBe(HOOK_BODY_HEADER);
    expect(fileOf(files, '.pi/extensions/h1/index.ts').contents.split('\n')[0]).toBe(HOOK_DECLARATION_HEADER);
    expect(fileOf(files, '.pi/extensions/magcc-subagents/index.ts').contents.split('\n')[0]).toBe(
      SUBAGENT_RUNTIME_HEADER,
    );
  });

  test('no emitted output carries a "Generated" comment line other than the exact ones (no stray variant)', () => {
    const all = [
      ...emitQuietly(() => claudeEmitter.emit(setup)),
      ...emitQuietly(() => opencodeEmitter.emit(setup)),
      ...emitQuietly(() => piEmitter.emit(setup)),
    ];
    const known = new Set([
      AGENT_HEADER, COMMAND_HEADER, GUARDRAILS_HEADER, HOOK_BODY_HEADER, HOOK_DECLARATION_HEADER,
      SUBAGENT_RUNTIME_HEADER,
    ]);
    const headerLike = /^(?:<!-- |\/\/ |# )Generated\b.*$/;
    const stray: string[] = [];
    for (const f of all) {
      for (const line of f.contents.split('\n')) {
        if (headerLike.test(line) && !known.has(line)) stray.push(`${f.path}: ${line}`);
      }
    }
    expect(stray).toEqual([]);
  });
});
