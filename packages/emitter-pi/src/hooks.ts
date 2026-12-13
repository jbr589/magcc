// @jbr589/emitter-pi — hooks.
//
// pi has NO native permission system: the hooks compiled from `setup/hooks/`
// therefore become its ONLY guardrail — a wrapper that fails silently ("fail-open")
// is thus the worst possible outcome on this target.
//
// ─── Ground truth (instead of guessing) ───────────────────────────────────
// The real package is installed locally (`node_modules/@earendil-
// works/pi-coding-agent`): its `.d.ts` files (`dist/core/extensions/types.d.ts`),
// its compiled runtime (`dist/core/extensions/runner.js`) and its docs
// (`docs/extensions.md`) were read directly rather than assumed. Two facts
// shape this whole file:
//
//   1. **Only `tool_call` (pre-tool) can really block.** The docs say so
//      explicitly ("Return values from tool_call only control blocking
//      via `{ block: true, reason?: string }`") and `runner.js::emitToolCall`
//      consults `result.block`. For the OTHER FIVE events, the return type
//      carries NO `block` field (`ExtensionHandler<E>` without a second
//      parameter = return value ignored for session_start/agent_settled/
//      session_shutdown; `BeforeAgentStartEventResult`/`ToolResultEventResult`
//      have no `block` either) — a hook that gates one of these events
//      CANNOT prevent the action on pi today, whatever the shape of the
//      wrapper. Pretending otherwise (e.g. returning `{block:true}` from a
//      `session_start` handler — silently ignored by `runner.js::emit`) would
//      be EXACTLY the disguised fail-open this file exists to avoid. Each branch
//      below therefore uses the strongest signal ACTUALLY consulted by the
//      runtime for its event (see the table below) — never a return value that
//      looks like it blocks without doing so.
//   2. **`emitToolCall` has NO try/catch around the handler** (unlike
//      `emit`/`emitToolResult`/`emitBeforeAgentStart`, all try/caught into a
//      non-fatal `ExtensionError`). An uncaught exception in a `tool_call`
//      handler therefore propagates in an unproven way — never a `throw` in
//      THIS branch: only `return { block, reason }`.
//
// Translation table, verdict → mechanism ACTUALLY consulted:
//   pre-tool  (tool_call)         → return { block: true, reason }   (REAL, the only case)
//   post-tool (tool_result)       → return { isError: true, content: [...] }
//   prompt-submit (before_agent_start) → return { message: {…, display:true} } (visible, not blocking)
//   session-start/stop/session-end     → throw (caught as a non-fatal ExtensionError, logged,
//                                         NOT blocking — no other lever exists)
//
// Platform caveat (in the same spirit as pi's trust gating): on pi, a non-`pre-tool`
// hook can today only offer a visible trace, never a real block — a platform limit,
// not an emitter choice. A future `session-start`/`stop`/`session-end` hook that
// RELIES on an effective block will be aiming at the wrong target.
//
// ─── Module contract ──────────────────────────────────────────────────────
// Only exports: `emitPiHooks(setup): EmittedFile[]` + `HOOK_TOKENS: string[]`.

import {
  type EmittedFile, type Hook, type HookEvent, type HookSelector, type Setup,
  generatedHeaderFor, provenanceSource, HOOK_EVENT_ORDER, supportsHookMatch,
} from '@jbr589/core';

type PiHook = Hook & { match: HookSelector[] };

/** Hook emitted by this target (same pattern as `targetsClaude`/`targetsOpencode`). */
function targetsPi(h: Hook): boolean {
  return !h.targets || h.targets.includes('pi');
}

// REAL pi (`ToolName`, `dist/core/tools/index.d.ts`): "read"|"bash"|"edit"|"write"|
// "grep"|"find"|"ls". Table LOCAL to this file (not in `@jbr589/core`; same choice and
// same content as `./agents.ts` for its own `PI_TOOLS` table, a pattern already followed
// for agent capabilities). `web`: NO entry — pi has no native web tool; a "web" `match`
// passes through as is (never a real pi tool name → it will never match anything, NOT
// a generic bus, a trap already fixed on the opencode side). REAL fields confirmed
// (`bash.d.ts`/`write.d.ts`/`edit.d.ts`/`read.d.ts`/`grep.d.ts`/`find.d.ts`):
// `bash.command`, all the others `path` (never `file_path`).
const PI_TOOLS: Record<string, string[]> = {
  read: ['read'], write: ['write'], edit: ['edit'],
  shell: ['bash'], search: ['grep', 'find'],
};

/** Neutral `match` selectors → pi tool names (deduplicated + sorted, `opencodeMatchTools` pattern). */
function piMatchTools(match: string[]): string[] {
  const tools = new Set<string>();
  for (const sel of match) {
    const mapped = PI_TOOLS[sel];
    if (mapped) mapped.forEach((t) => tools.add(t));
    else tools.add(sel); // passthrough (already a pi tool name, e.g. "ls")
  }
  return [...tools].sort();
}

/** Neutral vocabulary → REAL pi event name (`ExtensionAPI.on`, types.d.ts). All SIX
 * neutral events have a native pi carrier — no `null`/skip here (unlike
 * opencode, §7.1). */
const PI_EVENTS: Record<HookEvent, string> = {
  'session-start': 'session_start',
  'prompt-submit': 'before_agent_start',
  'pre-tool': 'tool_call',
  'post-tool': 'tool_result',
  'stop': 'agent_settled',
  'session-end': 'session_shutdown',
};

/** Prefixes the Node body (`.mjs`, no shebang) with the "generated" header — same pattern
 * as Claude Code/opencode, under a path OWNED by pi (`.pi/magcc-hooks/<id>.mjs`): a
 * `targets: ["pi"]` hook works even if no other emitter emitted anything (precedent
 * set by the other targets). `.pi/magcc-hooks/` (not `.pi/hooks/`) — observed on pi:
 * `.pi/hooks/` makes pi believe a remnant of its former hooks system is left
 * (`migrations.js` `checkDeprecatedExtensionDirs`, a blocking warning at interactive
 * launch); a name under `.pi/extensions/` would be worse (loaded as a real extension by
 * `discoverAndLoadExtensions`) — `magcc-hooks` collides with no reserved name
 * observed (`APPEND_SYSTEM.md`, `SYSTEM.md`, `agent`, `extensions`, `git`, `npm`, `prompts`,
 * `settings.json`, `skills`, `themes`, `hooks`, `tools`). */
function nodeBodyWithHeader(impl: string, id: string, provenance?: Record<string, string>): string {
  const header = generatedHeaderFor(provenanceSource(provenance, `hook:${id}`, `hooks/impl/${id}.mjs`), 'slash');
  return `${header}\n${impl}`;
}

/** JS body shared by all branches: resolves `GUARD` (relative to the extension,
 * `.pi/extensions/<id>/index.ts` → `.pi/magcc-hooks/<id>.mjs`) and spawns `node` on it, JSON
 * on stdin, `stderr`/exit code collected (shape observed on a real pi). */
function runGuardPrelude(id: string): string {
  return `import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const HERE = dirname(fileURLToPath(import.meta.url))
const GUARD = join(HERE, "..", "..", "magcc-hooks", ${JSON.stringify(`${id}.mjs`)})

/** path/file_path/filePath -- "path" is the REAL pi field (write/edit/read/grep/find),
 * "file_path"/"filePath" are the historical Claude Code conventions of the existing
 * .mjs bodies (setup/hooks/impl/*.mjs) -- best effort as long as no hook is pi-only. */
function pathOf(input) {
  return input && (input.path ?? input.file_path ?? input.filePath)
}

function runGuard(payload) {
  return new Promise((resolve) => {
    const child = spawn("node", [GUARD], { stdio: ["pipe", "pipe", "pipe"] })
    let stderr = ""
    child.stderr.on("data", (d) => { stderr += String(d) })
    child.on("error", (e) => resolve({ code: 1, stderr: String(e) }))
    child.on("close", (code) => resolve({ code: code ?? 0, stderr }))
    child.stdin.write(JSON.stringify(payload))
    child.stdin.end()
  })
}
`;
}

/** `pre-tool` -> `tool_call`: the ONLY case of a real block (docs + runner.js, see the
 * file header). `MATCH_TOOLS` filters BEFORE invoking the body (`opencodePlugin` pattern) --
 * an empty `match` == no filter (behaviour shared with Claude Code/opencode). */
function toolCallHandler(h: PiHook): string {
  const tools = piMatchTools(h.match);
  const set = tools.map((t) => JSON.stringify(t)).join(', ');
  return `const MATCH_TOOLS = new Set([${set}])

export default function (pi) {
  pi.on("tool_call", async (event, ctx) => {
    if (MATCH_TOOLS.size && !MATCH_TOOLS.has(event.toolName)) return
    const input = event.input ?? {}
    const filePath = pathOf(input)
    const payload = {
      tool_input: filePath ? { ...input, file_path: filePath } : input,
      tool_name: event.toolName,
      session_id: ctx?.sessionManager?.getSessionId?.(),
      cwd: ctx?.cwd,
    }
    const r = await runGuard(payload)
    if (r.code === 2) return { block: true, reason: r.stderr.trim() || "blocked by guard" }
  })
}
`;
}

/** `post-tool` -> `tool_result`: the action has ALREADY taken place (nothing can be prevented any more) --
 * the strongest signal actually consulted is `isError` (result patch, pattern
 * documented in `docs/extensions.md#tool_result`), not a throw (useless: this handler is
 * try/caught into a non-fatal ExtensionError, see runner.js). */
function toolResultHandler(h: PiHook): string {
  const tools = piMatchTools(h.match);
  const set = tools.map((t) => JSON.stringify(t)).join(', ');
  return `const MATCH_TOOLS = new Set([${set}])

export default function (pi) {
  pi.on("tool_result", async (event, ctx) => {
    if (MATCH_TOOLS.size && !MATCH_TOOLS.has(event.toolName)) return
    const input = event.input ?? {}
    const filePath = pathOf(input)
    const payload = {
      tool_input: filePath ? { ...input, file_path: filePath } : input,
      tool_response: { content: event.content, is_error: event.isError, details: event.details },
      tool_name: event.toolName,
      session_id: ctx?.sessionManager?.getSessionId?.(),
      cwd: ctx?.cwd,
    }
    const r = await runGuard(payload)
    if (r.code === 2) {
      const reason = r.stderr.trim() || "blocked by guard"
      return { isError: true, content: [...(event.content ?? []), { type: "text", text: reason }] }
    }
  })
}
`;
}

/** `prompt-submit` -> `before_agent_start`: no `block` in
 * `BeforeAgentStartEventResult` (types.d.ts) -- the only lever ACTUALLY consulted: injecting
 * a visible `message` (`display: true`, shape observed on a real pi) -- does NOT block the
 * prompt (platform limit), it only makes the verdict visible rather than silent. */
function beforeAgentStartHandler(h: Hook): string {
  return `export default function (pi) {
  pi.on("before_agent_start", async (event, ctx) => {
    const payload = {
      prompt: event?.prompt,
      session_id: ctx?.sessionManager?.getSessionId?.(),
      cwd: ctx?.cwd,
    }
    const r = await runGuard(payload)
    if (r.code === 2) {
      const reason = r.stderr.trim() || "blocked by guard"
      return { message: { customType: ${JSON.stringify(`magcc:${h.id}`)}, content: reason, display: true } }
    }
  })
}
`;
}

/** `session-start`/`stop`/`session-end` -> `session_start`/`agent_settled`/
 * `session_shutdown`: dispatched by `runner.js::emit()`, return value ALWAYS ignored for
 * these three types (no `cancel` consulted outside the `session_before_*` events) -- NO
 * block possible. The only lever left: `throw`, caught as a non-fatal `ExtensionError`
 * (logged, visible in debug) -- not a silent fail-open, but not a block either.
 * Caveat documented at the top of the file.
 * The payload DECLARES the harness (`harness: "pi"`): the hook bodies are shared with Claude Code, and a body that records session
 * facts (`session-start`) must not take a pi session for one (no `artifacts-detect` here; ADR-018 §22.4, C2). */
function genericHandler(h: Hook, piEvent: string): string {
  const reasonExtra = h.event === 'session-start' || h.event === 'session-end'
    ? ', reason: event?.reason'
    : '';
  return `export default function (pi) {
  pi.on(${JSON.stringify(piEvent)}, async (event, ctx) => {
    const payload = {
      session_id: ctx?.sessionManager?.getSessionId?.(),
      cwd: ctx?.cwd${reasonExtra},
      harness: "pi",
    }
    const r = await runGuard(payload)
    if (r.code === 2) throw new Error(r.stderr.trim() || "blocked by guard")
  })
}
`;
}

/** Body of the `.pi/extensions/<id>/index.ts` extension (one per hook, the "one thin
 * wrapper per hook" pattern of Claude Code/opencode -- NOT the "single extension that
 * discovers at run time" pattern of `./agents.ts`, which answers a different need: pi
 * subagents are markdown files scanned at run time, whereas a hook carries a distinct
 * .mjs logic per id). "Generated" header pointing to the declaration
 * (`setup/hooks/<id>.toml`, or `<label>:hooks/<id>.toml` for an inherited hook), same pattern as `opencodePlugin`. */
function piExtension(h: PiHook, provenance?: Record<string, string>): EmittedFile {
  const header = generatedHeaderFor(provenanceSource(provenance, `hook:${h.id}`, `hooks/${h.id}.toml`), 'slash');
  const piEvent = PI_EVENTS[h.event];
  let body: string;
  switch (h.event) {
    case 'pre-tool': body = toolCallHandler(h); break;
    case 'post-tool': body = toolResultHandler(h); break;
    case 'prompt-submit': body = beforeAgentStartHandler(h); break;
    default: body = genericHandler(h, piEvent); break;
  }
  return {
    path: `.pi/extensions/${h.id}/index.ts`,
    contents: `${header}\n\n${runGuardPrelude(h.id)}\n${body}`,
  };
}

/** Deterministic order: grouped by `HOOK_EVENT_ORDER`, then by `id`
 * within each group -- same input -> same output, byte for byte. */
function sortHooks(hooks: PiHook[]): PiHook[] {
  return [...hooks].sort((a, b) => {
    const ea = HOOK_EVENT_ORDER.indexOf(a.event);
    const eb = HOOK_EVENT_ORDER.indexOf(b.event);
    if (ea !== eb) return ea - eb;
    return a.id.localeCompare(b.id);
  });
}

/** Tokens rendered by this module (§7.1): `hooks` + the SIX `event:*` (all have a native
 * pi carrier, see `PI_EVENTS` -- unlike opencode, no `event:stop`/
 * `event:session-end` is missing here). A non-`pre-tool` hook nonetheless remains
 * non-blocking in practice (see the file header): this is NOT a distinct
 * `capabilities`/lossy token -- the neutral contract `contract = "block-on-exit-2"` is
 * rendered, its REAL reach depends on the event (documented platform limit, not a
 * rendering gap). */
export const HOOK_TOKENS: string[] = ['hooks', ...HOOK_EVENT_ORDER.map((ev) => `event:${ev}`)];
// No hook-only selector has a native mapping here; the CLI warns on the missing tokens.
const HOOK_CAPABILITIES = new Set(HOOK_TOKENS);

/**
 * Emits the pi hooks (§7.2): the canonical Node body per hook under
 * `.pi/magcc-hooks/<id>.mjs` (path owned by the target -- NOT
 * `.pi/hooks/`, see the comment on `nodeBodyWithHeader`) + the `hookLibs` verbatim under
 * `.pi/magcc-hooks/lib/<name>` (no header -- the relative `./lib/<name>` imports
 * expect the body as is) + one wrapper extension per hook under
 * `.pi/extensions/<id>/index.ts`. `[]` if there is no `targets: ["pi"]` hook (or none
 * without `targets`) in the setup -- NO orphan file.
 */
export function emitPiHooks(setup: Setup): EmittedFile[] {
  const hooks = sortHooks((setup.hooks ?? []).filter(targetsPi)
    .filter((h) => supportsHookMatch(h, HOOK_CAPABILITIES)));
  if (!hooks.length) return [];

  const files: EmittedFile[] = hooks.map((h) => ({
    path: `.pi/magcc-hooks/${h.id}.mjs`,
    contents: nodeBodyWithHeader(h.impl, h.id, setup.provenance),
  }));
  for (const lib of [...(setup.hookLibs ?? [])].sort((a, b) => a.name.localeCompare(b.name)))
    files.push({ path: `.pi/magcc-hooks/lib/${lib.name}`, contents: lib.contents });
  for (const h of hooks) files.push(piExtension(h, setup.provenance));

  return files;
}
