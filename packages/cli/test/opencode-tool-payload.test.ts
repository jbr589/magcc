// opencode tool hooks (D3): the emitted plugin must hand the hook body the FULL tool call, read
// where opencode really puts it, and must surface a readable message when the body blocks.
// Rules pinned here (independently of the emitter's text):
//   - `tool.execute.before(input, output)` carries the arguments in `output.args`;
//     `tool.execute.after(input, output)` carries them in `input.args` (plugin types of opencode);
//   - a `pre-tool` hook on `match = ["shell"]` sees the shell command: the shipped example body
//     blocks `git push --force origin main`, and the rejection message is non-empty and is never
//     the string "undefined" (the body's non-empty `message` is used, else its `reason`, else a default);
//   - `match = ["shell"]` also matches the tool id `shell` (opencode's canonical id for its `bash` tool);
//   - a file hook (`match = ["write"]`) keeps receiving `tool_input.file_path`, whether opencode
//     spells the argument `filePath` or `file_path`, on both the before and the after event;
//   - every hook id accepted by the id rule (`1abc`, `a.b`) yields a plugin module that imports.
// The emitted files are written to a `mkdtemp` folder (removed in `afterAll`) and imported there.
import { describe, test, expect, afterAll } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseHook, parsePolicy, type Hook, type Setup } from '@jbr589/core';
import { opencodeEmitter } from '@jbr589/emitter-opencode';

const ROOT = resolve(import.meta.dir, '..', '..', '..');
const EXAMPLE_BODY = readFileSync(
  join(ROOT, 'examples', 'minimal', 'setup', 'hooks', 'impl', 'block-force-push.mjs'),
  'utf8',
);

const tmpDirs: string[] = [];
/** Cache-busting counter for `import()` of the emitted plugin: each load gets a fresh module URL. */
let importSeq = 0;
afterAll(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

const POLICY = parsePolicy(`
default_provider = "github-copilot"
[tiers.github-copilot]
standard = "github-copilot/model-standard-1"
`);

function hookOf(id: string, event: 'pre-tool' | 'post-tool', match: string[], impl: string): Hook {
  const toml =
    `id = ${JSON.stringify(id)}\ndescription = "d"\nevent = "${event}"\n` +
    `match = ${JSON.stringify(match)}\ncontract = "block-on-exit-2"\n`;
  return { ...parseHook(toml, id), impl };
}

type Hooks = Record<string, (input: any, output: any) => Promise<void>>;

/** Emits `hook` with the opencode emitter, writes the files to a fresh folder, imports the plugin. */
async function loadPlugin(hook: Hook): Promise<Hooks> {
  const setup = { agents: [], commands: [], policy: POLICY, hooks: [hook], mcp: [] } as unknown as Setup;
  const files = opencodeEmitter.emit(setup);
  const dir = mkdtempSync(join(tmpdir(), 'magcc-oc-plugin-'));
  tmpDirs.push(dir);
  for (const f of files) {
    const abs = join(dir, f.path);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, f.contents);
  }
  const { id: hookId } = hook;
  const mod = (await import(`${pathToFileURL(join(dir, '.opencode', 'plugins', `${hookId}.js`)).href}?t=${++importSeq}`)) as Record<string, unknown>;
  const factory = Object.values(mod).find((v) => typeof v === 'function') as (ctx: unknown) => Promise<Hooks>;
  expect(factory).toBeDefined();
  return factory({ $: undefined });
}

/** The message of the Error the promise rejects with, or `null` if it resolves. */
async function rejection(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

const BEFORE_INPUT = { tool: 'bash', sessionID: 's', callID: 'c' };

describe('opencode pre-tool hook on shell commands', () => {
  test('the shipped example blocks a force push, with a readable message', async () => {
    const hooks = await loadPlugin(hookOf('block-force-push', 'pre-tool', ['shell'], EXAMPLE_BODY));
    const msg = await rejection(hooks['tool.execute.before'](BEFORE_INPUT, { args: { command: 'git push --force origin main' } }));
    expect(msg).not.toBeNull();
    expect(msg!.trim()).not.toBe('');
    expect(msg).not.toContain('undefined');
  });

  test('the shell tool spelled `shell` (opencode canonical id) is matched too', async () => {
    // opencode 2.5.1 maps its `bash` tool to the canonical id `shell`; the name the plugin
    // receives has not been observed on a real run, so both spellings must be matched.
    const hooks = await loadPlugin(hookOf('block-force-push', 'pre-tool', ['shell'], EXAMPLE_BODY));
    const msg = await rejection(
      hooks['tool.execute.before']({ tool: 'shell', sessionID: 's', callID: 'c' }, { args: { command: 'git push --force origin main' } }),
    );
    expect(msg).not.toBeNull();
    expect(msg!.trim()).not.toBe('');
  });

  test('a command the body allows is not blocked', async () => {
    const hooks = await loadPlugin(hookOf('block-force-push', 'pre-tool', ['shell'], EXAMPLE_BODY));
    const msg = await rejection(hooks['tool.execute.before'](BEFORE_INPUT, { args: { command: 'git status' } }));
    expect(msg).toBeNull();
  });

  test('a verdict { block, reason } surfaces its reason when there is no message', async () => {
    const body = 'export function evaluate() { return { block: true, reason: "r" }; }\n';
    const hooks = await loadPlugin(hookOf('reason-only', 'pre-tool', ['shell'], body));
    expect(await rejection(hooks['tool.execute.before'](BEFORE_INPUT, { args: { command: 'x' } }))).toBe('r');
  });

  test('an empty message falls back to a non-empty default naming the hook', async () => {
    const body = 'export function evaluate() { return { block: true, message: "" }; }\n';
    const hooks = await loadPlugin(hookOf('empty-msg', 'pre-tool', ['shell'], body));
    const msg = await rejection(hooks['tool.execute.before'](BEFORE_INPUT, { args: { command: 'x' } }));
    expect(msg).not.toBeNull();
    expect(msg!.trim()).not.toBe('');
    expect(msg).toContain('empty-msg');
  });

  test('the body receives the whole argument object under tool_input', async () => {
    const body = 'export function evaluate(p) { return { block: true, message: "cmd=" + p.tool_input.command }; }\n';
    const hooks = await loadPlugin(hookOf('echo-command', 'pre-tool', ['shell'], body));
    expect(await rejection(hooks['tool.execute.before'](BEFORE_INPUT, { args: { command: 'ls -la' } }))).toBe('cmd=ls -la');
  });
});

describe('opencode file hooks keep receiving tool_input.file_path', () => {
  const echoPath = 'export function evaluate(p) { return { block: true, message: "path=" + p.tool_input.file_path }; }\n';

  test('pre-tool: file_path comes from args.filePath', async () => {
    const hooks = await loadPlugin(hookOf('pre-file', 'pre-tool', ['write'], echoPath));
    const msg = await rejection(hooks['tool.execute.before']({ tool: 'write', sessionID: 's', callID: 'c' }, { args: { filePath: '/w' } }));
    expect(msg).toBe('path=/w');
  });

  test('pre-tool: file_path comes from args.file_path', async () => {
    const hooks = await loadPlugin(hookOf('pre-file2', 'pre-tool', ['write'], echoPath));
    const msg = await rejection(hooks['tool.execute.before']({ tool: 'write', sessionID: 's', callID: 'c' }, { args: { file_path: '/w2' } }));
    expect(msg).toBe('path=/w2');
  });

  test('post-tool: the arguments are read from input.args (where opencode puts them after the call)', async () => {
    const hooks = await loadPlugin(hookOf('post-file', 'post-tool', ['write'], echoPath));
    const msg = await rejection(
      hooks['tool.execute.after'](
        { tool: 'write', sessionID: 's', callID: 'c', args: { filePath: '/w' } },
        { title: '', output: '', metadata: {} },
      ),
    );
    expect(msg).not.toBeNull();
    expect(msg).toContain('/w');
  });
});

describe('opencode plugin module for every valid hook id', () => {
  test.each(['1abc', 'a.b'])('the plugin of hook %p imports without error', async (id) => {
    const body = 'export function evaluate() { return { block: false }; }\n';
    const hooks = await loadPlugin(hookOf(id, 'pre-tool', ['write'], body));
    expect(Object.keys(hooks)).toContain('tool.execute.before');
  });
});
