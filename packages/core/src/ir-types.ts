// @jbr589/core — IR types + closed-vocabulary guards (PURE submodule).
//
// All the IR types (`Tier`…`FeatureDemand`) plus the closed-vocabulary
// constants and guards (`BASE_CAPABILITIES`, `isValidCapability`, `isValidTier`,
// `isValidHookEvent`, `isValidGuardrailSeverity`). ZERO runtime imports (no
// `yaml`/`smol-toml`): only TYPE imports (`import type`) from
// `./pipeline`/`./deps`, for the IR fields that refer to them (`Setup.pipelines`,
// `Hook.requires`). `index.ts` re-exports everything (the `@jbr589/core` barrel
// stays intact, same pattern as `./pipeline`/`./deps`). See ADR-001 §3.4 (PURE).

import type { Pipeline } from './pipeline';
import type { DepRef } from './deps';

// ─── IR (types) ──────────────────────────────────────────────────────────────

/**
 * Closed vocabulary of the tier: a scale of INCREASING cost/depth
 * `fast < standard < deep < apex`, plus `inherit` (no model pin).
 * `apex` is the TOP (above `deep`), reserved for very high-stakes tasks. Like
 * every IR token, it is **neither a harness name nor a model id** (the IR stays
 * neutral): `model-policy.toml` resolves it to a (model, effort) pair at
 * emission, with a declared fallback plus a `WARN` for a provider that does not
 * expose that tier (see `resolveModel`/`resolveEffort`, ./resolve).
 */
export type Tier = 'fast' | 'standard' | 'deep' | 'apex' | 'inherit';
/**
 * Closed vocabulary of the reasoning effort, resolved from the tier
 * (`model-policy.toml` `[efforts.<provider>]`), overridable by an `effort`
 * field declared on an agent/command. `inherit` has its OWN semantics
 * (distinct from `Tier: 'inherit'`): "emit no `effort` field, inherit from the
 * session" — it is used to explicitly CANCEL the policy default at the level
 * of one entity (see `resolveEffort`, `./resolve`).
 */
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'inherit';
/** Neutral base tools (§6.1). */
export type BaseCapability = 'read' | 'write' | 'edit' | 'shell' | 'search' | 'web';
/** Neutral capability: a base tool OR access to the tools of an MCP server, `mcp:<id>` (§6.1). */
export type Capability = BaseCapability | `mcp:${string}`;

/** Neutral permission scope. `[]` = deny everything (read-only). */
export interface Access {
  read?: string[];
  write?: string[];
  edit?: string[];
}

export interface Agent {
  id: string;
  name: string;
  description: string;
  tier: Tier;
  /** Declared reasoning effort (default: inherits from the policy via the tier). */
  effort?: Effort;
  capabilities: Capability[];
  access?: Access;
  mcp?: string[];
  body: string;
  /** Inheritance directive (build-time, depth 1). Resolved, then removed. */
  extends?: string;
  /**
   * Build-time bit: was `capabilities` present in the source frontmatter
   * (even an explicit `[]`)? It tells "absent → inherits from the base" apart
   * from "explicit `[]` → no tools, do not inherit". Never read outside
   * `resolveInheritance`, never emitted to a target.
   */
  capabilitiesExplicit?: boolean;
}

export interface ModelPolicy {
  default_provider: string;
  tiers: Record<string, Partial<Record<Exclude<Tier, 'inherit'>, string>>>;
  fallbacks?: Record<string, Partial<Record<Exclude<Tier, 'inherit'>, Exclude<Tier, 'inherit'>>>>;
  /** Effort default per provider/tier (§5.1). Optional: absent ⇒ no effort emitted. */
  efforts?: Record<string, Partial<Record<Exclude<Tier, 'inherit'>, Effort>>>;
}

/** Neutral argument of a command: named, ordered, optionally with a default. */
export interface CommandArg {
  name: string;
  required: boolean;
  default?: string;
}

/**
 * Neutral slash command. The body is a TEMPLATE: the args are referenced in it
 * through `{{name}}` (neutral convention), and each emitter translates that to
 * its own syntax.
 */
export interface Command {
  id: string;
  description: string;
  tier?: Tier;
  /** Declared reasoning effort (default: inherits from the policy via the tier). */
  effort?: Effort;
  capabilities?: Capability[];
  args: CommandArg[];
  body: string;
}

/** Neutral event vocabulary (§7.1). Translated per target at emission. */
export type HookEvent =
  'session-start' | 'prompt-submit' | 'pre-tool' | 'post-tool' | 'stop' | 'session-end';

/** Selectors exclusive to hooks: they do not grant agent tool permissions. */
export const HOOK_ONLY_SELECTORS = ['ask-user', 'launch-agent', 'invoke-skill', 'enter-worktree'] as const;
export type HookOnlySelector = (typeof HOOK_ONLY_SELECTORS)[number];
export type HookSelector = BaseCapability | HookOnlySelector;

/**
 * Neutral defensive hook (§7). The declaration (`hooks/<id>.toml`) is neutral;
 * the LOGIC lives once, in Node (`hooks/impl/<id>.mjs`), loaded by the CLI into
 * `impl` (the core stays pure: never a path or any I/O). Each emitter generates
 * a thin wrapper around this canonical body.
 */
export interface Hook {
  id: string;
  description: string;
  event: HookEvent;
  /** [] means unfiltered; null means the declared filter was invalid and the hook must be skipped. */
  match: HookSelector[] | null;
  /** Blocking contract (V1: "block-on-exit-2" — exit 2 blocks, stderr is surfaced). */
  contract: string;
  /**
   * `block`: the action is refused when the hook cannot give its verdict (missing script, crash,
   * timeout). Absent = the default of the target, usually to let the action go ahead. For the hooks
   * that guard something, not for sensors.
   */
  onFailure?: 'block';
  /** Canonical JS/Node content (`.mjs`), filled in by the CLI (not a path). */
  impl: string;
  /**
   * Targets that emit this hook (emitter ids, e.g. ["claude-code"]). Absent = all.
   * Used by hooks that have NO thin wrapper on a target: e.g. a hook
   * reimplemented on the opencode side as a merged native JS plugin — outside
   * the "one Node body + wrapper" model.
   */
  targets?: string[];
  /**
   * DECLARED coupling: a RUNTIME coupling that **cannot be derived** from the
   * structural fields (e.g. a guard hook and the detectors that unblock it,
   * whose link lives in a timestamp marker dropped at run time — invisible to
   * the IR). Typed references `"<kind>:<id>"` (closed vocabulary
   * `agent|command|hook|mcp|pipeline`). **Never emitted to a target** — a
   * BUILD-TIME field just like `extends`/`capabilitiesExplicit`: only
   * `projectDependencyGraph` (./deps) consumes it, to project edges with
   * `origin: 'declared'` and to detect cycles. Reserved for hooks in v1 (the
   * only proven case); the referent may point at any `kind`.
   */
  requires?: DepRef[];
}

/**
 * Node library shared between hooks (e.g. `lib/session-key.mjs`, imported by
 * several `impl/<id>.mjs`). Emitted once under `.claude/hooks/lib/<name>`; the
 * hook bodies import it through a relative path (e.g. `import { ... } from
 * './lib/<name>'`). The core stays pure: the CLI reads
 * `setup/hooks/impl/lib/*.mjs` and fills in `contents`.
 */
export interface HookLib {
  name: string;
  contents: string;
}

/**
 * Neutral MCP server (§8.2). `transport` tells the channel apart: `stdio` (a
 * local process launched through `command`) or `http` (a remote endpoint
 * through `url`). An agent refers to it by its `id` (`Agent.mcp: string[]`).
 * `env` = the variables passed along.
 */
export interface McpServer {
  id: string;
  transport: 'stdio' | 'http';
  command?: string[];
  url?: string;
  env?: Record<string, string>;
}

// ─── Memory IR (§8.3 — tiered memory, T1 guardrails + T4 knowledge wired) ──

/** Closed vocabulary of `severity` (§8.3): the criticality of a T1 guardrail. */
export type GuardrailSeverity = 'critical' | 'important' | 'info';

/**
 * Neutral "always-loaded" T1 rule (§8.3), one per file
 * (`memory/guardrails/<id>.md`): minimal neutral frontmatter + body = the rule.
 * `applies_to` remains, at this stage, an ANNOTATION rendered in the body (not
 * a native path scope — see IR-SPEC §8.3 "V-next").
 */
export interface Guardrail {
  id: string;
  title?: string;
  applies_to?: string[];
  severity?: GuardrailSeverity;
  body: string;
}

/**
 * Compiled tiered memory (§8.3): T1 `guardrails` (emitted always-loaded by the
 * two V1 targets) + T4 `knowledge` (a neutral `McpServer` declaration, wired as
 * "option A" — folded into `Setup.mcp` by `resolveMemoryKnowledge`, emitted
 * with no new code by the existing MCP emitters of §8.2). T2 (active context)
 * and T3 (narrative history) stay runtime/authoring concerns: not represented here
 * (MEMORY-TIERS §7).
 */
export interface Memory {
  guardrails: Guardrail[];
  knowledge?: McpServer;
}

export interface Setup {
  agents: Agent[];
  commands: Command[];
  policy: ModelPolicy;
  hooks: Hook[];
  /** Node libraries shared by the hooks (imported at run time). */
  hookLibs: HookLib[];
  mcp: McpServer[];
  pipelines: Pipeline[];
  /** Compiled tiered memory (§8.3), optional: absent when `setup/memory/` does not exist (never an error). */
  memory?: Memory;
  /**
   * Provenance map (IR-SPEC §11bis.11): key `<kind>:<id>` (kinds `agent|command|hook|pipeline|guardrail`),
   * value = the DECLARED LABEL of the base an INHERITED entry comes from. Present only when a valid
   * label was passed to `composeSetups` AND at least one entry is inherited — never `{}`. It names
   * the source in the "generated" header of the inherited entry (never a disk path). Hook libs and
   * MCP servers are never mapped (no header).
   */
  provenance?: Record<string, string>;
}

/**
 * `Setup` + `bases` (the `extends` pool, IR-SPEC §11bis.2 note ¹): the
 * BUILD-TIME shape of a setup **before** resolution — `agents` still carries
 * `extends` (unresolved) and `memory.knowledge` is not folded into `mcp`.
 * `bases` is **not** a field of the final `Setup`: it is a build-time shape
 * (like `Agent.extends`/`capabilitiesExplicit`), consumed then discarded by
 * `resolveSetupInheritance`. It exists only at the raw level — the only one
 * where the composition of setups (`composeSetups`) needs it.
 */
export interface SetupRaw extends Setup {
  bases: Agent[];
}

// ─── Emitter contract (BACKEND-CONTRACT) ────────────────────────────────────

export interface EmittedFile {
  path: string; // relative to the repository root
  contents: string;
}

/**
 * Emission options specific to one target: a bag of neutral keys that THIS
 * target validates. Every key `k` that an emitter renders is declared in its
 * `capabilities()` under the token `option:<k>`.
 */
export type EmitterOptions = Readonly<Record<string, unknown>>;

export interface Emitter {
  id(): string;
  capabilities(): Set<string>;
  emit(setup: Setup, options?: EmitterOptions): EmittedFile[];
}

// ─── Closed vocabulary + guards (IR-SPEC §5, §6.1, §7.1) ─────────────────────
// "Explicit loss" principle: a value outside the vocabulary is NEVER cast
// silently. The parse (`index.ts`) emits a WARN, then drops the value or falls
// back, relying on the `isValid*` guards below — so a malformed
// `tools:`/`event`/`model` never reaches the later stages. This module stays
// ZERO-I/O (no `console`).

/** Neutral base tools (§6.1), in canonical order. */
export const BASE_CAPABILITIES: BaseCapability[] = ['read', 'write', 'edit', 'shell', 'search', 'web'];
export const BASE_CAP_SET = new Set<string>(BASE_CAPABILITIES);
export const HOOK_SELECTORS: readonly HookSelector[] = [...BASE_CAPABILITIES, ...HOOK_ONLY_SELECTORS];
const HOOK_SELECTOR_SET = new Set<string>(HOOK_SELECTORS);
const HOOK_ONLY_SELECTOR_SET = new Set<string>(HOOK_ONLY_SELECTORS);

export function isHookSelector(value: unknown): value is HookSelector {
  return typeof value === 'string' && HOOK_SELECTOR_SET.has(value);
}

export function isHookOnlySelector(value: HookSelector): value is HookOnlySelector {
  return HOOK_ONLY_SELECTOR_SET.has(value);
}

/** The `mcp:<id>` form (§6.1): the capability = access to the tools of a declared MCP server. */
export const MCP_CAP_RE = /^mcp:([A-Za-z0-9_-]+)$/;

/** True if the capability belongs to the vocabulary: a base tool OR the `mcp:<id>` form (§6.1). */
export function isValidCapability(v: string): v is Capability {
  return BASE_CAP_SET.has(v) || MCP_CAP_RE.test(v);
}

/**
 * Vocabulary of entity ids (agents, bases, commands, hooks, MCP servers, guardrails): lowercase
 * letters, digits, ".", "_", "-", first character a letter or digit. An id ends up in emitted file
 * paths, in a shell command line and in a JavaScript identifier, so it must never carry a path
 * separator, a leading dot or a space.
 */
export const ENTITY_ID_RE = /^[a-z0-9][a-z0-9._-]*$/;

/** True only for a STRING inside the entity-id vocabulary (a YAML number is never coerced). */
export function isValidEntityId(id: unknown): id is string {
  return typeof id === 'string' && ENTITY_ID_RE.test(id);
}

/**
 * Thrown by a `parse*` when neither the declared `id` nor the file-derived fallback id is valid:
 * the pure parser never returns an entity whose id is outside the vocabulary. The CLI catches it
 * (this class only), warns and drops the entity.
 */
export class InvalidEntityIdError extends Error {
  readonly kind: string;
  readonly declared: unknown;
  readonly fallback: string;
  constructor(kind: string, declared: unknown, fallback: string) {
    super(
      `${kind} "${fallback}": no valid id (declared: ${declared === undefined || declared === null ? 'none' : JSON.stringify(declared)}, ` +
      `file-derived: ${JSON.stringify(fallback)}); ids use lowercase letters, digits, ".", "_", "-" ` +
      `with a letter or digit first.`,
    );
    this.name = 'InvalidEntityIdError';
    this.kind = kind;
    this.declared = declared;
    this.fallback = fallback;
  }
}

/** True if the tier belongs to the closed vocabulary (§5). */
export function isValidTier(v: string): v is Tier {
  return v === 'fast' || v === 'standard' || v === 'deep' || v === 'apex' || v === 'inherit';
}

/** True if the effort belongs to the closed vocabulary (§5.1). */
export function isValidEffort(v: string): v is Effort {
  return v === 'low' || v === 'medium' || v === 'high' || v === 'xhigh' || v === 'max' || v === 'inherit';
}

/** True if the hook event belongs to the closed vocabulary (§7.1). */
export function isValidHookEvent(v: string): v is HookEvent {
  return v === 'session-start' || v === 'prompt-submit'
    || v === 'pre-tool' || v === 'post-tool' || v === 'stop' || v === 'session-end';
}

/** True if the `severity` of a guardrail belongs to the closed vocabulary (§8.3). */
export function isValidGuardrailSeverity(v: string): v is GuardrailSeverity {
  return v === 'critical' || v === 'important' || v === 'info';
}

// ─── Layering (IR-SPEC §11bis.10): references to the entries of a base setup ─────────────────

/**
 * Closed vocabulary of the `kind` of an entry reference (`<kind>:<id>`). `knowledge` (single
 * slot) and `policy` (key-by-key merge) are deliberately absent: they cannot be excluded.
 * The id of a `hookLib` is its `name` (file name, `.mjs` included).
 */
export type EntryKind = 'agent' | 'command' | 'hook' | 'hookLib' | 'mcp' | 'pipeline' | 'guardrail';

/** A validated reference to one entry of a setup. */
export interface EntryRef {
  kind: EntryKind;
  id: string;
}

/**
 * Third argument of `composeSetups`. Its presence switches on the LAYERING mode; the presence
 * of `overrides` (an empty list counts) switches on the STRICT mode.
 */
export interface Layering {
  /** Entries of the BASE that must not be emitted. */
  exclude: EntryRef[];
  /** Entries of the base the overlay replaces on purpose (present → strict mode). */
  overrides?: EntryRef[];
}

/** True if `v` belongs to the closed vocabulary of entry kinds. */
export function isValidEntryKind(v: string): v is EntryKind {
  return v === 'agent' || v === 'command' || v === 'hook' || v === 'hookLib'
    || v === 'mcp' || v === 'pipeline' || v === 'guardrail';
}

/** An IR feature requested by the setup, to be checked against each target's `capabilities()`. */
export interface FeatureDemand {
  /** Neutral token to look up in `emitter.capabilities()` (e.g. `event:stop`). */
  feature: string;
  /** Human-readable origin for the WARN (e.g. `agent "reviewer-agent"`). */
  source: string;
  /** Optional context (e.g. the concrete allowlist, the scoped paths). */
  detail?: string;
  /** Restricts the demand to these emitters (targeted hooks); absent = all targets. */
  targets?: string[];
}
