import { expect, test } from 'bun:test';
import { isValidCapability, parseHook } from '@jbr589/core';

test('parseHook keeps neutral selectors and warns when dropping unknown or non-string values', () => {
  const warnings: string[] = [];
  const warn = console.warn;
  console.warn = (message: string) => warnings.push(message);
  try {
    const hook = parseHook('event = "post-tool"\nmatch = ["ask-user", "ask-users", "write", 1]', 'journal');
    expect(hook.match).toEqual(['ask-user', 'write']);
    expect(isValidCapability('ask-user')).toBe(false);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatch(/^WARN: hook "journal": match selector "ask-users" outside the vocabulary.*dropped/);
    expect(warnings[1]).toMatch(/^WARN: hook "journal": match selector 1 outside the vocabulary.*dropped/);
  } finally {
    console.warn = warn;
  }
});

test('an invalid filter is distinct from an absent or explicitly empty filter', () => {
  const warnings: string[] = [];
  const warn = console.warn;
  console.warn = (message: string) => warnings.push(message);
  try {
    expect(parseHook('event = "post-tool"\nmatch = ["*"]', 'journal').match).toBeNull();
    expect(parseHook('event = "post-tool"\nmatch = "ask-user"', 'journal').match).toBeNull();
    expect(parseHook('event = "post-tool"\nmatch = []', 'journal').match).toEqual([]);
    expect(parseHook('event = "post-tool"', 'journal').match).toEqual([]);
    expect(warnings.filter((message) => message.includes('hook skipped'))).toHaveLength(2);
  } finally {
    console.warn = warn;
  }
});
