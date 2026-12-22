---
title: BACKEND-CONTRACT — emitter contract
statut: stable (V0.1)
created: 2026-06-30
nature: CONTRACT
entrees: IR-SPEC.md · ADR-001-compiler-stack.md
---

# BACKEND-CONTRACT — emitter contract

A contract fixing what an **emitter** (backend) must provide for a harness to become
a compilation target. Source of truth for any backend author: you implement
**this document**, not the details of an existing emitter. It describes the *output* of a setup
(not an execution runtime).

> Adding a harness = writing an `emitter-<id>` package that satisfies this contract. Zero
> impact on the other emitters (principle P6, degradability).

---

## 1. Definition

An **emitter** transforms the **flat IR** (output of the resolver: inheritance and tiers already
resolved — see [`01-concepts.md`](01-concepts.md) §Resolver) into the set of configuration files
of **one** harness. It never reads the raw (unresolved) IR; it knows
neither inheritance nor the other backends.

## 2. Interface (TypeScript)

```ts
interface Emitter {
  /** Stable slug of the backend: "claude-code" | "opencode" | "pi" | "agent-sdk" | … */
  id(): string;

  /** Supported IR features — used to compute the losses (lossy) at build time. */
  capabilities(): Set<Capability>;

  /** Emits the harness files from the flat IR. PURE: no disk write
   *  here — the emitter returns descriptors, the I/O is done by the CLI.
   *  `options`: emission settings specific to this target (IR-SPEC §9), optional. */
  emit(ir: ResolvedSetup, options?: EmitterOptions): EmittedFile[];
}

/** Bag of neutral keys specific to a target, which THIS target validates (outside the IR). */
type EmitterOptions = Readonly<Record<string, unknown>>;

interface EmittedFile {
  path: string;          // relative to the backend's output root
  contents: string;
  generated: true;       // enforces the "do not edit" header (see §4)
}
```

A declared capability is a **neutral token** (string) matched against the features
requested by the setup. Actual vocabulary (see `packages/core`: `setupFeatureDemands`):
`agent`, `command`, `tier`, `effort` (§5.1 — policy default OR declared field resolved
via `resolveEffort`), `capabilities` (tool allowlist), `access:readonly`,
`access:path-scope`, `agent:mcp-binding` (`Agent.mcp` binding), `hooks`,
`event:<session-start|prompt-submit|pre-tool|post-tool|stop|session-end>`, `mcp`,
`hook:on-failure-block` (`on_failure = "block"`, IR-SPEC §7), `memory:guardrails` (T1 always-loaded, IR-SPEC §8.3), `provenance-label` (header of an
inherited entry, IR-SPEC §11bis.11; one request per inherited agent, command, hook or guardrail,
see rule R4), and `option:<k>` for each emission
option `k` that the target renders (IR-SPEC §9; e.g. `option:packages` on the pi side). A backend
declares **only** what it renders natively: the absence of a token = a loss detected
at build time. Reflects the matrix of [`IR-SPEC.md`](IR-SPEC.md) §11.

## 3. Rules (the core of the contract)

| # | Rule | Reason |
|---|---|---|
| R1 | **Purity.** `emit()` does no I/O; it returns `EmittedFile[]`. | Lets any tool call the emitter in memory; makes emission testable. |
| R2 | **Idempotence.** Re-emitting the same IR produces byte-for-byte identical files. | The parity test detects drift with a simple diff. |
| R3 | **Losses through `capabilities()` only.** Any unsupported feature is *declared*, never silently ignored. The CLI emits a `WARN` for each feature present in the IR but absent from the target's `capabilities()`. **Implemented:** `setupFeatureDemands(setup)` (core, pure) projects the requested features; the CLI (`build`/`check`) diffs them against `emitter.capabilities()` — the **single source** — and emits a `WARN` per gap. In addition, the parser drops/falls back on any value outside the vocabulary (`capabilities`/`tier`/`event`) with a `WARN`: never a malformed `tools:`/`model:`/`event` emitted downstream. | Explicit lossy (principle P2). |
| R4 | **"Generated" header.** Every emitted file **in text/Markdown format** carries a header of the form "Generated from `setup/…` — do not edit by hand.". An entry **inherited** from a base whose label the project declares (`[setup] base_label`, IR-SPEC §11bis.11) names `<label>:<path inside the base>` instead of `setup/…`; the emitter that renders it declares the token `provenance-label` in its `capabilities()` (R3). **Exceptions**: (1) JSON outputs (`settings.json`, `.mcp.json`, `opencode.json`) have no comment syntax → the header is omitted there (the harness would reject a foreign key); (2) hook libraries (`hookLibs`) are emitted verbatim, no header: the importing hook expects the body as is. | Prevents manual editing of a target. |
| R5 | **No hard-coded project logic.** No project name, client name or specific path in an emitter. | Agnosticism. |
| R6 | **Input neutrality.** The emitter reads the neutral IR, never another harness's format. | No backend↔backend coupling. |

## 3bis. Neutrality criterion (D1-D4) — when an out-of-IR feature becomes a token

A feature developed **outside the IR** (typically an extension of a target's native pack,
e.g. a pi extension package) becomes a **neutral token** of the IR
(a new `Capability`, a new field resolved by `setupFeatureDemands`)
only if the following five conditions are **all** met. Written to be **testable**
by a third party without having to consult the author — not a slogan.

### D1 — The five conditions

| # | Condition | Test |
|---|---|---|
| 1 | **Two targets, two proofs.** At least two targets registered in `EMITTERS` (`packages/cli/src/project.ts`) can render the feature, each backed by a **citable** proof (`file:line` of the harness's docs, or command output) — never an intention or a "planned" feature. | Two verifiable citations, one per target. |
| 2 | **Expressible without a harness name.** The IR field and the token are written without naming `pi` / `claude-code` / `opencode` or a concrete model id (principle P1, IR-SPEC §2). | `grep` of these names in the `packages/core/**` + `setup/**` diff = **0**. |
| 3 | **Declared degradation.** A row of the `IR-SPEC.md` §11 matrix carries the token, with ✅/◑/❌ **per target**, **no** empty cell; the token is **absent** from the `capabilities()` of every target that does not render it — hence a `WARN` at build time for that target (R3). | `magcc build` WARN on each target without the token in `capabilities()`. |
| 4 | **Bounded output cost.** The promotion changes the output **only** of the targets that render the feature; `magcc check` stays at **0 drift** everywhere else; composed projects (which extend a base) are regenerated and their outputs committed. | `magcc check` green; output diff limited to the targets concerned. |
| 5 | **Traced decision.** Review by a reviewer distinct from the author **and** explicit human sign-off; an **ADR** if the promotion changes an existing target contract (e.g. a contract already fixed by an earlier ADR). | Review + sign-off recorded in the promotion decision; ADR if applicable. |

### D2 — Mechanical dividing line (guard against scope creep)

A feature that **would need a new IR field** to exist is, by
construction, an **emitter** feature — never a pack feature. The pack cannot
"need" an IR field: it never reads the IR (D3). This dividing line is what
keeps every ◑/❌ of the §11 matrix (IR-SPEC.md) from becoming a candidate through mere
habit — a token absent from a target remains a **documented** lossy, not systematically
a promotion work item.

### D3 — Structural boundary rule

An extension of a native pack **never reads `setup/` nor the IR**. Its only allowed
inputs: the emitted artefacts of a target (generated `.pi/**`, for instance), **local**
registries, and the git state of the current
repository. A pack that started reading the IR or `setup/` would become an undeclared
**second compiler** — which is what this rule structurally forbids, verifiable
by `grep '@jbr589/core'` / `grep 'setup/'` on the pack's code **outside its tests** (a
documented exception exists for format anti-drift tests, which import an
emitter to compare a real output — never outside `test/`).

### D4 — Promotion process

Promoting a pack feature to an IR token is done in a **dedicated work item**, never as a
side effect of the work that discovers the need. The work item that spots a candidate
**records it as a candidate** for a later work item; the promotion itself works through the five D1 conditions as the
success criterion of its own steps.

## 4. What an emitter must produce (per concern)

For each IR concern, the emitter emits the harness's native form — or declares the
loss. Reference for the mappings: [`IR-SPEC.md`](IR-SPEC.md) §5–§8.

| IR concern | Emitter obligation |
|---|---|
| Agent (`tier`, `capabilities`, `access`, prompt) | Emit the native agent definition; resolve `tier`→model according to the target; translate `capabilities`→tool names; apply `access` on a best-effort basis (see §5). |
| Hook | **Do not rewrite the logic**: wire the canonical Node `.mjs` body (`node <path>` on the Claude and pi side — thin extension that spawns `node`; import of `evaluate` in process on the opencode side). If the harness has no hooks → `WARN`. |
| Command | Emit the command/skill; translate the `args`; report the losses (e.g. an arg `default` not supported). |
| MCP | Emit the server declaration; report `stdio` if not supported. |
| Pipeline | V2 — emitted as commands + docs. |

## 5. Losses per backend (reference)

Summary of the capability matrix ([`IR-SPEC.md`](IR-SPEC.md) §11). ✅ native ·
◑ documented degradation · ❌ not emitted (`WARN`).

| IR feature | claude-code | opencode | pi | agent-sdk (local) | agent-sdk (managed) |
|---|---|---|---|---|---|
| `effort` (§5.1 IR-SPEC) | ✅ (`effort` field, agent AND command) | ❌ (loss, `WARN` — no neutral effort field on the opencode side) | ◑ (agent only, via `thinking:`; command → dedicated `WARN`) | ✅ (`output_config.effort`) | ✅ (agent's model config) |
| read-only `access` | ◑ (via tool allowlist) | ✅ | ◑ (via tool allowlist, same pattern as claude-code) | ◑ (policy) | ◑ |
| fine path-scope `access` | ◑ (→ global hook) | ◑ (editing tools only, `WARN`) | ◑ (→ global hook) | ◑ | ❌ |
| Hooks | ✅ | ✅ (JS wrapper) | ✅ (TS extension, spawns node) | ✅ (callback) | ❌ |
| MCP `stdio` | ✅ | ✅ | ❌ (absent in V1, `WARN`) | ✅ | ❌ |
| Arg `default` | ◑ (loss) | ◑ (loss) | ✅ (native — the only target without a loss) | ✅ | ✅ |
| `packages` emission option (`option:packages`, IR-SPEC §9) | ❌ (`WARN` if requested) | ❌ (`WARN` if requested) | ✅ (`.pi/settings.json`) | ❌ (`WARN` if requested) | ❌ (`WARN` if requested) |

An emitter **must** reflect this column in its `capabilities()`: that is what makes
the `◑`/`❌` detectable at build time rather than discovered at run time.

## 6. Lifecycle of a build

```
1. parse    : setup/ → raw IR
2. resolve  : raw IR → flat IR (inheritance + model-policy)
3. emit     : for each target → emitter.emit(flat IR) → EmittedFile[]
4. warn     : diff IR_features × capabilities() → list of losses
5. write    : the CLI writes the EmittedFile entries (I/O outside the emitter, see R1)
6. verify   : regenerate in tmp, diff vs committed output → 0 diff required (R2)
```

### 6bis. Ownership contract — what a build owns on disk

Originally, this cycle was **purely additive**: `write` only writes
what `emit()` produces and never deletes anything; `verify` only diffs the files
**currently** emitted. An output path that stops being emitted (rename, removal
of a backend) therefore stayed on disk, **tracked** by git, invisible both to
`git status` (nothing changed in the tracked tree) and to `verify` (0 drift only covers
what is still emitted) — experienced in practice (a leftover hooks directory after a
rename of an output directory) before being fixed.

The **ownership** contract answers "what does a build own on disk?",
**derived mechanically** from the emitted paths — never from a hand-maintained allowlist:

- **Owned root** = the first segment (before the first `/`) of each emitted path
  that **contains** a `/`, applied **recursively** below. An emitted path
  **without** a `/` (a file at the repository root — `CLAUDE.md`, `AGENTS.md`, `.mcp.json`,
  `opencode.json` are four today) is owned **by exact path**, never
  by its directory.
- **The repository root (`.`/`""`) is therefore never an owned tree**, even when
  files are emitted directly there — this is the guarantee that stops any legitimate
  file at the root (`README.md`, `package.json`, …) from becoming a candidate for
  anything whatsoever.
- **Orphan candidate** = a path **tracked by git** (`git ls-files` from the output
  root) that falls under an owned root but is **no longer** part of
  the set emitted by the current build. `git ls-files` excludes ignored files
  **by construction** — no "never touch" path allowlist to
  maintain: any orphan candidate is, by definition, tracked, hence **recoverable**
  (`git checkout`/`git log`) before any deletion.
- **Output root outside a git repository** (composed project with `[emit] out`, IR-SPEC
  §11bis): detection has nothing to query — an explicit `WARN`, **0 candidates**,
  never a fallback that would invent an owned set.

**New fact.** `write` stays additive (its definition does not change: it keeps
writing only what `emit()` produces) and `verify` stays blind to orphans by
construction (0 drift still covers the files **currently** emitted). What the
ownership contract adds is **separate** from these two steps: the CLI's check
**detects and names** the orphan candidates (failure with an exit code distinct from 0-drift
parity); an explicit build mode (`build --prune`), outside the default cycle, deletes them
over the set derived above — never by default, never over a glob.

## 7. What the contract does NOT impose

- **No single output format**: each emitter produces what its harness expects
  (Markdown+frontmatter, JSON, TS…).
- **No feature parity**: a backend is allowed to be lossy — it must only
  *declare* it (R3).
- **No order between emitters**: they are independent (R6); one can be removed
  (`--without <id>`) without affecting the others.

## 8. Status

V0.1 — frozen together with [`IR-SPEC.md`](IR-SPEC.md) V0.1. The exact `Capability` names will be
settled when `packages/core` is written.
