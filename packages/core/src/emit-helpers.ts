// @jbr589/core — Emission helpers + mapping tables towards the targets (PURE submodule).
//
// Headers/format (`generatedHeader`, `generatedHeaderFor`, `yamlString`),
// bash escaping (`bashDq`, `bashCommentFlatten` — private, consumed by the pipeline
// driver), tables +
// helpers translating neutral capabilities/events → per-target vocabulary
// (`CLAUDE_TOOLS`, `OPENCODE_TOOLS`, `claudeToolsForCapabilities`, `HOOK_EVENT_ORDER`,
// `CLAUDE_EVENTS`, `OPENCODE_EVENTS`, `opencodeMatchTools`),
// `renderGuardrailsBody` and the agent views for emission (`isReadOnly`,
// `effectiveCapabilities`, `opencodePermission`). Only TYPES are imported
// (`./ir-types`): ZERO runtime imports (no `yaml`/`smol-toml`), no I/O.
// `index.ts` re-exports the public symbols (the `@jbr589/core` barrel is intact) and imports
// `isReadOnly`/`bashDq`/`bashCommentFlatten`/`generatedHeaderFor` for its own internal
// use (parsers + pipeline driver, not yet extracted). `MCP_CAP_RE` is imported
// directly from `./ir-types` (module-private, never re-exported by the barrel) —
// same seam as `index.ts` today. See ADR-001 §3.4 (PURE).

import type { Agent, BaseCapability, Capability, Guardrail, HookEvent } from './ir-types';
import { MCP_CAP_RE } from './ir-types';

// ─── Emission helpers ────────────────────────────────────────────────────────

/** "Generated file" header (BACKEND-CONTRACT R4). `dir` = source subdirectory. */
export function generatedHeader(id: string, dir: 'agents' | 'commands' = 'agents'): string {
  return `<!-- Generated from setup/${dir}/${id}.md — do not edit by hand. -->`;
}

/**
 * Free-form "generated file" header, in the comment style of the target.
 * `hash` (bash/toml), `slash` (js), `html` (md) — R4 for non-md files.
 */
export function generatedHeaderFor(source: string, style: 'html' | 'hash' | 'slash'): string {
  const text = `Generated from ${source} — do not edit by hand.`;
  if (style === 'hash') return `# ${text}`;
  if (style === 'slash') return `// ${text}`;
  return `<!-- ${text} -->`;
}

/**
 * Source named by the "generated" header of ONE entry (IR-SPEC §11bis.11): `<label>:<contentPath>`
 * when `key` (`<kind>:<id>`) is in the provenance map — an INHERITED entry of a base declared by
 * label — otherwise the historical `setup/<contentPath>`. `contentPath` is the path of the entry
 * INSIDE its setup (`agents/<id>.md`, `hooks/impl/<id>.mjs`, …), never a disk path of the project.
 */
export function provenanceSource(
  provenance: Record<string, string> | undefined, key: string, contentPath: string,
): string {
  const label = provenance && Object.hasOwn(provenance, key) ? provenance[key] : undefined;
  return label !== undefined ? `${label}:${contentPath}` : `setup/${contentPath}`;
}

/**
 * Source named by the header of the (possibly MIXED) guardrails file: `setup/memory/guardrails/`
 * when no guardrail is mapped, `<label>:memory/guardrails/` when all of them are, otherwise
 * `setup/memory/guardrails/ + <label>:memory/guardrails/` (the project's own, then the base's).
 */
export function guardrailsSource(
  guardrails: Guardrail[], provenance: Record<string, string> | undefined,
): string {
  const own = 'setup/memory/guardrails/';
  const labels = guardrails
    .map((g) => (provenance && Object.hasOwn(provenance, `guardrail:${g.id}`) ? provenance[`guardrail:${g.id}`] : undefined))
    .filter((l): l is string => l !== undefined);
  if (labels.length === 0) return own;
  const inherited = `${labels[0]}:memory/guardrails/`;
  return labels.length === guardrails.length ? inherited : `${own} + ${inherited}`;
}

/** Safe YAML scalar (double-quoted, escaped) via JSON. */
export function yamlString(s: string): string {
  return JSON.stringify(s);
}

/**
 * Escapes a value for safe insertion into a DOUBLE-QUOTED bash string emitted
 * by the Pipeline driver (shell injection/corruption): neutralises, in order,
 * `\`, `"`, `` ` `` then `$`, which prevents any command substitution
 * (`$(...)` / `` `...` ``), variable expansion or escape from the closing quote.
 * A "clean" value (without these characters — the case of every demo in
 * `setup/pipeline/`) comes out STRICTLY unchanged: zero diff on the drivers already
 * emitted. Does NOT handle newlines (valid literals inside a bash `"..."`)
 * — see `bashCommentFlatten` for `#` comments, where a newline would break the
 * comment and expose the rest as executable bash.
 */
export function bashDq(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/`/g, '\\`').replace(/\$/g, '\\$');
}

/**
 * Flattens a value for safe insertion into a SINGLE-LINE bash comment `# ...`:
 * a newline there would push the rest of the text out of the comment — it would
 * become EXECUTABLE bash instead of inert documentation. Every newline is replaced
 * by a space. Idempotent on clean values (the normal case, with no newline):
 * output unchanged.
 */
export function bashCommentFlatten(s: string): string {
  return s.replace(/\r\n|\r|\n/g, ' ');
}

// ─── Memory: neutral T1 rendering (§8.3d, shared by Claude Code + opencode) ──
// Both V1 targets project T1 onto a pure markdown root file with IDENTICAL
// content (only the "generated" header and the path differ, specific to each
// emitter — R6). Factored HERE rather than duplicated in the two emitters, in the
// same spirit as `emitPipelineDriver` (shared, target-agnostic rendering).

/**
 * Renders the neutral body (WITHOUT the "generated" header, specific to each target) of the
 * always-loaded T1 file (§8.3d): each guardrail, SORTED by `id` (idempotence —
 * defensive even though `parseMemory` already sorts when aggregating), as
 * `## {title || id}`, a `> severity: … · applies_to: …` annotation if either
 * is present (step 2: `applies_to` remains an ANNOTATION rendered in the
 * body, NOT a native path scope — see IR-SPEC §8.3 "V-next"), then the body.
 * A guardrail INHERITED from a labelled base (`provenance`, key `guardrail:<id>`) has its section
 * preceded by the marker line `<!-- from <label>:memory/guardrails/<id>.md -->`, glued to the
 * `## ` line (no blank line added; order and separators unchanged — IR-SPEC §11bis.11).
 */
export function renderGuardrailsBody(guardrails: Guardrail[], provenance?: Record<string, string>): string {
  const sorted = [...guardrails].sort((a, b) => a.id.localeCompare(b.id));
  return sorted.map((g) => {
    const label = provenance && Object.hasOwn(provenance, `guardrail:${g.id}`) ? provenance[`guardrail:${g.id}`] : undefined;
    const lines = [...(label !== undefined ? [`<!-- from ${label}:memory/guardrails/${g.id}.md -->`] : []),
      `## ${g.title || g.id}`, ''];
    const annotation: string[] = [];
    if (g.severity) annotation.push(`severity: ${g.severity}`);
    if (g.applies_to && g.applies_to.length) annotation.push(`applies_to: ${g.applies_to.join(', ')}`);
    if (annotation.length) lines.push(`> ${annotation.join(' · ')}`, '');
    lines.push(g.body);
    return lines.join('\n');
  }).join('\n\n');
}

// ─── Capabilities → tools vocabulary (per target) ────────────────────────────

export const CLAUDE_TOOLS: Record<BaseCapability, string[]> = {
  read: ['Read'], write: ['Write'], edit: ['Edit'],
  shell: ['Bash'], search: ['Grep', 'Glob'], web: ['WebFetch', 'WebSearch'],
};

// `shell` maps to BOTH ids: opencode 2.5.1 maps its `bash` tool to the canonical id `shell`
// (binary: `new Map([["bash","shell"],…])`), so a hook match must accept either spelling. The name
// the plugin really receives in `input.tool` has NOT been observed on a real run. Read by
// `opencodeMatchTools` (hook matching) and by `opencodePermission` (tools denied to a read-only agent).
export const OPENCODE_TOOLS: Record<BaseCapability, string[]> = {
  read: ['read'], write: ['write'], edit: ['edit'],
  shell: ['bash', 'shell'], search: ['grep', 'glob'], web: ['webfetch', 'websearch'],
};

/**
 * Translates a list of neutral capabilities into Claude Code tool names (§6.1): the
 * base tools through CLAUDE_TOOLS, the `mcp:<id>` form into `mcp__<id>__*`. Any
 * capability outside the vocabulary is assumed to have already been WARNed + dropped at
 * parse time; ignored here for safety — GUARANTEES that no `undefined` entry pollutes the
 * allowlist.
 */
export function claudeToolsForCapabilities(caps: Capability[]): string[] {
  const out: string[] = [];
  for (const c of caps) {
    const base = CLAUDE_TOOLS[c as BaseCapability];
    if (base) { out.push(...base); continue; }
    const m = (c as string).match(MCP_CAP_RE);
    if (m) out.push(`mcp__${m[1]}__*`);
  }
  return out;
}

// ─── Neutral event vocabulary → per-target events (§7.1) ─────────────────────

/** Canonical order of the events (determines the key order at emission). */
export const HOOK_EVENT_ORDER: HookEvent[] = [
  'session-start', 'prompt-submit', 'pre-tool', 'post-tool', 'stop', 'session-end',
];

export const CLAUDE_EVENTS: Record<HookEvent, string> = {
  'session-start': 'SessionStart',
  'prompt-submit': 'UserPromptSubmit',
  'pre-tool': 'PreToolUse',
  'post-tool': 'PostToolUse',
  'stop': 'Stop',
  'session-end': 'SessionEnd',
};

// `null` = event NOT supported by opencode (§7.1 "—"): the emitter does WARN + skip
// instead of mapping it onto the bus's generic key (which would make it fire everywhere).
export const OPENCODE_EVENTS: Record<HookEvent, string | null> = {
  'session-start': 'event',
  'prompt-submit': 'chat.message',
  'pre-tool': 'tool.execute.before',
  'post-tool': 'tool.execute.after',
  'stop': null,
  'session-end': null,
};

/** Neutral `match` selectors → opencode tool names (dedupe + sort). */
export function opencodeMatchTools(match: string[]): string[] {
  const tools = new Set<string>();
  for (const sel of match) {
    const mapped = OPENCODE_TOOLS[sel as BaseCapability];
    if (mapped) mapped.forEach((t) => tools.add(t));
    else tools.add(sel);
  }
  return [...tools].sort();
}

// ─── Agent views for emission (read-only, effective capabilities, permission) ──

/** Read-only agent: write AND edit explicitly empty (total deny). */
export function isReadOnly(a: Agent): boolean {
  return (
    !!a.access &&
    Array.isArray(a.access.write) && a.access.write.length === 0 &&
    Array.isArray(a.access.edit) && a.access.edit.length === 0
  );
}

/**
 * Read-only INTENT gap (lint, IR-SPEC §6.2). Applies to a RESOLVED agent (after `extends` and
 * composition — never at parse time) whose `access` is declared (at least one key), which is not
 * `isReadOnly`, and which grants NO write right (no non-empty list under `write`/`edit`) while
 * leaving `write` and/or `edit` undeclared: it then reads like a read-only agent but is NOT one
 * (an undeclared key never restricts writes). Returns the undeclared keys (`[]` = nothing to
 * report). A fine-grained scope (any non-empty `write`/`edit` list) never reports. Every read goes
 * through `Array.isArray`: a non-list value (`null`, a string) counts as undeclared, never throws.
 * Pure: no I/O.
 */
export function readOnlyIntentGap(a: Agent): Array<'write' | 'edit'> {
  const acc = a.access as Record<string, unknown> | null | undefined;
  if (!acc || typeof acc !== 'object' || Array.isArray(acc) || Object.keys(acc).length === 0) return [];
  if (isReadOnly(a)) return [];
  const write = Array.isArray(acc.write) ? acc.write : undefined;
  const edit = Array.isArray(acc.edit) ? acc.edit : undefined;
  if ((write && write.length > 0) || (edit && edit.length > 0)) return [];
  const missing: Array<'write' | 'edit'> = [];
  if (!write) missing.push('write');
  if (!edit) missing.push('edit');
  return missing;
}

/**
 * Effective capabilities: removes `write`/`edit` if the agent is read-only.
 * `shell` is KEPT — a read-only agent (reviewer, scout) always
 * needs bash for read-only `git diff`/`git log`/grep (a deny-write agent
 * thus emits `tools: Read, Grep, Glob, Bash`). Corrects the
 * wording of IR-SPEC §6.2 ("removes Write/Edit/Bash"): Bash stays.
 */
export function effectiveCapabilities(a: Agent): Capability[] {
  if (!isReadOnly(a)) return a.capabilities;
  const denied = new Set<Capability>(['write', 'edit']);
  return a.capabilities.filter((c) => !denied.has(c));
}

/** True for a declared path list that restricts something (`["**"]` does not). */
function isNarrow(paths: unknown): paths is string[] {
  return Array.isArray(paths) && !(paths.length === 1 && paths[0] === '**');
}

/**
 * Path list → opencode rule. opencode applies the LAST matching rule, so the broad deny comes FIRST
 * and the allowed patterns after it. `"*"` is left out: opencode reads it as "everything".
 * A path outside the project is matched as an absolute path, and `*` matches `/`: the patterns that start
 * with `*` are followed by a deny of the absolute paths, before the patterns that may name one.
 */
function opencodeScope(paths: string[]): string | Record<string, string> {
  const patterns = paths.filter((p) => p !== '*');
  if (!patterns.length) return 'deny';
  const allow = (list: string[]) => Object.fromEntries(list.map((p) => [p, 'allow']));
  const open = patterns.filter((p) => /^[*?]/.test(p));
  return {
    '*': 'deny',
    ...allow(open),
    ...(open.length ? { '/*': 'deny', '?:/*': 'deny' } : {}),
    ...allow(patterns.filter((p) => !open.includes(p))),
  };
}

/** True for a pattern whose last segment is a `.env` file (`.env`, `src/.env*`, `*.env.ts`). */
export function namesEnvFile(pattern: string): boolean {
  return /\.env([.*?][^/]*)?$/.test(pattern);
}

/**
 * Tools of opencode that act without being named by any capability: subagents, scheduled commands, Code Mode
 * (`execute`) and what it reaches, which opencode lists under these names once Code Mode is denied.
 */
const OPENCODE_ACTING_TOOLS = [
  'task', 'automation*', 'execute', 'opencode_worktree_*', 'opencode_session_*', 'browser', 'browser_*', 'classify', 'generate_*',
  'cd', 'machine_*', 'opencode_artifact_*', // experimental features, off by default
];

/**
 * Projects an agent onto opencode's `permission` object (keyed by tool, value `"allow"|"deny"|"ask"`
 * or map `{ "<glob>": action }`; the LAST matching rule wins, across keys and inside a map):
 *   - read-only agent → the tools its effective capabilities do not name are denied, and so are
 *     `OPENCODE_ACTING_TOOLS`. Denying `write`/`edit` alone would leave the shell. Denials ONLY:
 *     opencode appends the rules of an agent to the user's own, so an `allow` (or a broad deny followed
 *     by exceptions) would lift a denial the user configured. A path scope cannot avoid it: it needs `allow`.
 *     MCP and plugin tools are therefore not limited (`capabilities` is not declared by the emitter).
 *     No capability left → `read` is kept;
 *   - `access.<key>` not declared or `["**"]` → omitted; `[]` → `"deny"`; `[patterns…]` → `opencodeScope`.
 *     A `read` scope denies the `.env` files it does not name: its `allow` would lift opencode's own `ask`.
 * opencode has ONE `edit` action behind `write` and `edit`: when both are narrow, both get the patterns
 * they have in common, otherwise the later key would widen the earlier one.
 * Returns `undefined` if there is nothing to restrict (full access). Pure, deterministic.
 */
export function opencodePermission(a: Agent): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  if (isReadOnly(a)) {
    const caps = effectiveCapabilities(a);
    for (const [cap, tools] of Object.entries(OPENCODE_TOOLS))
      if (!(caps.length ? caps : ['read']).includes(cap as BaseCapability)) for (const tool of tools) out[tool] = 'deny';
    for (const tool of OPENCODE_ACTING_TOOLS) out[tool] = 'deny';
  }
  const { read, write, edit } = a.access ?? {};
  // Without the `read` capability a read-only agent is already denied: a scope must not reopen it.
  if (isNarrow(read) && out.read !== 'deny') {
    const named = read.filter(namesEnvFile);
    const scope = opencodeScope(read.filter((p) => !named.includes(p)));
    const rest = Object.fromEntries(named.filter((p) => !/^[*?]/.test(p)).map((p) => [p, 'allow']));
    out.read = typeof scope === 'string' && !named.length ? scope
      : { ...(typeof scope === 'string' ? { '*': scope } : scope), '*.env': 'deny', '*.env.*': 'deny', ...rest };
  }
  const common = isNarrow(write) && isNarrow(edit) ? write.filter((p) => edit.includes(p)) : undefined;
  if (isNarrow(write)) out.write = opencodeScope(common ?? write);
  if (isNarrow(edit)) out.edit = opencodeScope(common ?? edit);
  return Object.keys(out).length ? out : undefined;
}
