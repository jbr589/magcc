// readonly-intent.test.ts — `readOnlyIntentGap`: pure lint law on a RESOLVED agent (IR-SPEC §6.2).
// An agent whose `access` is declared, which is not read-only, which grants no write right, but
// leaves `write` and/or `edit` undeclared, reports the undeclared keys. PURE: no I/O.
import { test, expect } from 'bun:test';
import { readOnlyIntentGap, resolveInheritance, parseAgent, type Agent } from '@jbr589/core';

function agent(access: unknown): Agent {
  return {
    id: 'a', name: 'a', description: '', tier: 'standard', capabilities: [],
    access: access as Agent['access'], body: '',
  } as Agent;
}

const R = ['**'];

const CASES: Array<[string, unknown, string[]]> = [
  ['{read}', { read: R }, ['write', 'edit']],
  ['{read, write: []}', { read: R, write: [] }, ['edit']],
  ['{write: []}', { write: [] }, ['edit']],
  ['{edit: []}', { edit: [] }, ['write']],
  ['{read, write: null} (no throw)', { read: R, write: null }, ['write', 'edit']],
  ['{write: "**"} (no throw)', { write: '**' }, ['write', 'edit']],
  ['{write: [], edit: []}', { write: [], edit: [] }, []],
  ['{write: ["docs/**"]}', { write: ['docs/**'] }, []],
  ['{edit: ["docs/**"]}', { edit: ['docs/**'] }, []],
  ['{read, write: ["**"], edit: ["**"]}', { read: R, write: R, edit: R }, []],
  ['access absent', undefined, []],
  ['access null', null, []],
  ['access {}', {}, []],
];

for (const [label, access, expected] of CASES) {
  test(`readOnlyIntentGap: ${label} → [${expected.join(', ')}]`, () => {
    expect(readOnlyIntentGap(agent(access))).toEqual(expected as ReturnType<typeof readOnlyIntentGap>);
  });
}

test('readOnlyIntentGap: child {read} extending a base {write: [], edit: []} → no gap (resolved agent)', () => {
  const base = parseAgent('---\nid: base\naccess:\n  write: []\n  edit: []\n---\nb\n', 'base');
  const child = parseAgent('---\nid: child\nextends: base\naccess:\n  read: ["**"]\n---\nc\n', 'child');
  // At parse time the child alone WOULD report: the law applies to the resolved agent only.
  expect(readOnlyIntentGap(child)).toEqual(['write', 'edit']);
  expect(readOnlyIntentGap(resolveInheritance(child, base))).toEqual([]);
});
