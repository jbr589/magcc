---
title: IR-SPEC — canonical neutral format
statut: spec V0.1 (seed)
created: 2026-06-30
nature: SPECIFICATION
entrees: 00-doctrine.md · 01-concepts.md
---

# IR-SPEC — Canonical neutral format of an agentic setup

> Spec V0.1 (seed). Defines the *harness-neutral* **IR** (intermediate representation)
> from which an agentic setup is **compiled** to several backends:
> Claude Code (CLI), opencode, pi, Claude Agent SDK (local).
>
> Doctrine: **define once (the IR), emit for N harnesses.** The IR is modelled on no
> harness — opencode is one backend among others, on a par with
> `.claude/`: no harness is both the source AND a target (coupling
> neutralised, cf. [`00-doctrine.md`](00-doctrine.md) §3).

---

## 1. Mental model: a compiler

```
  AUTHORING (neutral IR)       RESOLUTION (build time)       EMISSION (backends)
  ──────────────────────       ───────────────────────       ───────────────────
  setup.toml                                                  .claude/   (Claude Code)
  agents/*.md      ─┐          [ inheritance  base ⊕ child ]  .opencode/ (opencode)
  commands/*.md     ├──────►   [ mapping  tier → model     ] ─► .pi/       (pi)
  hooks/*.toml      │          [ capability projection     ]   sdk/      (local Agent SDK)
  hooks/impl/*.mjs  │          [ parity check (idempot.)   ]   …          (others)
  mcp/*.toml        │
  bases/*.md       ─┘            = resolver + emitters
```

Three invariants borrowed from the compiler:

1. **Frontend → IR → backend.** The IR is the only source of truth. The outputs
   (`.claude/`, `.opencode/`, `.pi/`, `sdk/`) are **generated, never edited by hand**
   (a "generated file" header is mandatory).
2. **Resolution at build time, not at runtime.** Inheritance and model mapping
   are frozen at compilation (analogy: Jinja `{% extends %}` / Dockerfile `FROM`,
   **not** OOP with dynamic dispatch). Cf. §6 and §11bis.
3. **Deterministic, idempotent emission.** Re-emitting = 0 diff. A parity test
   diffs the regenerated outputs against the commit (anti-drift guard).

---

## 2. Design principles

| # | Principle | Concrete consequence |
|---|---|---|
| P1 | **Strict neutrality** | No IR field carries the name of a harness. `tier` (not `model: opus`), `capabilities` (not `tools: [Bash]`), `access` (not opencode's `permissions:`). |
| P2 | **Explicit loss** | Each backend declares what it **cannot** emit (cf. §9). A silent loss is a bug; a documented loss + `WARN` is a contract. |
| P3 | **One concern, one source** | A hook's *logic* lives exactly once (`hooks/impl/<id>.mjs`). The backends generate **thin wrappers** around it. |
| P4 | **Neutral vocabulary + mapping tables** | `capabilities`, `events`, `tier` are neutral enumerations translated by each emitter (§5–§8). |
| P5 | **Bounded meta** | The generator *proposes*, a human step *disposes*. Parity + review keep control. |
| P6 | **Everything is degradable** | A backend can be removed (`--without sdk`) without breaking the others. |

---

## 3. IR tree (the "source project")

```
setup/
  model-policy.toml       # tier → concrete model, per provider (+ fallbacks)
                          # (setup.toml root manifest: **V2 roadmap**, not emitted in V1)
  agents/                 # the fleet (may `extends: <base>`)
    agent-id.md
  commands/               # slash commands / skills
    command-id.md
  hooks/
    hook-id.toml          # declaration (event, match, contract)
    impl/
      hook-id.mjs         # THE canonical logic (Node), shared
  mcp/                    # (V2) MCP servers — **V2 roadmap**, not defined in V1
    mcp-id.toml
  memory/                 # tiered memory (step 2) — see §8.3
    guardrails/           # T1: one atomic rule per file
      guardrail-id.md
    knowledge.toml        # T4: knowledge MCP server, folded back into Setup.mcp
  pipeline/               # (V2) orchestration pipelines — see §10
    pipeline-id.toml
```

---

## 4. `setup.toml` entity (root manifest — V2 roadmap)

**V1: a choice not to emit `setup.toml`.** The root manifest (identity, targets,
provider binding) is a key concept of the compiler; in V1 the two targets
(**Claude Code + opencode**) were wired in rather than declared — since the addition of
`pi` as a 3rd target, the **three** current emitters (`claude-code`,
`opencode`, `pi`) are hard-wired in `EMITTERS` (`packages/cli/src/project.ts`), on a
par with the two original ones. The syntax below remains specified for V2
planning (explicit declaration); it is not consumed today.

```toml
[setup]
id          = "mon-projet"
description  = "Agentic orchestration fleet"
ir_version  = "0.1"

# Backends to emit. Order does not matter; each has its emitter.
# targets = ["claude-code", "opencode", "pi", "agent-sdk"]   # — V2
# NB: the composition subset (§11bis.4) already consumes `targets`, but under
# `[emit]` — if full V2 materialises this sketch, reconcile the two locations.

# Default provider → resolves tiers via model-policy.toml.
# A backend may override it (e.g. SDK always anthropic).
[binding]
default_provider = "github-copilot"

[binding.overrides]
agent-sdk = "anthropic"     # the local SDK calls the anthropic API directly
```

> **Materialised subset (composition).** A strict **subset** of this
> manifest is **consumed** (never emitted) to compose a base setup with a
> project overlay and emit to a decoupled directory: `[setup] extends`,
> `[emit] out`, `[emit] targets`. Grammar, per-entity semantics, collision table and
> **canonical order of the composed pipeline**: **§11bis**. The rest
> (`id`, `description`, `ir_version`, `[binding]`/`overrides`) remains V2 roadmap,
> not consumed.

---

## 5. Model: the tier resolves a (model, effort) pair — never a model id in the IR

The IR names **no concrete model**. An agent or a command declares a `tier` — and,
optionally, an `effort` (§5.1) — then `model-policy.toml` resolves both, per
provider, at build time: the tier therefore no longer resolves to a **model alone**, but to a
**(model, effort) pair**.

```toml
# model-policy.toml — example policy (the ids' values are perishable:
# they live in this one file, never in the IR).
[tiers.anthropic]
fast     = "claude-haiku-5-5"
standard = "claude-sonnet-5-5"
deep     = "claude-opus-5-5"
apex     = "claude-fable-5-2"

[efforts.anthropic]
# `fast` deliberately ABSENT → no field emitted (inherits from the session).
# Haiku 4.5 rejected the parameter; Haiku 5.5 accepts it (low→max, default
# medium) — setting it would be a behaviour change to decide on, not a
# simple id bump. ⚠️ Opus 5.5 defaults to `medium` (Opus 5: `high`): the
# `deep = "high"` below is now load-bearing, not redundant.
standard = "medium"
deep     = "high"
apex     = "xhigh"

# github-copilot provider (used by the opencode emitter when the policy declares NO `[tiers.openai]`
# table; a policy that declares `[tiers.openai]` — bare ids, the emitter prefixes `openai/` — is
# resolved against `openai` instead): NO opus available.
[tiers.github-copilot]
fast     = "github-copilot/claude-haiku-4.5"
standard = "github-copilot/claude-sonnet-4.5"

[fallbacks.github-copilot]
deep = "standard"
apex = "deep"

# deepseek provider (used by the pi emitter): only 2 models → no
# 3rd rung for "deep", hence the fallback below.
[tiers.deepseek]
fast     = "deepseek-v4-flash"
standard = "deepseek-v4-pro"

[fallbacks.deepseek]
deep = "standard"
apex = "deep"

[efforts.deepseek]
standard = "high"
deep     = "xhigh"
```

| IR `tier` | Meaning (relative cost) | Claude Code (`model:`) | opencode (`model:`) | pi (`model:`) | Agent SDK (`model`) | Default effort |
|---|---|---|---|---|---|---|
| `fast` | 0.33× — bounded reads, trivial edits | alias `haiku` | `provider/haiku…` | `deepseek-v4-flash` | full id `claude-haiku-5-5` | *(absent — inherits from the session)* |
| `standard` | 1× — default (bug/feature/review) | alias `sonnet` | `provider/sonnet…` | `deepseek-v4-pro` | `claude-sonnet-5-5` | `medium` |
| `deep` | 3× — plan, architecture, multi-layer debugging | alias `opus` | `provider/opus…` | `deepseek-v4-pro` (falls back to `standard` + `WARN` — only 2 models at this provider) | `claude-opus-5-5` | `high` |
| `apex` | 9× — the most expensive rung, reserved for very high-stakes tasks | alias `fable` | falls back to `provider/sonnet…` + `WARN` (chain `apex → deep`, `deep` absent at this provider → generic safety net `standard`) | `deepseek-v4-pro` (fallback + `WARN`, same mechanism as `deep`) | full id `claude-fable-5-1` | `xhigh` |
| `inherit` | inherits from the session | *field omitted* | `inherit` | *field omitted* | *field omitted* | *(no default — cf. §5.1)* |

> **Fidelity note (model)**: Claude Code accepts an alias **or** a full id **or** omission
> (= inherit). opencode requires `provider/model`. pi accepts the full model id of the
> provider actually authenticated on the local installation (`PROVIDER = 'deepseek'`,
> cf. `packages/emitter-pi/src/index.ts` — an orchestration decision; `openrouter`
> documented as an alternative) or omission (= inherit). The SDK requires the full id (or
> `{id, speed:"fast"}` for fast mode). The IR deals with none of these details:
> the tier is enough, the emitter translates.

### 5.1 Reasoning effort (`Effort`)

**Closed** vocabulary: `low | medium | high | xhigh | max | inherit`
(`packages/core/src/ir-types.ts`, guard `isValidEffort`). Exactly like `tier`, it is
**neither a harness name nor a concrete model id** — a neutral token, translated by
each emitter (principle P1). A value outside the table (agent/command frontmatter,
or a leaf of `[efforts.<provider>]`) is **WARN + dropped** at parse time
(`validateOptionalEffort`, `validateEfforts`), never silently cast — same discipline
as `tier`/`capabilities`/`severity`.

| Target | How effort is rendered |
|---|---|
| Claude Code | native `effort:` frontmatter field — **agent and command** |
| opencode | **not expressible**: no neutral effort field on the opencode side; its unknown keys go to provider-specific *model options* → explicit loss (`WARN`, `effort` token absent from its `capabilities()`) |
| pi | extended `thinking:` frontmatter (our `.pi/extensions/magcc-subagents` extension, a field outside the official format) → `--thinking <level>` when spawning `pi -p` — **agent only**: pi's vocabulary (`off\|minimal\|low\|medium\|high\|xhigh\|max`) is a strict superset of the IR's ⇒ identity mapping, no loss. **On a command, no carrier** (a pi prompt template is pure text expansion) → dedicated permanent `WARN` (`warnCommandUnsupportedFields`), distinct from the generic lossy computation |
| local Agent SDK | `output_config.effort` |

**Precedence** (`resolveEffort`, `packages/core/src/resolve.ts`): the `effort` field
**declared** on the entity (agent/command) always wins; failing that, the policy default
`[efforts.<provider>][tier]` (resolved by following the same fallback chain as `resolveModel`
for the ONLY `fallbacks` step — the direct tier, otherwise its `fallbacks` fallback tier if it
has an effort itself — **and nothing more**); failing that, **nothing is emitted**.

**Non-transitivity of the fallback (`fallbacks`)**: the fallback chain is **not transitive**:
`resolveModel` makes exactly one `fallbacks[provider][tier]` hop, then falls back to the
generic safety net `tiers['standard']` — a chain declared `apex → deep → standard` at
a provider without a `deep` model therefore yields **the same value** as a transitive walk, which
makes transitivity (and its cycle detection) unnecessary. `resolveEffort` makes the same
single hop **without** a final safety net (a deliberate divergence: a model is mandatory, an
effort is not) and is **not coupled** to the tier actually selected by `resolveModel` — hence,
at `deepseek`, an `apex` that yields the model of `standard` and the effort of `deep`
(`xhigh`); this is not a regression of `apex` but the behaviour already produced by the
`deep` tier at this provider (a `deep` agent yields `model: deepseek-v4-pro` +
`thinking: xhigh` on pi), and coupling them would change this existing rendering across the
whole pi fleet.

**Deliberate divergence from `resolveModel`**: `[efforts.<provider>]` is a deliberately
**partial** table — a missing entry means "no effort for this tier",
never "that of `standard`". `resolveModel`, for its part, unconditionally falls back to
`standard` as a last resort — but this final fallback exists only because a **model
is mandatory** (one is always needed, so a last resort is legitimate), which
an effort is **not** (the absence of an effort is a perfectly valid outcome).
Pasting `resolveModel`'s catch-all here **was the bug**: it leaked the effort
of `standard` to a tier absent from the table (e.g. `fast`) whenever the latter had
no entry of its own.

The `inherit` token carries semantics **specific to `Effort`**, distinct from
`Tier: 'inherit'` (which invalidates any model pin): "emit no `effort` field,
inherit from the session". An entity that declares `effort: inherit` thus explicitly
**cancels** the policy default — it is the canceller, symmetrical to declaring
a concrete value. `tier: inherit` (no model pin) itself has **no** default
effort, unless declared explicitly on the entity.

> **Fidelity note (effort)**: the Claude Code emitter does **not** use the policy to
> resolve the *model* (it emits the short alias `haiku|sonnet|opus|fable`, cf. `alias()`
> above, independent of `model-policy.toml`) — but it **needs** the policy to
> resolve the *effort*, lacking an equivalent alias: it keys `resolveEffort` on
> `setup.policy.default_provider`.

**No effort value is an eternal fact.** That a given model accepts a given effort
token (and which one) is knowledge as perishable as the model's name
itself — providers rename and redefine their parameters. This
knowledge therefore lives in the one file whose role it already is, `model-policy.toml`
(`[efforts.<provider>]` table), never hard-coded in the IR or in an emitter.

---

## 6. `agent` entity (`agents/<id>.md`)

Neutral frontmatter + Markdown body = system prompt.

```markdown
---
id: reviewer                 # stable slug (kebab, ENTITY_ID_RE — see below) — identity key
name: "Reviewer"             # display name
description: "Read-only review: structured grid, severities, confidentiality."
extends: ~                   # inheritance (cf. §11); ~ = no base
tier: standard               # neutral model selector (§5)
capabilities: [read, search] # allowlist of neutral capabilities (§6.1)
access:                      # neutral permission intents (§6.2)
  read:  ["**"]
  write: []                  # [] = deny everything → read-only agent
  edit:  []
mcp: [knowledge]             # references to declared MCP servers (§8)
---

You are a **strictly read-only** review agent. You produce a structured
review (blocking/major/minor severities), you never modify a file…
```

> **Entity ids (closed vocabulary).** The `id` of an agent (and of a base), a command, a hook,
> an MCP server (including `knowledge`) or a guardrail must be a **string** matching
> `ENTITY_ID_RE = /^[a-z0-9][a-z0-9._-]*$/` (lowercase letters, digits, `.`, `_`, `-`; first
> character a letter or digit), as tested by `isValidEntityId(id: unknown)`; `ENTITY_ID_RE`,
> `isValidEntityId` and `InvalidEntityIdError` are exported by `@jbr589/core`. An id ends up in
> emitted file paths, in a shell command line and in a JavaScript identifier, so a path
> separator, a leading dot, a space or a non-string value (a YAML number is never coerced) is
> refused. A declared `id` outside the vocabulary produces a `WARN` and **falls back to the
> id derived from the file name** (`fallbackId`) when that one is valid. When the fallback is
> invalid too, the pure `parse*` function **throws `InvalidEntityIdError`** instead of
> returning an entity (a direct caller of the core never emits an invalid id); each loader of
> the CLI catches that error, emits a `WARN` and **drops the entity** before any read derived
> from the id. Pipelines are unchanged. As a last barrier, the CLI refuses any emitted path
> that resolves outside the output folder (`resolveOutputPath(outBase, relPath)`: an absolute
> path or a leading `..` is a hard error), for the write of `build`, the read of `check` and
> the `rm` of `--prune`. Symbolic links are not followed (a `.claude/` linked elsewhere is a
> legitimate layout).

### 6.1 Neutral capability vocabulary → tool names per backend

| IR `capability` | Claude Code (`tools:`) | opencode | pi (`tools:`) | local Agent SDK |
|---|---|---|---|---|
| `read` | `Read` | `read` | `read` | native `read` tool |
| `write` | `Write` | `write` | `write` | `write` |
| `edit` | `Edit` | `edit` | `edit` | `edit` |
| `shell` | `Bash` | `bash` | `bash` | `bash` (local SDK) — **absent from the managed API** |
| `search` | `Grep`, `Glob` | `grep`, `glob` | `grep`, `find` | `grep`, `glob` |
| `web` | `WebFetch`, `WebSearch` | (depends on config) | *(absent — pi has no native web tool, a deliberately minimal core)* | `web_search` |
| `mcp:<id>` | `mcp__<id>__*` | server's tools | *(absent — pi has no MCP in V1, cf. §8.2)* | MCP toolset |

> **Validation (P2, implemented).** The vocabulary is **closed**: a capability outside the
> table (typo `serach`, unknown form) is **dropped at parse time** with a `WARN` — never
> again a malformed `tools:`/`allowed-tools:` (a trailing `undefined` entry). The
> `mcp:<id>` form is translated to `mcp__<id>__*` on the Claude Code side. On the opencode side, the
> `capabilities` allowlist is **not** rendered as such → `WARN` at build time (`capabilities` token
> absent from its `capabilities()`): a **read-only** agent is denied the shell, search and web tools it
> does not name (§6.2), MCP and plugin tools stay open, and a command loses it. On the pi side, `tools:` is emitted only
> for a **read-only** agent (same rule as Claude Code, §6.2); a `web`
> or `mcp:<id>` capability is silently absent from the rendered allowlist (no pi
> carrier, and never an `undefined` token that would pollute it). The agent field `mcp: [<id>]`
> (§6, binding to a server) is consumed by **no** emitter → `WARN`
> (`agent:mcp-binding` token, absent from all three `capabilities()`).

### 6.2 `access` (permissions) — the key asymmetry between backends

opencode has **native per-agent permissions**. Neither Claude Code nor the SDK has
a *declarative per-subagent* equivalent. IR mapping:

| `access` case | opencode | Claude Code | pi | Agent SDK |
|---|---|---|---|---|
| `write/edit: []` (read-only) | `permission:` denies `write`, `edit`, the shell, search and web tools the `capabilities` do not name, and the tools that act on their own (subagents, scheduled commands, Code Mode, worktrees, sessions, browser, classification, media generation, experimental artifacts and machines). Skills, questions, MCP and plugin tools stay open. **Denials only**, unless `read` is scoped: an agent's rules come after the user's own, so an `allow` would lift a denial the user configured. No usable capability → floored to `read` + `WARN` | **recoverable**: `Write`/`Edit` are omitted from `tools:` (**Bash kept**) → the agent *cannot* write, but keeps `git diff`/grep for reading | **recoverable**, same pattern as Claude Code: `tools:` omits `write`/`edit` (**`bash` kept**) | `permission_policy` per toolset (partial); or restricted tool allowlist |
| fine scoping (`edit: ["docs/**"]`) | native map `permission: { edit: { "*": deny, "docs/**": allow } }`, on the **editing tools only**: the shell and the subagents are not limited by it → `WARN`. `write` and `edit` are one action in opencode 2.x: two different lists are reduced to their common patterns + `WARN`. The patterns are `allow` rules: inside the scope they lift the user's own denials. A pattern that starts with `*` is kept inside the project. A `read` scope binds the read tool only (`WARN`: searching is not limited) and denies the `.env` files, unless a pattern that does not start with a wildcard names them | **loss**: no per-agent path scope → `WARN` + global `path-guard` hook fallback. **NO** `tools:` (full access, degraded) | **loss**: the `pi -p` spawn has no path-scope option → dedicated `WARN` + same V-next mitigation (global `path-guard` hook) | same loss → policy/hook |
| `write: ["**"]` (permissive) | (block omitted = allow by default) | no `tools:` (all tools) | no `tools:` (all tools) | full toolset |

> Central insight (validated by dogfooding): **the "read-only" case can be
> reconstructed on Claude Code via the `tools:` allowlist** — **Write/Edit** are removed,
> **but Bash is kept** (a read-only agent needs it for `git diff`/`git log`).
> `tools:` is emitted **only** to restrict (read-only); an agent with full access
> or fine scope emits **no** `tools:` (all tools). Fine path scoping is
> intrinsically opencode-only on the *write* side → degraded to a global `path-guard` hook +
> `WARN`. Note: on the opencode side, the fine scope covers creation (`write`) and edition, but not
> what the shell or a subagent writes. This is a **documented** loss (P2).
> **pi** takes exactly the Claude Code pattern (fallback `tools:` allowlist, never a
> native path scope) — but the stakes are more structural there: pi has **no** native
> permission system, so the emitted hooks (§7) remain the **only** real safety net for a
> scope that `access` cannot express natively.

> **Declaring a read-only agent.** An agent is read-only only when **both** `write: []` **and**
> `edit: []` are declared. A key left undeclared never restricts anything, so `access: { read:
> ["**"] }` alone does **not** make an agent read-only: writes stay allowed on every target. To
> catch this mistake, the build and `check` print a `WARN` for any resolved agent (after `extends`
> and composition) whose `access` is declared, grants no write right (no non-empty list under
> `write` or `edit`) and leaves `write` and/or `edit` undeclared; the message names the missing
> key(s). A fine-grained scope (`write: ["docs/**"]`) never triggers it, and neither does an agent
> that inherits `write: []`/`edit: []` from its base. The lint is advisory (output and exit code are
> unchanged) and is not a `capabilities()` token. Malformed values are never cast silently: an
> `access` that is not a mapping, or a `read`/`write`/`edit` key that is not a list of strings, is
> dropped at parse time with a `WARN`, and a dropped key counts as undeclared.

---

## 7. `hook` entity (`hooks/<id>.toml` + `hooks/impl/<id>.mjs`)

The declaration is neutral; the logic lives exactly once in Node (P3).

```toml
# hooks/check-encoding.toml
id          = "check-encoding"
description  = "Refuses writes to sensitive files without a traced ack."
event       = "pre-tool"          # neutral event vocabulary (§7.1)
match       = ["write", "edit"]   # neutral tool selectors
impl        = "impl/check-encoding.mjs"
contract    = "block-on-exit-2"   # 0 = allows, 2 = blocks (stderr reported back)
on_failure  = "block"             # optional: a hook that cannot run blocks too (guards only)
```

`on_failure` has a closed vocabulary, `block` (any other value is dropped with a `WARN`). Without it,
on Claude Code, a hook that gives no verdict (missing script, crash, timeout) lets the action through. Keep it for the
hooks that guard something: on a sensor, a failure would block the work for nothing. Claude Code
renders it as `"onFailure": "block"` (2.1.295 or later) and can block only `pre-tool` and
`prompt-submit`; on another event the build warns. opencode and pi do not render it → `WARN`
(`hook:on-failure-block` token).

### 7.1 Neutral event vocabulary → backend events

| IR `event` | Claude Code | opencode (plugin) | pi (extension) | local Agent SDK |
|---|---|---|---|---|
| `session-start` | `SessionStart` | bus event `session.created` | `session_start` | `SessionStart` hook |
| `prompt-submit` | `UserPromptSubmit` | session `prompt` hook | `before_agent_start` | `UserPromptSubmit` hook |
| `pre-tool` | `PreToolUse` (+ `matcher`) | tool `execute.before` hook | `tool_call` | `PreToolUse` hook |
| `post-tool` | `PostToolUse` | tool `execute.after` hook | `tool_result` | `PostToolUse` hook |
| `stop` | `Stop` | — | `agent_settled` | `Stop` hook |
| `session-end` | `SessionEnd` | — | `session_shutdown` | `SessionEnd` hook |

> **Validation (P2, implemented).** An `event` outside the vocabulary **falls back to
> `pre-tool` at parse time** with a `WARN` (never a hook that vanishes from `settings.json`
> nor an opencode `"undefined"` key). An event marked `—` (unsupported, e.g. `stop` or
> `session-end` on opencode) is **skipped at emission + `WARN` at build time** (`event:stop` /
> `event:session-end` token absent from its `capabilities()`) — it is **not** plugged
> into the bus's generic key. On the pi side, all **six** neutral events have a native
> carrier (no `—`, the 6 `event:*` tokens are declared) — but the **blocking power
> varies per event**, invisible from `capabilities()` alone (measured,
> `packages/emitter-pi/src/hooks.ts`): **only `pre-tool` (`tool_call`) actually
> consults a blocking return** (`{block:true, reason}`); `post-tool` (`tool_result`)
> patches `isError`/`content` (the action has already happened, nothing to block);
> `prompt-submit` (`before_agent_start`) renders a `message` that is **visible but non-blocking**
> (no `block` field in its return type); `session-start`/`stop`/`session-end`
> have **no** blocking lever — the wrapper `throw`s (caught as a non-fatal
> `ExtensionError`, logged) for lack of anything better. A `targets: ["pi"]` hook on one of these last five
> events that **counts on** an effective block targets the wrong harness.

For tool events, `match` accepts the base tool selectors `read`, `write`, `edit`,
`shell`, `search`, `web`, and the hook-only selectors `ask-user`, `enter-worktree`,
`invoke-skill`, `launch-agent`. A native name or regex is not a selector.
Unknown values are dropped with a `WARN`. An absent or empty list matches all tools;
a malformed list or a nonempty list with no valid selector skips the hook.
Hook-only selectors do not grant permissions. Each requests `hook:match:<selector>`;
a target without that token in `capabilities()` skips the hook and warns at build time.

**Note on Hook neutrality**: the `targets` field (list of harness ids, e.g.
`targets = ["claude-code"]`) is a first-class declarative syntax — parsed
from the TOML (`packages/core/src/parse.ts`: `Hook.targets`, read at parse time) and used
by hooks that are intrinsically target-specific. Each emitter consumes this field
via an applicability predicate (`!h.targets || h.targets.includes('<emitter-id>')`). It
nonetheless remains a **deliberate breach of the IR's strict neutrality** (principle
P1): a concrete harness id lives in the `setup/` sources. Accepted for hooks
that are intrinsically target-specific; **tracked** debt, to be reassessed if a second
harness gains targeted hooks (alternative: infer applicability from the `event`s
supported by each target).
>
> **Reassessed (measured on pi)**: `pi` is that second harness — `session-start`/`session-end`
> hooks open up to it (`targets = ["claude-code", "pi"]`), the
> other hooks with `targets` remain claude-only. **The alternative "infer from the supported
> `event`s" does not hold**: pi *natively* supports `post-tool` and
> `pre-tool`, but some hooks stay closed for reasons **independent of
> event support** — the capitalisation of the tool names that a hook body
> filters on (e.g. `Bash`, specific to Claude Code), a stdout channel never read by the wrapper,
> and the structural absence of a "Skill" tool to match. `targets` therefore remains the
> right field: inference by `event` would have wrongly opened these hooks.

**Cross-reference — declared coupling.** A hook may also carry
`requires = ["<kind>:<id>", …]`: the declaration of a runtime coupling invisible from the
structural fields (e.g. a guard hook that is only unblocked via the marker of
its detectors), validated at parse time (WARN + drops) and checked for `targets` consistency
on every `build`/`check`. Full specification: **§10bis** (field: 10bis.3;
"hard dependency" semantics: 10bis.3; consistency WARN: 10bis.4).

**Cross-reference — pi trust.** The effective loading of a pi **project** extension (hence of any
`targets: ["pi"]` hook) is conditional on the project's trust on the pi side (detail: §7.2). Position taken:
make this fail-open **visible** rather than work around it — the compiler neither emits nor
forces trust; any mitigation (outside the IR) and the residual risk are accepted.

### 7.2 Emission per backend (one Node body, four wrappers)

- **Claude Code**: `hooks` entry in `settings.json` (`type:"command"`,
  `matcher` derived from `match`, `command` → `node impl/check-encoding.mjs`) + copy
  of the `.mjs`. Native contract: `exit 2` blocks, `stderr` is reported back.
- **opencode**: already hosts Node in process → a thin `.js` plugin **imports
  `evaluate`** from the canonical `.mjs` (no spawn), builds the `payload`,
  and `throw`s `message || reason` if `block` (falling back to a default text naming the hook, so an empty message never yields an empty error).
  The plugin is in the opencode 2.x module format (checked on opencode 2.5.1): a `default` export
  `{ id: "magcc-<hook id>", setup(ctx) }`, where `setup` registers the hook on the plugin context
  (a module without that default export is refused by opencode 2.x and its hooks never run; the
  1.x shape is not emitted). It is not listed in `opencode.json`: opencode discovers
  `.opencode/plugins/*.js` itself, and `opencode.json` is emitted only for MCP servers. For the tool
  events the hook is `ctx.tool.hook("execute.before")` (`pre-tool`) or `ctx.tool.hook("execute.after")`
  (`post-tool`); the event carries `tool`, `input` (the tool arguments, before and after the call),
  and `sessionID`. The wrapper filters on the matched tools and passes the body the **complete tool
  arguments** as `tool_input`, with `file_path` added when the tool names one (`file_path` or
  `filePath`), plus `tool_name` and `session_id`; there is no `file_path` filter, so a hook on the
  shell tool sees the command (the shell tool is named `shell` and takes `command`, `workdir` and
  `timeout`; a hook matching `shell` is also matched against `bash`). A throw rejects the tool call
  and the model sees the message. `prompt-submit` is `ctx.session.hook("prompt")` (the body gets
  `prompt`, the text, and `session_id`; a throw rejects the prompt). `session-start` subscribes to
  `session.created` on the event bus (`ctx.event.subscribe`); a bus event cannot be refused, so a
  `block` verdict is reported on stderr instead of thrown.
- **pi**: one thin TS extension per hook (`.pi/extensions/<id>/index.ts`) that
  **spawns `node`** on the canonical `.mjs` copied alongside it under
  `.pi/magcc-hooks/<id>.mjs` (+ `.pi/magcc-hooks/lib/<name>` for the `hookLibs`),
  same pattern as Claude Code — no in-process import as with opencode. **Never
  `.pi/hooks/`**: that name is reserved by pi itself (old extension system,
  moved to `.pi/extensions/`) — an existing `.pi/hooks/` directory triggers a blocking
  deprecation warning ("Press any key to continue...") at every
  TUI launch, measured on a real pi. JSON on stdin,
  `stderr`/exit code collected. Same `exit 2 → blocks` contract (ADR-003,
  re-proven in a real run), but **the blocking lever actually
  consulted depends on the event** (§7.1): only `pre-tool`
  returns `{block:true, reason}`; the other five events use the strongest
  signal actually available (`isError`, visible `message`, or `throw`),
  never a block. **Loading conditional on trust**: `.pi/extensions/`
  is loaded only after `/trust`/`--approve` — without trust, **no** pi hook
  runs (a silent fail-open measured in the spike — pi having no
  permission system, this is the most sensitive point of this target).
- **local Agent SDK**: generates a programmatic hook callback
  (`hooks: { PreToolUse: [...] }` on the `query()` side) that **imports** the same `.mjs`
  (`evaluate(payload)`) and maps its verdict onto the blocking value.
- **Managed API (variant)**: **no hooks** → the emitter emits a `WARN` and skips,
  or suggests porting the guardrail to a custom tool. Documented total loss.

### 7.3 Contract of the `.mjs` body

opencode cannot load a hook whose body does not export `evaluate`, and says so only in its log: the
build warns when it sees no such export in the text of the body.

The `impl/<id>.mjs` file is an ES module **with no external dependency** (no bash,
no `jq`, no coreutils) that exposes two exports:

- `evaluate(payload)` — **no stream I/O** (never stdin/stdout/stderr/exit —
  that stays in `main()`); **may read/write its state on disk** (e.g. a
  session marker: reading mtime, writing) — deterministic
  for a given `(payload, disk state)` pair. `payload` is the JSON received from the
  harness (`{ tool_input?, prompt?, session_id?, ... }` depending on `event`). Returns
  `{ block: false }` or `{ block: true, message: string }`. The contract field is `message`;
  the opencode wrapper also tolerates `reason` (it reads `message || reason`).
- `main()` — reads **stdin** (JSON), calls `evaluate`, then: if `block`, writes
  `message` to `stderr` and `process.exit(2)`; otherwise `process.exit(0)`. The only
  function to do **stream** I/O (stdin/stderr/exit) — it isolates
  `evaluate`, which stays testable without mocking streams (stdin/stdout/process.exit).

Self-execution in CLI mode via the **Bun- and Node-portable** idiom (not
`import.meta.main`, which is Bun-specific):

```js
import { fileURLToPath } from 'node:url';
if (process.argv[1] === fileURLToPath(import.meta.url)) main();
```

A target that already hosts a Node runtime in process (opencode) **imports
`evaluate`** directly — it never calls `main()` nor spawns a
subprocess: the blocking contract there becomes a `throw` on `v.block`.

---

## 8. `command` entity and `mcp` entity

### 8.1 `command` (`commands/<id>.md`)

```markdown
---
id: draft-plan
description: "Generates a plan from a ticket."
tier: deep                 # optional model pin
capabilities: [read, write]
args:                      # typed, named, ordered arguments (neutral)
  - { name: ticket, required: true }
  - { name: scope,  required: false, default: "module" }
---

Read the ticket {{ticket}} and produce a plan for the scope {{scope}}…
```

| | Claude Code | opencode | pi | Agent SDK |
|---|---|---|---|---|
| File | `.claude/commands/draft-plan.md` (or skill) | `.opencode/command/draft-plan.md` | `.pi/prompts/draft-plan.md` | skill reference / function |
| Args | `$1`,`$2` / `$ARGUMENTS`; `{{x}}`→positional | `$1`,`$2` / `$ARGUMENTS` (same) | `$1`,`$2` / `$ARGUMENTS` (same shared syntax); native `argument-hint` in the frontmatter | injected into the prompt |
| an arg's `default` | **loss** (no syntax) → `WARN` | **loss** (no syntax) → `WARN` | **rendered natively** — the only lossless target: `${1:-default}` / `${ARGUMENTS:-default}` (shell-style parameter substitution, checked in pi's prompt template documentation) | handled in code |

> **pi note.** `tier`/`effort`/`capabilities` on a **command** have no carrier
> on the pi side: a `.pi/prompts/<id>.md` prompt template remains pure text expansion
> (unlike **agents**, §6, where all three are rendered via the `pi -p` spawn) →
> dedicated permanent `WARN` (`warnCommandUnsupportedFields`,
> `packages/emitter-pi/src/index.ts`) if one of these fields is declared on a command.
>
> **Cross-target fidelity note — today's date.** Claude Code injects the current date
> into the system prompt; pi does not, and a `.pi/prompts/<id>.md` prompt template is
> only a shell-style text expansion (`$1`, `$ARGUMENTS`, `${n:-default}`) — no
> date variable, no shell substitution (checked in pi's prompt template
> documentation). Doctrinal consequence: **any neutral command body that
> needs today's date must obtain it explicitly** (e.g. call `date +%F`),
> never assume it is supplied by the harness: otherwise, a command that writes a creation
> date (`created:`) has the model invent it on a target that does not inject it.
> This note changes no cell of the §11 matrix (no `capabilities()` token,
> no new `WARN`).
>
> **Transcription residue.** Even with an explicit `date +%F` before writing, a model can
> mistranscribe the correct value (copied with a one-day offset). Remedy: a **post-write
> re-read** in the neutral command body (compare the written date, character for character,
> with the output of `date +%F`, and correct any discrepancy on the spot). A mechanical gate on
> the structural validity of the frontmatter **does not catch** a **plausible past** date: an
> offset of one day is indistinguishable from content genuinely captured the day before; only
> the re-read covers this case. This rule changes no cell of the §11 matrix.

### 8.2 `mcp` (`mcp/<id>.toml`)

```toml
id        = "knowledge"
transport = "stdio"                       # stdio | http
command   = ["python3", "mcp/knowledge/server.py"]   # if stdio
# url     = "https://…/sse"               # if http
[env]
KEY = "$KEY"
```

| transport | Claude Code | opencode | pi | local Agent SDK | Managed API |
|---|---|---|---|---|---|
| `stdio` | `.mcp.json` `mcpServers` ✅ | `opencode.json` `mcp` ✅ | ❌ (absent in V1, `WARN`) | ✅ | ❌ (url only) → `WARN` |
| `http` | ✅ | ✅ | ❌ (absent in V1, `WARN`) | ✅ | ✅ |

> **pi has no MCP in V1** (found in the spike, not investigated further): the `mcp` token is absent from its `capabilities()`, a systematic
> `WARN` whenever a setup declares an MCP server for this target.

### 8.3 `memory` entity (tiered memory)

Tiered memory (T1→T4 model, [`MEMORY-TIERS.md`](MEMORY-TIERS.md)) becomes a
**compilable** artefact at step 2. Only **two** tiers produce an emission:
**T1 Guardrails** (always-loaded rules — the heart of the entity, a new emitter
capability) and **T4 Knowledge** (**wired-in** MCP server, thin emission). **T2** (active
context) and **T3** (plans & ideas) remain **runtime / authoring** — "emitted vs
runtime" table in [`MEMORY-TIERS.md`](MEMORY-TIERS.md) §7.

**(a) Tree** `setup/memory/`:

```
setup/
  memory/
    guardrails/           # T1 — one atomic rule per file
      <id>.md             #      (neutral frontmatter + body = the rule)
    knowledge.toml        # T4 — McpServer declaration, folded back into Setup.mcp (option A)
```

Memory is **optional**: `setup/memory/` absent ⇒ no `memory` entity, no
memory output (never an error).

**(b) T1 guardrail** (`guardrails/<id>.md`) — minimal neutral frontmatter + body:

```markdown
---
id: parity-zero-drift        # stable slug (kebab, §6 ids) — identity key + deterministic sort
title: "0-drift parity"      # optional — display title (default: id)
severity: critical           # optional — CLOSED vocabulary (see below)
applies_to:                  # optional — indicative scope (glob); at step 2,
  - "packages/**"            #   annotation rendered IN THE BODY (no native
  - "setup/**"               #   path scope — cf. V-next)
---

`magcc check` must stay at **0 drift**: every regenerated output is bit-for-bit
identical to the commit. Never edit a generated file by hand…
```

Fields (taken **verbatim** by the core, §9):

| field | type | required | role |
|---|---|---|---|
| `id` | `string` (kebab, `ENTITY_ID_RE`, cf. §6) | ✅ | identity key + **deterministic sort order** (idempotence R2); outside the vocabulary → `WARN` and fallback on the file name, or dropped (§6) |
| `title` | `string` | — | display title; default = `id` |
| `applies_to` | `string[]` | — | indicative scope (glob). **Step 2: annotation rendered in the body**, not a native path scope (cf. V-next) |
| `severity` | closed enum | — | criticality of an omission — **closed vocabulary** (below) |
| *(body)* | `body: string` | ✅ | the rule's text (Markdown) |

**Closed vocabulary of `severity`**: `critical` · `important` · `info`. As with
`capabilities` / `tier` / `event` (§6.1, §7.1), a value outside the table is **dropped at
parse time with a `WARN`** (never an invented `severity` badge downstream); `severity` absent =
no annotation rendered.

**"Stale guardrail" WARN gate.** `build`/`check`
flag a guardrail OWNED by the project (never one inherited via `extends`) that cites, between
backticks, a symbol (`PascalCase`, `CONSTANT`, `function()`) or a path not found in the
target repository — `guardrailSymbolCandidates` (pure core) extracts the tokens, `warnGuardrailSymbolGaps`
(CLI, I/O) checks that they exist. `WARN` only: `build`/`check` stay at exit 0, nothing is
dropped from the emission.

The symbol scan reads files with a default set of code/config extensions (`.py .ts .js .mjs
.cjs .toml .json .sh .yml .yaml`). A project whose symbols live in other file types
**extends** that set from its `setup.toml` (§11bis.4, `[guardrails] scan_extensions`); without
the option, the defaults apply unchanged.

**(c) T4 wiring — `knowledge` server** (`memory/knowledge.toml`). The knowledge tier
is **not reimplemented**: magcc **wires in** the knowledge MCP server (exactly 2 tools
`search` / `suggest`, cf. MEMORY-TIERS §4). Its declaration is a **neutral `McpServer`**
entity (§8.2), placed under `setup/memory/`:

```toml
# setup/memory/knowledge.toml
id        = "knowledge"       # collision with a same-named setup/mcp/<id> = error at build time
transport = "stdio"           # stdio | http
command   = ["python3", "path/to/knowledge_server.py"]   # NEUTRAL — no real path/name
```

> **Option A (chosen).** The **resolver** folds `memory.knowledge` back into `Setup.mcp` at
> build time: the existing MCP emitters (§8.2) emit it **with no new code**. The YAML canon and
> the FTS5 index remain **runtime** artefacts of the server — **not compiled**
> (MEMORY-TIERS §7).
> **Option B (fallback).** The server stays an ordinary `setup/mcp/<id>.toml` (here `knowledge`) and
> `setup/memory/` carries only T1 (no fold). Simpler, but dissociates the T4
> declaration from its tier. **A is chosen.**

**(d) Projection per target.**

| tier | Claude Code | opencode | pi |
|---|---|---|---|
| **T1** guardrails | `CLAUDE.md` (root) — pure markdown, **always-loaded** at start-up | `AGENTS.md` (root) — pure markdown, **auto-discovered** at start-up | `.pi/APPEND_SYSTEM.md` — appended to the default system prompt, but **conditional on trust** (`/trust`/`--approve`; silently ignored otherwise, cf. note below) |
| **T4** knowledge (via MCP) | `.mcp.json` `mcpServers` (folded-back server) | `opencode.json` `mcp` (folded-back server) | *(absent — no MCP in V1, cf. §8.2)* |

T1 rendering (all three targets, **identical neutral** content): "generated file" header as an
**HTML block comment** (R4); then each guardrail **sorted by `id`** (idempotence
R2): title `## {title || id}`, `severity` / `applies_to` annotation if present, then the
body. When the project declares the label of its base (§11bis.11), the header names the sources
(`<label>:memory/guardrails/`, or `setup/memory/guardrails/ + <label>:memory/guardrails/` when the
file mixes the project's own guardrails with inherited ones), and each **inherited** guardrail's
section is preceded by the marker line `<!-- from <label>:memory/guardrails/<id>.md -->`, glued to
its `## ` line. Without a label, none of this appears. **Distinct** root files (`CLAUDE.md` ≠ `AGENTS.md` ≠ `.pi/APPEND_SYSTEM.md`)
→ no path collision (`assertNoPathCollisions` stays green).

> **Fidelity note (pi, measured).** `.pi/APPEND_SYSTEM.md`
> is indeed loaded, **only once**, by pi, but **conditional on the project's
> trust** — unlike the context files (`AGENTS.md`/`CLAUDE.md`), which pi reads
> natively **without trust**. Without `/trust`/`--approve`, `.pi/APPEND_SYSTEM.md` is
> **silently ignored**: pi's T1 is therefore a real guardrail only **after** trust.
> **Multi-target duplication accepted**: a repository that also emits `AGENTS.md` (opencode
> emitter, content byte-identical to `CLAUDE.md`) has it read by pi **without trust**;
> once trusted, the same content loads **twice** into the system prompt
> (`.pi/APPEND_SYSTEM.md` + `AGENTS.md`). Decision taken: each emitter stays a pure function of the IR — no optimisation that
> would couple pi's output to the presence of another target in the same build. The
> duplication is therefore a **documented** loss, not a regression to fix.

> **Cross-reference — pi trust.** The trust caveat above is a **position taken**, not
> merely an observation: make the fail-open visible rather than work around it, with
> an accepted residual risk; any mitigation (outside the IR) is not the compiler's
> concern.

> **Fidelity note (always-loaded).** Claude Code loads the root `CLAUDE.md` at start-up
> (pure markdown, recommended < 200 lines) and **strips `<!-- … -->` HTML block comments
> before injection** ⇒ the generated header (R4) is present in the file **at no
> context cost**. opencode **auto-discovers the root `AGENTS.md`** (pure markdown, no
> frontmatter, no `@` imports). **Emission recommendation**: emit the root `AGENTS.md` **alone**
> (auto-discovery), **do not** list it in the `instructions` key of `opencode.json`.
> **To confirm at run time**: on the opencode side, the order of the root vs global `AGENTS.md`
> (**concatenation vs first match**) and a possible **double load** if `AGENTS.md`
> is *also* in `instructions` are not clearly documented → a smoke test on a real
> opencode will settle it.

> **V-next (out of scope for step 2).** A guardrail with `applies_to` would map **natively** to
> `.claude/rules/<id>.md` + `paths:` frontmatter (loaded on demand on the Claude Code side);
> opencode **has no** path-scoped equivalent → lossy. **At step 2**, `applies_to` remains
> an **annotation rendered in the body** and all guardrails are emitted as always-loaded.

**(e) Lossy.**

> **Lossy — memory.** T1 introduces the **`memory:guardrails`** token: added to
> `setupFeatureDemands(setup)` as soon as a guardrail exists, **and** declared in the
> `capabilities()` of the **three** current targets (Claude Code, opencode, pi — all
> know how to emit always-loaded content) → **0 WARN**. A target without always-loaded (e.g.
> **managed API**: no auto-loaded project memory) lacks this token → **`WARN`, T1
> not emitted** (the rules would have to be carried in the system parameter by the application).
> The lossy computation (token present/absent) is **orthogonal** to the trust caveat on the pi side
> (above): `memory:guardrails` stays present in pi's `capabilities()` (0 WARN), but
> the actual loading of the file depends on trust — a nuance that the generic
> `WARN` mechanism cannot capture, hence the dedicated note. T4 **reuses the existing
> `mcp` token** (server folded back into `Setup.mcp`): a target without `stdio` MCP loses T4 →
> `WARN` (§8.2) — Claude Code and opencode support `stdio` (no WARN), **pi has
> none** → systematic `WARN` on this target. **T2 / T3 generate no demand**
> (runtime / authoring).

---
## 9. Emitter contract (BACKEND-CONTRACT)

Each backend is an **emitter** implementing this contract (for the *output* of a setup,
not for an execution runtime):

| Function | Role |
|---|---|
| `emit(ir, options?) -> files[]` | Produces the harness's files. Idempotent. "Generated" header. `options`: emission settings specific to the target (below), optional. |
| `capabilities() -> set` | Declares the supported IR features **and** the emission options rendered (used to compute the lossy `WARN`s). |
| `id()` | The backend's slug (`claude-code`, `opencode`, `pi`, `agent-sdk`). |

Rules: no project logic hard-coded; every loss goes through `capabilities()` (hence
detectable at build time, never silent); a removed emitter does not affect the others.

**Emission options.** `EmitterOptions = Readonly<Record<string, unknown>>`
(`packages/core/src/ir-types.ts`) is a bag of neutral keys, **specific to a target**, that
**this target validates**. It is **not** IR: no field of `Setup`, `Agent`,
`Hook`, `Memory` or `ModelPolicy` carries it, and the value never lives under `setup/`
(it comes from an emission options file, an INPUT manifest on the CLI side, §11bis.6).
Every option key `k` that an emitter renders is declared in its `capabilities()` under the
token **`option:<k>`**; a key requested from a target that does not declare `option:<k>`
produces a named `WARN` (target, `option`, `k`) and the key is **dropped** — never a
silent loss. Example: `option:packages` (list of pi extension packages rendered
into `.pi/settings.json`) is rendered only by pi (§11 matrix); without the option, or if it
is empty after filtering out invalid entries (WARN + dropped), pi does not emit
`.pi/settings.json`. `setupFeatureDemands(setup)` does not change: option requests
are computed separately, in the CLI, from the options file.

---

## 10. Pipeline (schema + execution of the V1 subset; native runtime V2)

None of the three harnesses has a native notion of "pipeline". Today a pipeline
(e.g. `plan → exec → review`) is encoded by *commands + a routing table
+ git branches*. `pipeline/` is **emitted** as: a self-hosted `/pipeline-run` command
+ a driver-doc (readable, inert) + a normalised JSON (`pipelines/<id>.json`) — not as
a first-class executable artefact in the sense of an orchestration engine. **In V1,
execution of the subset {DAG, `branch`, bounded loop} is real**: the
`/pipeline-run` command (cf. [`PIPELINE-IR.md`](PIPELINE-IR.md) §8) dispatches the work nodes to the
harness through the native command primitive, relying on pure functions of the core
(`evalPipelineCondition`, `pipelineNext`, `pipelineExecutionOrder`) and an I/O layer in the CLI
(`pipeline-run`). `parallel`/`join`/`hook` remain out of V1. The **native runtime** (a
real orchestration engine, 4th "workflow runner" backend) remains **V2** — still marked
**partial** (◑) in the §11 matrix: `/pipeline-run` remains a command dispatched by the
harness, not an execution engine built into the harness itself.

---

## 10bis. Dependencies between entities (derived + declared)

> Answers "what does an entity depend on" and "if I remove/retarget X, what
> breaks" — until now without a mechanical answer: `validatePipeline` (§10, `pipeline.ts`) checks
> **one at a time** that a pipeline `ref`/`agent` node points to a declared entity, but
> nothing aggregates the **overall view** of the whole setup. Placed after Pipeline (§10) because
> the derived graph builds on its fields (`PipelineNode.ref`/`agent`); the "bis" pattern
> is already used (§11bis) for a section that deepens its neighbour without
> shifting the downstream numbering.

### 10bis.1 The partition: derive the structural, declare the invisible

Two kinds of dependency coexist in the IR, and **are never treated the
same way**:

- **DERIVED** (never declared): the graph of references already carried by EXISTING
  fields — `PipelineNode.ref`/`PipelineNode.agent` (→ agent/command/hook), `Agent.mcp`
  (→ MCP server). A **pure function** of the core aggregates them; they are **never**
  redeclared elsewhere.
- **DECLARED** (only the invisible): a `requires` field on the entity, reserved for the
  **sole** coupling that the IR cannot see in a structural field.

**Why this partition and not a universal `requires` field**: declaring a
dependency that DUPLICATES an already structural reference would create two sources of
truth that can diverge (a `ref` retargeted without updating the corresponding
`requires`) — the exact anti-pattern that 0-drift parity fights elsewhere in the IR
(principle P3: one concern, one source). `requires` therefore exists only where **no structural field**
already carries the information.

### 10bis.2 The derived graph (`packages/core/src/deps.ts`)

**PURE, ZERO-IMPORT** sub-module (no `node:fs`, no `console`, no external
import nor `./index` — only **types** imported from `./pipeline`), modelled line
for line on `pipeline.ts` (§10): bundle-able by sub-path (UI tools) without pulling in
`yaml`/`smol-toml`. It **returns** its diagnostics in arrays, never
`console.warn` — printing is up to the CLI (same separation as `validatePipeline` /
`emitPipelines`).

```ts
type DepEntityKind = 'agent' | 'command' | 'hook' | 'mcp' | 'pipeline';
interface DepRef  { kind: DepEntityKind; id: string; }
interface DepEdge { from: DepRef; to: DepRef; origin: 'structural' | 'declared'; via?: string; }
interface DepGraph { nodes: DepRef[]; edges: DepEdge[]; cycles: DepRef[][]; warnings: string[]; }

projectDependencyGraph(setup): DepGraph        // derived + declared, cycles, warnings
dependentsOf(graph, target): DepRef[]          // reverse query "who depends on X"
dependencyTargetGaps(setup, targetIds): TargetGap[]  // `targets` consistency (§10bis.4)
```

`projectDependencyGraph` covers, **without inventing anything beyond the existing fields**:

- for each `agent`/`command`/`hook` pipeline node: an edge
  `pipeline:<pipeline.id> → <kind>:<ref>` (referent = `node.ref`, or `node.agent` as a fallback
  for an `agent` node — same rule as `validatePipeline`);
- for any NON-agent node carrying `node.agent` (executing as an override): an
  additional edge `pipeline:<pipeline.id> → agent:<node.agent>`;
- for each agent carrying `mcp: [...]`: an edge `agent:<id> → mcp:<serverId>`
  per server.

`DepGraph` is **pure JSON** — it is the **manifest format** that a visualisation
tool will be able to consume; its **consumption** remains out of scope here, only the **shape**
is fixed. The CLI carries all the I/O:
`magcc deps [--json] [dir]` projects and prints (nodes, edges by origin, cycles, gaps),
read-only (no committed file).

### 10bis.3 The declared `requires` field

A TOML array of typed references `"<kind>:<id>"` (`kind` ∈ the closed vocabulary
`agent|command|hook|mcp|pipeline` — same `id` charset as the other identifiers of
the IR), modelled on the colon-namespaced form of the `mcp:<id>` capability already present
in the IR:

```toml
# hooks/write-gate.toml (excerpt)
requires = ["hook:prompt-detect", "hook:skill-detect"]
```

**Carrier in v1: hooks only** (`Hook.requires?: DepRef[]`) — the only proven
case (§10bis.5). The **referent**, for its part, may point to any `kind` of the
closed vocabulary (a hook may require an `mcp`, a `command`, etc.): it is the
carrier that is restricted, not the target.

**Semantics: HARD dependency, never the "moot" sense.** `requires` declares
one thing only: "this entity **malfunctions** if its dependency is missing on the
target" — the only sense that justifies the consistency WARN (§10bis.4). The reverse
relation — an entity made *moot* but **harmless** by the absence of
the other (a detector without `write-gate` drops a marker that nobody reads) —
is **not declared**: it is **read** in the graph via the reverse query
(`dependentsOf`). Declaring that sense would produce misleading WARNs on the natural
order of a migration — extending the detectors to a new target **before** the
gate is a healthy intermediate state that must not make anything shout (§10bis.6) — and
would teach people to ignore the channel.

**Two-step validation**, a direct consequence of `parseHook` parsing each
hook **in isolation** (per file, with no visibility of the other entities):

1. **Shape**, at parse time (`validateDepRefs`, `packages/core/src/parse.ts`, modelled on
   `validateCapabilities`): an item that does not match `"<kind>:<id>"`, or whose
   `kind` is outside the closed vocabulary, is **dropped + WARN** — never cast nor kept
   as is (the closed-vocabulary rule: WARN + drops, §6.1).
2. **Existence of the referent**, at setup level (`projectDependencyGraph`, the only point
   that sees all the entities at once, like `validatePipeline`): a syntactically valid
   referent that is absent from the setup's nodes produces a **dropped** edge
   and a message in `DepGraph.warnings`.

Both steps are deliberately "**WARN + drops**", never a `throw` — including
for a dangling referent, where `validatePipeline` raises a **hard error**
on a broken pipeline ref. Accepted difference: `requires` is **advisory**
coupling (a guardrail that may miss its target without preventing the build), not
a reference whose absence breaks execution immediately; the WARN stays
noisy and is caught by the 0-drift gate.

### 10bis.4 `targets` consistency WARN

A `requires` **existing** is not enough: both ends of the
edge must also be emitted **for the same targets**. `dependencyTargetGaps(setup,
targetIds)` is **pure and general**: it walks **every edge** of the projected graph
(structural **and** declared, with no special case per `origin`) and reports a
gap if `entity` is emitted for a target but `requires` (the other end) is not,
with the **same predicate** on both sides:

```
emittedForTarget(ref, target) = !ref.targets || ref.targets.includes(target)
```

— identical to the emitters' emission rule
(`!h.targets || h.targets.includes(<emitter-id>)`, §7.1). The CLI wires
`warnDependencyTargetGaps` **to the same channel/format as `warnCapabilityGaps`** (§9,
"explicit lossy"): **emit + WARN**, never drop the orphan entity — the
gap is an advisory signal on stderr, with no effect on the emitted files nor on the
0-drift parity. Wired into `build` and `check`.

**Generality with no new code.** `dependencyTargetGaps` reads a generic `targets?: string[]`
per `kind` (agent/command/hook/mcp) — in v1 only hooks actually populate it,
so no pipeline→agent edge can produce a gap
today. But the predicate knows **no hook special case**: the day an
agent carries its own `targets`, an existing pipeline→agent edge will become
detectable **without changing this module**.

### 10bis.5 Cycle policy

A **declared** coupling **may be mutual** — two hooks that `requires` each other
are not a modelling error: `projectDependencyGraph` detects cycles
by DFS and lists them in `DepGraph.cycles`, **without ever raising an exception**
(a property of the engine, pinned by synthetic tests). A mutual coupling is
nevertheless rarely the right model: the "hard dependency" semantics (§10bis.3)
only holds one way (guard → detectors), and a symmetric WARN would cry
"inconsistent guardrail" in a direction where nothing breaks (§10bis.6). A
**deliberate** contrast with an execution DAG (task order), which **forbids** cycles:
an execution order cannot loop, a **coupling** graph legitimately can —
conflating the two would break the engine's tolerance.

### 10bis.6 Worked example: the `write-gate` / `prompt-detect` / `skill-detect` trio

A typical case. `write-gate` (blocks writing a planning document outside a
planning window) is only **unblocked** via a time marker dropped by `prompt-detect`
(prompt-submit) or `skill-detect` (Skill) — a runtime coupling **invisible to the IR**
(neither `ref` nor `agent`), hence the canonical example of "the invisible" that `requires` exists
to declare. The **hard** dependency exists in **one direction** only: `write-gate` without
a detector blocks every write with no way out; a detector without the gate drops a
marker that nobody reads — harmless. Only `write-gate` therefore declares
(one-way, §10bis.3):

```toml
# write-gate.toml
requires = ["hook:prompt-detect", "hook:skill-detect"]
# prompt-detect.toml / skill-detect.toml: NO requires —
# their relation to write-gate is read via `dependentsOf`, not declared.
```

All three carry `targets = ["claude-code"]` (no equivalent native opencode
plugin) — **consistent**, so `magcc deps` shows **no** gap:

```
Declared edges (requires):
  · hook:write-gate → hook:prompt-detect
  · hook:write-gate → hook:skill-detect

Cycles:
  (none)

Target consistency gaps: none.
```

Conversely, widening the `targets` of `write-gate` alone to `["claude-code", "opencode"]`
(both detectors remaining claude-only) immediately brings out the broken
guardrail:

```
WARN: target "opencode" emits "hook:write-gate" but not its required dependency
  "hook:prompt-detect" → inconsistent guardrail (IR dependencies).
WARN: target "opencode" emits "hook:write-gate" but not its required dependency
  "hook:skill-detect" → inconsistent guardrail (IR dependencies).
```

The consistency of the trio's `targets`, which a convention (a plea in a comment) could not
guarantee, is thus a **mechanical check**: `requires` + `warnDependencyTargetGaps`
verify it on every `build`/`check`. And the **reverse** order — extending a detector alone
to a new target (the natural order of a migration: detectors first, gate
afterwards) — produces **no** WARN: a healthy intermediate state, silent by
construction thanks to the one-way choice.

### 10bis.7 Outside the §11 matrix — build-time coupling, never emitted

`requires` appears in **no row** of the capability matrix (§11): like
`extends` or `capabilitiesExplicit`, it is a field **consumed at build time, never
emitted** to a target — no emitter reads it in `emit()`, so no generated
output reflects it (0-drift parity preserved by construction: wiring `requires`
on the trio produces a bit-for-bit identical output). `setupFeatureDemands`/`capabilities()` stay unchanged:
**no new lossy token** (same rationale as §11bis.9).

---

## 11. Capability matrix (the honest part)

✅ native · ◑ degraded/documented lossy · ❌ not emitted (`WARN`)

| IR feature | Claude Code | opencode | pi | local Agent SDK | Managed API |
|---|---|---|---|---|---|
| Agent: name/description/prompt | ✅ | ✅ | ✅ | ✅ | ✅ |
| Agent: `tier` → model | ✅ | ✅ | ✅ | ✅ | ✅ |
| Agent/command: `effort` (§5.1) | ✅ | ❌ (loss, `WARN`) | ◑ (agent only, via `thinking:`; command → dedicated `WARN`, §8.1) | ✅ (`output_config.effort`) | ✅ (agent's model config) |
| Agent: `capabilities` (allowlist of a read-only agent, §6.2) | ✅ | ◑ (built-in tools only, `WARN`) | ✅ | ✅ | ◑ |
| read-only `access` | ◑ (via tools) | ✅ | ◑ (via tools, same pattern as Claude Code) | ◑ (policy) | ◑ |
| fine path-scope `access` | ◑ (→ global hook) | ◑ (editing tools only, `WARN`) | ◑ (→ global hook) | ◑ | ❌ |
| `extends` inheritance | ✅ (resolved at build) | ✅ (resolved at build) | ✅ (resolved at build) | ✅ (resolved at build) | ✅ |
| Composition base ⊕ overlay (§11bis) | ✅ (resolved at build) | ✅ (resolved at build) | ✅ (resolved at build) | ✅ (resolved at build) | ✅ |
| Hooks (pre/post-tool…) | ✅ | ✅ (JS wrapper) | ✅ (`.mjs` wrapper — blocking lever varies per event, §7.1/§7.2) | ✅ (callback) | ❌ |
| Commands / named args | ✅ | ✅ | ✅ | ◑ | ◑ |
| Arg `default` | ◑ (loss) | ◑ (loss) | ✅ (native — the only lossless target, §8.1) | ✅ | ✅ |
| MCP stdio | ✅ | ✅ | ❌ (absent in V1, `WARN`) | ✅ | ❌ |
| MCP http | ✅ | ✅ | ❌ (absent in V1, `WARN`) | ✅ | ✅ |
| Memory T1 (always-loaded guardrails) | ✅ | ✅ | ✅ (conditional on trust — §8.3d) | ◑ (→ system prompt) | ❌ |
| Pipeline | ◑ (cmd+doc+run) | ◑ (cmd+doc+run) | ◑ (cmd+doc+run) | ◑ | ◑ |
| `packages` emission option (§9, `option:packages`) | ❌ (`WARN` if requested) | ❌ (`WARN` if requested) | ✅ (`.pi/settings.json`) | ❌ (`WARN` if requested) | ❌ (`WARN` if requested) |

Reading: **Claude Code + opencode + pi + local Agent SDK** cover the IR to within a ◑
(near-isofunctional). The **managed API** is the lossiest backend (neither hooks nor
stdio) — to be treated as a secondary target. **pi** is the only target with **no**
native permission system (§6.2) and without **MCP** in V1 — but it is also the only
target that renders a command argument's `default` **natively** and the only one to
render the `packages` emission option (`option:<k>` token, §9): it is not an
IR feature but an emission setting specific to the target, requested by an options file
outside `setup/` (§11bis.6) — a target that does not render it emits a named `WARN`
and drops the key.

> **Memory T4 (knowledge)** reuses the **MCP stdio / http** rows (server folded back into
> `Setup.mcp` by the resolver, §8.3) — **no dedicated row**. **T2 / T3** = runtime /
> authoring, not compiled (no feature request). T1: lossy token `memory:guardrails`
> (0 WARN — all three targets emit always-loaded content; pi makes its *loading* conditional
> on trust, a nuance distinct from the lossy computation, cf. §8.3d).

> **Pipeline** remains **◑** everywhere, but no longer for the same reason depending on the target:
> **Claude Code / opencode / pi** emit the self-hosted `/pipeline-run` command (§10), which
> **actually executes, in V1**, the subset {DAG, `branch`, bounded loop} — the ◑
> comes from `parallel`/`join`/`hook` being outside V1 and from the absence of a **native runtime** (4th
> backend), not from non-execution. **local Agent SDK / managed API** inherit the ◑ already
> carried by the **Commands / named args** row (`/pipeline-run` is just one command among
> others for these targets).

> **The value of an emission option is not IR, and the content of a pi extension
> package moves no cell of this matrix.** The *value* of the `packages` option
> (which package to load, which extensions) lives in the emission options
> file (§11bis.6), outside the IR; the *content* of that package lives outside the IR (no row,
> no column above belongs to it). A cell moves (◑→✅, ❌→✅, …) only through
> **promotion** of a feature to a neutral token, under the five conditions of the neutrality
> criterion (`docs/BACKEND-CONTRACT.md`). As long as a feature is not promoted, it
> remains a machine-local fact with no existence in the IR — no fewer WARNs, no cell
> modified here.

---

## 11bis. Composition of setups (base ⊕ overlay)

> **Generalises agent inheritance by one notch.** Where `extends` composes a child
> *agent* on a *base* (§6, §11), **setup composition** composes an **overlay
> setup** (light, per project) on a **base setup** (generic, reusable) → a single
> **flat setup**. Product goal: define a common fleet **once** (the
> base) and write only a **thin overlay** per project (what changes), then emit
> to a **decoupled** directory (e.g. `/path/to/project`). It is build-time
> *linking*, not runtime dispatch — the same invariant as inheritance (resolved at
> compilation, cf. §1 invariant 2).

### 11bis.1 The layer: composition at collection grain

Agent inheritance merges at **two grains** — the frontmatter (key by key) and the
body (`## ` section: REPLACE / INHERIT / APPEND, cf. `mergeBody`). Setup
composition is the **same mechanism one level up**: the "sections" of a setup are
the **entries of its collections, indexed by `id`**. Hence three cases, an exact layer over the
three cases of `mergeBody`:

| `mergeBody` grain (within an agent) | composition grain (within a setup) |
|---|---|
| `## ` section **only in the child** → APPEND | entry with an `id` **only in the overlay** → **ADD** |
| `## ` section **on both sides** → child REPLACE | entry with an `id` **on both sides** → **overlay REPLACE** |
| `## ` section **only in the base** → INHERIT | entry with an `id` **only in the base** → **INHERIT** |

The **finer** grain (inside an entry — e.g. merging **a single** section
of an agent) is **not reinvented**: it remains available via `extends`, the existing
agent-inheritance mechanism (§6, §11), now resolved against the **merged base
pool** of the two setups (see 11bis.5). An overlay thus stays **thin**: it
**adds**, **replaces wholesale** (REPLACE), or **finely refines** a role of the base
(via `extends: <base>`), **without ever copying a whole body** (which would reintroduce
the drift that magcc eliminates).

`compose` therefore carries **only** the collection grain (ADD / REPLACE / INHERIT); the
section-within-agent grain remains **100% `resolveInheritance`** — **no new
agent-merge semantics** are introduced.

### 11bis.2 Semantics per entity

`compose(base, overlay)` merges **each** collection of the setup by its **identity
key**. All use `id` **except `hookLibs`, indexed by `name`** (cf. the `HookLib`
type). Each output collection is **re-sorted** deterministically
(`localeCompare` on the key): R2 idempotence does not depend on the order of the
input files.

| Entity (`Setup`) | Key | ADD (overlay only) | OVERRIDE (both sides) | Fine refinement? |
|---|---|---|---|---|
| `agents` | `id` | added | overlay **REPLACE**s the agent | **yes** — `extends: <base>` (11bis.5) |
| `bases` ¹ | `id` | added | overlay **REPLACE**s the base | n/a (the bases *are* the `extends` pool) |
| `commands` | `id` | added | overlay **REPLACE** | no (no `extends` on command) |
| `hooks` | `id` | added | overlay **REPLACE** | no |
| `hookLibs` | **`name`** | added | overlay **REPLACE** (by `name`) | no |
| `mcp` | `id` | added | overlay **REPLACE** | no |
| `pipelines` | `id` | added | overlay **REPLACE** | no |
| `memory.guardrails` | `id` | added | overlay **REPLACE**s the guardrail | no (re-sorted by `id`) |
| `memory.knowledge` | *(single slot)* | taken | overlay **REPLACE** if present, otherwise base **INHERIT** | no |
| `policy` | *(record)* | — | **key-by-key merge** (below) | — |

¹ `bases` is **not** a field of the final `Setup` type (the bases are consumed then
discarded at resolution, like `extends` / `capabilitiesExplicit`). It lives only at the
**raw** `SetupRaw` level (11bis.5), the only level where composition needs it.

**`policy` (`ModelPolicy`) — key-by-key merge, never wholesale REPLACE:**

- `default_provider`: the overlay **overrides** it if it declares one; otherwise the base wins.
- `tiers.<provider>.<tier>`: **key-by-key merge** — the overlay value wins for a
  shared key; providers/tiers absent from the overlay are **kept** from the
  base; those new in the overlay are **added**.
- `fallbacks.<provider>.<tier>`: same key-by-key merge.
- **Overlay without `model-policy.toml`** → the composed policy = **that of the base**,
  verbatim. The **base always provides** a valid `model-policy.toml` (root of the
  policy, as `loadSetup` unconditionally requires today); the overlay's is
  **optional** and is layered on top.

**Optional `memory`**: `undefined ⊕ X = X`, `X ⊕ undefined = X`,
`undefined ⊕ undefined = undefined` (never an error — cf. absent `setup/memory/`, §8.3).

### 11bis.3 Collision table — "WARN + drops", zero silent loss

| Situation | Verdict | Reason |
|---|---|---|
| ADD (new overlay `id`/`name`) | **legal, silent** | expected addition |
| OVERRIDE / REPLACE (substantially different content) | **legal, silent** | expected replacement (a layer over section REPLACE) |
| **Byte-identical** OVERRIDE (overlay redeclares an entry **identical** to the base) | **WARN** (advisory) | an override with no effect = dead overlay entry; reported, never silent (non-blocking) |
| Field **outside the closed vocabulary** in an overlay entry (`tier`, `severity`, `event`, `capability`) | **WARN + dropped** | already handled **at parse time, per side** (`parseAgent`/`parseGuardrail`/`parseHook`…): the value is dropped **before** `compose` sees it. `compose` merges only already-validated entities — it **never reintroduces** an invalid one |
| Overlay `extends: X`, `X` absent from the **merged base pool** (neither base nor overlay) | **hard ERROR** | `resolveSetupInheritance` (core), evaluated **after** compose on the merged pool → fails only if `X` is missing from **both sides** (break (a) lifted, 11bis.5) |
| A merged base itself declares `extends` (depth > 1) | **hard ERROR** | `resolveSetupInheritance` (core) — transitive inheritance unsupported, unchanged |
| `memory.knowledge.id` == an `mcp/<id>` of the **composed setup** | **hard ERROR** | `resolveMemoryKnowledge` (core), evaluated **once** post-compose: a legitimate knowledge ↔ same-named MCP server collision |
| Two entities **of different kinds** producing the **same emitted path** | **hard ERROR** | `assertNoPathCollisions` (CLI), unchanged, on the **composed** setup |
| `exclude` / `overrides` reference malformed, or with a `kind` outside the closed table | **WARN + dropped** | closed vocabulary validated at parse (11bis.10), never a silent cast |
| `exclude` of an entry **absent from the base** | **WARN** (dead exclusion) | the exclusion has nothing to remove; reported, never silent |
| `exclude` of an entry the overlay **also declares** | **WARN** (moot) | the overlay already replaces the entry; to replace, declare it in `overrides` |
| `exclude` of a `hookLib` still imported by an emitted hook | **hard ERROR** | the hook would be emitted broken, and a guard that no longer imports fails open |
| Strict mode (`overrides` key present): a REPLACE **not declared** in `overrides` | **WARN** | names the `<kind>:<id>`; opt-in, see 11bis.10 |
| Strict mode: a **dead** `overrides` declaration (id absent from the base, or from the overlay) | **WARN** | a declaration with no REPLACE behind it |
| Layering mode: **id collision in the widened `extends` pool**, targeted by an `extends` | **hard ERROR** | the parent would be ambiguous; the message names both entries |
| Layering mode: id collision in the widened pool, **not targeted** | **WARN** | latent ambiguity, no parent depends on it; names both entries |
| `[setup] base_label` **invalid** (a) | **WARN** (one), key dropped | the value is not a valid label (grammar of 11bis.11); headers keep the default form |
| `[setup] base_label` **without `[setup] extends`** (b) | **WARN**, key ignored | nothing is composed, so no entry is inherited (11bis.11) |
| Layering mode, **no label**, at least one entry inherited (c) | **WARN** (one) | counts the inherited entries; their header keeps the default `setup/` source, outputs unchanged (11bis.11) |
| Neither `exclude` nor `overrides` in `setup.toml` | behaviour unchanged | no layering check is added: a setup written before layering keeps its verdict |
| `setup.toml` table or key **outside the closed vocabulary** | **WARN + dropped** | 11bis.4 |
| Wrong type on `[setup] extends` / `[emit] out` / `[emit] options` (not a string) or `[emit] targets` (not an array) | **hard ERROR** | dropping the key would silently change the build (an uncomposed build, or one to every target) |
| `exclude` / `overrides` / `keep` not an array; a non-string entry of `targets` | **WARN**, key or entry ignored | never a silent cast |

> **Intra-collection** collisions cannot arise from the merge: each composed
> collection is an **index by key** (one `id`/`name` = one entry). **Per-side**
> collisions at load time (`assertUniqueIds`) remain upstream, on each raw
> `SetupRaw`. **No** collision produces a silent loss.

### 11bis.4 `setup.toml` manifest — consumed subset (never emitted)

`setup.toml` is an **INPUT manifest on the CLI side**: it **binds** a project (which base
to extend, where to emit, which targets) and is **never** an emitted file (consistent with
"`setup.toml` not emitted in V1", §4). It lives at the **project root**, **next to**
`setup/`: `<project>/setup.toml` (the neutral content stays under `<project>/setup/`).

The **orthogonal** knobs below each **defaulting to the current behaviour**:

```toml
# <project>/setup.toml  —  INPUT manifest, NEVER emitted

[setup]
# Path to the BASE setup (content directory carrying model-policy.toml, agents/, …).
# Relative to setup.toml, or absolute. Absent → no composition (a single setup).
extends = "../../profiles/base"
# Entries of the base to drop / to declare replaced (11bis.10). Both optional.
# Each is a reference "<kind>:<id>"; kinds: agent, command, hook, hookLib, mcp, pipeline, guardrail.
exclude = ["agent:architect", "hookLib:shared.mjs"]
overrides = ["command:review"]
# Declared LABEL of the base (11bis.11): names the base in the "generated" header of the
# entries inherited from it. Optional; a bare identifier, never a path.
base_label = "shared-base"

[emit]
# OUTPUT directory. Relative to setup.toml, or absolute (allows emitting outside the repository).
# Absent → out = <project> (in-place emission, current behaviour).
out = "../out"

# Targets to emit = emitter ids. Absent → the 3 current targets (claude-code, opencode, pi).
targets = ["claude-code", "opencode", "pi"]

# Emission OPTIONS file (§11bis.6). Relative to setup.toml, or absolute.
# Absent → default lookup (<project>/emit-options.toml, then the base's).
options = "emit-options.toml"

# Paths WRITTEN BY HAND under the output, kept out of the orphan sweep. Relative to the output.
keep = ["notes/HAND-WRITTEN.md"]

# Extra file extensions scanned for the symbols cited by guardrails (§8.3).
# ADDITIVE: extends the default set, never replaces it. Absent → defaults only.
[guardrails]
scan_extensions = [".lua", ".sql"]
```

- `[setup] extends`: path (relative to `setup.toml`, or absolute) to the base setup's
  **content directory**. **Absent → no composition**: a single setup
  (`<project>/setup/`).
- `[emit] out`: output directory (relative to `setup.toml`, or absolute). **Absent →
  `out = <project>`** (in-place emission). A path **outside the repository** (e.g.
  `/absolute/path/to/project`) receives `.claude/`/`.opencode/`/`.pi/`/… **in that directory**.
- `[emit] options`: path of the **emission options** file (§11bis.6). **Absent →
  default resolution** (§11bis.6).
- `[emit] targets`: list of **emitter ids**. **Absent → the 3 current targets**
  (`claude-code`, `opencode`, `pi`). An unknown id → **WARN + dropped**; if the resulting
  set is **empty** → **hard error** (never a build silently without output —
  P2 + P6 "degradable, not mute").
- `[setup] exclude` / `[setup] overrides`: lists of **entry references** (`<kind>:<id>`) into the
  base; they switch on the **layering mode** (11bis.10). **Absent** → behaviour unchanged.
  Without `[setup] extends` they have no effect and emit a **WARN**.
- `[setup] base_label`: the **declared label** of the base (11bis.11), a bare identifier. It
  names the base in the "generated" header of the entries inherited from it. **Absent** →
  headers unchanged, bit for bit. Not a structuring key: an invalid value or a use without
  `extends` is a **WARN**, never an error.
- `[emit] keep`: list of paths **relative to the output**, written by hand, that the orphan sweep
  must leave alone. An absolute or upward (`..`) path, a non-string or an empty entry → **WARN +
  dropped**.
- **Closed vocabulary.** The admitted tables are `[setup]`, `[emit]` and `[guardrails]`; the
  admitted keys are `setup.extends|exclude|overrides|base_label`, `emit.out|targets|options|keep` and
  `guardrails.scan_extensions`. A table or key outside this list → **WARN + dropped**, never a
  silent cast. The WARN names the offending `[table] key`.
- **Types.** A wrong type on a **structuring** key — `extends`, `out` or `options` not a string,
  `targets` not an array — is a **hard error**: dropping it would silently produce a build that is
  not composed, or one that targets every emitter. `exclude`, `overrides` and `keep` that are not
  arrays → **WARN**, the key is ignored (an ignored `overrides` means strict mode stays off). A
  non-string entry of `targets` → **WARN + dropped**, like an unknown id (an empty resulting set
  stays a hard error).
- `[guardrails] scan_extensions`: list of **extra file extensions** (form `.ext`: a dot then
  letters, digits, `_`, `+` or `-`) scanned by the stale-guardrail symbol gate (§8.3).
  **Additive**: the list extends the default set, it never replaces it. Closed form
  validated at parse: a non-array value (ignored) or an invalid entry (dropped) emits a
  **WARN**, never a silent cast. Matching is case-sensitive, on the file's last extension.

**Complete example (base + overlay).** *Base* — `fixtures/composition/base/`
(content directory, **without** `setup.toml`); *Overlay* — `fixtures/composition/overlay/`:

```
fixtures/composition/base/              fixtures/composition/overlay/
  model-policy.toml                       setup.toml            # extends → base, out → ../out
  bases/    engineer.md   # role          setup/
  agents/   engineer-agent.md #extends:      agents/  docwriter-agent.md   # ADD (new id)
            reviewer-agent.md                        engineer-agent.md    # extends: engineer + 1 section
            scout-agent.md                           reviewer-agent.md    # REPLACE (same id)
  memory/guardrails/  delegation-cap.md           model-policy.toml    # overrides default_provider
                      commit-message-convention.md
```

```toml
# fixtures/composition/overlay/setup.toml
[setup]
extends = "../base"                     # relative to setup.toml
[emit]
out = "../out"                          # → fixtures/composition/out/
# targets omitted → claude-code + opencode + pi
```

Here the overlay exercises all three cases: **ADD** (`docwriter-agent`), **REPLACE**
(`reviewer-agent`, same `id`, whole body replaced), **fine refinement** (`engineer-agent`
`extends: engineer` + one section — `## `-grain merge against the merged base), plus a
**policy override** (`default_provider`).

### 11bis.5 Canonical order of the composed pipeline

**Established fact**: the CLI's historical `loadSetup` (since split into `loadSetupRaw` +
`resolveComposed`) applied `resolveSetupInheritance` **then**
`resolveMemoryKnowledge` **unconditionally, before** returning the `Setup`, and **never exposed** the
`bases` collection (loaded, consumed by the resolution, then discarded). Naively composing
two **already-resolved** `Setup`s breaks in two ways:

- **(a) cross-setup `extends` is impossible**: an overlay agent `extends: <base-of-the-base-
  setup>` makes **`loadSetup(overlay)` crash** (base not found in the overlay's **local**
  `bases/`, core) **before** any composition.
- **(b) double `knowledge` fold**: `resolveMemoryKnowledge` runs **per side** before
  compose; two folded `knowledge` entries (base + overlay) would hit a hard collision.

**Contract decision — split raw loading from resolution.** The CLI exposes
`loadSetupRaw(setupDir)`: the current `loadSetup` **minus** the two resolutions, **plus**
the `bases` collection. It returns a **`SetupRaw`** = all the fields of `Setup` (agents
still carrying `extends`, `memory.knowledge` **not folded back**) **+** `bases: Agent[]`, and
**preserves the per-collection sort** of `loadSetup` (idempotence). `resolveSetupInheritance`
and `resolveMemoryKnowledge` are **already** **pure** functions of the core: the CLI
**orchestrates** them (it does not recode them).

**Canonical order (composed):**

```
1.  loadSetupRaw(baseDir)     → rawBase     ┐  (raw, ‖ independent:
    loadSetupRaw(overlayDir)  → rawOverlay  ┘   neither extends resolved, nor knowledge folded back)

2.  composed = composeSetups(rawBase, rawOverlay)        [PURE, core] → SetupRaw
      · merges EACH collection by key, including `bases` (the extends pool)
      · merges `policy` (default_provider + tiers/fallbacks by key)
      · merges `memory` (guardrails by id; knowledge override)
      · does NOT resolve extends; does NOT fold knowledge back
      · re-sorts each collection (determinism)

3.  agents = resolveSetupInheritance(composed.agents, composed.bases)  [PURE, core]
      · sees the MERGED `bases` pool → break (a) lifted
      · re-sorts by id; `extends` removed; flat agents

4.  flat   = { …composed WITHOUT `bases`, agents }          (→ an ordinary Setup)
    folded = resolveMemoryKnowledge(flat)                [PURE, core]
      · ONE `knowledge` on the composed setup → ONE fold → break (b) lifted

5.  warnCapabilityGaps(folded) → emit(folded) → write to `out`    [CLI I/O]
```

Justification for **compose first, resolve afterwards**: it is the **only** order in which
(i) an overlay agent can refine a role **of the base** (`extends` sees the merged
pool) and (ii) each resolution runs **once** on the final fleet
(deterministic: sorted collections + pure `map`). Resolving per side **before** compose
would forbid cross-setup refinement (break a) **and** double the fold (break b).

**Non-composed case** (`setup.toml` absent, or `extends` absent): **exactly** the same
pipeline **without step 2** — `loadSetupRaw(<project>/setup)` → step 3 → step 4 →
step 5, `out = <project>`. This is the current `loadSetup`, **split**, with a **bit-for-bit
identical** result (same order: `resolveSetupInheritance` then `resolveMemoryKnowledge`, on the
same data).

### 11bis.6 Emission options and non-regression

**Emission options** (INPUT manifest, never emitted, outside the IR). The settings specific to
a target (§9, `option:<k>` token) come from an `emit-options.toml` file, with **one
section per emitter id**:

```toml
# emit-options.toml — never emitted, never read by `loadSetupRaw`, outside the IR
[[pi.packages]]
source     = "<package source>"
autoload   = false
extensions = ["+extensions/<a>/index.ts", "+extensions/<b>/index.ts"]
```

For a project `<dir>`, **the first file found wins** (no merging between
sources):

1. `[emit] options = "<path>"` in `<dir>/setup.toml` (relative to `setup.toml`, or
   absolute). Missing file: **hard error** (never a silently
   different output);
2. otherwise `<dir>/emit-options.toml` (project root, **next to** `setup/`, never
   inside it);
3. otherwise, if the project composes a base (`[setup] extends`),
   `<extendsDir>/emit-options.toml` — a base has no "project" level above
   its content directory (§11bis.4), hence this location: **every project that extends the
   base inherits its options without modification**;
4. otherwise: no options.

Diagnostics (the build's `console.warn` channel): a section `[<id>]` whose id is not a known
emitter → **WARN + section dropped**; a key `k` for which the emitter does not declare
`option:k` → **WARN + key dropped** (the message contains `WARN`, the target id,
`option` and `k`); a malformed value → emitter WARN, entry dropped; a section for a
target absent from `[emit] targets` → ignored without WARN (the target is not emitted).

A `setup.toml` that carries only `[emit] options` (without `[setup] extends`) **stays in
the non-composed case**: a single setup (`<dir>/setup/`), output at the root, default
targets.

**Non-regression (a contract written in black and white).** Without `<project>/setup.toml`: `build
[dir]` / `check [dir]` behave **exactly** like in-place emission — a **single**
setup (`dir/setup/`), **output = `dir/`**, the same files **bit for bit**, the same
exit codes. The same goes for a `setup.toml` reduced to `[emit] options`: the options
file changes only what the target declares it renders (`option:<k>`), never the
rest of the output; 0-drift parity remains verifiable (`magcc check`). The detection of
`setup.toml` **never** touches the content of `dir/setup/`. This is the
**non-regression invariant**, guaranteed by construction (11bis.5, "non-composed case").

### 11bis.7 Neutrality (P1) & purity of the core

- **Pure, in the core**: `composeSetups`, `resolveSetupInheritance`,
  `resolveMemoryKnowledge` — **no I/O** (in-memory computation on already loaded
  `Setup`/`SetupRaw`).
- **CLI-only**: reading the two directories + the `setup.toml`, resolving the paths
  (`extends`, `out`), filtering the `targets`, writing to `out`. `loadSetupRaw` is **CLI**.
- **No harness name nor model id** in a **field of a core type**:
  `SetupRaw` / `Setup` stay neutral (the `bases` are neutral `Agent`s); the tiers
  stay the closed vocabulary `fast | standard | deep | apex | inherit`.
- The **only** exception: `setup.toml [emit] targets` (and the `[<emitter id>]` sections
  of `emit-options.toml`, §11bis.6) **name emitter ids**. This is
  **category (i)** — an **INPUT manifest on the CLI side** (outside `setup/`, outside the core
  type) whose role **is** to name targets: legitimate, it is **not** the neutral IR.
  **Not** to be confused with category (ii), the `Hook.targets` debt (§7, a breach of P1
  **inside** the core) — a distinct case, **not invoked** here.

### 11bis.8 Where the base setup lives

| Option | Trade-off | Verdict |
|---|---|---|
| **(a)** profile **committed in the repository** that uses it (`profiles/<name>/`) | 0-drift parity **requires** sources + projections tracked in-repo → the base **also serves** as a fixture; the CLI already loads "several setups in one repository". Couples the base to the repository (transitional). | **CHOSEN (this iteration)** |
| **(b)** **dedicated** repo consumed as a dependency | clean separation, base versioned separately, reusable everywhere. **Breaks** in-repo 0-drift parity (sources elsewhere); requires a dependency mechanism. | **natural V-next** (mechanism proven first) |
| **(c)** **duplicated** per project | zero mechanism. **Defeats** the purpose (drift: a base copied N times = the very problem magcc kills); breaks "define once". | **rejected** |

**(a) is settled** for this iteration. Distilled reason: **0-drift parity** requires
tracked sources + projections; (b)/(c) break it; (b) remains the V-next
destination. The merged base pool even **reinforces** (a): the reusable `bases/` are
in-repo.

### 11bis.9 Lossy — one token, for the header only

Composition is a **build-time transformation** producing an **ordinary flat**
`Setup`; the existing emitters emit it **as is**. The manifest
(`extends` / `exclude` / `overrides` / `base_label` / `out` / `targets` / `options` / `keep`) is
**consumed, never emitted**. The layering mode (11bis.10) changes which entries survive the
composition, not what an emitter is asked to render: **no** token for it.

**One token, `provenance-label`, for the header only.** The provenance label (11bis.11) is the
single exception: an emitter that names the label in the "generated" header of an inherited entry
declares `provenance-label` in its `capabilities()`, and `setupFeatureDemands` (core) requests it
once per mapped entry. A target that does not declare it gets the usual **WARN** (§9, §11), never a
silent loss. Without a declared label no entry is mapped and nothing is requested: a setup that does
not use the key sees **no** change. (A feature that a target cannot emit otherwise falls under the
**existing** lossy mechanism — §9, §11 — not under composition.)

### 11bis.10 Layering: exclude, overrides, wider `extends` pool

Plain composition (11bis.1-11bis.9) lets an overlay ADD, REPLACE or INHERIT. It has no way to
**remove** an inherited entry, to **say** that a REPLACE is intended, or to **refine** a base agent
that the overlay wants to drop. The **layering mode** adds exactly these three, as opt-in keys of the
`[setup]` table (11bis.4), without any new merge semantics.

**Entry references.** `exclude` and `overrides` are lists of strings `<kind>:<id>`. The first `:`
separates the kind from the id; the id keeps its dots (`hookLib:shared.mjs`). The closed `kind`
vocabulary is `agent`, `command`, `hook`, `hookLib`, `mcp`, `pipeline`, `guardrail`; the id of a
`hookLib` is its `name` (file name, extension included). `knowledge` (single slot) and `policy`
(key-by-key merge) cannot be referenced. A reference that is not a string, has no `:`, has an empty
id or a `kind` outside the table is **dropped with a WARN** naming the key and the value. Duplicates
are collapsed. Validation is a **pure function of the core**; the CLI reads the TOML and hands it the
raw values.

**`exclude` — remove an inherited entry.** An excluded entry of the base is **not emitted**.
`exclude` only targets entries of the **base**:

- an entry absent from the base → **WARN** (dead exclusion);
- an entry the overlay also declares → **WARN** (moot: the overlay already replaces it; use
  `overrides` to say so);
- an excluded **agent** stays a valid **`extends` parent** (see below);
- an excluded `hookLib` that an emitted hook still imports (`./lib/<name>` in its body) is a
  **hard error**: the hook would be emitted broken. The rule only concerns excluded libs, so no
  existing setup changes verdict.

**`overrides` — declare the replacements (strict mode).** The mere **presence** of the key switches
**strict mode** on, an empty list included. In strict mode every REPLACE of a base entry that the
overlay did not declare in `overrides` emits a **WARN** naming the `<kind>:<id>`, and every **dead**
declaration (id absent from the base, or from the overlay) emits one too. Without the key, REPLACE
stays silent, as in 11bis.3: strict mode is **opt-in**, so a setup written before it sees no new
diagnostic. The existing WARN for a byte-identical override is unchanged.

**The `extends` pool widens.** `composeSetups(base, overlay, layering?)` takes an optional third
argument `{ exclude: EntryRef[]; overrides?: EntryRef[] }`. **Layering mode** is "this argument is
present", and the CLI passes it only when `exclude` or `overrides` is present, valid, **and**
`[setup] extends` is set:

- **Absent** (neither key): the function is **identical** to plain composition. No base agent
  joins `bases`, no check is added. This is the non-regression invariant.
- **Present**: the agents of the **base layer**, excluded ones included, join the `extends` pool
  (`bases`). An overlay agent can therefore refine an agent the overlay itself excluded:
  `extends: engineer` on a child of an excluded base agent `engineer` merges the base body with the
  child's sections at the `## ` grain. This is the only way to refine a base agent while dropping
  the original from the output.
- **Pool collision.** If an id exists twice in the widened pool (a base agent and an entry of
  `bases/`), it is a **hard error** when an agent to resolve declares `extends: <that id>` (the
  parent would be ambiguous; the message names both entries), and a **WARN** otherwise (latent
  ambiguity, nothing depends on it).
- **Depth** stays 1: a base agent that itself declares `extends` cannot serve as a parent (the
  existing error of `resolveSetupInheritance`). Agents of the **overlay** never join the pool: no
  agent-to-agent inheritance within one layer.

The merge semantics of a refinement are those of `resolveInheritance` (frontmatter key by key, body
at the `## ` grain), unchanged.

**Shape and neutrality.** The result keeps the `SetupRaw` form and goes through steps 3-5 of 11bis.5
unchanged. No module is added to the core; no harness name or model id appears in an `EntryRef`; the
manifest is consumed, never emitted (11bis.9). Without the new keys the output is identical bit for
bit, and `fixtures/composition/overlay` does not change. The layering is exercised by the sibling
fixture `fixtures/composition/layered/`.

### 11bis.11 Provenance label

An entry inherited from the base is emitted with a "generated" header (R4). Without more, that
header names `setup/<path>`, a path of the project's **own** setup — wrong for an entry that comes
from the base. The **provenance label** lets the project name its base in that header instead. It is
**opt-in**, consumed at build time and never emitted (11bis.9), and its semantics are
**experimental** like the layering (11bis.10).

**The key.** `[setup] base_label = "<label>"` in the `setup.toml` of the project that composes
(11bis.4). One label per project: the depth of composition is 1. The key is not a structuring one:
an unusable value never stops the build.

**Grammar.** A valid label is a string of 1 to 64 characters from `A-Z`, `a-z`, `0-9`, `_` and `-`,
that starts and ends with a letter or a digit and does not contain `--`
(`^[A-Za-z0-9](?:[A-Za-z0-9_-]*[A-Za-z0-9])?$`). It has no `.`, `/`, `:` or space: **a label is
never a path** nor a host name. `parseBaseLabel(value, field)` (pure, in the core) returns the value
when it is valid; otherwise it returns `undefined` and prints **one** `WARN`, and the headers keep
the default form:

```
WARN: <field>: <value as JSON> is not a valid base label (1 to 64 characters from A-Z, a-z, 0-9, "_" and "-", starting and ending with a letter or a digit, no "--") — dropped; headers keep the default form.
```

**The provenance map.** `composeSetups(base, overlay, layering?, label?)` takes the validated label
as a 4th argument. When a label is passed **and** at least one entry is inherited, the composed setup
carries `provenance?: Record<string, string>`: the key is `<kind>:<id>` (kinds `agent`, `command`,
`hook`, `pipeline`, `guardrail`), the value is the label. The map is never `{}`: with no label, or
with nothing inherited, the field is **absent**. An entry is **inherited** when it comes from the base
(after `exclude`) and the project does not carry the same id for the same kind. Hence the map never
holds an entry that the project ADDs or REPLACEs, an excluded entry, or an agent of the project that
`extends` an agent of the base (its file is the project's own). Two kinds are outside the map:

- `hookLib` — a hook library is emitted **verbatim, with no header** (exception kept from R4: the
  importing hook expects the body as is), so it has nothing to label;
- `mcp` — emitted as JSON, which has no comment syntax.

The map is a **separate field**, keyed by entry, because an agent that refines a parent
(`extends`) is rebuilt by the resolution and would lose a per-entity field; the map goes through
`resolveSetupInheritance` and `resolveMemoryKnowledge` unchanged. In layering mode, `composeLayered`
computes it on the entries that survive `exclude` and returns it. It is produced **only** by a call
with a label: recomposing a composed setup without one (`composeSetups(composed, composed)`) does not
preserve the map. The idempotence of the composition (recomposing a composed setup changes no
collection) is about the collections, not about this field.

**Headers.** For an inherited entry, the header names `<label>:<path inside the base>` instead of
`setup/<path>`, in the usual comment style of the file (`<!-- … -->`, `#` or `//`), on one line:

```
<!-- Generated from shared-base:agents/engineer-agent.md — do not edit by hand. -->
// Generated from shared-base:hooks/impl/<id>.mjs — do not edit by hand.
```

The path inside the base is `agents/<id>.md`, `commands/<id>.md`, `hooks/impl/<id>.mjs` (the Node
body), `hooks/<id>.toml` (the declaration, named by the opencode and pi hook wrappers) or
`pipeline/<id>.toml` (the header of the `pipelines/<id>.sh` driver; the `.json` has none). An entry
that is not inherited keeps `setup/<path>`.

**Guardrails.** All guardrails go in one file per target (§8.3), so the header names the sources of
the file: `setup/memory/guardrails/` when no guardrail is inherited, `<label>:memory/guardrails/` when
all are, and `setup/memory/guardrails/ + <label>:memory/guardrails/` when the file mixes both (the
project's own first). Each **inherited** guardrail also gets a marker line before its section, glued
to the `## ` line (no blank line is added; the order by `id` and the separators are unchanged):

```
<!-- from shared-base:memory/guardrails/delegation-cap.md -->
## Explicit delegation cap
```

The cost is nil for Claude Code, which strips HTML comments before injection (§8.3), and one line
per inherited guardrail for the other targets.

**Diagnostics.** Three `WARN` lines, none of which stops the build:

- (a) an invalid label: the `WARN` of the grammar above, naming `<setup.toml>: [setup] base_label`;
- (b) `base_label` without `[setup] extends` (nothing is composed):
  `WARN: <setup.toml>: [setup] base_label has no effect without [setup] extends (nothing is composed) — ignored.`
- (c) **layering mode** (11bis.10) without a valid label, with at least one inherited entry:
  `WARN: composition: no base label — inherited entries: <n> (first: "<kind>:<id>"); their "generated" header keeps the default "setup/" source, which names no file of this project — declare [setup] base_label.`
  (`first` is the first key in sorted order). An invalid label in layering mode therefore gives (a)
  **and** (c). Plain composition without a label prints nothing new.

**Lossy.** The token `provenance-label` (11bis.9) is requested once per mapped entry of kind
`agent`, `command`, `hook` or `guardrail` (a hook restricts it to its `targets`; the pipeline driver
is not an emitter, so a mapped pipeline requests nothing). The three emitters declare it and render
it: no `WARN` for them.

**Non-regression.** Without `[setup] base_label`, every emitted file is identical **byte for byte**
to the output without this section, in plain composition and in layering mode alike
(`fixtures/composition/overlay` and `examples/minimal` do not change). With it, only the header
lines of inherited entries and the marker lines of inherited guardrails change. The fixture
`fixtures/composition/layered/` declares `base_label = "shared-base"` and shows the result.

---

## 12. Build pipeline & parity

```
compose   : (if setup.toml `extends`) base ⊕ overlay → composed SetupRaw, BEFORE resolve (§11bis)
resolve   : bases ⊕ agents (extends) + model-policy → flat in-memory IR
emit      : for each target → emitter.emit(flat_IR)
verify    : regenerates in a tmp, bit-for-bit diff vs committed output → 0 diff required
```

Guards (implemented in V1): "do not edit" header on every generated file; parity
test in pre-commit/CI (via `magcc check`). Future: `check-models` will validate that
each mapped model still exists at each provider (V2 roadmap).

---

## 13. What the neutral IR changes compared to a harness-coupled setup

| Aspect | Harness-coupled setup | Neutral IR (this spec) |
|---|---|---|
| Canonical source | one harness's folder (e.g. `.opencode/`), a privileged harness | neutral `setup/`, **no** privileged harness |
| Targets | a 1→1 projection to a second harness | N backends via emitters (≥3) |
| Model | `tier:*` partially + ids | `tier` everywhere, ids **banned** from the IR |
| Permissions | one harness's block → stripped for the other | neutral `access` + documented degradation |
| Hooks | a bash body + one harness's JS wrapper | one canonical Node `.mjs` body (ADR-003) + a thin wrapper per backend (JS / SDK callback) |
| Agent SDK | absent | 1st-class backend (local) |

---

## 14. Deferred extensions

- V2: executable `pipeline/` (4th backend = workflow runner).
- Inheritance depth > 1 (V1 = depth 1).
- GUI for editing `model-policy.toml`.
- Copilot CLI backend (assessed then abandoned: slash commands absent — reassess if
  support arrives).
