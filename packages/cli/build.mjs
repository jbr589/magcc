// Build of the published `@jbr589/magcc` bundle — run with Bun:
//   bun packages/cli/build.mjs
//
// Produces under `packages/cli/dist/` (ignored by git):
//   - `magcc.mjs`   : ESM bundle runnable by Node alone (shebang `#!/usr/bin/env node`, executable
//                     bit); core, the three emitters, `yaml` and `smol-toml` are inlined, only the
//                     `node:*` modules remain imports. No runtime dependency.
//   - `package.json`: the PUBLISHED manifest, generated here (it is not the workspace's, which
//                     keeps its `workspace:*`): bin `magcc`, `engines.node`, explicit `files`, no
//                     `dependencies`.
//   - `THIRD_PARTY_NOTICES.md` : licences of `yaml` and `smol-toml` (inlined in the bundle), read
//                     from `node_modules`.
//   - `README.md`, `LICENSE` (only if it is the Apache-2.0 text), `NOTICE`, `CHANGELOG.md` : copied
//                     if they exist (README = the public
//                     one — `docs/public/README.md` in the source layout, `README.md` in the published
//                     layout, located by `public-readme.mjs` —, never another root README).

import {
  chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findPublicReadme } from './public-readme.mjs';
import { INLINED } from './inlined-deps.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const DIST = join(HERE, 'dist');
const ENTRY = join(HERE, 'src', 'bin.ts');
const SHEBANG = '#!/usr/bin/env node\n';

/** Node floor of the bundle (Node 24). */
const NODE_RANGE = '>=24';
const PACKAGE_NAME = '@jbr589/magcc';

const cliPkg = JSON.parse(readFileSync(join(HERE, 'package.json'), 'utf8'));

rmSync(DIST, { recursive: true, force: true });
mkdirSync(DIST, { recursive: true });

// ─── 1. Bundle ───────────────────────────────────────────────────────────────────────────────
const result = await Bun.build({
  entrypoints: [ENTRY],
  target: 'node',
  format: 'esm',
  minify: false,
  sourcemap: 'none',
  // No runtime dependency: everything (workspace + yaml + smol-toml) is inlined.
  external: [],
});
if (!result.success || result.outputs.length !== 1) {
  for (const log of result.logs) console.error(String(log));
  console.error('bundle build: failed');
  process.exit(1);
}
let code = await result.outputs[0].text();
// The entry point already carries a shebang (Bun keeps it): normalise so that only one remains.
code = code.replace(/^#!.*\r?\n/, '');
const magcc = join(DIST, 'magcc.mjs');
writeFileSync(magcc, SHEBANG + code);
chmodSync(magcc, 0o755);

// ─── 2. Published manifest ───────────────────────────────────────────────────────────────────
const OPTIONAL_FILES = [
  // Never the private root README: `findPublicReadme` requires the loss matrix marker.
  ['README.md', findPublicReadme(ROOT)],
  ['LICENSE', join(ROOT, 'LICENSE')],
  ['NOTICE', join(ROOT, 'NOTICE')],
  ['CHANGELOG.md', join(ROOT, 'CHANGELOG.md')],
];

// ─── 3. Notices of the inlined third-party components ────────────────────────────────────────
// `INLINED` lives in `inlined-deps.mjs`, shared with the `check:deps` audit (synthetic manifest).
const notices = [
  '# Third-party notices',
  '',
  `\`${PACKAGE_NAME}\` bundles, in \`magcc.mjs\`, the code of the components below. Their licences`,
  'are reproduced as is.',
];
for (const name of INLINED) {
  const dir = join(ROOT, 'node_modules', name);
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const licenseFile = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'license']
    .map((f) => join(dir, f))
    .find((f) => existsSync(f));
  if (!licenseFile) {
    console.error(`bundle build: licence not found for ${name} (${dir})`);
    process.exit(1);
  }
  notices.push(
    '',
    `## ${name} ${pkg.version} — ${pkg.license}`,
    '',
    '```text',
    readFileSync(licenseFile, 'utf8').trimEnd(),
    '```',
  );
}
writeFileSync(join(DIST, 'THIRD_PARTY_NOTICES.md'), notices.join('\n') + '\n');

const files = ['magcc.mjs', 'package.json', 'THIRD_PARTY_NOTICES.md'];
for (const [name, src] of OPTIONAL_FILES) {
  if (!src || !existsSync(src)) continue;
  // The package is Apache-2.0: a LICENSE file with any other text is never shipped.
  if (name === 'LICENSE' && !readFileSync(src, 'utf8').includes('Apache License')) {
    console.warn('bundle build: LICENSE is not the Apache-2.0 text, not copied into dist/');
    continue;
  }
  copyFileSync(src, join(DIST, name));
  files.push(name);
}

const manifest = {
  name: PACKAGE_NAME,
  version: cliPkg.version,
  description:
    'magcc: compiles a neutral agentic setup to several harnesses (Claude Code, opencode, pi).',
  keywords: ['agents', 'claude-code', 'opencode', 'pi', 'compiler', 'ai-agents'],
  type: 'module',
  bin: { magcc: './magcc.mjs' },
  engines: { node: NODE_RANGE },
  files,
  license: 'Apache-2.0',
  author: 'Joffray Braga',
  homepage: 'https://github.com/jbr589/magcc',
  repository: { type: 'git', url: 'git+https://github.com/jbr589/magcc.git' },
  bugs: { url: 'https://github.com/jbr589/magcc/issues' },
  // No `publishConfig.provenance`: provenance is requested by the release workflow (OIDC).
  publishConfig: { access: 'public' },
};
writeFileSync(join(DIST, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');

console.log(`bundle: ${magcc} (${PACKAGE_NAME}@${manifest.version}, node ${NODE_RANGE})`);
