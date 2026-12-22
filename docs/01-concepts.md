---
title: Concepts — formal definitions
statut: stable
created: 2026-06-30
nature: REFERENCE (vocabulary)
---

# Concepts — formal definitions

Reference vocabulary. Each concept of agentic programming gets a
**formal definition**, the **axis** it belongs to, what it **is not**, and its
**form in the IR**. This is the terminological foundation: the rest of the docs refer back to it.

Concepts are arranged along **axes**, extending the three axes of
[`00-doctrine.md`](00-doctrine.md) §4:

| Axis | Origin | What you find there |
|---|---|---|
| **Substrate** | doctrine §4 | What you run on: providers, targets/harnesses, model-policy. |
| **Definitions** | doctrine §4 | What you define: agents, commands, hooks, tools & MCP, access. |
| **Orchestration** | doctrine §4 | The chaining: pipeline. |
| **Knowledge** | (extension) | Persistent memory in tiers *(compiled at step 2: T1/T4)*. |
| **Related** | (outside compilation) | Neighbouring concepts not (yet) compiled: isolation, sandbox. |
| **Meta** | the framework | The IR, the resolver, the emitters — magcc itself. |

---

## Execution substrate

### Provider

**Definition.** The entity that serves a model's inference behind an API. In V1, magcc
knows **two**: **`anthropic`** and **`github-copilot`**. A provider exposes one or
more models; it has its own authentication, quotas and catalogue.

**What it is not.** Not a **target/harness** — `opencode` is **not** a
provider, it is a harness that *consumes* a provider (often `github-copilot`).
Nor is it a model: a provider *serves* several. This is the key distinction of the
substrate: **who serves the inference** (provider) vs **who runs the loop** (target).

**In the IR.** Never named in an agent. The default provider is set at the top of
`setup/model-policy.toml` (`default_provider`); that same table then maps the tier to the
concrete model. *(The `setup.toml` `binding` manifest of
[`IR-SPEC.md`](IR-SPEC.md) §4 is not yet materialised — the three targets are
currently wired into the CLI; **per-artefact** targeting already exists, e.g.
`targets = ["claude-code"]` on a hook.)*

**magcc syntax** — head of `setup/model-policy.toml`:

```toml
default_provider = "anthropic"   # anthropic | github-copilot
```

**Per-target projection.** The provider never becomes a field in the emitted
files: it is *consumed* at build time to resolve the tier. Concretely, Claude Code receives
the anthropic aliases (`model: sonnet`); opencode receives the qualified ids
`github-copilot/…` (`model: github-copilot/claude-sonnet-4.5`).

### Target / harness (backend)

**Definition.** The **runtime** that loads the definitions, exposes the tools, runs the
hooks and drives the agentic loop. Seen from the compiler, a target is an **emission
backend** — a dedicated emitter. magcc currently emits to **three targets**:
**Claude Code**, **opencode** (both since V1) and **pi**.

**What it is not.** Not the provider (a target *consumes* a provider). Not the
canonical container of the definitions (that is the IR): the target is *downstream*, it consumes what
the emitter produces. **Targets not supported in V1**: Claude Agent SDK, managed API,
Cursor, Copilot CLI… — sketched in [`IR-SPEC.md`](IR-SPEC.md) but **not emitted**
(see [`ADR-002`](ADR-002-build-approach.md)).

**In the IR.** Each target = a dedicated **emitter** (see
[`BACKEND-CONTRACT.md`](BACKEND-CONTRACT.md)). In V1 the two emitters (`claude-code`,
`opencode`) are wired into the CLI; IR-SPEC §4 plans to declare them in a
`setup.toml` (`targets`) — a subset is now **materialised** for composition
(`[emit] targets`, [`IR-SPEC.md`](IR-SPEC.md) §11bis).

**magcc syntax.** Nothing to declare on the author's side: `magcc build` emits the three targets side
by side at the repository root:

```
.claude/     # agents, commands, hooks + settings.json   (Claude Code)
.opencode/   # agent, command, plugins  (+ opencode.json at the root, MCP servers only)
.pi/         # agents, prompts, extensions, hooks + APPEND_SYSTEM.md   (pi)
pipelines/   # pipeline drivers (bash)
```

**Per-target projection.** The target is what *defines* the projection: each concept
below carries one column per target ("Claude Code", "opencode", "pi"). A capability
that a target cannot emit triggers a documented lossy `WARN` (principle P2), never
a silent loss.

### Model-policy & tiers

**Definition.** Two faces of the same mechanism. A **tier** is the neutral abstraction of the
model in the IR: `fast` / `standard` / `deep` / `apex` (+ `inherit`) — a **class of
capability/cost**, never an id. The **model-policy** is the table of truth **tier → concrete
model, per provider** (+ fallbacks): the only place to edit when a provider
renames or withdraws a model.

**What it is not.** The tier is not a model: **no model id appears
in the IR** (neutrality principle P1). It is *resolved* at build time, per provider, via
`model-policy.toml` — with a documented fallback if a provider lacks the equivalent
(e.g. `github-copilot` exposes no `opus` → `deep` falls back to `standard` + `WARN`).

**In the IR.** An agent (or a command) declares `tier: standard`. The table lives in
`setup/model-policy.toml`. See [`IR-SPEC.md`](IR-SPEC.md) §5.

**magcc syntax** — `setup/model-policy.toml` (example):

```toml
[tiers.anthropic]
fast     = "claude-haiku-4-5"
standard = "claude-sonnet-5"
deep     = "claude-opus-4-8"

[tiers.github-copilot]          # NO opus available
fast     = "github-copilot/claude-haiku-4.5"
standard = "github-copilot/claude-sonnet-4.5"

[fallbacks.github-copilot]
deep = "standard"               # deep → standard + WARN
```

**Per-target projection.** A `tier: standard` agent becomes:

| tier | Claude Code | opencode | pi |
|---|---|---|---|
| `fast` | `model: haiku` | `model: github-copilot/claude-haiku-4.5` | `model: deepseek-v4-flash` |
| `standard` | `model: sonnet` | `model: github-copilot/claude-sonnet-4.5` | `model: deepseek-v4-pro` |
| `deep` | `model: opus` | *(no copilot opus)* → `…sonnet-4.5` + `WARN` | *(no 3rd deepseek tier)* → `model: deepseek-v4-pro` (`standard` fallback) + `WARN` |

> Lossy: `deep` on `github-copilot` falls back to `standard` (declared fallback) with a `WARN`
> at build time — never an invented model id.

---

## Definitions / capabilities

### Setup

**Definition.** The complete, coherent set of a project's agentic artefacts:
the fleet of agents, the commands, the hooks, the MCP servers, the model policy,
the pipelines. It is the unit the compiler takes as input and emits per backend.

**In the IR.** The `setup/` tree. A setup can **compose** another — a project
**overlay** on a reusable **base setup** — via the
`setup.toml` manifest (`[setup] extends`, `[emit] out`/`targets`), resolved at build time into a
flat setup (ADD / REPLACE / `extends` refinement **at collection granularity**): see
[`IR-SPEC.md`](IR-SPEC.md) §11bis. The **rest** of the manifest (§3–§4: identity,
`[binding]`) remains V2 roadmap, not consumed.

**magcc syntax** — a typical tree (a complete, compilable example:
`examples/minimal/`):

```
setup/
  model-policy.toml       # tier → concrete model, per provider
  agents/   architect-agent.md · editor-agent.md · engineer-agent.md ·
            planner-agent.md · reviewer-agent.md · scout-agent.md · test-agent.md
  commands/ capture-idea.md · draft-plan.md · run-plan.md
  hooks/    write-gate.toml · prompt-detect.toml · skill-detect.toml
    impl/   lib/ · write-gate.mjs · prompt-detect.mjs · skill-detect.mjs
  pipeline/ feature-flow.toml
```

### Agent (+ `extends` inheritance)

**Definition.** A specialised actor: a name, a description (used for routing), a
model (tier), a set of capabilities, a permission scope, and a *system prompt*.
Unit of delegation. An agent can **inherit** from a generic **base** via
`extends: <base>`: the compiler composes *base ⊕ child* into a **flat** agent at build time
(frontmatter merged key by key, body merged at section granularity — REPLACE / INHERIT /
APPEND). This is **template** inheritance, not runtime OOP.

**What it is not.** Not a bare model call: an agent carries **guardrails**
(permissions, restricted tools) and a **role** (the prompt). Its value comes as much from its
restrictions as from its model. Inheritance is **not** dynamic dispatch: it is
frozen at compile time (analogy: Jinja `{% extends %}` / Dockerfile `FROM`).

**In the IR.** `agents/<id>.md`: neutral frontmatter (`id`, `name`, `description`,
`extends`, `tier`, `capabilities`, `access`, `mcp`) + body = system prompt. Bases
live in `bases/<id>.md` (not emitted). See [`IR-SPEC.md`](IR-SPEC.md) §6 and §11.

**magcc syntax** — `setup/agents/reviewer-agent.md` (read-only agent, abridged):

```markdown
---
id: reviewer-agent
name: reviewer-agent
description: "Read-only review of a magcc change before merge…"
tier: standard                 # → sonnet (Claude) / copilot-sonnet (opencode)
capabilities: [read, write, edit, search, shell]
access:
  read:  ["**"]
  write: []                    # [] = deny → read-only despite the capability
  edit:  []
---
You are magcc's **read-only review** agent…
```

Inheritance — `fixtures/composition/overlay/setup/agents/engineer-agent.md` (abridged):

```markdown
---
id: engineer-agent
extends: engineer               # ⊕ fixtures/composition/base/bases/engineer.md
tier: inherit                   # takes the base's tier
---
## Guardrails                   # REPLACEs the base's same-named section, extending it
Never edit a generated file by hand… **In addition, for this project**: any
change under `db/migrations/**` must include its rollback script in the same commit.
```

The `engineer` base (`bases/engineer.md`, not emitted, carried by `fixtures/composition/base/`)
provides the generic role (work loop, guardrails); the overlay above **merges**
with it at build time (cross-setup, IR-SPEC §11bis.5) — `Guardrails` replaced/extended,
`Work loop` inherited as is.

**Per-target projection.** The same `reviewer-agent`, emitted:

| | Claude Code (`.claude/agents/reviewer-agent.md`) | opencode (`.opencode/agent/reviewer-agent.md`) | pi (`.pi/agents/reviewer-agent.md`) |
|---|---|---|---|
| model | `model: sonnet` | `model: github-copilot/claude-sonnet-4.5` | `model: deepseek-v4-pro` + `thinking: high` |
| read-only | `tools: Read, Grep, Glob, Bash` *(Write/Edit omitted, Bash kept)* | `permission:` `write: deny` · `edit: deny` | `tools: read, grep, find, bash` *(write/edit omitted, bash kept — same pattern as Claude Code)* |
| header | `<!-- Generated from … — do not edit by hand. -->` | same | same |

Inheritance is **resolved at build time**: `acme-engineer` comes out **flat** (base + child sections
merged — `Encoding` replaced, `Build/tests gate` inherited, `Layered architecture`
added); **no trace of `extends`** in the emitted files.

### Delegation & routing

**Definition.** The mechanism that chooses *which agent* handles *which task*. Modern
harnesses pre-route by reading the frontmatter `description`; an explicit routing
table can complement it.

**What it is not.** Not a mandatory ("orchestrator") agent: routing is
often native to the harness. A dedicated orchestrator is a choice, not a necessity.
*Active* orchestration (chaining) belongs to the Orchestration axis (**Pipeline**, below).

**In the IR.** Carried by the agents' `description`s (consumed by all backends)
+ optionally a table in the setup's docs.

**Per-target projection.** Each agent's `description` is emitted **as is** into
the three targets; it is what Claude Code, opencode and pi read to pre-route. magcc
does not emit a separate routing table in V1.

### Command (slash command / skill)

**Definition.** A **named, parameterised action**, triggered by the user
(`/draft-plan <ticket>`), carrying a prompt template, typed arguments, and
optionally a model pin and capabilities.

**What it is not.** Not an agent (no persistent delegation) nor a hook (no
automatic interception): it is a **user entry point**.

**In the IR.** `commands/<id>.md`: frontmatter (`id`, `description`, `tier`,
`capabilities`, `args`) + body = template. Args are translated into positional
`$1`/`$ARGUMENTS`, **identical on Claude Code and opencode** — see [`IR-SPEC.md`](IR-SPEC.md) §8.1.

**magcc syntax** — `setup/commands/draft-plan.md` (example):

```markdown
---
id: draft-plan
description: "Generates a structured action plan…"
tier: deep
capabilities: [read, write]
args:
  - { name: ticket, required: true }
  - { name: scope,  required: false, default: "module" }
---
From ticket **{{ticket}}**, produce a plan for the **{{scope}}** scope…
```

**Per-target projection.** The neutral `{{arg}}` tokens become:

| | Claude Code | opencode | pi |
|---|---|---|---|
| args | positional `$1` (ticket), `$2` (scope) + legend in a comment | positional `$1` (ticket), `$2` (scope) — same | positional `$1`/`$2` (same shared syntax) + native `argument-hint: <ticket> [scope]` in the frontmatter |
| model / tools | `model: opus`, `allowed-tools: Read, Write` | `model: github-copilot/claude-sonnet-4.5` | *(no carrier — a pi prompt template is pure text expansion)* → dedicated `WARN` |
| `default: "module"` | **loss** → `WARN` (no default syntax) | **loss** → `WARN` (no default syntax) | **rendered natively**: `${2:-module}` — the only target with no loss |

> Lossy: an argument's default value has no declarative equivalent → `WARN`
> (Claude Code); in practice it is carried in the template body.

### Hook

**Definition.** A **deterministic interception point**, *outside the model's judgement*,
triggered on a lifecycle event (before a tool, on prompt submission,
at session start…). Convention: `exit 0` = allow, `exit 2` = block.

**What it is not.** Not a prompt instruction (which a model can ignore): a
hook *executes*, independently of the model. It is the **hard** guardrail.

**In the IR.** Neutral declaration `hooks/<id>.toml` (`event`, `match`, `contract`) +
**one canonical logic** `hooks/impl/<id>.mjs` (Node). The compiler generates a wrapper
per backend; the body stays Node (`.mjs`, no external dependency) —
[`IR-SPEC.md`](IR-SPEC.md) §7, [`ADR-003`](ADR-003-hooks-node-canonical.md).

**magcc syntax** — `setup/hooks/write-gate.toml` (abridged example):

```toml
id       = "write-gate"
event    = "pre-tool"              # → PreToolUse / tool.execute.before
match    = ["write"]               # neutral capabilities
impl     = "impl/write-gate.mjs"
contract = "block-on-exit-2"       # exit 0 = allow, exit 2 = block
targets  = ["claude-code"]         # per-artefact targeting (Claude-only detection chain)
```

The **Node body** (`impl/write-gate.mjs`) is written **once**: it
exposes `evaluate(payload)` (pure function) and `main()` (stdin read + exit) —
contract detailed in [`IR-SPEC.md`](IR-SPEC.md) §7.3.

**Per-target projection** — one body, two wrappers *(for a hook with no `targets`
restriction; `write-gate`, itself, is emitted only on the Claude Code side)*:

| | Claude Code | opencode | pi |
|---|---|---|---|
| trigger | `hooks.PreToolUse` block (`matcher: "Write"`) in `.claude/settings.json` | plugin `.opencode/plugins/<id>.js` (discovered by opencode) | extension `.pi/extensions/<id>/index.ts` (`pi.on("tool_call", …)`), loaded **only after trust** |
| body | `.claude/hooks/write-gate.mjs` (copy of the canonical Node), invoked via `node` | thin JS wrapper → **imports `evaluate`** from the same `.mjs` in process | `.pi/magcc-hooks/write-gate.mjs` (copy of the canonical Node, **never** `.pi/hooks/` — a name reserved by pi, which triggers a blocking deprecation warning in the TUI) — the extension **spawns `node`** on it, same pattern as Claude Code (no in-process import) |
| contract | `exit 2` blocks, `stderr` surfaces (native) | the tool `execute.before` hook interprets the verdict (`throw` on `block`) | `tool_call` consults `{block: true, reason}` — the **only event whose return actually blocks** on pi; the other 5 only have a visible/logged signal, never a block (IR-SPEC §7.1) |

> Cross-target coupling, by design: the opencode plugin imports the `.mjs`
> from Claude Code — *one logic, two targets*.

### Tools & MCP

**Definition.** In magcc, there is **no isolated "tool" artefact**. What an agent is
allowed to do is expressed in two steps:

1. **Capabilities** — one **neutral action verb** per agent: `read`, `write`, `edit`,
   `shell`, `search`, `web`, `mcp:<id>`. A **closed** vocabulary, independent of each harness's
   tool names. This is the *intent*, which each emitter translates into the concrete
   names (`Bash`/`Read`… on the Claude Code side, `bash`/`read`… on the opencode side).
2. **MCP servers** — an executable **tool** can be native to the harness *or* provided by an
   **MCP** server (*Model Context Protocol*), which publishes a set of tools over a transport
   (local `stdio` or `http`). An MCP is the **external source** of tools.

**What it is not.** A capability is not a harness tool name: it is
the neutral intent. An MCP server is not a capability: it is a *source* of tools,
referenced by an agent that holds the capability `mcp:<id>`.

**In the IR.** `capabilities: [...]` in the agent's frontmatter (§6.1); servers
declared in `mcp/<id>.toml` (`transport`, `command`/`url`, `env`) and referenced via
`mcp: [<id>]` — [`IR-SPEC.md`](IR-SPEC.md) §6.1 and §8.2.

**magcc syntax** — the `knowledge` server (example), declared as T4 memory (`setup/memory/`,
not a generic `setup/mcp/` — option A chosen, [`IR-SPEC.md`](IR-SPEC.md) §8.3):

```toml
# setup/memory/knowledge.toml
id        = "knowledge"
transport = "stdio"                                       # stdio | http
command   = ["python3", "path/to/knowledge_server.py"]     # neutral placeholder, to be replaced
```

Folded into `Setup.mcp` at build time (the existing MCP emitters emit it with no new code).
The agent field `mcp: [knowledge]` (agent → server binding) is currently consumed by no
emitter (WARN `agent:mcp-binding`, [`IR-SPEC.md`](IR-SPEC.md) §6.1).

**Per-target projection** — the capabilities become tool names:

| capability | Claude Code (`tools:`) | opencode | pi (`tools:`) |
|---|---|---|---|
| `read` · `search` | `Read` · `Grep`, `Glob` | `read` · `grep`, `glob` | `read` · `grep`, `find` |
| `write` · `edit` · `shell` | `Write` · `Edit` · `Bash` | `write` · `edit` · `bash` | `write` · `edit` · `bash` |

The MCP server is aggregated per target:

| | Claude Code (`.mcp.json`) | opencode (`opencode.json`) | pi |
|---|---|---|---|
| form | `mcpServers` object: `knowledge: { command, args, env }` | `mcp` object: `knowledge: { type: "local", command: [...] }` | *(absent — pi has no MCP in V1)* → `WARN` |

> Lossy: a `stdio` transport does not exist on the managed API side → `WARN` (outside V1). In V1
> (Claude Code + opencode) `stdio` is native on both sides.

### Access (permissions)

**Definition.** The **scope** within which an agent can read / write / edit, expressed as
neutral patterns (`write: ["docs/**"]`, `write: []` = read-only).

**What it is not.** Not a capability: `capabilities` says *which verbs*, `access`
says *over what scope*. **Key asymmetry between targets**: opencode has native
per-agent permissions, Claude Code does not — the read-only case is recovered via the tool
allowlist; fine-grained path scoping degrades into a global hook + `WARN`. See
[`IR-SPEC.md`](IR-SPEC.md) §6.2. Not to be confused with the **Sandbox**
(*runtime* confinement, not compiled — see below).

**In the IR.** An `access:` block (`read`/`write`/`edit` → lists of patterns) in the
agent's frontmatter.

**magcc syntax** — the `access:` block of the `reviewer` agent:

```yaml
access:
  read:  ["**"]     # reads everywhere
  write: []         # [] = deny
  edit:  []
```

**Per-target projection** — the asymmetry, the heart of the concept:

| `access` case | Claude Code | opencode | pi |
|---|---|---|---|
| read-only (`write/edit: []`) | **reconstituted**: Write/Edit **omitted** from `tools:`, Bash **kept** (→ `tools: Read, Grep, Glob, Bash`) | **native**: `permission:` `deny` for `write`, `edit`, the shell, search and web tools outside its capabilities, and the tools that act on their own (subagents, scheduled commands, Code Mode…) | **reconstituted**, same pattern as Claude Code: `write`/`edit` **omitted** from `tools:`, `bash` **kept** (→ `tools: read, grep, find, bash`) |
| fine scope (`write: ["docs/**"]`) | **loss**: no per-agent scope → global `path-guard` hook + `WARN` | **native** on the editing tools: per-agent patterns; the shell and the subagents are not limited → `WARN` | **loss**: the `pi -p` spawn has no path-scope option → dedicated `WARN` + same mitigation (global `path-guard` hook) |

> The compiler *documents* the asymmetry instead of hiding it: deny-all is
> reconstituted on Claude Code via the tool allowlist; fine path scoping remains
> intrinsically opencode-only.

---

## Orchestration

### Pipeline

**Definition.** The **chaining** of tasks into single-concern subtasks handed to
specialised agents: parallel *fan-out*, dependent *pipeline*, **adversarial
verification** (a separate agent tasked with refuting). A pipeline **composes** agents,
commands and hooks; it does not replace them. A typical example is an "idea → plan"
front end: idea capture → triage (picking) → promotion to a plan via a
planner agent ([`PIPELINE-IR.md`](PIPELINE-IR.md) §6.1).

**What it is not.** Not a building block of the Definitions axis. Not a planning **command** (which,
for its part, *produces* a plan): the pipeline is the *orchestration* that chains the
steps. No harness has a native notion of pipeline today.

**In the IR.** `pipeline/<id>.toml` (typed nodes `start`/`end`/`agent`/`command`/`hook`/
`parallel`/`join`/`branch` + edges with conditions + typed state). The compiler emits a bash
**driver-doc** (`pipelines/<id>.sh`), which stays **inert** (documents the graph, dispatches
nothing). **In V1, actual execution** of the {DAG, `branch`, bounded loop}
subset goes through the `/pipeline-run` command (not through the driver) — see
[`PIPELINE-IR.md`](PIPELINE-IR.md) §8 and [`IR-SPEC.md`](IR-SPEC.md) §10.

**magcc syntax** — `setup/pipeline/triage-flow.toml` (example):

```toml
[pipeline]
id = "triage-flow"

[state.promote]
type   = "enum"
values = ["yes", "no"]

[[node]]
id    = "triage"
type  = "branch"
label = "Ripe idea to promote?"

[[edge]]                        # picking: promoted, or left as a draft
from      = "triage"
to        = "plan"
condition = "promote == 'yes'"
```

**Per-target projection.** The pipeline has **no** native target: it compiles to **an inert
bash driver** (`pipelines/triage-flow.sh`, never run as a runtime) and a normalised
JSON (`pipelines/triage-flow.json`) consumed by `/pipeline-run`, which, for its part, **actually
dispatches** `capture → triage → plan` to the current harness. The driver merely
**announces** (never a real call):

```bash
phase_capture() {
  echo "PHASE capture → delegates to command:capture-idea"
  # DISPATCH PLACEHOLDER (driver): /pipeline-run actually dispatches this node, it does.
}
```

> Out of scope for V1: `parallel`/`join`/`hook` remain unexecuted by `/pipeline-run`
> (PIPELINE-IR §11) — only the {DAG, `branch`, bounded loop} subset really runs.

---

## Knowledge *(compiled at step 2)*

### Tiered memory

**Definition.** A setup's **persistent memory**, arranged in **four tiers** according to *the
cost of forgetting*: **T1 Guardrails** (rules always in context, never via a tool call) ·
**T2 Active context** (session state, runtime) · **T3 Plans & ideas** (narrative
history) · **T4 Knowledge** (reusable lessons, searched via an MCP server with two
tools `search`/`suggest`, never a direct write: *the agent proposes, the human disposes*).

**Status.** **Compiled at step 2.** The model is fixed in
[`MEMORY-TIERS.md`](MEMORY-TIERS.md); integration into the IR is **settled**: the
`setup/memory/` source (T1 `guardrails/<id>.md` + T4 `knowledge.toml`) is emitted by the
compiler — entity template in [`IR-SPEC.md`](IR-SPEC.md) §8.3, decisions D1–D4 in
[`MEMORY-TIERS.md`](MEMORY-TIERS.md) §7. **Emitted**: **T1** → always-loaded rules
(root `CLAUDE.md` / `AGENTS.md`), **T4** → knowledge MCP server (folded into `Setup.mcp`,
lossy token `memory:guardrails` for T1). **Runtime (not compiled)**: **T2** (session
context), **T3** (plans & ideas, managed outside the compiler), and — for
T4 — the YAML canon + the server's FTS5 index.

**What it is not.** Not **access** (file scope) nor a simple rules
file: it is a **loading model** indexed on criticality.

---

## Related concepts *(outside compilation)*

> These two concepts frame the **parallelisation** and the **confinement** of execution. They
> are neighbours of magcc but **not emitted by the IR in V1** — documented here to place the
> vocabulary and avoid confusion (notably access vs sandbox).

### Isolation (WIP)

**Definition.** Isolating a task's or an agent's **workspace** to **parallelise
safely**: each task operates on a separate working copy, so that two concurrent
runs do not step on each other. The main mechanism is the **git worktree** (a working
copy linked to the same repository, on a separate branch): several agents can work
in parallel on disjoint worktrees, then you **reconcile**. It is the *tooling* counterpart
of the orchestration fan-out (**Pipeline**).

**What it is not.** Not the **Sandbox** (below): isolation separates *workspaces*
for parallelisation; the sandbox *confines* execution for security. Nor is it
an IR artefact: today it is a **development/orchestration** mechanism
(the "2 agents in parallel on disjoint scopes" method).

**Status.** **WIP on the IR side** — not modelled, not compiled; the *practice*, however, is common
(a dedicated worktree per workstream, a single path convention, possibly *guarded*
by a hook that refuses git mutations without an explicit target). Lead: link a pipeline's
`parallel`/`join` nodes to isolation worktrees.

### Sandbox (WIP)

**Definition.** The **confinement of an agent's runtime execution**: restricting
filesystem / network / exec while the loop is running.

**What it is not.** Not **access**: access is a
**declarative per-agent permission** that magcc *compiles*; the sandbox is a **runtime
confinement** (like memory tier T2) that magcc **does not compile**.

**Status.** **Outside V1 scope**, not compiled. A documentation stub — present to mark the
compilation/runtime boundary.

---

## Meta — the framework itself

### IR (intermediate representation)

**Definition.** The **neutral canonical format** describing a complete setup, independent of
any harness. Single source of truth; input of the compiler.

**Reference.** [`IR-SPEC.md`](IR-SPEC.md) in full.

### Resolver

**Definition.** The **build-time** step that flattens the IR before emission: **composition**
of a project overlay onto a base setup (`setup.toml [setup] extends`,
[`IR-SPEC.md`](IR-SPEC.md) §11bis), resolution of agent **inheritance**
(`base ⊕ overrides`) and tier → model **mapping**. Produces a flat IR, with no
composition, inheritance or unresolved tier.

**What it is not.** Not an emitter (it produces no harness file): it
prepares the IR for *all* the emitters.

### Emitter (backend)

**Definition.** The component that turns the flat IR into the files of **one** harness.
Contract: `emit(ir, options?) → File[]` (`options`: emission settings specific to the
target, [`IR-SPEC.md`](IR-SPEC.md) §9) + `capabilities() → Set` (what it can/cannot
emit, including the options it renders — `option:<k>` tokens —, to compute losses)
+ `id()`. Idempotent.

**Reference.** [`BACKEND-CONTRACT.md`](BACKEND-CONTRACT.md).

---

## Summary (one line per concept)

| Concept | Axis | In one sentence |
|---|---|---|
| Provider | Substrate | Who serves the inference (`anthropic`, `github-copilot`). Not a harness. |
| Target / harness | Substrate | The runtime that is the emission target (Claude Code, opencode, pi). |
| Model-policy & tiers | Substrate | Neutral tier (fast/standard/deep/apex) → concrete model, per provider. |
| Setup | Definitions | The coherent set of a project's artefacts. |
| Agent (+ extends) | Definitions | Specialised actor: prompt + tier + guardrails; composable by inheritance. |
| Delegation / routing | Definitions | Which agent for which task (via `description`). |
| Command | Definitions | Parameterised action triggered by the user. |
| Hook | Definitions | Deterministic interception outside the model. |
| Tools & MCP | Definitions | Neutral verbs (capabilities) + MCP servers; no isolated tool. |
| Access | Definitions | Read/write scope (the asymmetry between targets). |
| Pipeline | Orchestration | Chaining of agents (e.g. idea → plan front end). |
| Tiered memory | Knowledge | T1→T4 memory by the cost of forgetting *(compiled at step 2: T1/T4)*. |
| Isolation | Related (WIP) | Isolated workspace (worktrees) to parallelise safely. |
| Sandbox | Related (WIP) | Runtime confinement of execution; out of scope, not compiled. |
| IR | Meta | The neutral canonical format. |
| Resolver | Meta | Flattens the IR (inheritance + mapping) at build time. |
| Emitter | Meta | Emits a harness's files. |
