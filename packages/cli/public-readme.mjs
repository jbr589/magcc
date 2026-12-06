// Locates the PUBLIC README (the one carrying the loss matrix block), shared by `build.mjs`
// (copy into `dist/`) and the `readme-loss-matrix.test.ts` test.
//
// Two layouts coexist: a source layout, where the public README lives under
// `docs/public/README.md` (the root `README.md` is then another document, never published); and
// the published layout, where that same file is the root `README.md`. The loss matrix block marker
// tells them apart: only a candidate that carries it is the public README.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Opening marker of the loss matrix block (present only in the public README). */
export const LOSS_MATRIX_START = '<!-- loss-matrix:start -->';
export const LOSS_MATRIX_END = '<!-- loss-matrix:end -->';

/** Candidate paths, relative to the repository root, in order of preference. */
const CANDIDATES = [join('docs', 'public', 'README.md'), 'README.md'];

/**
 * Absolute path of the public README under `root`, or `undefined` if no candidate carries the
 * marker (never a fallback to a README without the marker: that would publish the wrong README).
 */
export function findPublicReadme(root) {
  for (const rel of CANDIDATES) {
    const path = join(root, rel);
    if (existsSync(path) && readFileSync(path, 'utf8').includes(LOSS_MATRIX_START)) return path;
  }
  return undefined;
}
