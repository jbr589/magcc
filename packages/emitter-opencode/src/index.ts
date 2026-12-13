// @jbr589/emitter-opencode — projects the IR onto .opencode/agent/*.md and
// .opencode/command/*.md
//
// opencode specifics: model = a concrete "provider/model" (resolved from
// model-policy for the github-copilot provider, with a fallback); per-agent
// permissions are NATIVE (`permission:` block), unlike Claude Code.
// Commands (§8.1): opencode has NO `${input:name}` syntax — only
// `$ARGUMENTS` (the whole string) and the positionals `$1..$n` are supported
// (checked against the official opencode "Custom Commands" docs). Same mapping
// as Claude Code: a single arg → `$ARGUMENTS`; several → `$1,$2,…` + legend;
// an arg's `default` has NO equivalent → documented WARN + loss.

import {
  type Emitter, type Setup, type EmittedFile, type Command, type Hook, type HookLib,
  type McpServer, type HookEvent, type HookSelector, type Memory,
  resolveModel, opencodePermission, generatedHeaderFor, provenanceSource, guardrailsSource, yamlString,
  OPENCODE_EVENTS, opencodeMatchTools, supportsHookMatch, renderGuardrailsBody,
  translateCommandBody,
} from '@jbr589/core';

const PROVIDER = 'github-copilot';

/** Hook emitted by this target (targets absent = all, otherwise it must contain the id). */
function targetsOpencode(h: Hook): boolean {
  return !h.targets || h.targets.includes('opencode');
}

/**
 * Renders opencode's `permission` object as frontmatter YAML lines (the real
 * `AgentConfig.permission` schema). Values: `"deny"` (scalar) or a map
 * `{ glob: action }` (globs are quoted). 2-space indentation, deterministic
 * order (given by `opencodePermission`: read→write→edit).
 */
function renderPermissionYaml(perm: Record<string, unknown>): string[] {
  const lines = ['permission:'];
  for (const [tool, val] of Object.entries(perm)) {
    if (typeof val === 'string') {
      lines.push(`  ${tool}: ${val}`);
    } else {
      lines.push(`  ${tool}:`);
      for (const [glob, action] of Object.entries(val as Record<string, string>))
        lines.push(`    ${JSON.stringify(glob)}: ${action}`);
    }
  }
  return lines;
}

/**
 * Translates a template body into opencode's argument syntax (§8.1). The
 * mechanics are shared with Claude Code and factored into `translateCommandBody`
 * (@jbr589/core): opencode has no `${input:name}` syntax, only
 * `$ARGUMENTS`/`$1..$n` are supported, as in Claude Code. A per-arg `default`
 * is lost (opencode has no syntax for a positional default) → WARN printed
 * here (the caller prints; the core function only returns it).
 */
function opencodeCommand(setup: Setup, c: Command): EmittedFile {
  const prov = setup.provenance;
  const { body, legend, warnings } = translateCommandBody(c);
  for (const w of warnings) console.warn('WARN: ' + w);
  const model = c.tier ? resolveModel(setup.policy, PROVIDER, c.tier) : 'inherit';

  const fm = ['---', `description: ${yamlString(c.description)}`];
  if (model !== 'inherit') fm.push(`model: ${model}`);
  fm.push('---');

  return {
    path: `.opencode/command/${c.id}.md`,
    contents: `${fm.join('\n')}\n${generatedHeaderFor(provenanceSource(prov, `command:${c.id}`, `commands/${c.id}.md`), 'html')}\n\n${legend}${body}\n`,
  };
}

// ─── Hooks (§7.2): one canonical Node body (.mjs), thin JS wrappers ───

/**
 * PascalCase of an id, used to name the plugin export. Any character outside
 * `[A-Za-z0-9]` is a separator (so `-`, `_`, `.` all work) and a leading digit is
 * prefixed with `_`: the result is a valid JavaScript identifier for every accepted id.
 * Kebab and snake ids keep their historical name (`guard-write` → `GuardWritePlugin`).
 */
function pluginExportName(id: string): string {
  const name = id
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((s) => s[0].toUpperCase() + s.slice(1))
    .join('') + 'Plugin';
  return /^[0-9]/.test(name) ? `_${name}` : name;
}

/**
 * Prefixes the Node body (`.mjs`, no shebang) with the "generated" header (slash
 * comment) — same rule as on the Claude Code side, but emitted under a path OWNED
 * by opencode (`.opencode/hooks/<id>.mjs`): no dependency on the Claude emitter's
 * output. A hook with `targets: ["opencode"]` works even if the Claude emitter
 * emitted nothing.
 */
function nodeBodyWithHeader(impl: string, id: string, provenance?: Record<string, string>): string {
  const header = generatedHeaderFor(provenanceSource(provenance, `hook:${id}`, `hooks/impl/${id}.mjs`), 'slash');
  return `${header}\n${impl}`;
}

// opencode generic-bus `event.type` per neutral event — ONLY for events whose
// `OPENCODE_EVENTS[…]` is the generic name `"event"` (the `event` plugin hook is
// multiplexed: it receives EVERY bus event and must filter on `event.type`).
// Named hooks (`chat.message`, `tool.execute.before/after`) are already scoped by
// opencode itself — no filter needed here.
// `session-end` (like `stop`) has NO entry here: `OPENCODE_EVENTS['session-end']
// === null` already filters it out upstream (`targetsOpencode` + the `.filter` in
// `opencodeConfig`, §7.1 "—") — a `session-end` hook never reaches this code.
const OPENCODE_BUS_EVENT_TYPE: Partial<Record<HookEvent, string>> = {
  'session-start': 'session.created',
};

/**
 * Thin JS wrapper per hook: imports `evaluate` from the canonical Node body IN
 * PROCESS (no bash shell-out), under a path owned by opencode
 * (`.opencode/hooks/<id>.mjs` — no cross-target coupling to `.claude/hooks/`).
 * Three shapes depending on the event:
 *   - tool (pre/post-tool): filters the matched tools, then hands the body the FULL
 *     tool arguments as `tool_input` (read from `output.args` before the call, from
 *     `input.args` after it — the plugin types of opencode), plus `file_path` when the
 *     tool names one (`file_path` or `filePath`); never silent for lack of a file;
 *   - generic bus (`event`, e.g. session-start): filters on `event.type` so that
 *     it only reacts to the requested neutral event, not to the whole bus;
 *   - named hook (e.g. `chat.message`): already scoped by opencode, no type or
 *     `file_path` filter required.
 * `verdict.block` → `throw new Error` (same exit-2 contract as the former bash bridge),
 * with `message`, else `reason`, else a default text naming the hook.
 */
function opencodePlugin(h: Hook & { match: HookSelector[] }, provenance?: Record<string, string>): EmittedFile {
  // Non-null: opencodeConfig filters out unsupported events (stop) upstream.
  const event = OPENCODE_EVENTS[h.event]!;
  const exportName = pluginExportName(h.id);
  const header = generatedHeaderFor(provenanceSource(provenance, `hook:${h.id}`, `hooks/${h.id}.toml`), 'slash');
  const isTool = h.event === 'pre-tool' || h.event === 'post-tool';
  const busType = OPENCODE_BUS_EVENT_TYPE[h.event];

  // Readable rejection: the body's `message`, else its `reason`, else a default naming the hook.
  const blockLine = `if (v.block) throw new Error(v.message || v.reason || ${JSON.stringify(`blocked by hook ${h.id}`)})`;

  let body: string;
  if (isTool) {
    const tools = opencodeMatchTools(h.match);
    const set = tools.map((t) => JSON.stringify(t)).join(', ');
    // opencode types: `tool.execute.before` → arguments in `output.args`;
    // `tool.execute.after` → arguments in `input.args`.
    const argsSource = h.event === 'pre-tool' ? 'output?.args' : 'input?.args';
    body =
`const MATCH_TOOLS = new Set([${set}])

export const ${exportName} = async ({ $ }) => {
  return {
    "${event}": async (input, output) => {
      if (MATCH_TOOLS.size && !MATCH_TOOLS.has(input.tool)) return
      const args = ${argsSource} ?? {}
      const filePath = args.file_path || args.filePath
      const payload = {
        tool_input: filePath ? { ...args, file_path: filePath } : { ...args },
        tool_name: input.tool,
        session_id: input.sessionID,
      }
      const v = evaluate(payload)
      ${blockLine}
    },
  }
}
`;
  } else if (busType) {
    body =
`export const ${exportName} = async ({ $ }) => {
  return {
    "${event}": async ({ event }) => {
      if (event?.type !== ${JSON.stringify(busType)}) return
      const v = evaluate(event)
      ${blockLine}
    },
  }
}
`;
  } else {
    body =
`export const ${exportName} = async ({ $ }) => {
  return {
    "${event}": async (input) => {
      const payload = input ?? {}
      const v = evaluate(payload)
      ${blockLine}
    },
  }
}
`;
  }

  return {
    path: `.opencode/plugins/${h.id}.js`,
    contents: `${header}\n\nimport { evaluate } from "../hooks/${h.id}.mjs"\n\n${body}`,
  };
}

/**
 * Builds the `mcp` block of opencode.json (§8.2, real opencode schema): an object
 * keyed by id. `stdio` → `McpLocalConfig`: `{ type: "local", command, enabled,
 * environment? }`. `http` → `McpRemoteConfig`: `{ type: "remote", url, enabled }`
 * — NO `environment` key on the remote side (reserved for `local`; the neutral IR
 * has no `headers` field for now, so there is nothing else to project). A neutral
 * `env` carried by an `http` server is a lossy case (WARN, never mapped onto
 * `environment`). Deterministic key order; servers keyed by id, sorted upstream.
 */
function opencodeMcpBlock(mcp: McpServer[]): Record<string, unknown> {
  const block: Record<string, unknown> = {};
  for (const s of mcp) {
    if (s.transport === 'stdio') {
      const entry: Record<string, unknown> = { type: 'local' };
      if (s.command) entry.command = s.command;
      entry.enabled = true;
      if (s.env) entry.environment = s.env;
      block[s.id] = entry;
    } else {
      if (s.env) {
        console.warn(
          `WARN: MCP server "${s.id}" (http transport): "env" has no equivalent in ` +
          `opencode remote (McpRemoteConfig has no "environment" key, which is reserved ` +
          `for "local") → loss (no "headers" key in the IR today).`,
        );
      }
      const entry: Record<string, unknown> = { type: 'remote' };
      if (s.url) entry.url = s.url;
      entry.enabled = true;
      block[s.id] = entry;
    }
  }
  return block;
}

/**
 * Emits `AGENTS.md` at the output root (§8.3d, T1 always-loaded): opencode
 * AUTO-DISCOVERS the root `AGENTS.md` at start-up (plain markdown, no
 * frontmatter) — emitted ALONE, never listed in the `instructions` key of
 * `opencode.json` (to avoid loading it twice, see IR-SPEC §8.3 "Fidelity
 * note"). "Generated" header as an HTML block comment, SAME neutral content as
 * `CLAUDE.md` (`renderGuardrailsBody`, shared, core). Absent if there is no
 * guardrail. The knowledge server (T4, folded into `setup.mcp`) already goes out
 * via `opencodeMcpBlock`/`opencode.json` — NO duplication here.
 */
function opencodeMemory(memory?: Memory, provenance?: Record<string, string>): EmittedFile[] {
  if (!memory?.guardrails?.length) return [];
  const header = generatedHeaderFor(guardrailsSource(memory.guardrails, provenance), 'html');
  return [{
    path: 'AGENTS.md',
    contents: `${header}\n\n${renderGuardrailsBody(memory.guardrails, provenance)}\n`,
  }];
}

/**
 * Emits the AGGREGATED opencode config (§7.2, §8.2): under `.opencode/hooks/`, the
 * canonical Node body per hook (`nodeBodyWithHeader`) + the shared libraries
 * (`hookLibs`, relative `./lib/<name>` imports resolved from that same folder) —
 * OWNED by this target (no dependency on `.claude/hooks/`); one thin JS plugin
 * per hook (in-process import of the canonical body); and ONE `opencode.json`
 * carrying `plugin` (array) AND/OR `mcp` (object) — merged into a single
 * deterministic file. Emitted as soon as there is at least one hook (opencode
 * side) OR one MCP server.
 */
function opencodeConfig(
  hooks: Hook[], mcp: McpServer[], hookLibs: HookLib[], provenance?: Record<string, string>,
): EmittedFile[] {
  // WARN+skip: opencode cannot express every neutral event — an event mapped to
  // `null` (e.g. `stop`, §7.1 "—") is DROPPED here instead of firing on every
  // bus event. The matching WARN is emitted by the CLI's capabilities() diff.
  const capabilities = opencodeEmitter.capabilities();
  const sortedHooks = hooks
    .filter(targetsOpencode)
    .filter((h) => OPENCODE_EVENTS[h.event] !== null)
    .filter((h) => supportsHookMatch(h, capabilities))
    .sort((a, b) => a.id.localeCompare(b.id));
  const sortedMcp = [...mcp].sort((a, b) => a.id.localeCompare(b.id));
  const files: EmittedFile[] = [];
  if (sortedHooks.length) {
    files.push(...sortedHooks.map((h) => ({
      path: `.opencode/hooks/${h.id}.mjs`,
      contents: nodeBodyWithHeader(h.impl, h.id, provenance),
    })));
    for (const lib of [...hookLibs].sort((a, b) => a.name.localeCompare(b.name)))
      files.push({ path: `.opencode/hooks/lib/${lib.name}`, contents: lib.contents });
    files.push(...sortedHooks.map((h) => opencodePlugin(h, provenance)));
  }

  if (!sortedHooks.length && !sortedMcp.length) return files;

  const config: Record<string, unknown> = { $schema: 'https://opencode.ai/config.json' };
  if (sortedHooks.length) config.plugin = sortedHooks.map((h) => `.opencode/plugins/${h.id}.js`);
  if (sortedMcp.length) config.mcp = opencodeMcpBlock(sortedMcp);

  files.push({ path: 'opencode.json', contents: `${JSON.stringify(config, null, 2)}\n` });
  return files;
}

export const opencodeEmitter: Emitter = {
  id: () => 'opencode',
  // Neutral tokens checked against setupFeatureDemands. opencode expresses access
  // natively (readonly AND path scope) and declares MCP servers. ABSENT:
  //   · `capabilities`      → the tool allowlist is NOT translated → WARN;
  //   · `event:stop`        → unsupported (§7.1 "—") → WARN+skip;
  //   · `event:session-end` → unsupported (§7.1 "—"), no opencode bus equivalent
  //                           → WARN+skip (same treatment as `event:stop`);
  //   · `hook:match:*`      → no hook-only selectors mapped → WARN+skip;
  //   · `agent:mcp-binding` → `Agent.mcp` not consumed → WARN;
  //   · `effort`            → no neutral effort field on the opencode side (unknown
  //                           keys go out as provider-specific model options) → WARN.
  // `memory:guardrails` (§8.3): T1 always-loaded rendered natively via the root
  // `AGENTS.md` (auto-discovery) → 0 WARN on this target.
  // `provenance-label` (IR-SPEC §11bis.11): the "generated" header of an INHERITED entry names the
  // declared label of its base (agents, commands, hook bodies and plugins, AGENTS.md + per-guardrail
  // marker) → 0 WARN on this target.
  capabilities: () => new Set([
    'agent', 'command', 'tier', 'access:readonly', 'access:path-scope',
    'hooks', 'event:session-start', 'event:prompt-submit', 'event:pre-tool',
    'event:post-tool', 'mcp', 'memory:guardrails', 'provenance-label',
  ]),

  emit(setup: Setup): EmittedFile[] {
    const agents = setup.agents.map((a) => {
      const model = resolveModel(setup.policy, PROVIDER, a.tier);
      const fm = ['---', `description: ${yamlString(a.description)}`, 'mode: subagent'];
      if (model !== 'inherit') fm.push(`model: ${model}`);
      // NATIVE per-agent permissions (real opencode schema): read-only OR a fine
      // path scope, rendered from `access` (§6.2 — lossless on the opencode side
      // for editing; see opencodePermission). Full access → no block.
      const perm = opencodePermission(a);
      if (perm) fm.push(...renderPermissionYaml(perm));
      fm.push('---');
      return {
        path: `.opencode/agent/${a.id}.md`,
        contents: `${fm.join('\n')}\n${generatedHeaderFor(provenanceSource(setup.provenance, `agent:${a.id}`, `agents/${a.id}.md`), 'html')}\n\n${a.body}\n`,
      };
    });
    const commands = (setup.commands ?? []).map((c) => opencodeCommand(setup, c));
    const config = opencodeConfig(setup.hooks ?? [], setup.mcp ?? [], setup.hookLibs ?? [], setup.provenance);
    const memory = opencodeMemory(setup.memory, setup.provenance);
    return [...agents, ...commands, ...config, ...memory];
  },
};
