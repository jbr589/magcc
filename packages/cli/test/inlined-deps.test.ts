// Audit of the components inlined in the `magcc.mjs` bundle (`packages/cli/inlined-deps.mjs`).
// Offline: the advisory database is replaced by a canned response or a stub `fetch`; the live
// query is exercised by `bun run check:deps` (dedicated CI job and release workflow, not `check`).
import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  INLINED, FAIL_LEVEL, classifyAdvisories, fetchAdvisories, syntheticManifest,
} from '../inlined-deps.mjs';

const ROOT = resolve(import.meta.dir, '..', '..', '..');

// Shape of the npm bulk endpoint for smol-toml 1.7.0 (the 0.3.0 bundle, constat SY-11).
const SMOL_170 = {
  'smol-toml': [
    { severity: 'high', title: 'DoS via malformed TOML', url: 'https://github.com/advisories/GHSA-7w5x-hrqm-74c2' },
    { severity: 'moderate', title: 'Quadratic-time parse()', url: 'https://github.com/advisories/GHSA-r4xh-jqrq-34v2' },
  ],
};

describe('inlined-deps audit', () => {
  test('the synthetic manifest pins the exact installed version of every inlined component', () => {
    const m = syntheticManifest(ROOT);
    expect(Object.keys(m).sort()).toEqual([...INLINED].sort());
    for (const v of Object.values(m)) expect(v).toMatch(/^\d+\.\d+\.\d+/);
  });

  test('build.mjs takes its notice list from INLINED (single source, no second list)', () => {
    const src = readFileSync(join(ROOT, 'packages', 'cli', 'build.mjs'), 'utf8');
    expect(src).toContain("import { INLINED } from './inlined-deps.mjs'");
    expect(src).not.toMatch(/const INLINED\s*=/);
  });

  test('the 0.3.0 advisories (high + moderate) both fail at the default level', () => {
    expect(FAIL_LEVEL).toBe('moderate');
    const { failing, other } = classifyAdvisories(SMOL_170, { 'smol-toml': '1.7.0' });
    expect(failing.map((a) => a.severity)).toEqual(['high', 'moderate']);
    expect(other).toEqual([]);
  });

  test('a low advisory is reported but does not fail', () => {
    const { failing, other } = classifyAdvisories({ yaml: [{ severity: 'low', title: 't', url: 'u' }] }, { yaml: '2.9.1' });
    expect(failing).toEqual([]);
    expect(other).toHaveLength(1);
  });

  test('an unknown severity fails (closed vocabulary, never cast to a lower level)', () => {
    const { failing } = classifyAdvisories({ yaml: [{ severity: 'severe', title: 't', url: 'u' }] }, { yaml: '2.9.1' });
    expect(failing).toHaveLength(1);
  });

  test('an empty response passes', () => {
    expect(classifyAdvisories({}, {}).failing).toEqual([]);
  });

  test('fetchAdvisories sends {name: [version]} and throws on a registry error (fail-closed)', async () => {
    let sent: unknown;
    const ok = (async (_u: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body));
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    expect(await fetchAdvisories({ 'smol-toml': '1.9.1' }, ok)).toEqual({});
    expect(sent).toEqual({ 'smol-toml': ['1.9.1'] });
    const ko = (async () => new Response('', { status: 503 })) as unknown as typeof fetch;
    await expect(fetchAdvisories({ yaml: '2.9.1' }, ko)).rejects.toThrow('HTTP 503');
  });
});
