---
phase: foundation — build approach & scope
statut: accepted
created: 2026-07-01
entrees: ADR-001-compiler-stack.md · IR-SPEC.md
nature: DECISION (ADR)
---

# ADR-002 — Build approach & target scope

ADR. Settles **build vs contribute vs wedge** (a question left open by the
comparison with existing rule-synchronisation tools) and **fixes the scope of the
targets** for V1.

> Trigger: the comparison recommended **option C (wedge)**. The author chose
> **option A (build from scratch)** — but *tightened to 2 targets*, which removes the
> main weakness of A (redoing rulesync's breadth).

---

## 1. Decision

1. **Build from scratch**, in TypeScript/Bun (see [`ADR-001`](ADR-001-compiler-stack.md)).
   No dependency on rulesync/ai-rulez as a foundation.
2. **Emitter scope = Claude Code + opencode only** for V1. No
   3rd target (Agent SDK emission is **set aside**; the ~40 other harnesses are
   not a goal). *(Amended since: a 3rd target, `pi`, has been added — see
   [`IR-SPEC.md`](IR-SPEC.md) §11.)*
3. **"Inspired by what exists"**, not reinvented blindly. We deliberately borrow:
   - from **ai-rulez**: the idea of a **declarative emitter** (a backend = a spec, as little
     code as possible) and the **effort tier** (`low…max`) next to the model tier;
   - from **rulesync**: the canonical **hook event vocabulary** and, later,
     the **reverse import** (adoption ramp).
4. **A graphical pipeline editor is off the V1 critical path**: pipelines are modelled in
   the IR (Orchestration axis, see [`PIPELINE-IR.md`](PIPELINE-IR.md)); an editor comes later.

## 2. Why tightened A, and not C

| Criterion | What tightened A gives |
|---|---|
| Fine control | Total — model, emission, conventions, all yours |
| Tooling | A clean, importable TS core (the asset no third-party tool offers) |
| Existing | Existing agent definitions, and a build-time inheritance model to carry over |
| Cost (A's weakness) | **Neutralised**: 2 emitters, not 40 |
| Dependency risk | None — no single-maintainer foundation breaking under you |

C is not disowned: if breadth ever becomes a need, the **reverse import** or
the rulesync interop remain open through the [`BACKEND-CONTRACT`](BACKEND-CONTRACT.md).

## 3. What we give up (accepted)

- The **breadth of targets** (40+) and rulesync's **reverse import** — not a V1 need.
- The head start in maturity — we start from zero, in exchange for control.

## 4. Consequences

- We maintain **2 emitters** ourselves (low cost).
- Adding a target later = an `emitter-<id>` package that conforms to the contract, **zero
  impact** on the others.
- The `IR-SPEC` remains the reference; V1 implements only a **slice** of it (agents
  first; V1 delivered).

## 5. Status

Accepted. **Supersedes** the "option C" recommendation of the comparison with what exists
for V1.
