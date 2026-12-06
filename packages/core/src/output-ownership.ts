// @jbr589/core — Ownership of EMITTED output trees (PURE submodule). Fills a real gap:
// `bun run build` is purely ADDITIVE (an output path that changes — e.g. the pi emitter
// `.pi/hooks/` → `.pi/magcc-hooks/` — leaves the old tree on disk, TRACKED, invisible to both
// `git status` (unchanged) and `check` (0 drift), whereas its mere presence can trigger behaviour
// in the target). A manual clean-up (`git rm -r .pi/hooks`) used to be required.
//
// File-header constraint IDENTICAL to `./deps.ts`/`./pipeline.ts`: NO external import,
// NO I/O (no `node:fs`, no hard-coded path), NO `console`. Strings → strings,
// PURE: reading the disk (git ls-files) and deleting remain in the CLI
// (`findOrphanOutputs`, `packages/cli/src/project.ts`) — see the CLAUDE.md rule "packages/core
// stays pure".
//
// Design choices (measured):
//   - the managed set is RECURSIVE under each owned output root, never a plain
//     `dirname` (measured on the checkout: the tree `.pi/hooks/{lib/registry.mjs,session-start.mjs}`
//     gives 2 candidates recursively, 0 with dirname only — the dirname model MISSES the
//     motivating incident);
//   - a path EMITTED WITHOUT `/` (a file at the project root, e.g. `CLAUDE.md`, `.mcp.json`) is
//     owned BY EXACT PATH, never by its directory — the project root (`.`/`""`)
//     IS THEREFORE NEVER AN OWNED ROOT. This is the central guarantee: any legitimate
//     file at the root (`README.md`, `package.json`, …) can never become a candidate;
//   - orphan candidates = files TRACKED BY GIT under an owned root (recursively),
//     minus the set EMITTED by the current build. `git ls-files` excludes ignored files BY
//     CONSTRUCTION (no allowlist to maintain here) and guarantees that every candidate is
//     RECOVERABLE (`git checkout`/`git log`) before any deletion.

/**
 * Output roots OWNED by this build: the first segment of each emitted path THAT
 * CONTAINS A `/` (e.g. `.claude/agents/x.md` → `.claude`). An emitted path without `/` (a file
 * at the root) introduces NO root — see the file header. Deduplicated, sorted for a stable order
 * (determinism of tests/diagnostics).
 */
export function ownedOutputRoots(emittedPaths: readonly string[]): string[] {
  const roots = new Set<string>();
  for (const p of emittedPaths) {
    const slash = p.indexOf('/');
    if (slash === -1) continue; // file at the root: owned by exact path, never by directory.
    roots.add(p.slice(0, slash));
  }
  return [...roots].sort();
}

/**
 * Orphan candidates: files of `trackedPaths` (typically `git ls-files` from
 * `outBase`) that fall under an OWNED root (`ownedOutputRoots(emittedPaths)`,
 * recursively) but are NO LONGER part of `emittedPaths` — the exact path used to be emitted,
 * and no longer is. Any path outside the owned roots (including at the project root) is never
 * a candidate, whatever its content. Sorted for a stable order.
 *
 * `kept` (§11bis.7): paths that the project DECLARES it writes by hand under an owned root
 * (`[emit] keep` in its `setup.toml`). Typical case, distinct from the emitter bug this module
 * was written to catch: a project can carry an **authored** file under an owned root — for
 * instance a `.pi/settings.json`, which pi requires at THAT path and which magcc does not
 * emit. From this module's point of view, such a file is indistinguishable from an output that
 * became orphaned: it is tracked, under an owned root, and absent from the emission.
 * `build --prune` would therefore have deleted it silently.
 *
 * The distinction "never emitted" vs "once emitted" cannot be derived from the disk: hence a
 * project DECLARATION, never a heuristic. Comparison by EXACT path — a prefix
 * would let `keep = [".pi"]` neutralise the whole detection, which would make the guardrail
 * silently inoperative, exactly what it fights.
 */
export function orphanCandidates(
  emittedPaths: readonly string[],
  trackedPaths: readonly string[],
  kept: readonly string[] = [],
): string[] {
  const emitted = new Set(emittedPaths);
  const keptSet = new Set(kept);
  const roots = ownedOutputRoots(emittedPaths);
  const candidates: string[] = [];
  for (const t of trackedPaths) {
    if (emitted.has(t) || keptSet.has(t)) continue;
    const owned = roots.some((r) => t === r || t.startsWith(`${r}/`));
    if (owned) candidates.push(t);
  }
  return candidates.sort();
}
