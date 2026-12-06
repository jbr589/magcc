// command-body.test.ts — `translateCommandBody`:
// the `{{x}}` → `$ARGUMENTS`/`$1..$n` substitution mechanics, extracted from the
// near-identical duplicate between the Claude Code and opencode emitters. PURE: in-memory
// `Command` inputs, no I/O, no assertion on `console` (the module does not use it).
import { test, expect } from 'bun:test';
import { translateCommandBody, type Command } from '@jbr589/core';

function cmd(overrides: Partial<Command>): Command {
  return {
    id: 'demo',
    description: 'd',
    args: [],
    body: '',
    ...overrides,
  };
}

test('0 args: body unchanged, empty legend, no warning', () => {
  const c = cmd({ body: 'Bonjour le monde.' });
  const r = translateCommandBody(c);
  expect(r.body).toBe('Bonjour le monde.');
  expect(r.legend).toBe('');
  expect(r.warnings).toEqual([]);
});

test('1 arg: {{x}} → $ARGUMENTS, empty legend', () => {
  const c = cmd({ args: [{ name: 'x', required: true }], body: 'Traite {{x}} maintenant.' });
  const r = translateCommandBody(c);
  expect(r.body).toBe('Traite $ARGUMENTS maintenant.');
  expect(r.legend).toBe('');
  expect(r.warnings).toEqual([]);
});

test('2 args: $1/$2 in order + exact legend', () => {
  const c = cmd({
    args: [{ name: 'from', required: true }, { name: 'to', required: true }],
    body: 'Copy {{from}} to {{to}}.',
  });
  const r = translateCommandBody(c);
  expect(r.body).toBe('Copy $1 to $2.');
  expect(r.legend).toBe('<!-- args: $1 = from, $2 = to -->\n\n');
  expect(r.warnings).toEqual([]);
});

test('1 arg with a default: warning = 1 message containing the command id, the arg and default "<val>" + loss', () => {
  const c = cmd({
    id: 'scoped-cmd',
    args: [{ name: 'scope', required: false, default: 'module' }],
    body: 'Utilise {{scope}}.',
  });
  const r = translateCommandBody(c);
  expect(r.body).toBe('Utilise $ARGUMENTS.');
  expect(r.warnings).toHaveLength(1);
  const w = r.warnings[0];
  expect(w).toContain('"scoped-cmd"');
  expect(w).toContain('"scope"');
  expect(w).toContain('default "module"');
  expect(w).toContain('loss');
});

test('token unknown to the body: left as is', () => {
  const c = cmd({ args: [{ name: 'x', required: true }], body: 'Value: {{y}} and {{x}}.' });
  const r = translateCommandBody(c);
  expect(r.body).toBe('Value: {{y}} and $ARGUMENTS.');
  expect(r.warnings).toEqual([]);
});
