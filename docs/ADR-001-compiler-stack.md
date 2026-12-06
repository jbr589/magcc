---
phase: foundation — compiler implementation language
statut: accepted — §3.3 (hook bodies) amended by ADR-003
created: 2026-06-30
entrees: IR-SPEC.md
nature: DECISION (ADR)
---

# ADR-001 — Compiler implementation language & stack

ADR. Fixes **what the compiler is written in**: the compiler that turns the neutral IR
(`IR-SPEC.md`) into per-backend setups (Claude Code, opencode and pi; a local Agent SDK target is a future one, V2, not emitted today).
It does not concern the *authoring format* (= the IR, already specified), but the **code of the
generator**: resolver, emitters, CLI, tests.

> Trigger: the compiler is *tooling-with-logic* (it parses, resolves and emits). This ADR records
> the language and the stack it is written in, so that the answer is derivable.

> **⚠️ Amends (2026-07-01)**: decision §3.3 "emitted hook bodies in bash" is
> **replaced** by [ADR-003](ADR-003-hooks-node-canonical.md) — the bodies are now
> **Node `.mjs`** (native Windows support, no silent fail-open). The text below
> is kept as is, as a record of the original decision.

---

## 1. Context

A generator core is **application logic**: frontmatter parsing, a tree merge at section
granularity, model resolution. It needs real types and a manipulable AST, which a shell
core cannot give. Besides, interface tools (UI, console) are
written in TS and must be able to drive the compiler.

## 2. Rationale

Application code with logic belongs in a typed language; the TypeScript ecosystem also
provides what the compiler needs (JSON Schema validation, typed AST, a test runner). The
compiler is application code, hence **TypeScript**.

## 3. Decision

1. **The compiler is written in TypeScript.** Resolver (inheritance + model
   mapping), emitters, CLI, parity — all in TS. Real types and a real AST instead of a text-processing core.

2. **Runtime & packaging = Bun.** Native TS (zero build step to run),
   **single binary** distributable via `bun build --compile`, built-in test runner
   (`bun:test`). See §6.

3. **The emitted hook bodies stay bash** *(⚠️ amended by ADR-003: now Node
   `.mjs`)* (shell glue, latency: a
   `PreToolUse` fires on every tool call — bash ~5 ms vs Node cold start
   ~50–150 ms). The TS compiler **generates and wires** the hooks; it does not rewrite
   their logic. Wiring per backend:
   - Claude Code → a `settings.json` entry (`type:"command"` → the `.sh`).
   - opencode → a thin `.js` plugin that `runBashHook(<.sh>)`.
   - Local Agent SDK (future target, V2 — not emitted today) → a hook callback that shells out to the `.sh`.

4. **Architecture = monorepo workspaces**, one package per responsibility:

   ```
   packages/
     core/                 # PURE: parse → resolve → emit. Zero I/O.
     cli/                  # thin wrapper (build / check / plan)
     emitter-claude-code/
     emitter-opencode/
     emitter-pi/
   ```

   `core` has no I/O (input: IR in memory; output: file descriptors).
   The emitter contract (IR-SPEC §9) becomes a **TS interface**: `emit(ir): File[]` +
   `capabilities(): Set`. Adding a harness = one package, zero impact on the others.

## 4. What explicitly stays OUTSIDE TypeScript

- **Sandbox/docker glue**: out of scope for the compiler (separable module).
- **Emitted hook bodies**: bash (see decision §3.3) — *⚠️ amended by ADR-003: the bodies
  are now Node `.mjs`; this point is no longer part of the "outside TypeScript" set*.

→ "Full TypeScript" here means **the compiler**, not "rewrite everything".

## 5. Consequences

- Positive: types for the IR, JSON Schema validation of the artefacts, a manipulable AST,
  clean tests; modularity by package; compiler drivable through a typed API; single
  distributable binary.
- Cost: Bun adds one more development runtime (node was already there for the
  opencode plugins and remains the runtime of the distributed bundle).

## 6. Runtime and test runner

Choosing **Bun** (`bun:test`) rather than a Node-based test stack:
- the **single binary** (`bun build --compile`) directly serves the distribution of a
  CLI compiler — a deliverable that a Node test stack does not provide as simply;
- native TS with no build pipeline reduces friction;
- the test runner is built into the runtime: no extra dependency.

## 7. What this ADR is NOT

- Not a mandate to migrate existing bash to TS.
- Not TS in the hooks (bodies = bash, decision §3.3) — *⚠️ amended by ADR-003
  (bodies = Node `.mjs`)*.
- Not a challenge to the neutral IR (`IR-SPEC.md`) — orthogonal.

## 8. Status

Accepted (decisions: TS compiler, Bun runtime, bash hooks, monorepo).
Unblocks the writing of the `packages/core` skeleton + first emitter.
**Amended on 2026-07-01**: §3.3 (bash hook bodies) replaced by
[ADR-003](ADR-003-hooks-node-canonical.md) — canonical bodies in Node `.mjs`.
