// opencode 2.x plugin module contract (judge for the 0.4.0 emission fix).
//
// What opencode 2.5.1 really does (read from its binary and observed on real runs, 2026-12-13):
//   - a file plugin is accepted ONLY if its module has a `default` export `{ id, setup }` (or
//     `{ id, effect }`): the 1.x shape `export const XPlugin = async () => ({ ...hooks })` is
//     refused with "Plugin must export a default definition with an id and an effect or setup
//     function" and the hook never runs;
//   - `setup(ctx)` registers hooks on the context: `ctx.tool.hook("execute.before" | "execute.after", cb)`
//     with an event `{ tool, input, sessionID, ... }` (the shell tool is named `shell`, its command is
//     `input.command`), `ctx.session.hook("prompt", cb)` with `{ sessionID, prompt: { text } }`, and
//     `ctx.event.subscribe({ types })` for bus events (`session.created`);
//   - a hook BLOCKS by throwing: the tool call (or the prompt) is rejected and the model sees the message;
//   - a `plugin` entry of `opencode.json` is a package name unless it starts with `./` or `../`, and a
//     file path there is refused ("configured plugin path must be a directory"); `.opencode/plugins/*.js`
//     is discovered by opencode itself, so magcc lists no plugin in `opencode.json`.
// The emitted files are written to a `mkdtemp` folder (removed in `afterAll`) and imported there.
import { describe, test, expect, afterAll } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
let importSeq = 0;
afterAll(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

const POLICY = parsePolicy(`
default_provider = "github-copilot"
[tiers.github-copilot]
standard = "github-copilot/model-standard-1"
`);

type EventName = 'pre-tool' | 'post-tool' | 'prompt-submit' | 'session-start';

function hookOf(id: string, event: EventName, match: string[], impl: string): Hook {
  const toml =
    `id = ${JSON.stringify(id)}\ndescription = "d"\nevent = "${event}"\n` +
    (match.length ? `match = ${JSON.stringify(match)}\n` : '') +
    `contract = "block-on-exit-2"\n`;
  return { ...parseHook(toml, id), impl };
}

/** Emits `hook`, writes the files to a fresh folder and returns it. */
function emitTo(hook: Hook): string {
  const setup = { agents: [], commands: [], policy: POLICY, hooks: [hook], mcp: [] } as unknown as Setup;
  const dir = mkdtempSync(join(tmpdir(), 'magcc-oc-v2-'));
  tmpDirs.push(dir);
  for (const f of opencodeEmitter.emit(setup)) {
    const abs = join(dir, f.path);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, f.contents);
  }
  return dir;
}

type Cb = (event: any) => unknown;
type Registered = { tool: Record<string, Cb>; session: Record<string, Cb>; subscribed: any[] };

/** A fake plugin context recording what `setup` registers; `bus` is replayed to `event.subscribe`. */
function fakeContext(bus: unknown[] = []) {
  const reg: Registered = { tool: {}, session: {}, subscribed: [] };
  const ctx = {
    tool: { hook: (name: string, cb: Cb) => void (reg.tool[name] = cb) },
    session: { hook: (name: string, cb: Cb) => void (reg.session[name] = cb) },
    event: {
      subscribe: (opts: unknown) => {
        reg.subscribed.push(opts);
        return (async function* () { yield* bus; })();
      },
    },
  };
  return { ctx, reg };
}

/** Imports the emitted plugin of `hook` and runs `setup` against a fake context. */
async function load(hook: Hook, bus: unknown[] = []) {
  const dir = emitTo(hook);
  const { id: hookId } = hook;
  const url = `${pathToFileURL(join(dir, '.opencode', 'plugins', `${hookId}.js`)).href}?t=${++importSeq}`;
  const mod = (await import(url)) as { default?: { id?: unknown; setup?: unknown; effect?: unknown } };
  const def = mod.default;
  expect(def).toBeDefined();
  const { id: pluginId } = def!;
  expect(typeof pluginId).toBe('string');
  expect((pluginId as string).length).toBeGreaterThan(0);
  expect(typeof def!.setup === 'function' || typeof def!.effect === 'function').toBe(true);
  const { ctx, reg } = fakeContext(bus);
  await (def!.setup as (c: unknown) => unknown)(ctx);
  return { def: def!, reg, dir };
}

async function rejection(p: unknown): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** The event opencode 2.5.1 hands to `tool.hook("execute.before")` for a shell call (observed). */
const shellBefore = (command: string) => ({
  tool: 'shell', input: { command }, sessionID: 'ses_x', agent: 'build', messageID: 'msg_x', id: 'call_x', codemode: false,
});

describe('opencode 2.x plugin module', () => {
  test('exports a default definition with a string id and a setup function', async () => {
    const { def } = await load(hookOf('block-force-push', 'pre-tool', ['shell'], EXAMPLE_BODY));
    const { id: pluginId, setup } = def;
    expect(typeof pluginId).toBe('string');
    expect(typeof setup).toBe('function');
  });

  test('plugin ids are unique per hook', async () => {
    const a = await load(hookOf('hook-a', 'pre-tool', ['shell'], EXAMPLE_BODY));
    const b = await load(hookOf('hook-b', 'pre-tool', ['shell'], EXAMPLE_BODY));
    const { id: idA } = a.def;
    const { id: idB } = b.def;
    expect(idA).not.toBe(idB);
  });

  test.each(['1abc', 'a.b'])('the plugin of hook %p loads and registers its hook', async (id) => {
    const body = 'export function evaluate() { return { block: false }; }\n';
    const { reg } = await load(hookOf(id, 'pre-tool', ['write'], body));
    expect(Object.keys(reg.tool)).toContain('execute.before');
  });
});

describe('pre-tool hook: blocks with the opencode 2.5.1 argument shape', () => {
  test('the shipped example blocks a force push on the `shell` tool, with a readable message', async () => {
    const { reg } = await load(hookOf('block-force-push', 'pre-tool', ['shell'], EXAMPLE_BODY));
    const msg = await rejection(reg.tool['execute.before'](shellBefore('git push --force origin essai')));
    expect(msg).not.toBeNull();
    expect(msg!.trim()).not.toBe('');
    expect(msg).not.toContain('undefined');
  });

  test('a command the body allows is not blocked', async () => {
    const { reg } = await load(hookOf('block-force-push', 'pre-tool', ['shell'], EXAMPLE_BODY));
    expect(await rejection(reg.tool['execute.before'](shellBefore('git status')))).toBeNull();
  });

  test('a tool outside `match` is ignored', async () => {
    const { reg } = await load(hookOf('block-force-push', 'pre-tool', ['shell'], EXAMPLE_BODY));
    const ev = { ...shellBefore('git push --force origin essai'), tool: 'read' };
    expect(await rejection(reg.tool['execute.before'](ev))).toBeNull();
  });

  test('the body receives the whole input object under tool_input, and the session id', async () => {
    const body =
      'export function evaluate(p) { return { block: true, message: "cmd=" + p.tool_input.command + " tool=" + p.tool_name + " s=" + p.session_id }; }\n';
    const { reg } = await load(hookOf('echo-command', 'pre-tool', ['shell'], body));
    expect(await rejection(reg.tool['execute.before'](shellBefore('ls -la')))).toBe('cmd=ls -la tool=shell s=ses_x');
  });

  test('a verdict { block, reason } surfaces its reason; an empty message falls back to a default naming the hook', async () => {
    const reason = 'export function evaluate() { return { block: true, reason: "r" }; }\n';
    const r = await load(hookOf('reason-only', 'pre-tool', ['shell'], reason));
    expect(await rejection(r.reg.tool['execute.before'](shellBefore('x')))).toBe('r');
    const empty = 'export function evaluate() { return { block: true, message: "" }; }\n';
    const e = await load(hookOf('empty-msg', 'pre-tool', ['shell'], empty));
    const msg = await rejection(e.reg.tool['execute.before'](shellBefore('x')));
    expect(msg).toContain('empty-msg');
  });

  test('a file hook still receives tool_input.file_path (filePath or file_path)', async () => {
    const echo = 'export function evaluate(p) { return { block: true, message: "path=" + p.tool_input.file_path }; }\n';
    const { reg } = await load(hookOf('pre-file', 'pre-tool', ['write'], echo));
    const w = (input: object) => ({ tool: 'write', input, sessionID: 's' });
    expect(await rejection(reg.tool['execute.before'](w({ filePath: '/w' })))).toBe('path=/w');
    expect(await rejection(reg.tool['execute.before'](w({ file_path: '/w2' })))).toBe('path=/w2');
  });
});

describe('the other events', () => {
  test('post-tool: registered on execute.after, arguments read from the event input', async () => {
    const echo = 'export function evaluate(p) { return { block: true, message: "path=" + p.tool_input.file_path }; }\n';
    const { reg } = await load(hookOf('post-file', 'post-tool', ['write'], echo));
    expect(Object.keys(reg.tool)).toEqual(['execute.after']);
    const msg = await rejection(
      reg.tool['execute.after']({ tool: 'write', input: { filePath: '/w' }, sessionID: 's', status: 'completed' }),
    );
    expect(msg).toBe('path=/w');
  });

  test('prompt-submit: registered on session prompt, the body receives the prompt text', async () => {
    const body = 'export function evaluate(p) { return { block: true, message: "prompt=" + p.prompt + " s=" + p.session_id }; }\n';
    const { reg } = await load(hookOf('on-prompt', 'prompt-submit', [], body));
    const msg = await rejection(reg.session['prompt']({ sessionID: 'ses_x', messageID: 'm', prompt: { text: 'hello', files: [] } }));
    expect(msg).toBe('prompt=hello s=ses_x');
  });

  test('session-start: subscribes to session.created and evaluates the body for each event', async () => {
    const body =
      'export function evaluate(p) { (globalThis.__ocV2Seen ??= []).push(p.session_id); return { block: false }; }\n';
    const bus = [{ type: 'session.created', data: { sessionID: 'ses_new' } }];
    delete (globalThis as any).__ocV2Seen;
    const { reg } = await load(hookOf('on-start', 'session-start', [], body), bus);
    expect(reg.subscribed.length).toBe(1);
    expect(reg.subscribed[0].types).toEqual(['session.created']);
    await new Promise((r) => setTimeout(r, 20));
    expect((globalThis as any).__ocV2Seen).toEqual(['ses_new']);
  });
});

describe('opencode.json carries no plugin entry', () => {
  test('a hook-only setup emits no opencode.json: opencode discovers .opencode/plugins/*.js by itself', () => {
    const dir = emitTo(hookOf('block-force-push', 'pre-tool', ['shell'], EXAMPLE_BODY));
    expect(existsSync(join(dir, 'opencode.json'))).toBe(false);
    expect(existsSync(join(dir, '.opencode', 'plugins', 'block-force-push.js'))).toBe(true);
  });

  test('with an MCP server opencode.json is emitted, still without a plugin key', () => {
    const hook = hookOf('block-force-push', 'pre-tool', ['shell'], EXAMPLE_BODY);
    const mcp = [{ id: 'knowledge', transport: 'stdio', command: ['node', 'server.mjs'] }];
    const setup = { agents: [], commands: [], policy: POLICY, hooks: [hook], mcp } as unknown as Setup;
    const config = JSON.parse(opencodeEmitter.emit(setup).find((f) => f.path === 'opencode.json')!.contents);
    expect(config.plugin).toBeUndefined();
    expect(Object.keys(config.mcp)).toEqual(['knowledge']);
  });
});
