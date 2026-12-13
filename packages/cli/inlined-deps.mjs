// Third-party components inlined in the published `magcc.mjs` bundle, and their audit.
//
// The published package declares no `dependencies` (everything is inlined by `build.mjs`), so a
// user's `npm audit` and Dependabot on the public repository never see `yaml` or `smol-toml`.
// This module closes that blind spot: it builds a synthetic manifest `{name: exact version}` from
// what `node_modules` actually holds (= what the bundle inlines) and submits it to the npm advisory
// database (the bulk endpoint `npm audit` itself uses). No npm, no lockfile: runs under Bun or Node.
//
//   bun run check:deps    (= bun packages/cli/inlined-deps.mjs) # exit 1 on any advisory >= moderate
//
// Fail-closed: a network or registry error is a failure, never a silent pass. Deliberately NOT part
// of `check`, which stays offline and deterministic: `check:deps` runs in a dedicated CI job and as
// a step of the release workflow.

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Packages inlined in `magcc.mjs` (single source: `build.mjs` reads it for the notices). */
export const INLINED = ['yaml', 'smol-toml'];

/** Severities from the npm advisory database, lowest to highest. */
export const SEVERITIES = ['info', 'low', 'moderate', 'high', 'critical'];

/** Threshold: an advisory at or above it fails the audit. */
export const FAIL_LEVEL = 'moderate';

const BULK_URL = 'https://registry.npmjs.org/-/npm/v1/security/advisories/bulk';

/**
 * Synthetic manifest of the inlined components: `{name: version}` read from
 * `<root>/node_modules/<name>/package.json`.
 */
export function syntheticManifest(root, names = INLINED) {
  const manifest = {};
  for (const name of names) {
    const pkg = JSON.parse(readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8'));
    manifest[name] = pkg.version;
  }
  return manifest;
}

/**
 * Splits a bulk-advisory response into failing advisories (severity >= `level`) and the others.
 * An unknown severity counts as failing (closed vocabulary: never cast silently to a lower level).
 */
export function classifyAdvisories(response, manifest, level = FAIL_LEVEL) {
  const threshold = SEVERITIES.indexOf(level);
  if (threshold < 0) throw new Error(`unknown audit level: ${level}`);
  const failing = [];
  const other = [];
  for (const [name, advisories] of Object.entries(response ?? {})) {
    for (const a of advisories ?? []) {
      const entry = { name, version: manifest[name], severity: a.severity, title: a.title, url: a.url };
      const rank = SEVERITIES.indexOf(a.severity);
      (rank < 0 || rank >= threshold ? failing : other).push(entry);
    }
  }
  return { failing, other };
}

/** Queries the npm advisory database for the manifest. Throws on any transport error. */
export async function fetchAdvisories(manifest, fetchImpl = fetch) {
  const body = Object.fromEntries(Object.entries(manifest).map(([n, v]) => [n, [v]]));
  const res = await fetchImpl(BULK_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`advisory registry answered HTTP ${res.status}`);
  return res.json();
}

async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const manifest = syntheticManifest(root);
  const shown = Object.entries(manifest).map(([n, v]) => `${n}@${v}`).join(', ');
  let response;
  try {
    response = await fetchAdvisories(manifest);
  } catch (err) {
    console.error(`inlined-deps audit: FAILED to query the advisory database (${err.message}) — ${shown}`);
    process.exit(1);
  }
  const { failing, other } = classifyAdvisories(response, manifest);
  for (const a of other) console.warn(`WARN inlined-deps: ${a.name}@${a.version} ${a.severity} ${a.title} ${a.url}`);
  if (failing.length > 0) {
    for (const a of failing) console.error(`inlined-deps: ${a.name}@${a.version} ${a.severity} ${a.title} ${a.url}`);
    console.error(`inlined-deps audit: ${failing.length} advisory(ies) >= ${FAIL_LEVEL} in the bundled components`);
    process.exit(1);
  }
  console.log(`inlined-deps audit: OK (${shown}; 0 advisory >= ${FAIL_LEVEL})`);
}

if (import.meta.main ?? process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
