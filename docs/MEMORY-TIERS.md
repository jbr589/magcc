---
title: MEMORY-TIERS — tiered agentic memory (concept)
statut: concept + integration design (step 2: T1/T4 compiled — see §7)
created: 2026-07-01
entrees: 01-concepts.md · IR-SPEC.md §8.2 (MCP)
nature: CONCEPT
---

# MEMORY-TIERS — tiered agentic memory

A concept **and** integration-design document. It describes the **tiered memory** designed and
proven in an earlier **reference implementation**, re-expressed in a
**neutral** form for magcc. §1–§6 set out the model (faithful to that implementation); **§7
settles its projection into the IR** — at **step 2**, **T1** (guardrails) and **T4** (knowledge
server) become **compiled**. The entity template (`guardrail` frontmatter,
`knowledge.toml`, lossy token) lives in [`IR-SPEC.md`](IR-SPEC.md) §8.3.

> Fidelity: the facts below come from the **actual code** of the reference
> implementation (indexer, knowledge MCP server, entry schema). Its doc/implementation
> gaps are flagged (§8).

---

## 1. The problem

Not all of an agent's "memory" has the same **access profile** or the same
**criticality**:

- a **security rule** must be present **on every turn** — a silent omission
  is unacceptable;
- a **reusable lesson** is only useful **sometimes** — looking it up on demand (tool
  call) is acceptable, and loading it systematically would waste context.

Putting everything at the same level either drowns the context or risks a critical miss.
The answer: **tiers**, each with its own loading profile, indexed on *the cost
of forgetting*.

## 2. The model — 4 tiers (T1 → T4)

| Tier | Name | What it is | Storage (reference) | Access |
|---|---|---|---|---|
| **T1** | Guardrails | Behaviour rules, security conventions, invariants — small, fits in the initial context | always-loaded rules (`AGENTS.md` / `PROJECT.md` / `rules/`) | **always in context**, never via a tool call |
| **T2** | Active context | State of the current session: active plan, ticket, branch, phase | volatile *snapshot* (frontmatter of the current plan + env variables) | in context |
| **T3** | Plans & Ideas | Narrative history of decisions: plans + raw ideas | `plan-*.md`/`idea-*.md` files + derived index | in context (current plan) **or** tool call (history) |
| **T4** | Knowledge | Reusable lessons: resolved incidents, gotchas, stable architecture decisions | structured files (YAML) + FTS5 index | **tool call only** (search) |

Key implementation point: **T3 and T4 share a single index** (SQLite FTS5); the
distinction is made by a `type` field (`plan` / `idea` / `knowledge`). The index is
**derived** (rebuildable) from the source files, never the source of truth.

## 3. The guiding principle

**Loading indexed on the cost of forgetting.**

- **T1 always loaded, never via a tool call**: a silent miss on a security
  rule is catastrophic → it is injected systematically (at session start).
- **T3/T4 via a tool call**: a miss is costly but not catastrophic → they are searched
  on demand, without polluting the context by default.

This is the memory version of the principle "index loaded into context, facts searched on
demand".

## 4. The T4 (knowledge) interface — search + suggestion, never a direct write

The knowledge tier is exposed by an **MCP server** with **exactly two** tools:

- **`search(query, filters)`** — full-text search (FTS5, bm25 ranking) over the
  index, restricted to `type = knowledge`. Filters: tags, application domain, limit.
- **`suggest(content, metadata)`** — writes a **suggestion** to a holding area
  (`_suggestions/`), status `pending_human_review`. **Never enters the canon.**

Cardinal rule, **encoded in the code**: there is **no** `store` tool. An agent
can never write directly into the canonical memory. This is the doctrine
**"bounded meta: the agent proposes, the human disposes"** applied to memory:

```
agent → suggest → _suggestions/*.yaml (pending)
                     → human review (edits / anonymises)
                        → moved into the canon   OR   deleted
```

This **two-step write, gated by the human**, is the central guarantee of the tier:
institutional knowledge does not corrupt itself.

## 5. Lifecycle of a knowledge entry

- **Atomicity** — "one fact per unit": one file = one entry = one atomic rule.
- **Strict admission** — something is suggested only if the human asked for it **or** if the
  finding recurred across several distinct sessions. *(A prompt convention, not
  a lock in the code — see §8.)*
- **Dated & typed** — each entry carries `created` (date), `created_by`
  (`human | agent_suggested`), a source `type` (`incident | decision | convention |
  lesson`), an optional severity. Date-sequential identifiers.
- **Invalidation** — manual deletion by the human + purge of orphans when the
  index is rebuilt. *(No automatic TTL/expiry in V1 — see §8.)*
- **T4 → T1 promotion** — a critical/universal lesson can be promoted to a guardrail
  (human decision).

## 6. Related artefacts

- **Idea registry** = T3 (one idea = one file) — raw capture, no analysis.
- **Plans** = T3 (a pair: human-readable plan + agent-readable plan).
- **Backlog** — no dedicated artefact: played by the idea registry + the external trackers
  declared per project. (Not to be reified into a tier of its own without reason.)

## 7. magcc projection (settled design — step 2)

> **Status: compiled at step 2.** The "future milestone" sketch is settled. This section
> fixes decisions **D1–D4** (validated by the human); the entity spec (frontmatter
> template, `knowledge.toml`, lossy token, matrix) lives in [`IR-SPEC.md`](IR-SPEC.md)
> §8.3 / §11.

**D1 — Emitted vs runtime, per tier.** Only **T1** and **T4** produce an emission; T2/T3
remain outside compilation:

| Tier | magcc status (step 2) | IR source | Emission target | Runtime (not compiled) |
|---|---|---|---|---|
| **T1** Guardrails | **EMITTED (compiled)** — core of the workstream | `setup/memory/guardrails/*.md` | `CLAUDE.md` / `AGENTS.md` (root, always-loaded) / `.pi/APPEND_SYSTEM.md` (append, conditional on trust — §7 below) | — |
| **T2** Active context | **NOT compiled** | — | — | session state (active plan, branch, phase) |
| **T3** Plans & ideas | **ALREADY COVERED** (outside the memory entity) | plan and idea directories + the project's planning tooling | *(nothing new emitted)* | derived FTS5 index |
| **T4** Knowledge | **THIN EMISSION (wired)** | `setup/memory/knowledge.toml` → `Setup.mcp` | `.mcp.json` / `opencode.json` (pi: absent, no MCP in V1 → `WARN`) | YAML canon + FTS5 index (server) |

> Emitter nuance: always-loaded T1 is a **new emission capability** (until now magcc
> emitted **no** root `CLAUDE.md` / `AGENTS.md` — greenfield). The T4 MCP path
> **already exists** (`McpServer` entity + emitters, IR-SPEC §8.2): T4 reuses it
> with no new code.

**D2 — IR form.** T1 = `setup/memory/guardrails/<id>.md`, **one atomic rule per
file**, minimal neutral frontmatter (`id`, `title?`, `applies_to?`, `severity?`) + body =
the rule. T4 = **option A (chosen)**: `setup/memory/knowledge.toml` (a neutral `McpServer`
declaration) that the **resolver folds into `Setup.mcp`** at build time (the existing MCP
emitters emit it **with no new code**). **Option B (fallback)**: the server stays an ordinary
`setup/mcp/knowledge.toml`, with `setup/memory/` carrying only T1. Exact template:
[`IR-SPEC.md`](IR-SPEC.md) §8.3.

**D3 — T1 targets (always-loaded), the real emitter novelty.** Claude Code loads the root
`CLAUDE.md` at start-up (pure markdown, recommended < 200 lines); opencode auto-discovers the root
`AGENTS.md` (pure markdown, no frontmatter, no `@` imports). **Distinct** root files
⇒ no path collision. (i) the generated header (R4) is a **block HTML
comment**, **stripped before injection on the Claude Code side** ⇒ present **without costing
context**; (ii) **to be confirmed at run time** on the opencode side: order of root `AGENTS.md` vs
global (**concatenation vs first match**) and possible **double loading** if `AGENTS.md`
is also in the `instructions` key → **recommendation: emit the root `AGENTS.md` alone**, outside
`instructions`, and confirm at the smoke test; (iii) **V-next opportunity** (out of scope
for step 2): `applies_to` → `.claude/rules/<id>.md` + native Claude Code `paths:` (lossy
on opencode, no path-scoped equivalent); at step 2, `applies_to` remains an **annotation
rendered in the body**, all guardrails being emitted as always-loaded.

> **D3bis — pi, added as a 3rd target (measured).**
> `.pi/APPEND_SYSTEM.md` is a dedicated path (no collision with `CLAUDE.md`/
> `AGENTS.md`) and really loaded, **once**, appended to the system prompt —
> but **conditional on project trust** (`/trust`/`--approve`), unlike the
> context files pi reads natively outside trust: without trust, T1 is
> **silently absent** there. Another nuance specific to pi: in a repository that also emits
> `AGENTS.md` (opencode, content byte-identical to `CLAUDE.md`), pi reads it **natively and
> outside trust** — once the project is trusted, the same neutral content loads **twice**
> into the system prompt (`.pi/APPEND_SYSTEM.md` + `AGENTS.md`). Duplication **accepted**
> (each emitter remains a pure function of the IR, never coupled to the presence of
> another target) rather than corrected — detail: [`IR-SPEC.md`](IR-SPEC.md) §8.3d.

**D4 — Lossy WARN.** New token **`memory:guardrails`** (T1) added to
`setupFeatureDemands` **and** to the `capabilities()` of the three current targets (Claude Code,
opencode, pi) → **0 WARN** (all know how to emit always-loaded content — the pi trust
caveat above is orthogonal to this lossy calculation, see D3bis). T4 **reuses the existing
`mcp` token** (folded server) → WARN on a target without `stdio` MCP: **pi has none in
V1** → systematic `WARN` on that target, in addition to the managed API. **T2/T3 = no
demand.**

**Fidelity to the reference implementation — magcc wires, it does not reimplement.** The knowledge server = **exactly
2 tools** (`search` / `suggest`), **no `store`** (direct write forbidden by
construction), **stdio** transport, **derived / rebuildable SQLite FTS5** index (never
the source of truth), **human-gated 2-step** cycle (agent → `suggest` → `_suggestions/*.yaml`
`pending_human_review` → the **human** moves / edits into the canon + rebuilds the index). The **YAML
canon and the index are runtime** (not compiled). The **3 non-features** (§8: `usage_count`
never incremented, no TTL, "3+ sessions" threshold not enforced by `suggest`) remain
**documented conventions** at step 2 — magcc wires the server **as is** and **does NOT
make them executable** (lock / TTL); making them executable would be a later
**human decision**.

## 8. What V1 of the reference implementation does NOT do (not to be reproduced naively)

- **No automatic invalidation**: no `expires_at`/TTL; obsolescence = manual
  deletion.
- **Automatic T4→T1 promotion is dead**: the usage counter meant to trigger it is
  never incremented (V2 not implemented) → promotion remains 100% human.
- **"3+ sessions" admission threshold**: a prompt convention, **not enforced** by the
  `suggest` tool (which accepts any well-formed entry).

These three points are **human conventions**, not code guarantees. For magcc,
either we accept them as documented conventions, or we make them executable (admission
lock, TTL) — a decision to be taken at the integration milestone.

## 9. Next steps

1. ✅ This doc — model fixed, faithful to the reference implementation (§1–§6).
2. ✅ **IR form settled (step 2)**: `setup/memory/` (T1 `guardrails/*.md` + T4
   `knowledge.toml`); emitted vs runtime fixed in §7 (D1); entity template in
   [`IR-SPEC.md`](IR-SPEC.md) §8.3.
3. ✅ **Compilation (step 2)**: core (`Guardrail`/`Memory` types + parse + T4
   option A fold + `memory:guardrails` token) → emitters (T1 always-loaded `CLAUDE.md` /
   `AGENTS.md`; T4 via the existing MCP path) → `loadMemory` in the CLI → 0-drift parity
   + tests. Lossy WARN per target via `capabilities()` (D4).
