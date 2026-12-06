// The loss matrix in the public README is DERIVED from the code (the `capabilities()` of the three
// emitters + the tokens of `setupFeatureDemands`). It cannot drift, and every new token
// must be given a label. To regenerate: `bun packages/cli/test/helpers/loss-matrix.ts`.
import { test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { matrixRows, renderLossMatrix } from './helpers/loss-matrix';
// Same resolution as the bundle: `docs/public/README.md` (source layout) or `README.md` (published layout).
import { findPublicReadme, LOSS_MATRIX_START as START, LOSS_MATRIX_END as END } from '../public-readme.mjs';

const README = findPublicReadme(join(import.meta.dir, '..', '..', '..'));

test('public README: the loss matrix equals the one computed from the code', () => {
  expect(README).toBeDefined();
  const text = readFileSync(README as string, 'utf8');
  const from = text.indexOf(START);
  const to = text.indexOf(END);
  expect(from).toBeGreaterThanOrEqual(0);
  expect(to).toBeGreaterThan(from);
  const block = text.slice(from + START.length, to).trim();
  expect(block).toBe(renderLossMatrix());
});

test('every token in the matrix has a label (a new token forces documentation)', () => {
  const withoutLabel = matrixRows().filter(([, label]) => label === '').map(([token]) => token);
  expect(withoutLabel).toEqual([]);
});
