# Changelog

All notable changes to `@jbr589/magcc` are documented here. The project follows
Semantic Versioning; while the version is `0.x`, a breaking change to the
IR format or to the CLI bumps the minor version and a fix bumps the patch version.

## [0.1.1] - 2026-12-06

### Added

- A `WARN` at build and check time when an agent declares an `access` block that grants no write
  or edit right but leaves `write` and/or `edit` undeclared: such an agent reads like a read-only
  one but is not (an undeclared list restricts nothing). The message proposes `write: []` and
  `edit: []` for read-only, or `write: ["**"]` and `edit: ["**"]` for full access.
- A malformed `access` is now discarded with a `WARN` at parse time instead of being cast
  silently: a `read`, `write` or `edit` key that is not a list of strings (for instance a bare
  `write:` or `write: "**"`) counts as undeclared, and an `access` that is not a mapping is ignored.
- README: a "Status per target" section, a link to a real worked example
  ([`jbr-orchestrator`](https://github.com/jbr589/jbr-orchestrator)), a "Development history"
  section, and a section on `[guardrails] scan_extensions`, which shipped in 0.1.0 but was until
  now documented only in the specification.

### Changed

- The pi subagent extension that `magcc build` emits (`.pi/extensions/magcc-subagents/index.ts`) no
  longer refers to the compiler's own repository, and its generated header changes. **A project that
  consumes magcc sees a drift on `.pi/extensions/magcc-subagents/index.ts` until it runs `magcc build`
  again.**
- `examples/minimal` and the "Try it" example: the `reader` and `reviewer` agents are now read-only
  (`write: []` and `edit: []`) instead of declaring `read` alone.
- `docs/ADR-001-compiler-stack.md` now lists pi among the targets.

## [0.1.0] - 2026-12-06

First release of the compiler as a single npm package.

### Added

- `magcc build`: compiles a neutral `setup/` (agents, commands, hooks, guardrails, MCP servers,
  model policy) to Claude Code, opencode and pi, with `--prune` to remove orphaned outputs.
- `magcc check`: read-only parity check; exits 0 when every generated file is bit-for-bit what
  `build` would write, 1 on drift or orphaned outputs.
- `magcc deps`: dependency graph between entities, as text or `--json`.
- `magcc pipeline-run`: step-by-step execution of a compiled orchestration pipeline.
- Neutral IR: closed vocabularies for tiers (`fast`, `standard`, `deep`, `apex`, `inherit`),
  capabilities and hook events; a value outside a vocabulary is discarded with a `WARN`.
- Composition of a shared base setup with a per-project overlay through `setup.toml`.
- Explicit loss reporting: each emitter declares what it renders in `capabilities()`, compared at
  build time with the features the setup demands; a missing token is a `WARN`.
- Emission option `packages` for the pi target, read from an `emit-options.toml` outside the IR;
  without it, pi gets no `.pi/settings.json`.
- Hook bodies written once in Node (`.mjs`) and wrapped per target.
- A generated-file header on every emitted file whose format has comments, in English
  (`Generated from <source> — do not edit by hand.`).
- Warnings and errors printed by the compiler are in English.
- `examples/minimal`: a complete neutral setup with its generated output for the three targets.
- Published as one bundle (`magcc.mjs`) that runs on Node >= 24 with no runtime dependency.

### Known limits

- Three targets only; the provider used to resolve tiers is fixed per target (opencode:
  `github-copilot`, pi: `deepseek`); Claude Code receives its native model aliases.
