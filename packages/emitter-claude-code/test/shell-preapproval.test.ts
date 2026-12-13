// A command that declares the neutral capability `shell` is emitted with `allowed-tools: Bash`,
// which pre-approves EVERY shell command while the command runs (D4). The emitter does not change
// its output for that, but must not stay silent: one WARN per such command, naming the command,
// the emitted tool `Bash` and the remedy (`drop "shell"`). Agents are not concerned (their `tools:`
// is only an availability list, not a pre-approval).
import { describe, test, expect } from 'bun:test';
import { parseAgent, parseCommand, parsePolicy, type Setup } from '@jbr589/core';
import { claudeEmitter } from '@jbr589/emitter-claude-code';

const policy = parsePolicy(`
default_provider = "anthropic"
[tiers.anthropic]
standard = "model-standard-1"
`);

function commandWith(id: string, capabilities: string) {
  return parseCommand(
    `---\nid: ${id}\ndescription: "d"\ntier: standard\ncapabilities: [${capabilities}]\nargs: []\n---\nbody`,
    id,
  );
}
function agentWith(id: string, capabilities: string) {
  return parseAgent(
    `---\nid: ${id}\ndescription: "d"\ntier: standard\ncapabilities: [${capabilities}]\n---\nbody`,
    id,
  );
}

/** Emits `setup` with the Claude Code emitter; returns the emitted files and the WARN lines. */
function emitWithWarnings(parts: Partial<Setup>) {
  const calls: string[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => { calls.push(a.map(String).join(' ')); };
  try {
    const setup = { agents: [], commands: [], policy, hooks: [], mcp: [], ...parts } as unknown as Setup;
    return { files: claudeEmitter.emit(setup), warns: calls };
  } finally {
    console.warn = orig;
  }
}

/** The pre-approval WARNs: the ones that talk about the emitted `Bash` tool. */
const preApprovalWarns = (warns: string[]) => warns.filter((w) => w.includes('Bash'));

describe('claude-code: shell pre-approval WARN', () => {
  test('a command with [read, shell] WARNs once, naming the command, Bash and the remedy', () => {
    const { files, warns } = emitWithWarnings({ commands: [commandWith('deploy-it', 'read, shell')] });
    const hits = preApprovalWarns(warns);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toContain('deploy-it');
    expect(hits[0]).toContain('drop "shell"');
    // The emitted output itself is unchanged: still pre-approved (the loss is declared, not removed).
    const cmd = files.find((f) => f.path === '.claude/commands/deploy-it.md');
    expect(cmd?.contents).toMatch(/^allowed-tools: .*\bBash\b/m);
  });

  test('one WARN per command: two shell commands give two WARNs, each naming its own command', () => {
    const { warns } = emitWithWarnings({ commands: [commandWith('first-cmd', 'shell'), commandWith('second-cmd', 'read, shell')] });
    const hits = preApprovalWarns(warns);
    expect(hits).toHaveLength(2);
    expect(hits.some((w) => w.includes('first-cmd'))).toBe(true);
    expect(hits.some((w) => w.includes('second-cmd'))).toBe(true);
  });

  test('a command with [read] only: no such WARN', () => {
    const { warns } = emitWithWarnings({ commands: [commandWith('look-only', 'read')] });
    expect(preApprovalWarns(warns)).toEqual([]);
  });

  test('an agent with [read, shell]: no such WARN (agents are not pre-approved by tools:)', () => {
    const { warns } = emitWithWarnings({ agents: [agentWith('runner-agent', 'read, shell')] });
    expect(preApprovalWarns(warns)).toEqual([]);
  });
});
