// @jbr589/core — Line-ending normalisation of EMITTED outputs (PURE submodule).
//
// Real case, MEASURED on a real Windows machine (node 22.15 / git 2.49): `check` compares
// the disk with the re-emitted output BYTE FOR BYTE (`checkProjectDrift`, cli/src/project.ts). A
// Windows checkout with `core.autocrlf=true` — the Git for Windows default —
// materialises every text file as CRLF.
// Measurement: a 3-line file emitted as LF comes back as 24 bytes instead of 21,
// with CRs injected. Zero-drift parity then breaks PERMANENTLY, on a diff that is
// invisible to the eye and with no content having changed — the worst case for a
// gate (it cries wolf all the time, so people stop listening).
//
// The fix is a `.gitattributes` that neutralises every conversion on what THIS
// build owns — checked by the same measurement: back to 21 bytes. It is emitted
// at the project ROOT because the owned outputs are not all in a subtree
// (`CLAUDE.md`, `AGENTS.md`, `.mcp.json`, `opencode.json` sit at the root) and a
// subdirectory `.gitattributes` cannot say anything about them.
//
// The attribute chosen is `-text` ("no conversion"), NOT `text eol=lf`. Both were
// measured side by side under `core.autocrlf=true`: on text they are equivalent
// (same bytes, no CR, goal reached), but on a binary file containing the
// `0D 0A` sequence, `text eol=lf` CORRUPTS it (5 → 4 bytes, the CR is eaten)
// where `-text` leaves it intact. Today the build only emits text
// (`EmittedFile.contents` is a `string`), but the scope covers whole ROOTS — a
// binary dropped under `.claude/` by a consumer would fall within it. `-text`
// has a second merit: it "normalises" NOTHING behind the author's back, so an
// output hand-edited to CRLF shows up as drift instead of being silently glued
// back to parity at commit time.
//
// Claimed scope = STRICTLY that of `ownedOutputRoots` + the files emitted at the
// root, i.e. exactly the set that `build --prune` is already allowed to DELETE.
// This module therefore claims no more files than the build already handles —
// and it only acts on the line ending.
//
// File-header constraint IDENTICAL to `./output-ownership.ts`: NO I/O (no
// `node:fs`, no hard-coded path), NO `console`. Strings → strings. Writing
// remains the CLI's role (see CLAUDE.md, "packages/core stays pure" rule).

import { generatedHeaderFor } from './emit-helpers';
import { ownedOutputRoots } from './output-ownership';

/** Path of the file emitted by `gitattributesContents` (project root). */
export const GITATTRIBUTES_PATH = '.gitattributes';

/**
 * `.gitattributes` patterns covering the emitted outputs, in a STABLE order
 * (determinism of zero-drift parity): first the owned roots, recursively
 * (`.claude/**`), then the files emitted at the root, by exact path
 * (`CLAUDE.md`) — same split as `ownedOutputRoots`, where a path without `/`
 * NEVER introduces an owned root (otherwise `**` would cover the whole
 * repository). Each pattern is sorted, and the set is deduplicated.
 */
export function gitattributesPatterns(emittedPaths: readonly string[]): string[] {
  const roots = ownedOutputRoots(emittedPaths).map((r) => `${r}/**`);
  // The file covers ITSELF. It is emitted as LF like the others and re-read by
  // `check`: without its own line, it is the ONLY file in scope that
  // `core.autocrlf` still rewrites — verified on a Windows clone, where it
  // remained the only one out of sync after the fix (16 → 1). The caller
  // therefore never has to think of adding it to the list it supplies.
  const rootFiles = [...new Set([...emittedPaths.filter((p) => !p.includes('/')), GITATTRIBUTES_PATH])].sort();
  return [...roots, ...rootFiles];
}

/**
 * Full contents of the emitted `.gitattributes`: "generated" header (`#` style)
 * + one `-text` line per pattern. Returns `null` when there is NOTHING to cover
 * (no emitted file) — the caller then does not emit the file, rather than
 * writing an empty `.gitattributes` that would claim a null scope while
 * existing.
 */
export function gitattributesContents(emittedPaths: readonly string[]): string | null {
  // Guard on the INPUT, not on the patterns: the latter always contain at least
  // the file's self-coverage (see `gitattributesPatterns`), so testing
  // `patterns.length` would never be false and would emit a `.gitattributes`
  // covering only itself, in a project where nothing is emitted.
  if (!emittedPaths.length) return null;
  const patterns = gitattributesPatterns(emittedPaths);
  const header = generatedHeaderFor('the list of emitted outputs (magcc build)', 'hash');
  const why = [
    '#',
    '# Cross-platform zero-drift parity: `check` compares generated outputs BYTE',
    '# FOR BYTE. Without this neutralisation, a Windows checkout (`core.autocrlf=true`,',
    '# the Git for Windows default) materialises them as CRLF and `check` reports a',
    '# permanent drift on a diff invisible to the eye.',
    '#',
    '# `-text` (no conversion) rather than `text eol=lf`: equivalent on text,',
    '# but `eol=lf` corrupts a binary containing `0D 0A` — and the scope below',
    '# covers whole ROOTS. Scope: the outputs of THIS build, nothing more.',
  ];
  const lines = patterns.map((p) => `${p} -text`);
  return `${header}\n${why.join('\n')}\n\n${lines.join('\n')}\n`;
}
