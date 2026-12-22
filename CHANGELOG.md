# Changelog

All notable changes to `@jbr589/magcc` are documented here. The project follows
Semantic Versioning; while the version is `0.x`, a breaking change to the
IR format or to the CLI bumps the minor version and a fix bumps the patch version.

## [0.4.2] - 2026-12-22

Run `build` again after the upgrade: the opencode agents that restrict something are rewritten, and
until then `check` reports the drift.

### Security

- opencode: a read-only agent could still run commands. Only `write` and `edit` were denied, so the
  shell stayed open even when `capabilities` did not list it. It is now denied the shell, search and
  web tools that its `capabilities` do not name, and the tools that act on their own: subagents, scheduled
  commands, Code Mode, worktrees, sessions, browser, classification, media generation, and the
  experimental artifacts and machines. Skills,
  questions, MCP and plugin tools stay open (the `WARN` on `capabilities` stays). A read-only agent that
  relied on a tool it did not declare loses it: declare `shell`, `search` or `web`. Without Code Mode,
  opencode lists the MCP tools directly, which takes more context.
- opencode: the build now warns when the body of a hook has no visible `evaluate` export. opencode
  refuses such a plugin and writes it to its log only, so a guard was absent without a word.
- New optional hook field `on_failure = "block"`: a hook that cannot run (missing script, crash,
  timeout) blocks the action instead of letting it through. Rendered as `"onFailure": "block"` on
  Claude Code, which needs version 2.1.295 or later; opencode and pi do not render it and the build
  reports it. Without the field, nothing changes.
- Claude Code and pi: a read-only agent whose `capabilities` resolve to no tool was emitted without a
  `tools:` line, which means full access. It is now limited to reading, with a `WARN`.

### Fixed

- opencode: an agent with a path scope could not write at all, not even inside its scope. The rules
  ended with `"*": deny` and opencode applies the last rule that matches; the broad deny now comes
  first. The patterns of a scope are `allow` rules, and opencode applies the rules of an agent after your
  own: inside its scope, an agent also gets the paths that your global configuration denies. A `read`
  scope denies the `.env` files, unless a pattern that does not start with a wildcard names them.
- opencode: `write` and `edit` are one permission there. When an agent declares two different lists,
  only the common patterns are allowed, with a `WARN`; the pattern `"*"` alone is dropped with a `WARN`,
  because opencode would read it as "every path".

### Changed

- opencode: when the model policy declares a `[tiers.openai]` table, agents and commands resolve their
  tier there, as `openai/<id>`. Without that table, `github-copilot` is used as before.
- The CLI no longer rewrites the old `Agent` and `Skill` matchers of a base vendored under
  `vendor/jbr-orchestrator`: update that base to a version that uses the neutral selectors.
- opencode: a `WARN` says, for each agent with a path scope, that the scope binds the editing tools
  only: the shell and the subagents are not limited by it. The documentation called this case lossless.
  Other new `WARN`s: a `read` scope does not limit searching, and a scope on one of `write` and `edit`
  limits the other too.
- A hook descriptor that spells the new field `onFailure` or `on-failure` gets a `WARN`.

## [0.4.1] - 2026-12-18

### Changed

- The emitted pi subagent runtime (`.pi/extensions/magcc-subagents/index.ts`) is refactored
  without a behaviour change: property accesses are destructured. Running `build` again
  rewrites that file; until then, `check` reports the drift.
- Internal refactors of the same kind in the dependency graph (`packages/core`) and the CLI
  project lookup; no output or behaviour change.

### Documentation

- `docs/IR-SPEC.md`: the model policy example resolves the `apex` tier to `claude-fable-5-2`.

## [0.4.0] - 2026-12-13

### Changed (breaking)

- Hook `match` now has a closed vocabulary: the base selectors `read`, `write`, `edit`,
  `shell`, `search`, and `web`, plus the hook-only selectors `ask-user`, `enter-worktree`,
  `invoke-skill`, and `launch-agent`.
- Native tool names and regular expressions are no longer passed through. They are dropped with a
  `WARN`. If a supplied filter has no valid selectors left, the hook is skipped. An omitted or
  empty `match` still means no filter.
- If an emitter's `capabilities()` does not declare a requested hook-only selector, the hook is
  skipped on that target and the build emits a `WARN` for the loss.
- Migration: replace `Bash` with `shell`, `Skill` with `invoke-skill`, `Agent` or `Task` with
  `launch-agent`, `EnterWorktree` with `enter-worktree`, and `AskUserQuestion` with `ask-user`.
- API: the core no longer exports `claudeMatcher`. `Hook.match` can be `null` to indicate an
  invalid filter.

### Security

- The bundled `smol-toml` goes from 1.7.0 to 1.9.1 (GHSA-7w5x-hrqm-74c2, high: denial of service
  on malformed TOML; GHSA-r4xh-jqrq-34v2, moderate: quadratic-time parse) and the bundled `yaml`
  from 2.9.0 to 2.9.1. Both are inlined in `magcc.mjs`, so a user's `npm audit` cannot see them.
- A new `check:deps` script audits a synthetic manifest of the components inlined in the bundle
  against the npm advisory database (`packages/cli/inlined-deps.mjs`): any advisory of severity
  `moderate` or higher fails, and a registry error fails too. It runs as a step of the release
  workflow; `check` stays offline and does not run it.
- Entity ids can no longer carry a path: an `id` with a path separator, a leading dot or a space
  was used as-is to build emitted file paths, so a crafted setup could make `build` write, or
  `check` read, outside the project. Ids are now validated when the setup is parsed (see
  `### Changed`), and the CLI refuses any emitted path that resolves outside the output folder
  (`build`, `check` and `build --prune`).
- The two `git` calls that locate the output folder (`rev-parse`, `ls-files`) no longer honour
  the target repository's `core.fsmonitor` setting and run with the `GIT_*` environment variables
  removed and `GIT_CONFIG_NOSYSTEM=1`, so a setup directory cannot make them run a program.
- opencode hooks never ran on opencode 2.x: the emitted plugins used the 1.x module shape
  (`export const XPlugin = async () => ({ "tool.execute.before": ... })`), which opencode 2.5.1
  refuses to load (`Plugin must export a default definition with an id and an effect or setup
  function`), so no hook was ever called. Each emitted plugin is now `export default { id:
  "magcc-<hook id>", setup(ctx) { ... } }` and registers its hook on the plugin context, in the
  shape read from the 2.5.1 binary and checked on real runs: `pre-tool` and `post-tool` use
  `ctx.tool.hook("execute.before" | "execute.after")`, with the tool name (the shell tool is
  `shell`) and its arguments in `input` (the command is `input.command`); `prompt-submit` uses
  `ctx.session.hook("prompt")`; `session-start` subscribes to `session.created` on the event bus.
  A hook blocks by throwing: opencode rejects the tool call and shows the message to the model,
  and the message is the hook's `message`, else its `reason`, else a default text naming the hook.
  The emitted plugins target opencode 2.x only: the 2.x loader needs the default export and ignores
  any other export, and the 1.x shape is no longer produced. The Node `.mjs` hook bodies are
  unchanged. A hook that matches `shell` matches both the `bash` and `shell` tool ids. A real run
  on opencode 2.5.1 with the example hook refuses `git push --force` and leaves the remote
  unchanged.
- opencode config: `opencode.json` no longer lists the hook plugins in a `plugin` array. opencode
  discovers `.opencode/plugins/*.js` by itself, and a path in that list is read as an npm package
  name (`NpmInstallFailedError`), or, with a `./` prefix, is refused as "configured plugin path
  must be a directory". `opencode.json` is therefore emitted only when the setup declares an MCP
  server. After upgrading, delete the `opencode.json` that an earlier version emitted for a
  setup without MCP servers (`build --prune` does not remove it, and `check` does not report it).
- The `block-force-push` example hook is hardened. It inspects only the `git push` segment of a
  command (the command is cut on `&&`, `||`, `;`, `|`, a lone `&` that is not part of a
  redirection, and line ends; quotes and line continuations are removed first). It catches
  `--force`, `--force-with-lease`, grouped short flags containing `f`, and `+refspec` at any
  position, and it fails closed (exit 2, and a `{ block, message }` verdict) on unreadable JSON or
  an empty stdin.
- The pi subagent runtime passes the task to the child `pi` process on stdin instead of as a
  command-line argument, so a task that starts with `-` can no longer be read as an option.

### Changed

- An entity `id` outside the vocabulary `^[a-z0-9][a-z0-9._-]*$` (agents and bases, commands,
  hooks, MCP servers, guardrails) is no longer used as-is: the parser emits a `WARN` and falls
  back to the id derived from the file name. If that one is invalid too, the entity is dropped
  with a `WARN` by the CLI (the core throws `InvalidEntityIdError`). Core exports: `ENTITY_ID_RE`,
  `isValidEntityId`, `InvalidEntityIdError`. A setup whose ids are already lowercase kebab-case
  builds with identical outputs.
- A command whose capabilities contain `shell` now gets a `WARN` on the Claude Code target, one
  per command: the capability is emitted as the pre-approved tool `Bash`, which allows every shell
  command while the command runs. Outputs are unchanged.
- A pi subagent task that is empty or blank is refused with an explicit error before `pi` is
  started.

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
