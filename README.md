# magcc

**Define your agentic setup once, compile it to Claude Code, opencode and pi.**

Coding agents (subagents, slash commands, hooks, always-on rules) are configured in a different
file format by every harness, so a setup written for one is rewritten by hand for the next and
the copies drift apart. Tools that only synchronise a rules file do not cover agents with model
tiers, commands or hooks. `magcc` keeps one neutral source (`setup/`), compiles it to each
target, and tells you, target by target, what that target cannot express.

## Install

```sh
npm i -g @jbr589/magcc     # Node >= 24, no other runtime dependency
magcc --version
```

## Try it in two minutes (no clone needed)

```sh
mkdir demo && cd demo && git init -q && mkdir -p setup/agents

cat > setup/model-policy.toml <<'EOT'
default_provider = "anthropic"

[tiers.anthropic]
standard = "model-standard-1"

[tiers.github-copilot]
standard = "github-copilot/model-standard-1"

[tiers.deepseek]
standard = "deepseek-standard-1"
EOT

cat > setup/agents/reader.md <<'EOT'
---
id: reader
description: "Read-only explorer: reads code and returns a short summary."
tier: standard
capabilities: [read, search]
access:
  read: ["**"]
  write: []
  edit: []
---
You read the requested code and report a concise summary. You modify no file.
EOT

magcc build    # writes .claude/agents/reader.md, .opencode/agent/reader.md, .pi/agents/reader.md, ...
magcc check    # exit 0 while the outputs match the source, 1 as soon as one drifts
```

(`git init` matters: `magcc` uses git to detect orphan outputs; outside a git repository it prints a `WARN` and skips that detection.)

Edit a generated file by hand and `magcc check` reports the drift and exits 1; run `magcc build`
to regenerate. Every generated file starts with a header such as
`Generated from setup/agents/reader.md — do not edit by hand.` (JSON outputs carry none, since
JSON has no comment syntax).

A larger, committed example lives in the repository under `examples/minimal`: three agents on
three tiers, one command, one Node hook, one guardrail, and the generated output for the three
targets.

```sh
magcc build examples/minimal
magcc check examples/minimal
```

## Commands

| Command | What it does |
| --- | --- |
| `magcc build [--prune [--dry-run]] [dir]` | Emits the files of every target. `--prune` removes outputs that no source produces any more. |
| `magcc check [dir]` | Read-only parity check: exit 0 when every output is bit-for-bit what `build` would write. |
| `magcc deps [--json] [dir]` | Dependency graph between entities (agents, hooks, commands, guardrails). |
| `magcc pipeline-run ...` | Runs a compiled orchestration pipeline step by step. |
| `magcc help`, `magcc --version` | Usage and version. Any other command exits 2. |

`dir` is the project directory (default: the current directory). A project is a `setup/`
directory next to the outputs; an optional `setup.toml` composes a shared base with a per-project
overlay, picks the output directory and restricts the targets.

## Source layout

```text
setup/
  model-policy.toml        # tier -> concrete model, per provider
  agents/<id>.md           # subagents (frontmatter + prompt body)
  commands/<id>.md         # slash commands / prompt templates
  hooks/<id>.toml          # hook declaration (event, match, contract)
  hooks/impl/<id>.mjs      # the hook body, written once in Node
  memory/guardrails/<id>.md  # always-loaded rules, one per file
  mcp/<id>.toml            # MCP servers
```

Apart from `model-policy.toml`, the source never names a harness or a concrete model id: that file
alone associates tiers with providers and model ids (its comments and provider names may refer to
a target). Everywhere else, tiers are a closed vocabulary
(`fast`, `standard`, `deep`, `apex`, `inherit`); capabilities are neutral tokens (`read`, `write`,
`search`, `shell`, `mcp:<id>`, ...); hook events are neutral too (`pre-tool`, `session-end`, ...).
A value outside a closed vocabulary is discarded with a `WARN`, never cast silently.

## What gets generated

| Target | Agents | Commands | Hooks | Always-loaded rules |
| --- | --- | --- | --- | --- |
| Claude Code | `.claude/agents/` | `.claude/commands/` | `.claude/hooks/*.mjs` + `.claude/settings.json` | `CLAUDE.md` |
| opencode | `.opencode/agent/` | `.opencode/command/` | `.opencode/hooks/*.mjs` + `.opencode/plugins/*.js` | `AGENTS.md` |
| pi | `.pi/agents/` | `.pi/prompts/` | `.pi/magcc-hooks/*.mjs` + `.pi/extensions/` | `.pi/APPEND_SYSTEM.md` |

Hooks are written once as a Node module (`.mjs`, never bash, so the guard also runs on native
Windows) and wrapped by a thin per-target shim. Tiers become the target's own model naming:
Claude Code receives its native model alias for the tier, opencode and pi resolve the tier through
`model-policy.toml`.

## Architecture

```text
setup/  --parse-->  neutral IR  --resolve-->  Setup  --emit-->  .claude/  .opencode/  .pi/
                    (core, pure)              (tiers, inheritance,        (one emitter per target)
                                               composition)
```

| Package | Role |
| --- | --- |
| `packages/core` | Neutral IR types, parsing, resolution (tiers, inheritance, base + overlay composition), pipeline and dependency graph, emitter contract. **Pure**: no disk I/O. |
| `packages/emitter-claude-code`, `packages/emitter-opencode`, `packages/emitter-pi` | One emitter per target. Each declares what it renders through `capabilities()`. |
| `packages/cli` | Reads `setup/`, writes the outputs, runs `build`, `check`, `deps`, `pipeline-run`. Bundled into the single `magcc.mjs` file that npm ships. |

Three rules hold the design together:

- **Lossy, but explicit.** An emitter may be unable to render a feature, but it must say so:
  every feature it renders is a token in its `capabilities()`, compared at build time with the
  features the setup actually demands (`setupFeatureDemands`). A missing token is a `WARN`, never
  a silent loss.
- **Zero drift.** Outputs are generated, never edited. `magcc check` regenerates them in memory
  and compares them bit for bit with what is on disk, so it can run in CI.
- **A pure core.** Reading `setup/` and writing outputs are the CLI's job; the core can be tested
  in memory and reused elsewhere.

## Loss matrix

What each target renders natively. Every "no" is reported as a `WARN` at build time when your
setup uses the feature; nothing is dropped silently. The table is generated from the three
`capabilities()` sets and the tokens `setupFeatureDemands` can project, and a test fails if it
drifts: `bun test packages/cli/test/readme-loss-matrix.test.ts` (print the expected table with
`bun packages/cli/test/helpers/loss-matrix.ts`).

<!-- loss-matrix:start -->
| Token | Feature | Claude Code | opencode | pi |
| --- | --- | --- | --- | --- |
| `agent` | Agents | yes | yes | yes |
| `command` | Commands | yes | yes | yes |
| `tier` | Model tier resolved from the policy | yes | yes | yes |
| `effort` | Reasoning effort (policy default per tier) | yes | **no** | yes |
| `capabilities` | Tool allowlist | yes | **no** | yes |
| `access:readonly` | Read-only access mode | yes | yes | yes |
| `access:path-scope` | Per-agent path scope | **no** | yes | **no** |
| `agent:mcp-binding` | Per-agent MCP binding | **no** | **no** | **no** |
| `mcp` | MCP servers | yes | yes | **no** |
| `hooks` | Hooks (Node body, thin per-target wrapper) | yes | yes | yes |
| `event:session-start` | Hook event `session-start` | yes | yes | yes |
| `event:prompt-submit` | Hook event `prompt-submit` | yes | yes | yes |
| `event:pre-tool` | Hook event `pre-tool` | yes | yes | yes |
| `event:post-tool` | Hook event `post-tool` | yes | yes | yes |
| `event:stop` | Hook event `stop` | yes | **no** | yes |
| `event:session-end` | Hook event `session-end` | yes | **no** | yes |
| `memory:guardrails` | Always-loaded guardrails | yes | yes | yes |
| `option:packages` | Emission option `packages` (extension packages) | **no** | **no** | yes |
<!-- loss-matrix:end -->

Finer points that a token cannot carry:

- On pi, `tier`, `effort` and a tool allowlist are rendered for agents only. A command is a plain
  prompt template there, so those fields on a command are lost and reported
  (`magcc build examples/minimal` shows this warning for the `summarize` command).
- On opencode, a read-only agent keeps its read-only mode and its path scope, but an explicit tool
  allowlist and the reasoning effort are not translated.
- On Claude Code, a fine-grained per-agent path scope cannot be expressed; only the read-only mode
  is. A path-guard hook is the documented mitigation.
- The emission option `packages` (extension packages for pi) is not part of the IR. It comes from
  an `emit-options.toml` next to `setup/`; without it, pi gets no `.pi/settings.json`.
- Read-only means `write: []` and `edit: []`; `read` alone restricts nothing about writing, and
  the build warns when an agent has an `access` block that grants no write or edit but leaves them
  undeclared.

## Status per target

| Target | Status |
| --- | --- |
| Claude Code | The author's primary harness; compiled and checked by the tests and the zero-drift check. |
| opencode | Compiled and checked by the tests and the zero-drift check. |
| pi | Compiled and checked by the tests and the zero-drift check; exercised only through a manual test bench; not used day to day as a primary harness. |

## Guardrail symbol scan

`build` and `check` warn when a guardrail owned by the project cites, between backticks, a symbol
or a path that is not found in the repository. The scan reads files with a default set of
extensions: `.py .ts .js .mjs .cjs .toml .json .sh .yml .yaml`. A project whose symbols live in
other file types extends that set in its `setup.toml`:

```toml
[guardrails]
scan_extensions = [".lua", ".sql"]
```

The list is **additive**: it extends the default set and never replaces it. An entry must have the
form `.ext` (a dot, then letters, digits, `_`, `+` or `-`); an invalid entry, or a value that is
not an array, is dropped with a `WARN`. The gate only warns; it never changes the emitted files.
See `docs/IR-SPEC.md` (sections 8.3 and 11bis.4).

## A worked example

[`jbr-orchestrator`](https://github.com/jbr589/jbr-orchestrator) is a real multi-harness setup
compiled with `magcc` (release `v0.1.0`): 7 agents, 3 commands, guardrails, hooks and a loss matrix,
generated for the three targets from one neutral source.

## Limits

- **Three targets.** Claude Code, opencode and pi. Adding a target means writing an emitter.
- **Provider per target is fixed.** opencode resolves tiers against the `github-copilot` section of
  the model policy and pi against `deepseek`; Claude Code uses its native aliases. The policy's
  `default_provider` only drives the default reasoning effort.
- **Early version (0.x).** A breaking change to the IR format or to the CLI bumps the minor
  version. Placeholder model ids in the examples must be replaced with real ones.
- **No Agent SDK emission and no runtime.** `magcc` compiles configuration; it does not run agents.
- **Node >= 24** is required for the published bundle. Building the bundle itself needs Bun.

## Where it sits

Rule-synchronisation tools (rulesync, ai-rulez, ruler and similar) copy a rules or instructions
file, and some of their configuration, to the layout of many harnesses. They cover more targets
than `magcc` and are more mature; if rule files across many editors are all you need, use them.
`magcc` makes a narrower bet: a typed, harness-neutral source for the parts that are not plain
rules (agents with model tiers, commands, hooks written once, guardrails), a model policy that
resolves tiers only at emission time, a declared loss per target, and a parity check that makes
generated files safe to commit.

## Documentation

The reference documents are in the `docs/` directory:

- `docs/IR-SPEC.md`: the specification of the intermediate representation;
- `docs/PIPELINE-IR.md`: the compiler pipeline;
- `docs/00-doctrine.md`: the vision and its axes;
- `docs/01-concepts.md`: the concepts;
- `docs/ADR-001-compiler-stack.md`, `docs/ADR-002-build-approach.md` and
  `docs/ADR-003-hooks-node-canonical.md`: the architecture decisions;
- `docs/BACKEND-CONTRACT.md`: the contract every emitter follows;
- `docs/MEMORY-TIERS.md`: the tiered memory concept.

## Development

```sh
bun install --frozen-lockfile
bun run check           # typecheck, tests, example parity, bundle built and run under Node
bun run build           # builds packages/cli/dist/magcc.mjs (the published bundle)
```

## Development history

`magcc` has been developed in a private repository since July 2026. This public repository is a
mirror rebuilt by a release tool at each version, so its history starts at the first public
release; earlier work is not visible here, and the changelog lists what changed from one release to
the next.

## Language and contributions

Everything in this repository is in English: this README, the package metadata, the changelog,
the specification, the code comments and the messages `magcc` prints and writes are all in English.
The one exception is a handful of French sample strings in the tests, used as input data.

This is a mirror repository: contributions are reviewed and ported by hand. Issues are welcome;
pull requests are read but not merged as such, and a change that is accepted lands in a later
release. Security reports: see [SECURITY.md](SECURITY.md).

## License

Apache License 2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE). The published package also ships
`THIRD_PARTY_NOTICES.md`, the licences of the two components bundled into `magcc.mjs` (`yaml` and
`smol-toml`).
