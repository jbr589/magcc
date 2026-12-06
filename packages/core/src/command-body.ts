// @jbr589/core — Translation of a command's template body (PURE submodule).
//
// File-header constraint IDENTICAL to `./deps.ts`/`./pipeline.ts`: NO heavy
// import (neither `yaml`/`smol-toml` nor parsing logic), NO I/O, NO `console`
// (this module RETURNS its diagnostics in an array — it is up to the caller,
// the emitter, to print them). Only a TYPE is imported (`./index`, `Command`)
// — no value cycle, same pattern as `deps.ts` importing the types of
// `./pipeline`.
//
// The `{{x}}` → `$ARGUMENTS`/`$1..$n` substitution mechanics used to be
// duplicated almost identically between `claudeCommand` (emitter-claude-code)
// and `opencodeCommand` (emitter-opencode) — both targets share the SAME
// positional-argument syntax (§8.1).
//
// Extended for `pi`: `argDefault` — a NEUTRAL option that references no
// harness. `'drop'` (default) = the behaviour above, UNCHANGED bit for bit for
// Claude Code and opencode (neither has a default syntax → WARN + dropped).
// `'shell'` = renders the `default` NATIVELY through the shell-style
// parameter substitution that pi concretely supports (pi package
// documentation, verified): `${1:-default}` for a positional arg,
// `${ARGUMENTS:-default}` for the single arg — WARNING: these two forms are
// NOT interchangeable (`${ARGUMENTS:-…}`, never `${1:-…}`, when `single` is
// true, because it is `$ARGUMENTS` that gets substituted in that case, not
// `$1`). No `warnings` entry is pushed for an arg whose default was rendered
// — the loss no longer exists on this target.

import type { Command } from './ir-types';

/** Pattern of a neutral template token `{{name}}` (convention §8.1). */
const TOKEN = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

/**
 * Result of translating a command's template body into the positional-argument
 * syntax shared by Claude Code and opencode.
 */
export interface TranslatedCommandBody {
  /** `c.body` with each `{{name}}` replaced by `$ARGUMENTS` (single arg) or `$1,$2,…`. */
  body: string;
  /** Legend comment for the position→name mapping (empty with 0 or 1 arg). */
  legend: string;
  /** One NEUTRAL message per arg carrying a `default` (no positional equivalent → loss). */
  warnings: string[];
}

export interface TranslateCommandBodyOptions {
  /**
   * `'drop'` (default): an arg's `default` has NO positional equivalent →
   * `warnings` carries one message per arg concerned, and the `default` never
   * appears in `body` (historical behaviour, Claude Code + opencode).
   * `'shell'`: renders the `default` NATIVELY through `${1:-default}` /
   * `${ARGUMENTS:-default}` (pi only) — no `warnings` entry is pushed for the
   * arg concerned.
   */
  argDefault?: 'drop' | 'shell';
}

/**
 * Translates a command's template body (`{{x}}`) into the positional-argument
 * syntax shared by the two targets: with a single arg, every `{{x}}` becomes
 * `$ARGUMENTS`; otherwise `{{x}}` → position `$1,$2,…` in arg order (`legend`
 * documents the mapping). A per-arg `default` has NO positional equivalent →
 * a message is pushed into `warnings` (WARN + drop, never a throw — the
 * default NEVER appears in `body`), EXCEPT in `argDefault: 'shell'` mode (see
 * `TranslateCommandBodyOptions`), where it is rendered natively and does NOT
 * appear in `warnings`. PURE: it makes no `console.warn` call itself (same
 * pattern as `deps.ts` — it is up to the caller, the emitter, to print each
 * `warnings` entry).
 */
export function translateCommandBody(
  c: Command, opts: TranslateCommandBodyOptions = {},
): TranslatedCommandBody {
  const argDefault = opts.argDefault ?? 'drop';
  const single = c.args.length === 1;
  const pos = new Map<string, string>(
    c.args.map((a, i) => {
      const base = single ? '$ARGUMENTS' : `$${i + 1}`;
      if (argDefault === 'shell' && a.default !== undefined) {
        const inner = single ? 'ARGUMENTS' : `${i + 1}`;
        return [a.name, `\${${inner}:-${a.default}}`];
      }
      return [a.name, base];
    }),
  );

  const warnings: string[] = [];
  if (argDefault === 'drop') {
    for (const a of c.args) {
      if (a.default !== undefined) {
        warnings.push(
          `command "${c.id}" arg "${a.name}": default "${a.default}" without ` +
          `positional equivalent → loss (arg must be provided explicitly).`,
        );
      }
    }
  }

  const body = c.body.replace(TOKEN, (m, name) => pos.get(name) ?? m);

  const legend = single || c.args.length === 0
    ? ''
    : `<!-- args: ${c.args.map((a, i) => `$${i + 1} = ${a.name}`).join(', ')} -->\n\n`;

  return { body, legend, warnings };
}
