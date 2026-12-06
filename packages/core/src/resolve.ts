// Resolution/composition (pure): tier → model resolution (`resolveModel`),
// T4 memory fold (`resolveMemoryKnowledge`), "explicit loss" capability diff
// (`setupFeatureDemands`), base⊕overlay composition (`composeSetups`) and agent inheritance
// (`resolveInheritance`/`resolveSetupInheritance`). PURE: no I/O, no hard-coded path.
import type {
  Tier, Effort, Access, Agent, ModelPolicy, Memory, Setup, SetupRaw, FeatureDemand,
} from './ir-types';
import { isValidEffort } from './ir-types';
import { isReadOnly } from './emit-helpers';

// ─── Resolution (pure) ────────────────────────────────────────────────────────

/**
 * Resolves a neutral tier → a concrete model for a provider, applying the
 * fallbacks. Emits a WARN on stderr if the tier does not exist (never a crash).
 * Returns 'inherit' for the inherit tier.
 *
 * **The fallback chain is NOT TRANSITIVE** (decision, §5.1, taken when the
 * `apex` tier was added): exactly ONE hop `fallbacks[provider][tier]`,
 * then, if that hop does not succeed, the generic safety net `tiers['standard']`.
 * A chain declared `apex → deep → standard` for a provider that does NOT
 * expose `deep` (github-copilot, deepseek) therefore does not chain: the
 * `apex → deep` hop fails (no `tiers[deep]`) and it is the `standard` net that
 * returns the model — **the emitted value is the same** as with a transitive
 * walk, which makes transitivity pointless here: adding a loop (with its
 * `apex → deep → apex` cycle detection) would cost complexity for zero change
 * in output. The final net is legitimate only because a model is MANDATORY (see
 * the deliberate divergence of `resolveEffort`, which has none). Two DISTINCT
 * WARNs so as never to lie about the cause: "declared fallback, but itself
 * absent from `[tiers.<provider>]`" ≠ "no fallback declared" — without which
 * an `apex = "deep"` that is perfectly present in `model-policy.toml` would be
 * diagnosed as "unsupported", and a reader would fix a policy that is not
 * broken.
 */
export function resolveModel(policy: ModelPolicy, provider: string, tier: Tier): string {
  if (tier === 'inherit') return 'inherit';
  const tiers = policy.tiers?.[provider] ?? {};
  if (tiers[tier]) return tiers[tier]!;
  const fb = policy.fallbacks?.[provider]?.[tier];
  if (fb && tiers[fb]) {
    console.warn(`WARN: tier "${tier}" unavailable for ${provider} → fallback "${fb}"`);
    return tiers[fb]!;
  }
  if (fb) {
    console.warn(
      `WARN: tier "${tier}" unavailable for ${provider}: its declared fallback "${fb}" is ` +
      `itself missing from [tiers.${provider}] (fallback chain NOT transitive) ` +
      `→ generic "standard" safety net`,
    );
  } else {
    console.warn(`WARN: tier "${tier}" not supported for ${provider} → fallback "standard"`);
  }
  return tiers['standard'] ?? 'inherit';
}

/**
 * Resolves the effective effort of an agent/command (§5.1). Precedence:
 * DECLARED field (`declared`) > policy default (`policy.efforts.<provider>.<tier>`,
 * resolved by following EXACTLY the same fallback chain as `resolveModel` for the
 * `fallbacks` step ONLY — the direct tier, otherwise the fallback tier
 * `policy.fallbacks?.[provider]?.[tier]` if it has an effort itself — the effort must
 * follow the model actually chosen) > nothing emitted (`undefined`).
 *
 * DELIBERATELY NO final fallback to `efforts['standard']` (a deliberate
 * divergence from `resolveModel`, which falls back unconditionally to
 * `standard`): a model is MANDATORY (one is always needed, so a last resort is
 * legitimate), whereas `[efforts.<provider>]` is a DELIBERATELY PARTIAL table —
 * a missing entry means "no effort for this tier", never "take the one from
 * `standard`" (§5.1: "no field is emitted for this tier, whatever the content
 * of this table"). Pasting the catch-all of `resolveModel` here was the bug: it
 * leaked the effort of `standard` into `fast` as soon as the latter was absent
 * from the table.
 *
 * `declared === 'inherit'` explicitly CANCELS the policy default — semantics
 * specific to `Effort` (distinct from `Tier: 'inherit'`, which invalidates any
 * model pin): "emit no `effort` field, inherit from the session". An `inherit`
 * value found IN the `efforts` table carries the same semantics. `tier ===
 * 'inherit'` (no model pin) ⇒ no default effort, unless explicitly declared on
 * the entity.
 *
 * NO WARN on the normal path (policy fallback): `resolveModel` has already
 * warned for that same tier in the same call (model resolution) — a second
 * WARN would be redundant.
 *
 * **NON-TRANSITIVE chain, and NOT COUPLED to the tier actually retained by
 * `resolveModel`** (decision, §5.1, taken when the `apex` tier was added): a
 * single `fallbacks` hop, with no final net. A deliberate, observable
 * consequence: `apex → deep` for a provider that has no `deep` model but does
 * have an `[efforts.<provider>] deep` (deepseek) returns the effort of `deep`
 * while the MODEL landed on `standard` (through the net of `resolveModel`).
 * This is NOT a regression of `apex`: it is already, identically, what the
 * `deep` tier produces for that provider — see the committed output
 * `.pi/agents/architect-agent.md` (`model: deepseek-v4-pro` + `thinking:
 * xhigh`). Coupling the effort to the tier actually retained by `resolveModel`
 * WOULD CHANGE that existing rendering (`xhigh → high`) across the whole pi
 * fleet: a drift that is not part of adding a rung and must be decided on its
 * own. The two tables are therefore still read independently — `[tiers.*]`
 * says which model, `[efforts.*]` which effort to request for that tier rung.
 *
 * DEFENSIVE guard on `declared`: every current parse path
 * (`parseAgent`/`parseCommand`) already validates `effort` upstream through
 * `isValidEffort` (closed vocabulary, §5.1) — an invalid `declared` is
 * therefore UNREACHABLE today. But `resolveEffort` is exported by the public
 * barrel: a future caller could pass an arbitrary string. A value outside the
 * vocabulary is therefore WARN + dropped here too (treated as absent), rather
 * than being written verbatim into a generated output.
 */
export function resolveEffort(
  policy: ModelPolicy, provider: string, tier: Tier, declared?: Effort,
): Effort | undefined {
  if (declared !== undefined && !isValidEffort(declared)) {
    console.warn(
      `WARN: resolveEffort: declared effort "${declared}" outside the vocabulary ` +
      `(low|medium|high|xhigh|max|inherit) → dropped, treated as absent.`,
    );
    declared = undefined;
  }
  if (declared === 'inherit') return undefined;
  if (declared !== undefined) return declared;
  if (tier === 'inherit') return undefined;
  const efforts = policy.efforts?.[provider] ?? {};
  if (efforts[tier] !== undefined) return efforts[tier] === 'inherit' ? undefined : efforts[tier];
  const fb = policy.fallbacks?.[provider]?.[tier];
  if (fb && efforts[fb] !== undefined) return efforts[fb] === 'inherit' ? undefined : efforts[fb];
  return undefined;
}

// ─── Memory: T4 "option A" fold (§8.3, build-time resolution, pure) ──────────
// The knowledge tier is NOT reimplemented: magcc WIRES the `knowledge` MCP server
// declared under `memory/knowledge.toml`. Chosen mechanism: the RESOLVER folds this server into `Setup.mcp` at build time, so that
// the existing MCP emitters of §8.2 emit it with NO new code (same spirit as
// `resolveSetupInheritance`: resolution frozen at compile time, never at run time).

/**
 * T4 "option A" fold: if `setup.memory.knowledge` is declared, folds it into
 * `setup.mcp` — the existing MCP emitters emit it with no new code. Pure,
 * build-time: reads/writes nothing, takes an already-assembled `Setup` (the CLI
 * loaded `memory.knowledge` via `parseMcp`) and returns a `Setup` whose `mcp`
 * includes that server. Without `memory.knowledge`, returns `setup` unchanged.
 *
 * Collision: if `knowledge.id` coincides with an `setup.mcp[].id` already present (a
 * homonymous `setup/mcp/<id>.toml`), FAILS with a message NAMING the conflict
 * (fail-fast — §8.3 "collision … = build error") rather than silently
 * overwriting one of the two servers.
 */
export function resolveMemoryKnowledge(setup: Setup): Setup {
  const knowledge = setup.memory?.knowledge;
  if (!knowledge) return setup;
  const collision = (setup.mcp ?? []).find((s) => s.id === knowledge.id);
  if (collision)
    throw new Error(
      `memory: the knowledge server "${knowledge.id}" (memory/knowledge.toml) is in ` +
      `collision with an existing MCP server of the same id (mcp/${knowledge.id}.toml) — ` +
      `rename one of the two (memory.knowledge is folded into Setup.mcp).`,
    );
  return { ...setup, mcp: [...(setup.mcp ?? []), knowledge] };
}

// ─── Capability diff: "explicit loss" (BACKEND-CONTRACT, loss-declaration rule, pure) ──
// Each IR feature actually REQUESTED by a setup is projected into a neutral token;
// the CLI diffs it against the set declared by `emitter.capabilities()`
// (single source) and emits a WARN per inexpressible token. Pure: the core COMPUTES the demand,
// the CLI PRINTS (I/O). This gives `capabilities()` a caller and provides the channel
// for cross-target losses: `agent:mcp-binding`, `event:stop`, `capabilities`.

/**
 * Projects a setup into the list of its REQUESTED features (one per entity/feature).
 * It only requests what must be expressible:
 *   - `capabilities` (tool allowlist) ONLY where a target renders it as a
 *     restriction: commands (Claude emits `allowed-tools`) and read-only agents
 *     (Claude emits `tools:`). A full-access agent is restricted by NO target
 *     → no request (no false divergence).
 *   - `agent:mcp-binding` for an agent carrying `mcp: […]` (no emitter consumes
 *     it today → WARN on every target).
 *   - `event:<name>` per hook, restricted to its `targets` (a claude-only hook
 *     requests nothing from opencode).
 *   - `effort` (§5.1) as soon as `resolveEffort` produces an effective value
 *     (declared field OR policy default resolved from the tier) — same shape as
 *     the `tier` request just above, never duplicated with it.
 * Pure, deterministic: the order follows that of the setup (already sorted by the CLI).
 */
export function setupFeatureDemands(setup: Setup): FeatureDemand[] {
  const demands: FeatureDemand[] = [];
  for (const a of setup.agents ?? []) {
    const source = `agent "${a.id}"`;
    demands.push({ feature: 'agent', source });
    if (a.tier !== 'inherit') demands.push({ feature: 'tier', source });
    if (resolveEffort(setup.policy, setup.policy.default_provider, a.tier, a.effort) !== undefined)
      demands.push({ feature: 'effort', source });
    if (isReadOnly(a) && a.capabilities.length)
      demands.push({ feature: 'capabilities', source, detail: `allowlist [${a.capabilities.join(', ')}]` });
    if (a.mcp && a.mcp.length)
      demands.push({ feature: 'agent:mcp-binding', source, detail: `mcp: [${a.mcp.join(', ')}]` });
  }
  for (const c of setup.commands ?? []) {
    const source = `command "${c.id}"`;
    demands.push({ feature: 'command', source });
    if (c.tier && c.tier !== 'inherit') demands.push({ feature: 'tier', source });
    if (resolveEffort(setup.policy, setup.policy.default_provider, c.tier ?? 'inherit', c.effort) !== undefined)
      demands.push({ feature: 'effort', source });
    if (c.capabilities && c.capabilities.length)
      demands.push({ feature: 'capabilities', source, detail: `allowlist [${c.capabilities.join(', ')}]` });
  }
  for (const h of setup.hooks ?? [])
    demands.push({ feature: `event:${h.event}`, source: `hook "${h.id}"`, targets: h.targets });
  for (const s of setup.mcp ?? [])
    demands.push({ feature: 'mcp', source: `MCP server "${s.id}"` });
  // T1 guardrails (§8.3): dedicated "always-loaded" token, declared in the
  // capabilities() of the two V1 targets → 0 WARN. T4 knowledge generates NO
  // request here: once folded into `setup.mcp` (resolveMemoryKnowledge), it
  // produces the existing `mcp` request above — do not duplicate it. T2/T3 =
  // runtime/authoring, no request.
  if (setup.memory?.guardrails?.length)
    demands.push({
      feature: 'memory:guardrails',
      source: `memory (${setup.memory.guardrails.length} guardrails)`,
    });
  return demands;
}

// ─── Setup composition (base ⊕ overlay, IR-SPEC §11bis) ──────────────────────
// Generalises agent inheritance (§6, §11) by ONE STEP: merges an OVERLAY setup
// (light, per project) onto a BASE setup (generic, reusable) → a composed
// `SetupRaw`. `compose` carries the collection grain ONLY
// (ADD / OVERRIDE REPLACE / INHERIT, §11bis.1); the finer grain — merging
// ONE section of an agent — remains 100 % `extends` (resolved DOWNSTREAM, on
// the merged `bases` pool, by `resolveSetupInheritance` — not re-invoked here).
// `composeSetups` does NOT RESOLVE `extends` and does NOT FOLD `memory.knowledge`:
// these two resolutions, already pure, run ONCE ONLY downstream on the
// composed result (canonical order §11bis.5 — removes the breakages (a) cross-
// setup refinement and (b) double knowledge fold). Pure: no I/O, computes in memory
// on two already-loaded `SetupRaw` (disk loading is CLI-only,
// `loadSetupRaw`, outside the core).

/**
 * Merges two collections indexed by a key (§11bis.2): **ADD** (new overlay
 * key); **OVERRIDE** — the overlay entry REPLACES the base entry with the same
 * key (mirrors the section REPLACE, §11bis.1). **WARN** (advisory,
 * §11bis.3) if the override is BYTE-IDENTICAL to the base (the overlay
 * redeclares the SAME entry: an override with no effect, never silent). The
 * structural comparison via `JSON.stringify` is safe here: every entity is a
 * pure data literal (no function, no circular reference) produced by the SAME
 * parser on both sides — identical content always yields the same key order.
 * Deterministically re-sorts BY key on output (idempotence: the order of the
 * input files never influences the output).
 */
function mergeByKey<T>(
  base: T[], overlay: T[], keyOf: (t: T) => string, kind: string,
): T[] {
  const map = new Map<string, T>();
  for (const item of base) map.set(keyOf(item), item);
  for (const item of overlay) {
    const key = keyOf(item);
    const prev = map.get(key);
    if (prev !== undefined && JSON.stringify(prev) === JSON.stringify(item)) {
      console.warn(
        `WARN: composition: ${kind} "${key}": the overlay redeclares an entry ` +
        `BYTE-IDENTICAL to the base → override has no effect (dead overlay entry, advisory).`,
      );
    }
    map.set(key, item);
  }
  return [...map.values()].sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
}

/**
 * `policy` (`ModelPolicy`, §11bis.2) — merged KEY BY KEY, never a REPLACE of
 * the whole block: the overlay `default_provider` wins if it is DECLARED
 * (otherwise the base is unchanged); `tiers`/`fallbacks`/`efforts` merge
 * provider by provider, tier by tier — the overlay key wins over a COMMON key,
 * the keys absent from the overlay are KEPT from the base, those new on the
 * overlay side are ADDED. `efforts` (§5.1) follows EXACTLY the same rule as
 * `fallbacks` (an optional table on both sides — absent if neither base nor
 * overlay declares one). An overlay WITHOUT a policy (loaded on the CLI side as
 * absent `tiers`/`fallbacks` and an undeclared `default_provider` — the "no
 * `model-policy.toml` on the overlay side" case) comes out of this merge equal
 * to the base, VERBATIM: each table merges with an empty side, so nothing changes.
 */
function mergePolicy(base: ModelPolicy, overlay: ModelPolicy): ModelPolicy {
  const tiers: ModelPolicy['tiers'] = {};
  const providers = new Set([...Object.keys(base.tiers ?? {}), ...Object.keys(overlay.tiers ?? {})]);
  for (const p of providers) tiers[p] = { ...(base.tiers?.[p] ?? {}), ...(overlay.tiers?.[p] ?? {}) };

  let fallbacks: ModelPolicy['fallbacks'];
  if (base.fallbacks || overlay.fallbacks) {
    fallbacks = {};
    const fbProviders = new Set([...Object.keys(base.fallbacks ?? {}), ...Object.keys(overlay.fallbacks ?? {})]);
    for (const p of fbProviders)
      fallbacks[p] = { ...(base.fallbacks?.[p] ?? {}), ...(overlay.fallbacks?.[p] ?? {}) };
  }

  let efforts: ModelPolicy['efforts'];
  if (base.efforts || overlay.efforts) {
    efforts = {};
    const effProviders = new Set([...Object.keys(base.efforts ?? {}), ...Object.keys(overlay.efforts ?? {})]);
    for (const p of effProviders)
      efforts[p] = { ...(base.efforts?.[p] ?? {}), ...(overlay.efforts?.[p] ?? {}) };
  }

  return {
    default_provider: overlay.default_provider ?? base.default_provider,
    tiers,
    ...(fallbacks ? { fallbacks } : {}),
    ...(efforts ? { efforts } : {}),
  };
}

/**
 * `memory` (§11bis.2) — optional on BOTH sides: `undefined ⊕ X = X`,
 * `X ⊕ undefined = X`, `undefined ⊕ undefined = undefined` (never an
 * error — see an absent `setup/memory/`, §8.3). If both sides are defined:
 * `guardrails` merge by `id` (same ADD/OVERRIDE semantics as the other
 * collections, including the byte-identical WARN); `knowledge` is a SINGLE
 * SLOT — the overlay REPLACES it if it declares one, otherwise the base is
 * INHERITED. The fold into `Setup.mcp` (`resolveMemoryKnowledge`) remains 100 %
 * DOWNSTREAM, once only, on the composed setup (removes breakage (b), the
 * double fold, §11bis.5).
 */
function mergeMemory(base?: Memory, overlay?: Memory): Memory | undefined {
  if (!base) return overlay;
  if (!overlay) return base;
  return {
    guardrails: mergeByKey(base.guardrails, overlay.guardrails, (g) => g.id, 'guardrail'),
    knowledge: overlay.knowledge ?? base.knowledge,
  };
}

/**
 * Composes an OVERLAY setup onto a BASE setup (§11bis) → a composed `SetupRaw`,
 * PURE (no I/O, no path). Merges EACH collection by its identity key —
 * `id`, EXCEPT `hookLibs`, indexed by `name` (§11bis.2) — including `bases`,
 * the MERGED `extends` pool on which the downstream resolution
 * (`resolveSetupInheritance`) resolves the cross-setup refinement (an overlay
 * agent may `extends: <base-of-the-base>`, breakage (a) of §11bis.5 removed).
 * `composeSetups` does NOT RESOLVE `extends` (the composed agents still carry
 * it as is) and does NOT FOLD `memory.knowledge` into `mcp` — the two
 * DOWNSTREAM resolutions, already pure (`resolveSetupInheritance` then
 * `resolveMemoryKnowledge`), take care of that, ONCE ONLY, on the result of
 * `composeSetups` (canonical order §11bis.5, steps 3-4).
 * Deterministic and idempotent: every output collection is re-sorted by
 * `mergeByKey`/`mergeMemory` — the disk read order on both sides never
 * influences the result; recomposing the result onto itself
 * (`composeSetups(composed, composed)`) changes nothing.
 */
export function composeSetups(base: SetupRaw, overlay: SetupRaw): SetupRaw {
  return {
    agents: mergeByKey(base.agents, overlay.agents, (a) => a.id, 'agent'),
    bases: mergeByKey(base.bases, overlay.bases, (a) => a.id, 'base'),
    commands: mergeByKey(base.commands, overlay.commands, (c) => c.id, 'command'),
    policy: mergePolicy(base.policy, overlay.policy),
    hooks: mergeByKey(base.hooks, overlay.hooks, (h) => h.id, 'hook'),
    hookLibs: mergeByKey(base.hookLibs, overlay.hookLibs, (l) => l.name, 'hookLib'),
    mcp: mergeByKey(base.mcp, overlay.mcp, (s) => s.id, 'MCP server'),
    pipelines: mergeByKey(base.pipelines, overlay.pipelines, (f) => f.id, 'pipeline'),
    memory: mergeMemory(base.memory, overlay.memory),
  };
}

// ─── Agent inheritance (build-time resolution, depth 1) ───────────────────────
// See IR-SPEC §6 and §11. Composes a CHILD (`extends: <base>`) onto a generic
// BASE to produce a FLAT agent. Pure, deterministic, idempotent.

interface BodyParts {
  preamble: string;
  order: string[];               // `## ` titles in order of appearance
  sections: Map<string, string>; // title (trimmed) → full block (heading included)
}

/**
 * Splits a body into a preamble + `## ` sections (identity = trimmed title).
 * Ignores the `## ` INSIDE a fenced code block: a fence line
 * (```` ``` ````, possibly indented by ≤3 spaces) toggles the state;
 * while the state is "inside a fence", no line is treated as a section
 * title, even if it looks like `## X`.
 */
function parseBody(body: string): BodyParts {
  const preamble: string[] = [];
  const order: string[] = [];
  const raw = new Map<string, string[]>();
  let cur: string | null = null;
  let inFence = false;
  for (const line of body.split('\n')) {
    if (/^\s{0,3}```/.test(line)) inFence = !inFence;
    if (!inFence && /^##\s+/.test(line)) {
      const title = line.trim();
      cur = title;
      if (!raw.has(title)) { order.push(title); raw.set(title, []); }
      raw.get(title)!.push(line);
    } else if (cur === null) {
      preamble.push(line);
    } else {
      raw.get(cur)!.push(line);
    }
  }
  const sections = new Map<string, string>();
  for (const [title, lines] of raw) sections.set(title, lines.join('\n').replace(/\s+$/, ''));
  return { preamble: preamble.join('\n').trim(), order, sections };
}

/**
 * Merges two bodies at the `## ` grain (§5.2):
 * child preamble REPLACES base (otherwise INHERIT); base section REPLACED if the child
 * overrides it, otherwise INHERIT; new child sections APPEND (child order).
 * Blocks separated by exactly one blank line (deterministic + idempotent).
 */
function mergeBody(baseBody: string, childBody: string): string {
  const base = parseBody(baseBody);
  const child = parseBody(childBody);
  const blocks: string[] = [];
  const preamble = child.preamble !== '' ? child.preamble : base.preamble;
  if (preamble !== '') blocks.push(preamble);
  const used = new Set<string>();
  for (const title of base.order) {
    used.add(title);
    blocks.push((child.sections.has(title) ? child.sections.get(title) : base.sections.get(title))!);
  }
  for (const title of child.order) {
    if (!used.has(title)) blocks.push(child.sections.get(title)!);
  }
  return blocks.join('\n\n');
}

/** `access` merge at key grain: the child keys overwrite the base keys. */
function mergeAccess(base?: Access, child?: Access): Access | undefined {
  if (!base && !child) return undefined;
  return { ...base, ...child };
}

/**
 * Composes a CHILD onto a BASE → a FLAT agent (§5.1 frontmatter, §5.2 body).
 * Frontmatter: the child wins key by key. Scalars (description) overwrite if
 * provided (non-empty); `tier: inherit` reuses the tier of the base; arrays
 * (capabilities, mcp) are REPLACED if provided by the child, otherwise
 * inherited; `access` merges key by key. `id`/`name` stay those of the child
 * (concrete agent). The `extends` directive is removed from the output.
 *
 * `capabilities`: tells "field absent on the child → inherits from the
 * base" apart from "explicit `capabilities: []` on the child → no tools, do NOT
 * inherit", through the `capabilitiesExplicit` bit set at parse time (a child without
 * `extends`, or parsed outside `parseAgent`, is treated as absent: inherits).
 *
 * `effort` (§5.1): SCALAR REPLACEMENT, not the `tier` rule — the child
 * wins AS SOON AS it declares the field (`!== undefined`), `inherit` INCLUDED.
 * This is what lets a child explicitly CANCEL an effort declared by the
 * base (`effort: inherit` on the child never "falls back" to the base effort —
 * `resolveEffort` then turns that `inherit` into the absence of an emitted
 * field). Absent on the child ⇒ inherits as is from the base (even `undefined`).
 */
export function resolveInheritance(child: Agent, base: Agent): Agent {
  return {
    id: child.id,
    name: child.name,
    description: child.description !== '' ? child.description : base.description,
    tier: child.tier !== 'inherit' ? child.tier : base.tier,
    effort: child.effort !== undefined ? child.effort : base.effort,
    capabilities: child.capabilitiesExplicit ? child.capabilities : base.capabilities,
    access: mergeAccess(base.access, child.access),
    mcp: child.mcp !== undefined ? child.mcp : base.mcp,
    body: mergeBody(base.body, child.body),
    // `extends`/`capabilitiesExplicit` absent: build-time bits, never emitted.
  };
}

/**
 * Resolves inheritance over a fleet: each agent with `extends` is composed onto
 * the matching base; the others pass through unchanged. Unknown base → error.
 * STRICT depth 1 (see `Agent.extends`): if the base itself declares
 * `extends` (a grandparent), it rejects with a clear error rather than
 * composing silently without the grandparent — transitive inheritance is not
 * supported; flatten the base onto its own parent before using it.
 */
export function resolveSetupInheritance(agents: Agent[], bases: Agent[]): Agent[] {
  const byId = new Map(bases.map((b) => [b.id, b]));
  return agents.map((a) => {
    if (!a.extends) return a;
    const base = byId.get(a.extends);
    if (!base) throw new Error(`agent "${a.id}": base "${a.extends}" not found (extends)`);
    if (base.extends) throw new Error(
      `agent "${a.id}": base "${base.id}" itself declares "extends: ${base.extends}" ` +
      `— transitive inheritance (depth > 1) is not supported; the grandparent would be ` +
      `composed silently. Flatten "${base.id}" onto "${base.extends}" before using it as a base.`,
    );
    return resolveInheritance(a, base);
  });
}
