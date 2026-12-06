---
title: Doctrine — vision and axes
statut: stable
created: 2026-06-30
nature: FOUNDATION
---

# Doctrine — vision and axes

Founding document. It sets out **the problem**, **the doctrine** and **the conceptual model
in three axes**. This is the "why"; the
"what" (vocabulary) is in [`01-concepts.md`](01-concepts.md), the "how"
(format) in [`IR-SPEC.md`](IR-SPEC.md).

---

## 1. The problem

The concepts of agentic programming — provider, model, harness, agent, hook,
tool, command, pipeline — are **reimplemented from scratch by every harness**, with
incompatible formats. Defining a fleet of agents for Claude Code, then redefining it
for opencode, then for an SDK, is the same conceptual work done three times,
expressed three different ways — and three sources of truth to keep consistent by hand.

The cost is not the initial writing; it is **drift**: an agent fixed on one side and
not the other, a security hook present on one harness and forgotten on the next.

## 2. The doctrine

> **Define once. Compile for N harnesses.**

A **single**, **harness-neutral** description of the agentic setup is the only source
of truth. The configurations specific to each harness are **derived** from it — generated,
never edited by hand. Fixing an agent = editing the source = regenerating all the
targets. Consistency is no longer a discipline, it is a property of the build.

Three requirements follow:

1. **Neutrality.** The source format resembles no particular harness
   (see §3, the coupling trap).
2. **Explicit loss.** What a harness cannot express is *documented and reported*
   at build time, never silently lost.
3. **Determinism.** Regenerating = producing exactly the same files (idempotence),
   so drift can be detected with a simple diff.

## 3. The trap being corrected: source ↔ harness coupling

Authoring directly in one harness's format — for instance a harness directory
(`.opencode/`) that is **both the canonical source AND a target** — privileges that
harness; adding a 3rd harness then means starting from a competitor's format.

The correction is the core of this project: a neutral **intermediate representation (IR)**,
distinct from any harness. opencode then becomes **one backend among
others**, exactly like Claude Code or pi. The source resembles nothing
deliverable; each deliverable is a projection of the source.

## 4. The three-axis model

The spontaneous hierarchy "provider → model → harness → {agents, hooks, tools,
plan, commands} → pipeline" mixes things of different natures. It is recomposed into
**three orthogonal axes** (these are not stacked layers or numbered
levels: they are independent axes, designated by name).

| Axis | Contains | Nature |
|---|---|---|
| **Substrate** (of execution) | provider · model · harness | *Where* it runs (runtime). Selectors, not a tree. |
| **Definitions** (capabilities) | agents & delegation · tools · hooks · commands | *What*: what is written once |
| **Orchestration** | pipeline | *How* it is chained together |

Two corrections to the spontaneous hierarchy:

- **The (action) "plan" is not a peer of `tools`/`hooks`.** It is a *cross-cutting
  protocol*: it materialises as a hook (gate), a command, an agent and an
  artefact. It lives in the Orchestration axis, not among the building blocks of the Definitions axis.
- **"Harness" was doing double duty**: it designated both the *runtime* (Substrate
  axis) and the *container of the definitions* (Definitions axis). The whole doctrine
  rests on separating the two: definitions are neutral, the runtime is a
  target.

The Substrate axis is not hierarchical either: one harness can target several
providers (opencode hits copilot *and* anthropic), and the model is chosen *per
agent* via a tier. These are **independent selectors**, not levels of a tree.

## 5. The mental model: a compiler

Formally, this project is a **compilation chain**: a frontend (authoring in
IR), an IR, backends (one emitter per harness).

```
  FRONTEND            IR        RESOLUTION              BACKENDS
  (authoring)                   (build time)            (emitters)

  setup/ ──────────► IR ──────► inheritance + mapping ► .claude/   (Claude Code)
  (Definitions +                model + projection      .opencode/ (opencode)
   Orchestration, neutral)      + parity check          .pi/       (pi)
```

Invariant: everything is **resolved at build time**, nothing at runtime. The right analogy is not
OOP with dynamic dispatch but **template inheritance** (Jinja `{% extends %}`, Dockerfile
`FROM`). Details in [`IR-SPEC.md`](IR-SPEC.md) §1.

## 6. What this doctrine adds

The **neutralisation of the IR** (§3) and a **compiler in TypeScript** (see
[`ADR-001`](ADR-001-compiler-stack.md)): a typed core, testable
in memory, importable by other tools.

## 7. Scope and non-scope

- **In scope**: the IR format, the resolver, the emitters, the CLI, parity.
- **Out of scope**: running agents in a sandbox/container, local inference.
  The compiler does not depend on them.
