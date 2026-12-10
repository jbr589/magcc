// @jbr589/emitter-pi — projects the IR onto `.pi/` (pi, `@earendil-works/pi-coding-agent`).
//
// pi specifics: deliberately minimal core (read/bash/edit/write, sessions, TUI), with NO built-in
// MCP, NO subagents, NO permissions and NO planning mode — the hooks compiled from `setup/hooks/`
// become its ONLY guardrail (the reason this target exists). Extension surfaces: prompt
// templates `.pi/prompts/<id>.md` (commands, this module), TS extensions (hooks, subagents) and
// context files (`AGENTS.md`/`CLAUDE.md`, `.pi/APPEND_SYSTEM.md`).
//
// Module contract: `./hooks` exports `emitPiHooks`/`HOOK_TOKENS`, `./agents` exports
// `emitPiAgents`/`AGENT_TOKENS`. `capabilities()` UNIONS these two sets with its own base
// set (`command`, `memory:guardrails`, `option:packages`, rendered directly here): a token =
// a feature actually rendered somewhere in the emitter (explicit lossy, BACKEND-CONTRACT).

import {
  type Emitter, type EmitterOptions, type Setup, type EmittedFile, type Command, type Memory,
  generatedHeaderFor, provenanceSource, guardrailsSource, yamlString, renderGuardrailsBody,
  translateCommandBody, resolveEffort,
} from '@jbr589/core';
import { emitPiHooks, HOOK_TOKENS } from './hooks';
import { emitPiAgents, AGENT_TOKENS } from './agents';

// Reference provider for `model-policy.toml`: `deepseek`, the default provider of the pi target
// (controlled cost for subagents; only two models, hence a
// `[fallbacks.deepseek] deep = "standard"` fallback on the policy side). `openrouter` remains the
// documented alternative if coverage proves insufficient. Declared here, in the same place as the
// reference provider of the opencode emitter.
export const PROVIDER = 'deepseek';

/**
 * Entry of the `packages` emission option (`option:packages` token): a pi extension package
 * declared on the PROJECT side. Value supplied by an emission-options file (outside the IR,
 * outside `setup/`) — never hard-coded in the emitter. `autoload: false` renders the entry in
 * delta form (override of the global entry for the same package), `extensions` lists the
 * forced paths.
 */
export interface PiPackageOption {
  source: string;
  extensions: string[];
  autoload?: boolean;
}

/**
 * pi's `argument-hint` (frontmatter, `docs/prompt-templates.md` of the real package,
 * checked): `<name>` for a required arg, `[name]` for an optional one, in
 * declared order. `undefined` if the command has no arg (frontmatter omitted).
 */
function piArgumentHint(c: Command): string | undefined {
  if (!c.args.length) return undefined;
  return c.args.map((a) => (a.required ? `<${a.name}>` : `[${a.name}]`)).join(' ');
}

/**
 * Dedicated WARN, `warnPathScope` pattern (emitter-claude-code). `setupFeatureDemands` (core)
 * projects only ONE token `tier` (resp. `effort`, `capabilities`) for agents AND commands:
 * DECLARING them in `capabilities()` (necessary for agents, rendered
 * via the `pi -p --model … --thinking … --tools …` spawn) would therefore wrongly cover a
 * COMMAND — a pi prompt template is PURE text expansion, none of these three fields has a
 * carrier there. This helper fills that gap: it prints, PER COMMAND carrying one of these
 * fields, an explicit, named WARN — never a silent loss, never a token that would "lie" by
 * covering a case it does not really cover.
 * Possible future work (out of scope): split the token into `tier:agent`/`tier:command` in
 * the core so that the generic diff (`warnCapabilityGaps`) becomes sufficient again without
 * this duplicate.
 */
function warnCommandUnsupportedFields(setup: Setup, c: Command): void {
  const lossy: string[] = [];
  if (c.tier && c.tier !== 'inherit') lossy.push('tier');
  if (resolveEffort(setup.policy, setup.policy.default_provider, c.tier ?? 'inherit', c.effort) !== undefined)
    lossy.push('effort');
  if (c.capabilities && c.capabilities.length) lossy.push('capabilities');
  if (!lossy.length) return;
  console.warn(
    `WARN: target "pi": command "${c.id}" carries ${lossy.join('/')} with no equivalent in a ` +
    `prompt template → loss (no model/effort/tool allowlist can be pinned in a pure ` +
    `text expansion; rendered for AGENTS, never for a command).`,
  );
}

/**
 * Translates a neutral command into a pi prompt template (`.pi/prompts/<id>.md`,
 * real format checked against `docs/prompt-templates.md`): `description` frontmatter
 * (+ `argument-hint` if there are args), "generated" header as an HTML comment
 * (same pattern as the two existing emitters — a pi prompt template
 * remains a Markdown file), then the translated body.
 *
 * `argDefault: 'shell'`: unlike
 * Claude Code and opencode, pi supports `${1:-default}`/
 * `${ARGUMENTS:-default}` NATIVELY (checked in pi's docs) — an arg's `default`
 * is therefore rendered here, NOT lost: `translateCommandBody` then pushes NO
 * warning for the args concerned (see its `argDefault` option,
 * `packages/core/src/command-body.ts`). This is the only target today for
 * which this arg is LOSSLESS (IR-SPEC §11, matrix).
 */
function piCommand(setup: Setup, c: Command): EmittedFile {
  warnCommandUnsupportedFields(setup, c);
  const { body, legend, warnings } = translateCommandBody(c, { argDefault: 'shell' });
  for (const w of warnings) console.warn('WARN: ' + w);
  const hint = piArgumentHint(c);

  const fm = ['---', `description: ${yamlString(c.description)}`];
  if (hint) fm.push(`argument-hint: ${yamlString(hint)}`);
  fm.push('---');

  return {
    path: `.pi/prompts/${c.id}.md`,
    contents: `${fm.join('\n')}\n${generatedHeaderFor(provenanceSource(setup.provenance, `command:${c.id}`, `commands/${c.id}.md`), 'html')}\n\n${legend}${body}\n`,
  };
}

/**
 * Emits `.pi/APPEND_SYSTEM.md` (§8.3d, T1 always-loaded): T1 carrier dedicated to
 * pi, multi-target DUPLICATION ACCEPTED (each emitter remains a pure function
 * of the IR — explicit refusal to couple pi's output to the presence of another
 * target in the same build). `.pi/APPEND_SYSTEM.md` is loaded WITHOUT frontmatter
 * (appended to the system prompt by default, real package docs) BUT
 * conditional on project trust (silently ignored until
 * `pi --approve`/`/trust` has happened). NEVER emits `AGENTS.md` or `CLAUDE.md`: hard
 * collision with the two other emitters (`assertNoPathCollisions`, CLI), even with
 * identical content (BACKEND-CONTRACT — the emitter stays agnostic of the other
 * targets). Shared neutral body (`renderGuardrailsBody`, core), "generated" header
 * as an HTML block comment (same style as the two sibling files
 * `CLAUDE.md`/`AGENTS.md`). Absent if there is no guardrail.
 */
function piMemory(memory?: Memory, provenance?: Record<string, string>): EmittedFile[] {
  if (!memory?.guardrails?.length) return [];
  const header = generatedHeaderFor(guardrailsSource(memory.guardrails, provenance), 'html');
  return [{
    path: '.pi/APPEND_SYSTEM.md',
    contents: `${header}\n\n${renderGuardrailsBody(memory.guardrails, provenance)}\n`,
  }];
}

/** Validates `options.packages`: explicit WARN + entry dropped for each invalid entry. */
function validPackages(options: EmitterOptions | undefined): PiPackageOption[] {
  const raw = options?.packages;
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    console.warn('WARN: target "pi": option "packages" must be a list → ignored.');
    return [];
  }
  const out: PiPackageOption[] = [];
  raw.forEach((entry, i) => {
    const bad = (why: string) =>
      console.warn(`WARN: target "pi": option "packages"[${i}] invalid (${why}) → entry dropped.`);
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return bad('object expected');
    const e = entry as Record<string, unknown>;
    if (typeof e.source !== 'string' || e.source.trim() === '') return bad('source: non-empty string expected');
    if (!Array.isArray(e.extensions) || !e.extensions.every((x) => typeof x === 'string'))
      return bad('extensions: list of strings expected');
    if (e.autoload !== undefined && typeof e.autoload !== 'boolean') return bad('autoload: boolean expected');
    out.push({
      source: e.source,
      ...(e.autoload === undefined ? {} : { autoload: e.autoload }),
      extensions: [...(e.extensions as string[])],
    });
  });
  return out;
}

/**
 * Emits `.pi/settings.json` from the `packages` emission option (`option:packages` token,
 * `capabilities()`). Keys written in a fixed order (`source`, `autoload`, `extensions`)
 * whatever the order supplied: deterministic output. With no option (or an empty list after
 * filtering), no file is emitted: the pi target is then rendered without an extension package.
 *
 * Delta form (`autoload: false` + forced extensions `+<path>`): pi deduplicates packages
 * by identity between the global and project scopes; a FULL project entry would overwrite the
 * global entry for the same package, whereas a delta entry keeps both. The choice of form
 * belongs to the supplied value, not to the emitter.
 *
 * Emitted **bare** (`JSON.stringify(…, null, 2)`), **without** a "generated file" header: JSON
 * has no native comment syntax (same stance as `.claude/settings.json`).
 *
 * This file is generated: never edit it by hand nor through `pi install -l`, which writes it
 * in place and would break parity at the next build. The only way to change it is the
 * emission-options file, then `build`.
 */
function piSettings(options: EmitterOptions | undefined): EmittedFile[] {
  const packages = validPackages(options);
  if (!packages.length) return [];
  return [{
    path: '.pi/settings.json',
    contents: `${JSON.stringify({
      packages: packages.map((p) => ({
        source: p.source,
        ...(p.autoload === undefined ? {} : { autoload: p.autoload }),
        extensions: p.extensions,
      })),
    }, null, 2)}\n`,
  }];
}

export const piEmitter: Emitter = {
  id: () => 'pi',
  // Neutral tokens checked against `setupFeatureDemands`: UNION of the base set rendered directly here
  // (`command`, `memory:guardrails`, `option:packages`, `provenance-label`) and of the sets exported by `./hooks` and
  // `./agents`. Deliberately ABSENT:
  //   · `tier`/`effort`/`capabilities` on a COMMAND: real loss (a prompt template is
  //     pure text expansion), reported by `warnCommandUnsupportedFields`; the generic
  //     diff can no longer see it once the token is present for agents;
  //   · `agent:mcp-binding`, `mcp`: no MCP on the pi side.
  // `memory:guardrails`: T1 always-loaded rendered natively via `.pi/APPEND_SYSTEM.md`.
  // `option:packages`: emission option rendered as `.pi/settings.json` (see `piSettings`).
  // `provenance-label` (IR-SPEC §11bis.11): the "generated" header of an INHERITED entry names the
  // declared label of its base (prompts, agents, hook bodies and extensions, APPEND_SYSTEM.md +
  // per-guardrail marker); rendered here and in `./hooks` and `./agents`.
  capabilities: () => new Set([
    'command', 'memory:guardrails', 'option:packages', 'provenance-label',
    ...HOOK_TOKENS, ...AGENT_TOKENS,
  ]),

  emit(setup: Setup, options?: EmitterOptions): EmittedFile[] {
    const commands = (setup.commands ?? []).map((c) => piCommand(setup, c));
    const memory = piMemory(setup.memory, setup.provenance);
    const hooks = emitPiHooks(setup);
    const agents = emitPiAgents(setup);
    return [...commands, ...memory, ...hooks, ...agents, ...piSettings(options)];
  },
};
