// @jbr589/core — Parsing layer (YAML/TOML frontmatter → IR): PURE submodule.
//
// Private frontmatter helpers (`FM_RE`, `normalizeLineEndings`), private
// closed-vocabulary validators (`validateEntityId` — ids of agents/commands/hooks/MCP/guardrails —,
// `validateCapabilities`, `validateTier`, `validateOptionalTier`,
// `validateHookEvent`, `validateGuardrailSeverity`, `validateDepRefs` — the "WARN +
// drop, never a silent cast" doctrine, CLAUDE.md) and exported parsers (`parseAgent`,
// `parseCommand`, `parsePolicy`, `parseHook`, `parseMcp`, `parseGuardrail`, `parseMemory`,
// `parsePipeline`). This module is the legitimate consumer of `yaml`/`smol-toml`: it is here,
// and nowhere else in the core, that these two runtime deps are imported. Types come from
// `./ir-types` (IR + closed vocabulary), `./deps` (`DepRef`/`parseDepRef`, the shape of a `requires`)
// and `./pipeline` (the `Pipeline` types, consumed by `parsePipeline`). `index.ts` re-exports the
// public parsers (the `@jbr589/core` barrel stays intact); resolution (`resolveModel`,
// `resolveMemoryKnowledge`, `composeSetups`, `resolveSetupInheritance`…) and the pipeline driver
// live in their own submodules. See ADR-001 §3.4 (PURE).

import { parse as parseYaml } from 'yaml';
import { parse as parseToml } from 'smol-toml';
import type {
  Tier, Effort, Capability, Access, Agent, ModelPolicy, CommandArg, Command,
  HookEvent, Hook, HookSelector, McpServer, GuardrailSeverity, Guardrail, Memory,
} from './ir-types';
import {
  BASE_CAPABILITIES,
  HOOK_SELECTORS, isHookSelector,
  isValidCapability, isValidTier, isValidEffort, isValidHookEvent, isValidGuardrailSeverity,
  isValidEntityId, InvalidEntityIdError,
} from './ir-types';
import { parseDepRef, type DepRef } from './deps';
import type { Pipeline, PipelineNode, PipelineEdge, PipelineStateVar, PipelineNodeType } from './pipeline';
import { PIPELINE_RUNNERS, type PipelineRunner } from './pipeline';

// ─── Closed vocabulary + validation at parse time (IR-SPEC §5, §6.1, §7.1) ────
// "Explicit loss" principle: a value outside the vocabulary is NEVER cast
// silently. The parse emits a WARN (same stderr channel as resolveModel), then
// drops the value or falls back — so a malformed `tools:`/`event`/`model` never
// reaches the later stages. The core stays pure (no disk I/O; only
// console.warn, as before).

/**
 * Validates a `capabilities` list at parse time: keeps the capabilities of the
 * vocabulary (base tools + `mcp:<id>`), WARN + DROPS the others (typo `serach`,
 * unknown form). A malformed `tools:`/`allowed-tools:` (a stray `undefined`
 * entry) is never emitted silently.
 */
function validateCapabilities(raw: unknown, owner: string): Capability[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    console.warn(`WARN: ${owner}: "capabilities" is not a list → ignored (explicit loss, P2).`);
    return [];
  }
  const out: Capability[] = [];
  for (const item of raw) {
    const c = String(item);
    if (isValidCapability(c)) out.push(c);
    else console.warn(
      `WARN: ${owner}: capability "${c}" outside the vocabulary ` +
      `(${BASE_CAPABILITIES.join(', ')}, mcp:<id>) → dropped (explicit loss, P2).`,
    );
  }
  return out;
}

/**
 * Validates an agent `access` block at parse time (IR-SPEC §6.2). `undefined` (absent) →
 * `undefined`, no WARN. Not an object (`null`, a string, a list) → WARN + dropped. Each of the
 * `read`/`write`/`edit` keys that is not a list of strings (an empty YAML value gives `null`,
 * `write: "**"` a string) → WARN + that KEY is dropped, i.e. it counts as "not declared"; the other
 * keys are kept. A valid entry is returned unchanged (same keys, same order).
 */
function validateAccess(raw: unknown, owner: string): Access | undefined {
  if (raw === undefined) return undefined;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    console.warn(`WARN: ${owner}: "access" is not a mapping of read/write/edit lists → ignored (explicit loss, P2).`);
    return undefined;
  }
  const src = raw as Record<string, unknown>;
  const out: Access = {};
  for (const key of Object.keys(src)) {
    if (key !== 'read' && key !== 'write' && key !== 'edit') {
      (out as Record<string, unknown>)[key] = src[key];
      continue;
    }
    const v = src[key];
    if (Array.isArray(v) && v.every((x) => typeof x === 'string')) out[key] = v as string[];
    else console.warn(
      `WARN: ${owner}: access.${key} is not a list of strings → dropped, treated as not declared (explicit loss, P2).`,
    );
  }
  return out;
}

/**
 * Validates an entity `id` at parse time (closed vocabulary `ENTITY_ID_RE`). Absent/`null` → the
 * file-derived `fallbackId`, no WARN. A declared id outside the vocabulary (bad string or a
 * non-string such as a YAML number) → WARN quoting the raw value + fallback on `fallbackId`.
 * If `fallbackId` is invalid too, throws `InvalidEntityIdError`: the pure parser never returns an
 * id that could reach an emitted path, a shell line or a JavaScript identifier. Never a cast.
 */
function validateEntityId(raw: unknown, fallbackId: string, kind: string): string {
  if (raw === undefined || raw === null) {
    if (isValidEntityId(fallbackId)) return fallbackId;
    throw new InvalidEntityIdError(kind, raw, fallbackId);
  }
  if (isValidEntityId(raw)) return raw;
  if (!isValidEntityId(fallbackId)) throw new InvalidEntityIdError(kind, raw, fallbackId);
  console.warn(
    `WARN: ${kind} "${typeof raw === 'string' ? raw : JSON.stringify(raw)}": id outside the vocabulary ` +
    `(lowercase letters, digits, ".", "_", "-"; first character a letter or digit) ` +
    `→ falling back to "${fallbackId}" (explicit loss, P2).`,
  );
  return fallbackId;
}

/** Validates a required `tier`: falls back to `fallback` + WARN if outside the vocabulary. */
function validateTier(raw: unknown, owner: string, fallback: Tier): Tier {
  if (raw === undefined || raw === null) return fallback;
  const v = String(raw);
  if (isValidTier(v)) return v;
  console.warn(
    `WARN: ${owner}: tier "${v}" outside the vocabulary (fast|standard|deep|apex|inherit) ` +
    `→ fallback "${fallback}" (explicit loss, P2).`,
  );
  return fallback;
}

/** Validates an optional `tier` (command): `undefined` if absent, WARN + ignored if invalid. */
function validateOptionalTier(raw: unknown, owner: string): Tier | undefined {
  if (raw === undefined || raw === null) return undefined;
  const v = String(raw);
  if (isValidTier(v)) return v;
  console.warn(
    `WARN: ${owner}: tier "${v}" outside the vocabulary (fast|standard|deep|apex|inherit) ` +
    `→ ignored, no model pin (explicit loss, P2).`,
  );
  return undefined;
}

/** Validates an optional `effort` (agent/command): `undefined` if absent, WARN + ignored if invalid. */
function validateOptionalEffort(raw: unknown, owner: string): Effort | undefined {
  if (raw === undefined || raw === null) return undefined;
  const v = String(raw);
  if (isValidEffort(v)) return v;
  console.warn(
    `WARN: ${owner}: effort "${v}" outside the vocabulary (low|medium|high|xhigh|max|inherit) ` +
    `→ dropped, no effort emitted (explicit loss, P2).`,
  );
  return undefined;
}

/** Validates a hook `event`: falls back to "pre-tool" + WARN if outside the vocabulary. */
function validateHookEvent(raw: unknown, owner: string): HookEvent {
  if (raw === undefined || raw === null) return 'pre-tool';
  const v = String(raw);
  if (isValidHookEvent(v)) return v;
  console.warn(
    `WARN: ${owner}: event "${v}" outside the vocabulary ` +
    `(session-start|prompt-submit|pre-tool|post-tool|stop|session-end) → fallback "pre-tool" (explicit loss, P2).`,
  );
  return 'pre-tool';
}

/**
 * Validates an optional guardrail `severity`: `undefined` if absent (no
 * annotation rendered), WARN + DROPPED if outside the closed vocabulary (§8.3) —
 * never a `severity` badge invented downstream, same spirit as `validateOptionalTier`.
 */
function validateGuardrailSeverity(raw: unknown, owner: string): GuardrailSeverity | undefined {
  if (raw === undefined || raw === null) return undefined;
  const v = String(raw);
  if (isValidGuardrailSeverity(v)) return v;
  console.warn(
    `WARN: ${owner}: severity "${v}" outside the vocabulary (critical|important|info) ` +
    `→ dropped, no annotation (explicit loss, P2).`,
  );
  return undefined;
}

/**
 * Validates a hook's optional `targets` (closed vocabulary = emitter ids): absent/`null`
 * → `undefined` (all targets, no WARN). A non-list, a non-string entry, or — when the
 * `known` table is passed — an id outside the table is DROPPED with an explicit WARN
 * (never a silent cast: a typo such as `"Pi"` would otherwise make the hook vanish from
 * every target without a trace). Nothing valid left → `[]` (the hook targets no emitter,
 * stated in the WARN). The table is a PARAMETER: the core knows no emitter id and does no
 * I/O (the CLI derives it from `EMITTERS`); without a table only the FORM is validated.
 */
function validateHookTargets(raw: unknown, owner: string, known?: Iterable<string>): string[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    console.warn(`WARN: ${owner}: "targets" is not a list → no target kept, the hook targets no emitter (explicit loss, P2).`);
    return [];
  }
  const table = known ? new Set(known) : undefined;
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      console.warn(`WARN: ${owner}: targets entry ${JSON.stringify(item)} is not a string → dropped (explicit loss, P2).`);
      continue;
    }
    if (table && !table.has(item)) {
      console.warn(
        `WARN: ${owner}: target "${item}" outside the vocabulary (${[...table].join(', ')}) ` +
        `→ dropped (explicit loss, P2).`,
      );
      continue;
    }
    out.push(item);
  }
  if (raw.length > 0 && out.length === 0) {
    console.warn(`WARN: ${owner}: no valid target left in "targets" → the hook targets no emitter (explicit loss, P2).`);
  }
  return out;
}

/**
 * Validates `requires` (DECLARED coupling) at parse time: keeps the items whose
 * FORM is valid (`"<kind>:<id>"`, `kind` ∈ the closed vocabulary
 * `agent|command|hook|mcp|pipeline` — see `parseDepRef`, `./deps`), WARN + DROPS the
 * others (invalid separator/charset OR `kind` outside the vocabulary). Same
 * doctrine as `validateCapabilities`. `raw` absent/`null` → `[]` (`requires` is
 * optional). Validates the form ONLY: `parseHook` parses a hook IN ISOLATION
 * (per file) and does not see the other entities — the EXISTENCE of the
 * referent is validated across entities, at setup level, in
 * `projectDependencyGraph` (./deps).
 */
function validateDepRefs(raw: unknown, owner: string): DepRef[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    console.warn(`WARN: ${owner}: "requires" is not a list → ignored (explicit loss, P2).`);
    return [];
  }
  const out: DepRef[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const s = String(item);
    const ref = parseDepRef(s);
    if (!ref) {
      console.warn(
        `WARN: ${owner}: reference "${s}" outside the vocabulary ` +
        `(form "<kind>:<id>", kind ∈ agent|command|hook|mcp|pipeline) → dropped (explicit loss, P2).`,
      );
      continue;
    }
    const key = `${ref.kind}:${ref.id}`;
    if (seen.has(key)) {
      console.warn(
        `WARN: ${owner}: reference "${s}" duplicated in "requires" → dropped ` +
        `(one edge per reference; duplicates = noise on the target-consistency WARN channel).`,
      );
      continue;
    }
    seen.add(key);
    out.push(ref);
  }
  return out;
}

/**
 * Validates the optional `efforts` table (§5.1, `model-policy.toml` `[efforts.<provider>]`):
 * ABSENT ⇒ `undefined`, NO WARN (unlike `tiers`, this table is optional — a
 * policy with no declared effort is legal). Present but not an object ⇒ WARN + fallback to
 * `undefined` (not `{}`: it does not fabricate a table where none was declared). Object:
 * every tier key outside `Exclude<Tier, 'inherit'>` is dropped (WARN naming provider +
 * tier); every leaf outside the closed `Effort` vocabulary is dropped (WARN naming provider +
 * tier + value) — the valid leaves survive (same discipline as `validateCapabilities`).
 *
 * The key filter is DERIVED from `isValidTier` (the closed-vocabulary guard, ir-types) instead of
 * re-listing the tiers by hand: a list duplicated here is a SILENT trap — when a rung was
 * added (`apex`, §5), the `[efforts.<provider>].<new tier>` table
 * was dropped at parse time and the build succeeded while emitting NO `effort` for that tier
 * (an invisible degradation, exactly what the explicit-loss principle forbids). `inherit` stays excluded separately: a
 * tier with no model pin has, by construction, no effort default (§5.1).
 */
function validateEfforts(raw: unknown, owner: string): ModelPolicy['efforts'] {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    console.warn(
      `WARN: ${owner}: "efforts" is not an object → falling back to absent, no effort (explicit loss, P2).`,
    );
    return undefined;
  }
  const out: NonNullable<ModelPolicy['efforts']> = {};
  for (const [provider, tiersRaw] of Object.entries(raw as Record<string, unknown>)) {
    if (tiersRaw === null || typeof tiersRaw !== 'object' || Array.isArray(tiersRaw)) {
      console.warn(
        `WARN: ${owner}: "efforts.${provider}" is not an object → ignored (explicit loss, P2).`,
      );
      continue;
    }
    const tierEfforts: Partial<Record<Exclude<Tier, 'inherit'>, Effort>> = {};
    for (const [tier, effortRaw] of Object.entries(tiersRaw as Record<string, unknown>)) {
      if (!isValidTier(tier) || tier === 'inherit') {
        console.warn(
          `WARN: ${owner}: "efforts.${provider}" tier key "${tier}" outside the vocabulary ` +
          `(fast|standard|deep|apex) → dropped (explicit loss, P2).`,
        );
        continue;
      }
      const v = String(effortRaw);
      if (!isValidEffort(v)) {
        console.warn(
          `WARN: ${owner}: "efforts.${provider}.${tier}" value "${v}" outside the vocabulary ` +
          `(low|medium|high|xhigh|max|inherit) → dropped (explicit loss, P2).`,
        );
        continue;
      }
      tierEfforts[tier] = v;
    }
    // Do NOT fabricate an empty provider (`{}`) when ALL its leaves were
    // dropped above (this function's JSDoc: "does not fabricate a table
    // where none was declared") — otherwise `efforts: { <provider>: {} }`
    // would survive although no effort was actually kept for it.
    if (Object.keys(tierEfforts).length) out[provider] = tierEfforts;
  }
  return out;
}

// ─── Parsing (pure) ───────────────────────────────────────────────────────────

const FM_RE = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/;

/**
 * Normalises CRLF → LF before any parse. `FM_RE` (and `parseBody`, downstream)
 * require strict LF; a file edited/checked out with CRLF (Windows) must not
 * be rejected as "missing frontmatter" for that reason alone.
 */
function normalizeLineEndings(s: string): string {
  return s.replace(/\r\n/g, '\n');
}

export function parseAgent(md: string, fallbackId: string): Agent {
  const m = normalizeLineEndings(md).match(FM_RE);
  if (!m) throw new Error(`agent "${fallbackId}": YAML frontmatter missing`);
  const fm = (parseYaml(m[1]) ?? {}) as Record<string, unknown>;
  const id = validateEntityId(fm.id, fallbackId, 'agent');
  return {
    id,
    name: (fm.name as string) ?? id,
    description: (fm.description as string) ?? '',
    tier: validateTier(fm.tier, `agent "${id}"`, 'standard'),
    effort: validateOptionalEffort(fm.effort, `agent "${id}"`),
    capabilities: validateCapabilities(fm.capabilities, `agent "${id}"`),
    capabilitiesExplicit: fm.capabilities !== undefined,
    access: validateAccess(fm.access, `agent "${id}"`),
    mcp: fm.mcp as string[] | undefined,
    body: m[2].trim(),
    extends: (fm.extends as string | undefined) || undefined,
  };
}

export function parseCommand(md: string, fallbackId: string): Command {
  const m = normalizeLineEndings(md).match(FM_RE);
  if (!m) throw new Error(`command "${fallbackId}": YAML frontmatter missing`);
  const fm = (parseYaml(m[1]) ?? {}) as Record<string, unknown>;
  const id = validateEntityId(fm.id, fallbackId, 'command');
  return {
    id,
    description: (fm.description as string) ?? '',
    tier: validateOptionalTier(fm.tier, `command "${id}"`),
    effort: validateOptionalEffort(fm.effort, `command "${id}"`),
    capabilities: fm.capabilities === undefined ? undefined : validateCapabilities(fm.capabilities, `command "${id}"`),
    args: (fm.args as CommandArg[] | undefined) ?? [],
    body: m[2].trim(),
  };
}

/**
 * Parses a model policy (`model-policy.toml`, §11bis.2). The TOML is NOT
 * blindly cast (CLAUDE.md "closed vocabulary: WARN + drop, never a silent
 * cast"): the two structuring fields are validated at a minimum, on the same
 * WARN channel as `validateHookEvent`/`validateCapabilities` (`console.warn`,
 * the only I/O tolerated in an otherwise pure core, see the comment at `index.ts:288`).
 * - `default_provider` must be a non-empty string; otherwise **WARN** and the
 *   raw value is kept as is (never a concrete provider fabricated as a
 *   fallback — that would break the neutrality of the IR, IR-SPEC §5).
 *   `mergePolicy` (base+overlay composition) and `resolveModel` already know
 *   how to compose/resolve a missing/undefined `default_provider`.
 * - `tiers` must be an object; otherwise **WARN** and fall back to `{}` — the same
 *   "overlay without a policy" sentinel already built by hand on the CLI side
 *   (`loadSetupRaw`, `packages/cli/src/project.ts`).
 * `fallbacks` (optional, nested provider→tier→tier structure) is not
 * validated here: `resolveModel` already WARNs downstream if an expected
 * tier/fallback is missing at resolution time — double validation would be pointless.
 * `efforts` (optional, nested provider→tier→effort structure, §5.1) IS
 * validated here (`validateEfforts`): unlike `fallbacks`, no downstream
 * `resolveEffort` WARNs about a malformed leaf — this table must therefore be
 * filtered at parse time (same discipline as `tiers`).
 */
export function parsePolicy(toml: string, owner = 'model-policy'): ModelPolicy {
  const t = (parseToml(toml) ?? {}) as Record<string, unknown>;

  const defaultProvider = t.default_provider;
  if (typeof defaultProvider !== 'string' || defaultProvider.length === 0) {
    console.warn(
      `WARN: ${owner}: "default_provider" missing or empty → kept as is, ` +
      `no concrete provider made up (explicit loss, P2).`,
    );
  }

  const tiersRaw = t.tiers;
  const validTiers = tiersRaw !== null && typeof tiersRaw === 'object' && !Array.isArray(tiersRaw);
  if (!validTiers) {
    console.warn(
      `WARN: ${owner}: "tiers" missing or not an object → falling back to {} (explicit loss, P2).`,
    );
  }

  return {
    ...(t as unknown as ModelPolicy),
    default_provider: defaultProvider as string,
    tiers: (validTiers ? tiersRaw : {}) as ModelPolicy['tiers'],
    efforts: validateEfforts(t.efforts, owner),
  };
}

function validateHookMatch(raw: unknown, owner: string): HookSelector[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    console.warn(`WARN: ${owner}: "match" is not a list → hook skipped.`);
    return null;
  }
  const selectors: HookSelector[] = [];
  for (const selector of raw) {
    if (isHookSelector(selector)) selectors.push(selector);
    else console.warn(
      `WARN: ${owner}: match selector ${JSON.stringify(selector)} outside the vocabulary ` +
      `(${HOOK_SELECTORS.join(', ')}) → dropped.`,
    );
  }
  if (raw.length && !selectors.length) {
    console.warn(`WARN: ${owner}: "match" has no valid selectors → hook skipped.`);
    return null;
  }
  return selectors;
}

/** `on_failure` of a hook (closed vocabulary: `block`): absent → false; any other value → WARN + dropped. */
function isOnFailureBlock(raw: unknown, owner: string): boolean {
  if (raw === undefined || raw === 'block') return raw === 'block';
  console.warn(`WARN: ${owner}: on_failure ${JSON.stringify(raw)} outside the vocabulary (block) → dropped, a hook that cannot run does not block.`);
  return false;
}

/**
 * Parses a hook declaration (`hooks/<id>.toml`). The CLI fills in `impl` from the
 * sibling `.mjs`. Match selectors and known targets are validated here; the
 * existence of entries named by `requires` is validated at setup level.
 */
export function parseHook(toml: string, fallbackId: string, knownTargets?: Iterable<string>): Hook {
  const t = (parseToml(toml) ?? {}) as Record<string, unknown>;
  const id = validateEntityId(t.id, fallbackId, 'hook');
  const requires = validateDepRefs(t.requires, `hook "${id}"`);
  for (const key of ['onFailure', 'on-failure'])
    if (key in t) console.warn(`WARN: hook "${id}": unknown key "${key}" → ignored, the field is on_failure.`);
  return {
    id,
    description: (t.description as string) ?? '',
    event: validateHookEvent(t.event, `hook "${id}"`),
    match: validateHookMatch(t.match, `hook "${id}"`),
    contract: (t.contract as string) ?? 'block-on-exit-2',
    ...(isOnFailureBlock(t.on_failure, `hook "${id}"`) ? { onFailure: 'block' as const } : {}),
    impl: '',
    targets: validateHookTargets(t.targets, `hook "${id}"`, knownTargets),
    ...(requires.length ? { requires } : {}),
  };
}

/**
 * Parses an MCP server declaration (`mcp/<id>.toml`, §8.2). Neutral fields:
 * `transport` (stdio|http), `command` (if stdio), `url` (if http), optional `env`.
 * Pure: no I/O, no environment resolution (the target runtime's job).
 */
export function parseMcp(toml: string, fallbackId: string): McpServer {
  const t = (parseToml(toml) ?? {}) as Record<string, unknown>;
  return {
    id: validateEntityId(t.id, fallbackId, 'mcp server'),
    transport: (t.transport as 'stdio' | 'http') ?? 'stdio',
    command: t.command as string[] | undefined,
    url: t.url as string | undefined,
    env: t.env as Record<string, string> | undefined,
  };
}

/**
 * Parses a T1 guardrail (`memory/guardrails/<id>.md`, §8.3): minimal neutral
 * frontmatter (`id`, `title?`, `applies_to?`, `severity?`) + body = the rule. Same
 * style as `parseAgent`/`parseCommand`: `normalizeLineEndings` + `FM_RE`;
 * `severity` follows the closed vocabulary (`validateGuardrailSeverity`: outside the table →
 * WARN + dropped). `applies_to`, at this stage, remains an annotation carried in the
 * frontmatter and rendered by the emitter IN the body (not a native path scope).
 */
export function parseGuardrail(md: string, fallbackId: string): Guardrail {
  const m = normalizeLineEndings(md).match(FM_RE);
  if (!m) throw new Error(`guardrail "${fallbackId}": YAML frontmatter missing`);
  const fm = (parseYaml(m[1]) ?? {}) as Record<string, unknown>;
  const id = validateEntityId(fm.id, fallbackId, 'guardrail');
  const out: Guardrail = { id, body: m[2].trim() };
  if (fm.title !== undefined) out.title = fm.title as string;
  if (fm.applies_to !== undefined) out.applies_to = fm.applies_to as string[];
  const severity = validateGuardrailSeverity(fm.severity, `guardrail "${id}"`);
  if (severity !== undefined) out.severity = severity;
  return out;
}

/**
 * Aggregates already-parsed guardrails (one per file, via `parseGuardrail` — the
 * disk read stays with the CLI) into the `Memory` entity (§8.3): sorts by `id` for a
 * deterministic order (idempotence). `knowledge` (T4, already parsed via `parseMcp`
 * on the CLI side from `memory/knowledge.toml`) is taken as is — it is
 * `resolveMemoryKnowledge` that later folds it into `Setup.mcp`. Pure:
 * no file read here.
 */
export function parseMemory(guardrails: Guardrail[], knowledge?: McpServer): Memory {
  return {
    guardrails: [...guardrails].sort((a, b) => a.id.localeCompare(b.id)),
    knowledge,
  };
}

/**
 * Parses a pipeline source (`setup/pipeline/<id>.toml`): `[pipeline]` (meta), `[state]`
 * (typed variables), `[[node]]` and `[[edge]]`. Pure: no I/O, no
 * validation (the job of `validatePipeline`). Compatible with the shape of the early draft (the
 * authoring `x`/`y`, if present, are simply ignored).
 */
export function parsePipeline(toml: string, fallbackId: string): Pipeline {
  const t = (parseToml(toml) ?? {}) as Record<string, unknown>;
  const meta = (t.pipeline ?? {}) as Record<string, unknown>;
  const state: Record<string, PipelineStateVar> = {};
  for (const [k, v] of Object.entries((t.state ?? {}) as Record<string, unknown>)) {
    const sv = (v ?? {}) as Record<string, unknown>;
    const out: PipelineStateVar = { type: (sv.type as string) ?? 'string' };
    if (sv.required !== undefined) out.required = sv.required as boolean;
    if (sv.default !== undefined) out.default = String(sv.default);
    if (sv.values !== undefined) out.values = sv.values as string[];
    state[k] = out;
  }
  const nodes: PipelineNode[] = ((t.node as Record<string, unknown>[]) ?? []).map((n) => {
    const out: PipelineNode = { id: n.id as string, type: n.type as PipelineNodeType };
    if (n.ref !== undefined) out.ref = n.ref as string;
    if (n.agent !== undefined) out.agent = n.agent as string;
    if (n.label !== undefined) out.label = n.label as string;
    if (n.runner !== undefined && n.runner !== null) {
      const r = String(n.runner);
      if ((PIPELINE_RUNNERS as readonly string[]).includes(r)) out.runner = r as PipelineRunner;
      else
        console.warn(
          `WARN: pipeline ${(meta.id as string) ?? fallbackId} node "${String(n.id)}": runner "${r}" ` +
          `outside the vocabulary (${PIPELINE_RUNNERS.join(' | ')}) → dropped (default agent)`,
        );
    }
    return out;
  });
  const edges: PipelineEdge[] = ((t.edge as Record<string, unknown>[]) ?? []).map((e) => {
    const out: PipelineEdge = { from: e.from as string, to: e.to as string };
    if (e.condition !== undefined) out.condition = e.condition as string;
    return out;
  });
  return {
    id: (meta.id as string) ?? fallbackId,
    description: (meta.description as string) ?? '',
    state,
    nodes,
    edges,
  };
}
