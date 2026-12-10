// Runtime of the pi subagent extension — the "generated" header of an agent file is not part of the
// system prompt, whichever form it takes (the default `setup/…` source, or a LABELLED source
// `<label>:agents/<id>.md` carried by an agent inherited from a composed base).
//
// The runtime is emitted as a STRING (`PI_SUBAGENT_EXTENSION`, never executed by the compiler). To
// exercise its real code, the test cuts out the `AgentDef` / `stripGeneratedHeader` / `parseAgentMd`
// block from that string, transpiles it (types erased, like pi's loader does) and calls it. The
// expected values are written in clear: they state what a system prompt must be.
import { describe, test, expect } from 'bun:test';
import { PI_SUBAGENT_EXTENSION } from '../src/subagent-runtime';

interface RuntimeApi {
  stripGeneratedHeader(body: string): string;
  parseAgentMd(content: string): { name: string; systemPrompt: string } | null;
}

function loadRuntimeApi(): RuntimeApi {
  const start = PI_SUBAGENT_EXTENSION.indexOf('interface AgentDef {');
  const fn = PI_SUBAGENT_EXTENSION.indexOf('function parseAgentMd(');
  expect(start, 'AgentDef is in the runtime').toBeGreaterThanOrEqual(0);
  expect(fn, 'parseAgentMd is in the runtime').toBeGreaterThan(start);
  const end = PI_SUBAGENT_EXTENSION.indexOf('\n}\n', fn);
  expect(end, 'parseAgentMd has an end').toBeGreaterThan(fn);
  const ts = PI_SUBAGENT_EXTENSION.slice(start, end + 3);
  const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(ts);
  return new Function(`${js}\nreturn { stripGeneratedHeader, parseAgentMd };`)() as RuntimeApi;
}

const DEFAULT_HEADER = '<!-- Generated from setup/agents/triage-agent.md — do not edit by hand. -->';
const LABELLED_HEADER = '<!-- Generated from shared-base:agents/triage-agent.md — do not edit by hand. -->';

/** An agent file as the pi emitter writes it: flat frontmatter, the header, a blank line, the body. */
const agentFile = (header: string, body: string) =>
  `---\nname: triage-agent\ndescription: "Triage agent."\nmodel: inherit\n---\n${header}\n\n${body}\n`;

describe('pi subagent runtime — stripGeneratedHeader', () => {
  test('the default header is removed, the body kept', () => {
    const api = loadRuntimeApi();
    expect(api.stripGeneratedHeader(`${DEFAULT_HEADER}\n\nTriage body.\n`)).toBe('Triage body.');
  });

  test('a labelled header (inherited agent) is removed just like the default one', () => {
    const api = loadRuntimeApi();
    expect(api.stripGeneratedHeader(`${LABELLED_HEADER}\n\nTriage body.\n`)).toBe('Triage body.');
  });

  test('a header that is not at the very start is part of the body (only the leading one is stripped)', () => {
    const api = loadRuntimeApi();
    const body = `Intro.\n\n${LABELLED_HEADER}\n\nMore.`;
    expect(api.stripGeneratedHeader(body)).toBe(body);
  });

  test('a body with no header is left as is', () => {
    const api = loadRuntimeApi();
    expect(api.stripGeneratedHeader('Triage body.\n')).toBe('Triage body.');
  });
});

describe('pi subagent runtime — the system prompt of an agent file', () => {
  test('an agent file with the default header: the prompt is the body alone', () => {
    const api = loadRuntimeApi();
    const def = api.parseAgentMd(agentFile(DEFAULT_HEADER, 'Triage body.'));
    expect(def?.name).toBe('triage-agent');
    expect(def?.systemPrompt).toBe('Triage body.');
  });

  test('an agent file with a labelled header: the prompt is the body alone, the label never reaches the model', () => {
    const api = loadRuntimeApi();
    const def = api.parseAgentMd(agentFile(LABELLED_HEADER, 'Triage body.'));
    expect(def?.name).toBe('triage-agent');
    expect(def?.systemPrompt).toBe('Triage body.');
    expect(def?.systemPrompt).not.toContain('shared-base');
    expect(def?.systemPrompt).not.toContain('Generated from');
  });
});
