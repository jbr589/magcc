// @jbr589/emitter-claude-code — projects the IR onto .claude/agents/*.md and
// .claude/commands/*.md
//
// Claude Code specifics: model = short alias (haiku/sonnet/opus) or omitted
// (= inherit); no per-agent permissions → the read-only case is rendered
// through the `tools:` allowlist (Write/Edit/Bash are removed). See IR-SPEC §6.2.
// Commands (§8.1): positional args `$1,$2,…` (or `$ARGUMENTS` if there is only one);
// an arg's `default` has NO equivalent → documented WARN + loss.

import {
  type Emitter, type Setup, type EmittedFile, type Tier, type Command, type Hook,
  type HookLib, type HookSelector, type HookOnlySelector, type McpServer, type Agent, type Memory, type ModelPolicy,
  effectiveCapabilities, isReadOnly, claudeToolsForCapabilities, generatedHeaderFor, provenanceSource, guardrailsSource, yamlString,
  CLAUDE_EVENTS, CLAUDE_TOOLS, HOOK_EVENT_ORDER, isHookOnlySelector, supportsHookMatch, renderGuardrailsBody,
  translateCommandBody, resolveEffort,
} from '@jbr589/core';

const HOOK_ONLY_TOOLS: Record<HookOnlySelector, string> = {
  'ask-user': 'AskUserQuestion',
  'launch-agent': 'Agent',
  'invoke-skill': 'Skill',
  'enter-worktree': 'EnterWorktree',
};

const HOOK_MATCH_FEATURES = new Set(Object.keys(HOOK_ONLY_TOOLS).map((selector) => `hook:match:${selector}`));

export function claudeMatcher(match: HookSelector[]): string {
  const tools = match.flatMap((selector) =>
    isHookOnlySelector(selector) ? [HOOK_ONLY_TOOLS[selector]] : CLAUDE_TOOLS[selector]);
  return [...new Set(tools)].sort().join('|');
}

/** Hook emitted by this target (targets missing = all, otherwise it must contain the id). */
function targetsClaude(h: Hook): boolean {
  return !h.targets || h.targets.includes('claude-code');
}

function alias(tier: Tier): string | null {
  switch (tier) {
    case 'fast': return 'haiku';
    case 'standard': return 'sonnet';
    case 'deep': return 'opus';
    case 'apex': return 'fable';
    default: return null; // inherit → model field omitted
  }
}

/**
 * Translates a template body into the Claude Code argument syntax (mechanics
 * shared with opencode, factored into `translateCommandBody` — @jbr589/core).
 * A per-arg `default` is lost (Claude has no syntax for it) → WARN printed
 * here (the caller prints; the core function only returns).
 *
 * `effort` (§5.1): Claude Code natively accepts an `effort` frontmatter field
 * (agent AND command) that overrides the session effort — the
 * policy must therefore be passed in here (unlike the model, which stays a
 * short alias independent of `model-policy.toml`, see `alias()`).
 */
function claudeCommand(c: Command, policy: ModelPolicy, provenance?: Record<string, string>): EmittedFile {
  const { body, legend, warnings } = translateCommandBody(c);
  for (const w of warnings) console.warn('WARN: ' + w);
  const model = c.tier ? alias(c.tier) : null;
  const effort = resolveEffort(policy, policy.default_provider, c.tier ?? 'inherit', c.effort);
  // `mcp:<id>` → `mcp__<id>__*`; invalid capabilities were already dropped at parse time.
  const tools = claudeToolsForCapabilities(c.capabilities ?? []);
  // Explicit loss (D4): `allowed-tools: Bash` pre-approves EVERY shell command while the command
  // runs; the output is unchanged, but the build must not stay silent about it.
  if ((c.capabilities ?? []).includes('shell')) {
    console.warn(
      `WARN: command "${c.id}": capability "shell" is emitted as allowed-tools "Bash" on claude-code, ` +
      `which pre-approves every shell command while the command runs; ` +
      `drop "shell" if the command does not need it.`,
    );
  }

  const fm = ['---', `description: ${yamlString(c.description)}`];
  if (model) fm.push(`model: ${model}`);
  if (effort) fm.push(`effort: ${effort}`);
  if (tools.length) fm.push(`allowed-tools: ${tools.join(', ')}`);
  fm.push('---');

  return {
    path: `.claude/commands/${c.id}.md`,
    contents: `${fm.join('\n')}\n${generatedHeaderFor(provenanceSource(provenance, `command:${c.id}`, `commands/${c.id}.md`), 'html')}\n\n${legend}${body}\n`,
  };
}

/** Prefixes the Node body (`.mjs`, no shebang) with the "generated" header (slash comment). */
function nodeBodyWithHeader(impl: string, id: string, provenance?: Record<string, string>): string {
  const header = generatedHeaderFor(provenanceSource(provenance, `hook:${id}`, `hooks/impl/${id}.mjs`), 'slash');
  return `${header}\n${impl}`;
}

/** Builds the `hooks` block of settings.json (per event, canonical order). */
function claudeHooksBlock(hooks: (Hook & { match: HookSelector[] })[]): Record<string, unknown[]> {
  const block: Record<string, unknown[]> = {};
  for (const h of hooks) {
    if (h.onFailure === 'block' && h.event !== 'pre-tool' && h.event !== 'prompt-submit')
      console.warn(`WARN: hook "${h.id}": on_failure = "block" cannot stop anything on the event "${h.event}" (only pre-tool and prompt-submit can be blocked).`);
  }
  for (const ev of HOOK_EVENT_ORDER) {
    const forEvent = hooks.filter((h) => h.event === ev);
    if (!forEvent.length) continue;
    block[CLAUDE_EVENTS[ev]] = forEvent.map((h) => {
      const matcher = claudeMatcher(h.match);
      const entry: Record<string, unknown> = {};
      if (matcher) entry.matcher = matcher;
      entry.hooks = [{
        type: 'command',
        // BRACED placeholder, never a bare `$CLAUDE_PROJECT_DIR`. Reason MEASURED on
        // native Windows (claude 2.1.227): the harness runs hooks under Git Bash
        // and falls back to PowerShell when Git for Windows is absent — its own
        // diagnostics say so (« requires bash but Git Bash was not found […] or add
        // "shell": "powershell" to this hook's config » ; « PowerShell hook command
        // references $CLAUDE_PROJECT_DIR, which PowerShell reads as an undefined
        // variable ($null). Use $env:CLAUDE_PROJECT_DIR or ${CLAUDE_PROJECT_DIR}
        // instead »). The bare form is therefore portable BY ACCIDENT: it depends on the
        // presence of Git Bash, and degrades to an EMPTY path — hence to a silently
        // inoperative guardrail (fail-open, the worst case) — on a Windows
        // machine without Git for Windows. The braced form is substituted by
        // Claude Code ITSELF before anything reaches the shell, and is otherwise still a valid
        // bash expansion: correct under both shells, and on every version
        // of the harness (no version floor introduced).
        //
        // The EXEC form (`{ command: "node", args: ["${CLAUDE_PROJECT_DIR}/…"] }`)
        // would remove the shell altogether — better still on paper (immune to
        // quoting and to the spaces in `C:\Program Files\…`) — but a harness that
        // ignored `args` would launch `node` WITHOUT a script: a hook that does nothing and
        // exits 0, exactly the fail-open we are trying to avoid. It therefore first requires
        // a declared version floor; left for a later version.
        command: `node "\${CLAUDE_PROJECT_DIR}/.claude/hooks/${h.id}.mjs"`,
        // Without it, a missing script, a crash or a timeout lets the action through (Claude Code ≥ 2.1.295).
        ...(h.onFailure === 'block' ? { onFailure: 'block' } : {}),
      }];
      return entry;
    });
  }
  return block;
}

/**
 * Builds the `mcpServers` object of `.mcp.json` (§8.2, actual Claude Code schema —
 * **project** MCP config, read from `.mcp.json` at the root, NOT `settings.json`
 * under `mcp`). Keyed by server id, with a deterministic key order:
 * `stdio` → `{ type: "stdio", command, args?, env? }`; `http` →
 * `{ type: "http", url, env? }`. `env` is carried over as is (`$VAR`/`${VAR:-def}`
 * are resolved at runtime by Claude Code). Servers are keyed by an id sorted upstream.
 */
function claudeMcpServers(mcp: McpServer[]): Record<string, unknown> {
  const servers: Record<string, unknown> = {};
  for (const s of mcp) {
    const entry: Record<string, unknown> = { type: s.transport === 'stdio' ? 'stdio' : 'http' };
    if (s.transport === 'stdio' && s.command && s.command.length) {
      entry.command = s.command[0];
      if (s.command.length > 1) entry.args = s.command.slice(1);
    }
    if (s.url) entry.url = s.url;
    if (s.env) entry.env = s.env;
    servers[s.id] = entry;
  }
  return servers;
}

/**
 * Emits `CLAUDE.md` at the output root (§8.3d, tier-1 always-loaded): the
 * "generated" header as an HTML BLOCK COMMENT — Claude Code loads the root `CLAUDE.md`
 * at startup (plain markdown) and strips HTML block comments BEFORE
 * injection, so the header is present in the file WITHOUT costing any
 * context (IR-SPEC §8.3 "fidelity note"). Body rendered by the core
 * (`renderGuardrailsBody`, shared with opencode — identical neutral content).
 * Missing if there is no guardrail (memory is optional, or tier-4 alone without tier 1). The
 * knowledge server (tier 4, folded into `setup.mcp` by `resolveMemoryKnowledge`)
 * already comes out through `claudeMcpServers`/`.mcp.json` — NO duplication here.
 */
function claudeMemory(memory?: Memory, provenance?: Record<string, string>): EmittedFile[] {
  if (!memory?.guardrails?.length) return [];
  const header = generatedHeaderFor(guardrailsSource(memory.guardrails, provenance), 'html');
  return [{
    path: 'CLAUDE.md',
    contents: `${header}\n\n${renderGuardrailsBody(memory.guardrails, provenance)}\n`,
  }];
}

/**
 * Emits the Claude Code hooks (§7.2): one canonical `.mjs` per hook (Node body +
 * "generated" header as a slash comment) + `.claude/settings.json` (`hooks` block
 * only, emitted as soon as there is at least one hook). The project MCP config is a
 * SEPARATE file, `.mcp.json` at the root under `mcpServers` (actual schema — not
 * an `mcp` array in settings.json); emitted as soon as there is at least one MCP server.
 * The two files are independent: either can exist without the other.
 */
function claudeSettings(hooks: Hook[], hookLibs: HookLib[], mcp: McpServer[], provenance?: Record<string, string>): EmittedFile[] {
  const sortedHooks = hooks.filter(targetsClaude)
    .filter((h) => supportsHookMatch(h, HOOK_MATCH_FEATURES))
    .sort((a, b) => a.id.localeCompare(b.id));
  const sortedMcp = [...mcp].sort((a, b) => a.id.localeCompare(b.id));
  const files: EmittedFile[] = sortedHooks.map((h) => ({
    path: `.claude/hooks/${h.id}.mjs`,
    contents: nodeBodyWithHeader(h.impl, h.id, provenance),
  }));
  // Shared Node libraries (imported by the hooks) — emitted verbatim
  // under .claude/hooks/lib/ (no header: the import expects the body as is).
  for (const lib of [...hookLibs].sort((a, b) => a.name.localeCompare(b.name)))
    files.push({ path: `.claude/hooks/lib/${lib.name}`, contents: lib.contents });

  if (sortedHooks.length) {
    files.push({
      path: '.claude/settings.json',
      contents: `${JSON.stringify({ hooks: claudeHooksBlock(sortedHooks) }, null, 2)}\n`,
    });
  }
  if (sortedMcp.length) {
    files.push({
      path: '.mcp.json',
      contents: `${JSON.stringify({ mcpServers: claudeMcpServers(sortedMcp) }, null, 2)}\n`,
    });
  }
  return files;
}

/**
 * Systematic lossy WARN (BACKEND-CONTRACT R3, §6.2): Claude Code has no
 * path scope PER subagent. A fine-grained `access.write`/`edit` (non-empty list that
 * differs from `["**"]`) therefore cannot be rendered → the scope is DEGRADED
 * (documented loss). The read-only case (`[]`) is already handled through the `tools:`
 * allowlist (not concerned); the permissive case (`["**"]`) is lossless (not concerned).
 * Mitigation for a later version: a global `path-guard` hook. See capabilities(): the absence
 * of `access:path-scope` from the declared set IS this loss, surfaced here at build time.
 */
function isFineGrainedScope(paths?: string[]): boolean {
  return Array.isArray(paths) && paths.length > 0
    && !(paths.length === 1 && paths[0] === '**');
}

function warnPathScope(a: Agent): void {
  const scoped: string[] = [];
  if (isFineGrainedScope(a.access?.write)) scoped.push('write');
  if (isFineGrainedScope(a.access?.edit)) scoped.push('edit');
  if (!scoped.length) return;
  console.warn(
    `WARN: agent "${a.id}": narrow path scope on ${scoped.join('/')} ` +
    `(${scoped.map((k) => JSON.stringify(a.access![k as 'write' | 'edit'])).join(', ')}) ` +
    `has no per-agent equivalent in Claude Code → scope dropped (degrades; ` +
    `a global path-guard hook would be the mitigation in a later version).`,
  );
}

export const claudeEmitter: Emitter = {
  id: () => 'claude-code',
  // Neutral tokens checked against setupFeatureDemands. DELIBERATELY ABSENT:
  //   · `access:path-scope`  → not expressible per agent (lossy warnPathScope, §6.2);
  //   · `agent:mcp-binding`  → `Agent.mcp` not consumed → WARN at build time.
  // `capabilities`: tool allowlist rendered via `tools:`/`allowed-tools:` (incl.
  // `mcp:<id>` → `mcp__<id>__*`). All events are supported (including `stop`,
  // `session-end` → `SessionEnd`).
  // `memory:guardrails` (§8.3): tier-1 always-loaded content rendered natively via the root
  // `CLAUDE.md` → 0 WARNs on this target.
  // `effort` (§5.1): native `effort` frontmatter field (agent AND command),
  // overrides the session effort → 0 WARNs on this target.
  // `hook:on-failure-block` (§7): native `onFailure` field of a command hook.
  // `provenance-label` (IR-SPEC §11bis.11): the "generated" header of an INHERITED entry names the
  // declared label of its base (agents, commands, hook bodies, CLAUDE.md + per-guardrail marker)
  // → 0 WARNs on this target.
  capabilities: () => new Set([
    'agent', 'command', 'tier', 'capabilities', 'access:readonly',
    'hooks', 'event:session-start', 'event:prompt-submit', 'event:pre-tool',
    'event:post-tool', 'event:stop', 'event:session-end', 'mcp', 'memory:guardrails',
    'effort', 'provenance-label', 'hook:on-failure-block', ...HOOK_MATCH_FEATURES,
  ]),

  emit(setup: Setup): EmittedFile[] {
    const agents = setup.agents.map((a) => {
      // Explicit loss: a fine-grained path scope cannot be expressed per agent.
      warnPathScope(a);
      const model = alias(a.tier);
      const effort = resolveEffort(setup.policy, setup.policy.default_provider, a.tier, a.effort);
      const fm = ['---', `name: ${a.id}`, `description: ${yamlString(a.description)}`];
      if (model) fm.push(`model: ${model}`);
      if (effort) fm.push(`effort: ${effort}`);
      // Claude Code has no per-agent permissions: the ONLY restriction that can
      // be rendered is "read-only", via a `tools:` allowlist (write/edit
      // removed, Bash kept; an empty resolved allowlist is floored to Read + WARN).
      // An agent with full access OR a fine-grained path scope
      // does NOT emit `tools:` (all tools; the fine scope is degraded → §6.2,
      // mitigated by a global path-guard hook).
      if (isReadOnly(a)) {
        let tools = claudeToolsForCapabilities(effectiveCapabilities(a));
        if (!tools.length) {
          // An omitted `tools:` line means FULL access: never leave a read-only agent there.
          tools = claudeToolsForCapabilities(['read']);
          console.warn(
            `WARN: agent "${a.id}": read-only agent whose capabilities resolve to no Claude Code tool ` +
            `→ allowlist floored to "${tools.join(', ')}" (an empty allowlist would grant full access).`,
          );
        }
        fm.push(`tools: ${tools.join(', ')}`);
      }
      fm.push('---');
      return {
        path: `.claude/agents/${a.id}.md`,
        contents: `${fm.join('\n')}\n${generatedHeaderFor(provenanceSource(setup.provenance, `agent:${a.id}`, `agents/${a.id}.md`), 'html')}\n\n${a.body}\n`,
      };
    });
    const commands = (setup.commands ?? []).map((c) => claudeCommand(c, setup.policy, setup.provenance));
    const settings = claudeSettings(setup.hooks ?? [], setup.hookLibs ?? [], setup.mcp ?? [], setup.provenance);
    const memory = claudeMemory(setup.memory, setup.provenance);
    return [...agents, ...commands, ...settings, ...memory];
  },
};
