// @jbr589/core — "Symbol/path" candidates cited by a guardrail (§8.3), PURE submodule.
//
// WARN gate "a guardrail cites a symbol that cannot be found in the target repository": a
// guardrail written in the middle of a piece of work ends up citing a name
// (`AppConfig`, `load_config()`, `src/foo.py`…) that vanished in a refactor — the rule becomes
// "stale" without anything signalling it (the guardrail keeps compiling, being emitted, being
// read). This PURE module (no I/O) only EXTRACTS, from the text of an already parsed
// `Guardrail`, the backticked tokens that LOOK LIKE a symbol or a path — actual existence
// (reading the target repository) remains I/O, hence on the CLI side (`warnGuardrailSymbolGaps`,
// packages/cli/src/project.ts). Deterministic output (sorted, deduplicated): two calls on the same
// guardrail always return the same list, in the same order (idempotence).
//
// Extraction vocabulary (deliberately narrow — a false negative, "nothing to check", is
// acceptable; a false positive, "invented symbol", is not):
//   - ASCII PascalCase       : /^[A-Z][A-Za-z0-9]{2,}$/                      (e.g. `AppConfig`)
//   - ASCII constant         : /^[A-Z][A-Z0-9_]{2,}$/ AND contains `_`       (e.g. `SAVE_VERSION`)
//   - ASCII function         : /^_?[a-z][a-z0-9_]*\(\)$/                    (e.g. `load_config()`)
//   - dotted form            : `A.b()` split into its two parts, each reclassified alone
//   - path                   : /^(?:[\w.-]+\/)+[\w.*-]*$/ — a glob (`*`) is reduced to its literal
//                              PREFIX (the segment carrying the first `*` and everything after it
//                              are removed): `packages/core/**` → `packages/core`.
//
// Everything else (a French word in backticks, an accented form, `--flag=value`…) is NOT a
// candidate — silently ignored by this module (the WARN, however, never is: see the CLI).

import type { Guardrail } from './ir-types';

/** A candidate token extracted from a guardrail: either a symbol (name/function) or a path. */
export interface SymbolCandidate {
  kind: 'symbol' | 'path';
  token: string;
  guardrailId: string;
}

const BACKTICK_RE = /`([^`]+)`/g;
const PASCAL_RE = /^[A-Z][A-Za-z0-9]{2,}$/;
const CONST_RE = /^[A-Z][A-Z0-9_]{2,}$/;
const FUNC_RE = /^_?[a-z][a-z0-9_]*\(\)$/;
const DOTTED_RE = /^([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*\(\))$/;
const PATH_RE = /^(?:[\w.-]+\/)+[\w.*-]*$/;

/** Reduces a path/glob to its prefix WITHOUT `*`: cuts at the first segment carrying a `*`. */
function pathPrefix(token: string): string {
  const segments = token.split('/');
  const wildcardIdx = segments.findIndex((s) => s.includes('*'));
  const kept = wildcardIdx === -1 ? segments : segments.slice(0, wildcardIdx);
  return kept.join('/');
}

/** Classifies a NON-dotted, NON-path token: symbol if PascalCase/constant/function, otherwise []. */
function classifySimple(raw: string, guardrailId: string): SymbolCandidate[] {
  if (FUNC_RE.test(raw) || CONST_RE.test(raw) || PASCAL_RE.test(raw)) {
    return [{ kind: 'symbol', token: raw, guardrailId }];
  }
  return [];
}

/** Classifies a raw token (backtick or `applies_to`) into 0..N candidates. */
function classifyToken(raw: string, guardrailId: string): SymbolCandidate[] {
  const dotted = raw.match(DOTTED_RE);
  if (dotted) {
    return [...classifySimple(dotted[1], guardrailId), ...classifySimple(dotted[2], guardrailId)];
  }
  if (PATH_RE.test(raw)) {
    const prefix = pathPrefix(raw);
    return prefix ? [{ kind: 'path', token: prefix, guardrailId }] : [];
  }
  return classifySimple(raw, guardrailId);
}

/**
 * Extracts the symbol/path candidates of a guardrail: backticked tokens of the `title` and the
 * `body`, plus each `applies_to` entry (already a literal glob, never in backticks).
 * Output sorted (`kind` then `token`) and deduplicated — deterministic, idempotent.
 */
export function guardrailSymbolCandidates(guardrail: Guardrail): SymbolCandidate[] {
  const out: SymbolCandidate[] = [];
  const text = `${guardrail.title ?? ''}\n${guardrail.body}`;
  for (const m of text.matchAll(BACKTICK_RE)) {
    out.push(...classifyToken(m[1].trim(), guardrail.id));
  }
  for (const scope of guardrail.applies_to ?? []) {
    if (PATH_RE.test(scope)) {
      const prefix = pathPrefix(scope);
      if (prefix) out.push({ kind: 'path', token: prefix, guardrailId: guardrail.id });
    }
  }
  const seen = new Set<string>();
  const dedup: SymbolCandidate[] = [];
  for (const c of out) {
    const key = `${c.kind}:${c.token}`;
    if (seen.has(key)) continue;
    seen.add(key);
    dedup.push(c);
  }
  dedup.sort((a, b) => (a.kind === b.kind ? a.token.localeCompare(b.token) : a.kind.localeCompare(b.kind)));
  return dedup;
}
