// @jbr589/emitter-pi — subagents.
//
// pi has no native subagents, but its definition format (`.pi/agents/<id>.md`,
// frontmatter `name`/`description`/`tools`/`model`, with `name`/`description`
// REQUIRED) is close to Claude Code's, and the `pi -p` spawn accepts a model, a
// thinking level (`--thinking`) and a tool allowlist (`--tools`): tier, effort,
// capabilities and read-only access are therefore all expressible — through OUR
// emitted extension (`./subagent-runtime.ts`, derived from the official example,
// NEVER the third-party npm package `pi-subagents`: an unpinned dependency would
// weaken the 0-drift parity and add an unaudited third party to the agents'
// execution path).
//
// IR `effort` → pi `thinking`: the official frontmatter has NO field dedicated to
// effort (the example does not consume one: args = ["--mode","json","-p",
// "--no-session", ...] without ever pushing "--thinking"). Chosen approach: we
// EXTEND the frontmatter with a `thinking` field specific to OUR extension (its
// only consumer is `subagent-runtime.ts`, emitted by THIS file), which translates
// it into `--thinking <level>` at spawn time — the flag is verified to be accepted
// by `pi -p`. Mapping IR (`low|medium|high|xhigh|max`) → pi
// (`off|minimal|low|medium|high|xhigh|max`) = IDENTITY (strict superset): the
// `effort` token stays honest, no loss.

import type { Agent, BaseCapability, Capability, EmittedFile, Setup } from '@jbr589/core';
import {
  generatedHeaderFor, provenanceSource, yamlString,
  isReadOnly, effectiveCapabilities, resolveModel, resolveEffort,
} from '@jbr589/core';
import { PROVIDER } from './index';
import { PI_SUBAGENT_EXTENSION } from './subagent-runtime';

/** Tokens rendered by this module (§6). */
export const AGENT_TOKENS: Set<string> = new Set([
  'agent', 'tier', 'effort', 'capabilities', 'access:readonly',
]);

// Neutral capability → pi tool(s) table, as ACTUALLY received by the `pi -p --tools`
// spawn (builtin tools observed on a real pi: `bash`/`edit`/`find`/`grep`/`ls`/`read`/`write`,
// `<pi package>/dist/core/tools/*.js`, `name: "..."`). Table LOCAL to this file (not in
// `@jbr589/core`, a pattern `./hooks.ts` already follows for its own `match` → pi tools).
// pi has NO native web tool (deliberately minimal core): the "web" capability
// therefore has NO carrier → silently absent from the rendered allowlist (same
// treatment as an out-of-vocabulary capability in `claudeToolsForCapabilities`:
// dropped, never an `undefined` token that would pollute `--tools`).
const PI_TOOLS: Record<BaseCapability, string[]> = {
  read: ['read'], write: ['write'], edit: ['edit'],
  shell: ['bash'], search: ['grep', 'find'], web: [],
};

/** Translates a list of neutral capabilities into pi tool names (deduplicated, in order of appearance). */
function piToolsForCapabilities(caps: Capability[]): string[] {
  const tools = new Set<string>();
  for (const c of caps) {
    const mapped = PI_TOOLS[c as BaseCapability];
    if (mapped) mapped.forEach((t) => tools.add(t));
    // capability outside the base vocabulary (e.g. `mcp:<id>`): pi has no MCP (out
    // of scope) → silently ignored, never an `mcp` token in the allowlist.
  }
  return [...tools];
}

/**
 * Fine path scope cannot be expressed — `warnPathScope` pattern of the Claude Code
 * emitter (`packages/emitter-claude-code/src/index.ts`), COPIED locally (not
 * exported by `@jbr589/core`, same reason as the `PI_TOOLS` table above): the
 * `pi -p` spawn has no per-agent path-scope option. A non-empty `access.write`/
 * `access.edit` other than `["**"]` → the `access:path-scope` token is NEVER added
 * to `AGENT_TOKENS`; this dedicated WARN makes the loss explicit instead of
 * leaving it silent.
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
    `WARN: target "pi": agent "${a.id}": narrow path scope on ${scoped.join('/')} ` +
    `(${scoped.map((k) => JSON.stringify(a.access![k as 'write' | 'edit'])).join(', ')}) ` +
    `has no per-agent equivalent in pi (the "pi -p" spawn has no path-scope option) ` +
    `→ scope dropped (degrades; same mitigation as Claude Code in a later version: a global ` +
    `path-guard hook).`,
  );
}

/**
 * Translates a neutral agent into a `.pi/agents/<id>.md` definition (scanned
 * directory = `<CONFIG_DIR_NAME>/agents` = `.pi/agents`, frontmatter `name`/
 * `description` REQUIRED — a file missing either is silently ignored by the
 * extension, see `subagent-runtime.ts`). `model`/`thinking` ABSENT for an `inherit`
 * tier (no pin, lossless); `tools:` only for a read-only agent (same rule as Claude
 * Code — a full-access agent is restricted by NO target, so no false divergence
 * in `setupFeatureDemands`).
 */
function piAgentFile(setup: Setup, a: Agent): EmittedFile {
  warnPathScope(a);
  const model = a.tier !== 'inherit' ? resolveModel(setup.policy, PROVIDER, a.tier) : null;
  const effort = resolveEffort(setup.policy, PROVIDER, a.tier, a.effort);

  const fm = ['---', `name: ${a.id}`, `description: ${yamlString(a.description)}`];
  if (model) fm.push(`model: ${model}`);
  if (effort) fm.push(`thinking: ${effort}`);
  if (isReadOnly(a)) {
    let tools = piToolsForCapabilities(effectiveCapabilities(a));
    if (!tools.length) {
      // An omitted `tools:` line means FULL access: never leave a read-only agent there.
      tools = piToolsForCapabilities(['read']);
      console.warn(
        `WARN: target "pi": agent "${a.id}": read-only agent whose capabilities resolve to no pi tool ` +
        `→ allowlist floored to "${tools.join(', ')}" (an empty allowlist would grant full access).`,
      );
    }
    fm.push(`tools: ${tools.join(', ')}`);
  }
  fm.push('---');

  return {
    path: `.pi/agents/${a.id}.md`,
    contents: `${fm.join('\n')}\n${generatedHeaderFor(provenanceSource(setup.provenance, `agent:${a.id}`, `agents/${a.id}.md`), 'html')}\n\n${a.body}\n`,
  };
}

/**
 * Emits the spawn extension (string literal `PI_SUBAGENT_EXTENSION`, NEVER read from
 * disk at emission time — `emit()` stays pure, BACKEND-CONTRACT). "Generated" header
 * naming the published package as the origin (not a `setup/…` path: this extension is
 * NOT derived from the IR, it is a fixed artefact shipped with the emitter, and the
 * consuming project does not hold the compiler's source tree).
 */
function piSubagentExtensionFile(): EmittedFile {
  const header = generatedHeaderFor('@jbr589/magcc (emitter-pi)', 'slash');
  return {
    path: '.pi/extensions/magcc-subagents/index.ts',
    contents: `${header}\n${PI_SUBAGENT_EXTENSION}`,
  };
}

/**
 * Emits the pi subagents (§6): one `.pi/agents/<id>.md` definition per agent (sorted
 * by `id`, for determinism) + the extension that runs them. No file if the setup
 * declares no agent (no orphan extension with no agent to deliver).
 */
export function emitPiAgents(setup: Setup): EmittedFile[] {
  const agents = [...(setup.agents ?? [])].sort((a, b) => a.id.localeCompare(b.id));
  if (!agents.length) return [];
  return [...agents.map((a) => piAgentFile(setup, a)), piSubagentExtensionFile()];
}
