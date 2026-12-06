---
title: PIPELINE-IR — neutral pipeline modelling (Orchestration axis)
statut: V0.1 spec — schema + TOML serialisation (`renderPipelineToml`) implemented in V1, no graphical editor shipped (out of V1 scope, ADR-002); V1 execution of the DAG + branch + bounded-loop subset through the /pipeline-run command (harness dispatch); native runtime (workflow runner) remains V2
created: 2026-07-01
updated: 2026-07-17
nature: SPECIFICATION
entrees: IR-SPEC.md §10 · 01-concepts.md (Pipeline)
---

# PIPELINE-IR — neutral pipeline modelling

Makes the **Orchestration / Pipeline axis** a **first-class schema** (promoted from the
"deferred" list of [`IR-SPEC.md`](IR-SPEC.md) §10). Defines how to describe a pipeline (e.g. plan → exec →
review) in a **neutral** way, editable visually, and **compilable** to the
orchestration primitives of each harness.

> **Status**: the schema is **implemented in V1** — types + validation +
> TOML export in `@jbr589/core` (module `pipeline.ts`: `validatePipeline`,
> `renderPipelineToml`), `pipeline/*.toml` pipelines parsed at build time. Authoring target:
> you **build** a pipeline (visually or in TOML) → you **compile** it into commands +
> agents + driver + state. **Execution is V1 for a subset**: the `/pipeline-run`
> command (§8) dispatches the nodes {`start`, `end`, `agent`,
> `command`, `branch`} to the harness and runs a bounded loop over back edges. The **generated
> `.sh` driver, for its part, remains readable documentation** (§8), inert — never executed;
> `parallel`/`join`/`hook` remain out of scope for V1 (§11); no harness has a
> **native pipeline runtime** (that is V2).

---

## 1. Why a schema, when a pipeline already "exists" by hand

Without a schema, a plan → exec → review sequence **exists** but is **wired by hand** across
five disjoint primitives: slash commands + a routing table (in the agents' instruction
file) + git branches per phase + planner/orchestrator agents +
(in the case of a stateful workflow) a `state.json` state machine. The pipeline is an **emergent behaviour**, not an **artefact**.

Consequence: it cannot be edited, visualised, validated or replayed as an object. The
Pipeline IR turns it into a **single declarative piece of data**, from which everything else (commands,
driver, state) is *derived* — exactly the "define once" doctrine applied to
orchestration.

## 2. The model: a typed directed graph + state

A **pipeline** = `nodes` + `edges` + `state`. It is a **directed graph** (a DAG with loops
allowed through conditional edges) over a **typed shared state**. The model is deliberately
aligned with established practice (BPMN "pipeline objects + sequence pipelines", CWL/Argo `steps` + DAG,
GitHub Actions `jobs.needs`) rather than invented.

```toml
[pipeline]
id          = "feature-flow"
description = "Plan → phased execution → review."

[state]                      # typed variables, read/written by the nodes (§5)
ticket  = { type = "string", required = true }
scope   = { type = "string", default = "module" }
verdict = { type = "enum", values = ["approved", "rejected"] }
```

## 3. Node type vocabulary

Closed and neutral. Two families: **work** (refers to an IR artefact) and **control**
(structures the graph).

| `type` | Family | Role | Refers to |
|---|---|---|---|
| `start` | control | single entry of the pipeline | — |
| `end` | control | exit (several allowed) | — |
| `agent` | work | delegates a task to an agent | `ref` = agent id |
| `command` | work | runs a command | `ref` = command id |
| `hook` | work | deterministic checkpoint (gate) | `ref` = hook id |
| `parallel` | control | fan-out: activates all outputs | — |
| `join` | control | barrier: waits for all inputs | — |
| `branch` | control | router: picks the output according to a condition | — |

Optional `runner` field (`agent` by default | `delegate`): the node's executor, **reserved for
`agent` nodes** in this iteration; a `delegate` node takes its `label` as its statement
(mandatory). Value outside the vocabulary: WARN + dropped.

```toml
[[node]]
id   = "audit"
type = "agent"
ref  = "reviewer"
label  = "Audit module X"
runner = "delegate"       # executor: agent (default) | delegate — agent nodes only, label required

[[node]]
id   = "plan"
type = "command"
ref  = "draft-plan"       # → commands/draft-plan (existing IR)
agent = "planner"         # override of the executing agent (optional)

[[node]]
id   = "exec"
type = "command"
ref  = "run-plan"

[[node]]
id   = "review"
type = "command"
ref  = "pre-merge-check"
agent = "reviewer"
```

## 4. Edges & conditions

An edge = `from` → `to`, with an optional `condition` (a guard evaluated on the state).
Several outgoing edges + conditions = routing. A back edge = a loop.

```toml
[[edge]] { from = "start",  to = "plan" }
[[edge]] { from = "plan",   to = "exec" }
[[edge]] { from = "exec",   to = "review" }
[[edge]] { from = "review", to = "end",  condition = "verdict == 'approved'" }
[[edge]] { from = "review", to = "plan", condition = "verdict == 'rejected'" }   # loops back
```

Conditions are **neutral expressions** over `state` (equality, presence,
booleans). No arbitrary code — to stay compilable and statically analysable.

## 5. State

A bag of typed variables, declared in `[state]`, **written** by the nodes (a node can
emit `verdict`) and **read** by the edge conditions. It is the neutral equivalent of the
`state.json` of a state machine and of LangGraph's state channels — but declared, not coded.

## 6. Complete example: `feature-flow`

```
 start → plan → exec → review ──[approved]──→ end
                 ↑                   │
                 └──────[rejected]───┘
```

Four work nodes (one command each), a router on `verdict`, a rejection
loop.

## 6.1 Triage front end (promoting an idea into a plan)

A planning pipeline can **take an idea registry into account**: a captured
idea (the `capture-idea` command) can be **promoted** into a plan. This
front end is modelled upstream of `draft-plan`, with a **picking** `branch` (`triage`) on a
`promote` state. The ASCII diagram below illustrates the topology and the condition labels
(`promote == 'yes'|'no'`) on the edges:

```
 start → capture(idea) → triage ──[promote=='yes']──→ plan(draft-plan) → …
                            └──────[promote=='no']───→ end   (stays in draft)
```

```toml
[state.promote] { type = "enum", values = ["yes","no"], default = "no" }

[[node]] { id = "capture", type = "command", ref = "capture-idea" }
[[node]] { id = "triage",  type = "branch" }                       # picking
[[node]] { id = "plan",    type = "command", ref = "draft-plan", agent = "planner-agent" }

[[edge]] { from = "capture", to = "triage" }
[[edge]] { from = "triage",  to = "plan", condition = "promote == 'yes'" }
[[edge]] { from = "triage",  to = "end",  condition = "promote == 'no'" }
```

Two points of fidelity not to oversell:

- **The side effect of the promotion** — flipping the idea's frontmatter
  (`status: draft → promoted` + a link to the plan produced) — belongs to the **semantics
  of `draft-plan`**, *not* to a dedicated node. The `hook` node type (§3) references an
  *event-driven* hook (pre-tool…), ill-suited to a pipeline *step* side effect; this is
  accepted in V1 and deferred to the typing of produced/consumed artefacts (§11): the
  idea→plan link would then be a 1st-class dependency.
- **The `.sh` driver remains inert** (§8): it *announces* the routing
  (`ROUTING <id> (branch)`) and documents the graph, without dispatching anything. **But this pipeline
  does execute for real in V1** through the `/pipeline-run` command (§8): `capture` → `triage` →
  `plan` are indeed **dispatched** to the harness (an idea is created, a routing is observed
  on `promote`, then `draft-plan` is delegated to `planner-agent` if `promote == 'yes'`) — the
  promotion (the side effect above) always happens when `draft-plan` runs, but
  `/pipeline-run` reaches it **for real**, not only through the driver-doc, which
  merely announced it.

> Implementation note: a `branch` node **has no** generated `phase_<id>` function
> (it is a control router) — the driver emits an `echo "ROUTING …"` and then the `if/elif`
> on the state.

## 7. Example: a stateful workflow (state machine via routers)

A `state.json` state machine (e.g. a ticket workflow) is modelled as a pipeline of routers: each
state = a `branch` node that routes to the allowed transition according to `state.statut`.
The fan-out of phases (`run-plan`) is modelled by `parallel` → N `command` nodes →
`join`.

## 8. Compilation target (the driver-doc + the `/pipeline-run` command)

No harness has a **native pipeline runtime** (that remains V2, see §11 and IR-SPEC §10). The
Pipeline IR therefore compiles to **two complementary artefacts**, with distinct roles:

- The **generated driver**: a script (bash or TS, see
  [`ADR-001`](ADR-001-compiler-stack.md)) that **documents** the graph — it:
  1. sequences the nodes according to the edges (`echo "PHASE …"`);
  2. *announces* the dispatch of each `agent`/`command` node to the corresponding IR
     artefact (already emitted by the existing emitters) — as a placeholder, never a
     real call;
  3. evaluates the `condition`s on the persisted `state` (a state file = the generalised
     `state.json`), to announce the `ROUTING`;
  4. mentions `parallel`/`join` (fan-out/barrier) and the loops, without running them.

  The driver **remains readable documentation**, unchanged by this work: generated,
  committed, **never executed** as a runtime.

- The **`/pipeline-run` command** (an ordinary IR command, written in the project's setup
  and emitted like the others to `.claude/commands/pipeline-run.md`,
  `.opencode/command/pipeline-run.md`, …): the **real execution, in V1**, of the **{DAG, `branch`, bounded loop}** subset. It consumes
  `pipelines/<id>.json` (the normalised pipeline, emitted at build time from the source TOML — the same IR
  as the driver) and the persisted state `.magcc/pipeline-<id>.state`
  (`KEY=VALUE`, gitignored); it **dispatches** each work node (`agent`/`command`)
  to the harness, **routes** the `branch` nodes on the state, and **loops with a bound** (`MAX_ITERS`, default
  10, over the back edges).

The **split** between the two layers (`packages/core/src/pipeline-driver.ts`): the pipeline logic
stays **pure** in the core — `evalPipelineCondition` (evaluation of a §4 condition),
`pipelineNext` (next edge, first satisfied condition wins), `pipelineExecutionOrder`
(public wrapper of the topological order) — and it is the **`pipeline-run` CLI** (I/O: reading
`pipelines/<id>.json`, reading/writing `.magcc/pipeline-<id>.state`) that `/pipeline-run` drives
step by step. The core knows nothing about the disk (core purity invariant).

| Pipeline element | Emitted to |
|---|---|
| `command`/`agent` nodes | native commands/agents (existing IR emitters) |
| graph + conditions + state | **driver-doc** (inert) + runtime state file |
| real execution (V1, subset) | `/pipeline-run` command (harness dispatch) |
| `hook` | native hook wrapper (IR-SPEC §7) — `hook` pipeline node out of scope for V1 (§11) |

The pipeline thus stays **neutral**: the driver-doc is generated as a compiler
**artefact** (the core's `emitPipelineDriver()` function, not an `Emitter` interface —
unlike the target backends), whereas `/pipeline-run` **is** an IR command like
any other (emitted by the existing `Emitter`s). `parallel`/`join` (fan-out/barrier) and
the `hook` node remain **out of scope for V1** (§11); the harness's **native runtime**
(a 4th "workflow runner" backend, IR-SPEC §10) remains **V2**.

## 9. Prior art (why this model, and what is free)

- **Free niche**: no visual builder compiles a *neutral* pipeline to *several*
  runtimes (n8n/LangFlow/Flowise = their own engines; BuildShip/Vellum/ADK = single-target
  code generation). No adopted agent-pipeline **standard**; the only candidate: Oracle's
  *Open Agent Specification* (typed graph, early).
- **Lineage of the model**: declarative DAG + execution = BPMN 2.0, CWL, Argo Workflows,
  GitHub Actions (`needs`), Airflow. We inherit their metamodel (nodes + edges +
  guard), not a proprietary agentic format.

## 10. Visual editor (not shipped)

No graphical editor ships with the CLI: it is **out of the V1 scope** (ADR-002) and pipelines
are authored as TOML. The IR is nonetheless designed so that a future editor (nodes + ports,
connection validation) can produce a pipeline: the export would go through
`renderPipelineToml` (`@jbr589/core`, module `pipeline.ts`, pure — it does not touch the
disk). **Writing back to disk** is the calling tool's responsibility: the core has no I/O.

## 11. Deferred (V2+)

- **Sub-pipelines / pipeline inheritance (a node = a pipeline).** Deferred **for the SCHEMA**:
  no `subpipeline` node field enters the Pipeline IR as long as no runtime consumes it —
  the §8 driver remains a **documentary** artefact, and `/pipeline-run` (V1) only
  covers {`start`, `end`, `agent`, `command`, `branch`}, not the inlining of a
  sub-pipeline — adding it now would be **speculative schema debt**
  (IR neutrality, principle P1).
  A visualisation tool can nonetheless project "a node = a pipeline" today through a
  **rendering convention** without touching the IR (a machine whose
  inside is itself a pipeline, marked on the tool side). **Promoting the schema**
  (a real `subpipeline` node field + the driver that inlines it) remains V2.
- Strong typing of the artefacts produced/consumed between nodes (in the style of Mastra/CWL `out→in`).
- **Execution beyond the V1 subset.** Execution of **{DAG, `branch`, bounded
  loop}** is **delivered in V1** (`/pipeline-run` command, §8, harness dispatch) — it is no
  longer "out of scope". Still deferred:
  - `parallel`/`join` (fan-out/barrier): no concurrent execution nor barrier in
    `/pipeline-run` V1 (sequential only) — a pipeline that contains such a node is
    **flatly refused** (closed vocabulary of node types, §3: WARN + drop, never
    a partial execution);
  - the `hook` node type (step): ill-suited to a step side effect (§6.1), stays
    out of scope for `pipeline-run`;
  - the harness's **native runtime** (a 4th "workflow runner" backend, IR-SPEC §10):
    `/pipeline-run` remains a self-hosted command dispatched by the harness, not a
    native pipeline runtime integrated into the harness itself.
- Reverse import (reading an existing state-machine `state.json` → pipeline).
