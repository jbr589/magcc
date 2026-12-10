# Changelog

All notable changes to `@jbr589/magcc` are documented here. The project follows
Semantic Versioning; while the version is `0.x`, a breaking change to the
IR format or to the CLI bumps the minor version and a fix bumps the patch version.

## [0.3.0] - 2026-12-10

### Added

- Provenance label, **experimental** (its semantics may change in a later minor release): the key
  `[setup] base_label = "<label>"` declares the name of the base that the project composes. The
  "generated" header of every entry inherited from the base (agent, command, hook, pipeline) then
  reads `Generated from <label>:<path in the base> — do not edit by hand.` instead of naming a
  `setup/` path that does not exist in the project. The label is 1 to 64 characters from `A-Z`,
  `a-z`, `0-9`, `_` and `-`, never a path; an invalid one is dropped with a `WARN`, and a label
  without `[setup] extends` is a `WARN` too.
- Guardrails: the header of the guardrails file names its sources
  (`<label>:memory/guardrails/`, or `setup/memory/guardrails/ + <label>:memory/guardrails/` when
  the file mixes the project's own guardrails with inherited ones), and each inherited guardrail's
  section is preceded by a marker line `<!-- from <label>:memory/guardrails/<id>.md -->`. Hook
  libraries stay emitted without a header.
- The loss-matrix token `provenance-label`, declared and rendered by the three targets.
- `fixtures/composition/layered` declares `base_label = "shared-base"`, and `docs/IR-SPEC.md` has a
  new section 11bis.11.

### Changed

- **In layering mode (`[setup] exclude` or `overrides`), a project that has at least one inherited
  entry and declares no base label now gets one new `WARN` (`composition: no base label —
  inherited entries: <n> …`). Outputs and exit codes are unchanged: to silence it, declare
  `[setup] base_label`.** Every other setup, with or without composition, builds with outputs
  identical byte for byte. The minor version moves because this is a new feature in `0.x` with a
  new `WARN`, not because anything stops working.
- `[setup] base_label` is now part of the closed vocabulary of `setup.toml`; in 0.2.0 it was
  dropped with a `WARN` as an unknown key.
- README: the section "Provenance label" and "Upgrading from 0.2.x".

## [0.2.0] - 2026-12-09

### Added

- Layering of a base setup, **experimental** (its semantics may change in a later minor release):
  - `[setup] exclude` removes entries of the base from the output; an entry absent from the base,
    or redeclared by the project, is a `WARN`, and an excluded hook library that an emitted hook
    still imports is an error;
  - `[setup] overrides` declares the base entries the project replaces on purpose. Its presence,
    an empty list included, switches on a strict mode in which an undeclared replacement and a
    dead declaration are each a `WARN`; without the key, nothing changes;
  - the `extends` pool of agents is widened to the agents of the base, excluded ones included, so
    a project agent can refine a base agent that the project itself drops;
  - references are `<kind>:<id>` (`agent`, `command`, `hook`, `hookLib`, `mcp`, `pipeline`,
    `guardrail`); a malformed one is dropped with a `WARN`;
  - the fixture `fixtures/composition/layered`, checked with
    `magcc check fixtures/composition/layered/overlay`, and `docs/IR-SPEC.md` section 11bis.10.
- A `WARN` when `[setup] extends` is an empty string: it is ignored and nothing is composed
  (`WARN: <path>/setup.toml: [setup] extends: empty value — ignored (nothing is composed).`).
- README: sections "Layering a base setup" and "Upgrading from 0.1.x", and a paragraph on the
  closed vocabulary of `setup.toml`.

### Changed

- `setup.toml` has a closed vocabulary: the tables `[setup]`, `[emit]` and `[guardrails]`, with the
  keys `extends`, `exclude`, `overrides`, `out`, `targets`, `options`, `keep` and
  `scan_extensions`. A table or key outside it is dropped with a `WARN`; a known table that is not
  a table, and a `keep` that is not an array, are a `WARN` too. A wrong type on `extends`, `out`,
  `options` or `targets` is now an explicit error instead of a crash or a silent default.
  **A valid 0.1.x setup builds unchanged, with these visible differences: the new `WARN` lines
  for an unknown table or key, a known table that is not a table, a `keep` that is not an array,
  an empty `extends` and a non-array `exclude` or `overrides`; an error where `extends`, `out`,
  `options` or `targets` is `false` or `0`, or `targets` is `""` (0.1.x treated those as absent);
  and, if the setup has `[setup] extends` and an `exclude` or `overrides` key (ignored in 0.1.x),
  those keys are now honoured (see Added). This breaking change of the CLI is why the minor
  version moves; remove or fix the offending key.**
- A non-string entry of `targets` is reported as "non-string entry" instead of "unknown target"
  (wording only; it is still dropped).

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
