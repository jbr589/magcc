// Emitted-path collision guard: two files assembled for the SAME output path must make the build
// fail fast (the write loop would silently keep the last one). Rules pinned here:
//   - distinct paths pass;
//   - two files with the same path throw, and the message names the path and says
//     "emitted path collision", whether or not the contents are identical.
import { describe, test, expect } from 'bun:test';
import { assertNoPathCollisions } from '../src/project';

describe('assertNoPathCollisions', () => {
  test('distinct paths are accepted', () => {
    expect(() =>
      assertNoPathCollisions([
        { path: '.claude/a.md', contents: 'a' },
        { path: '.opencode/a.md', contents: 'a' },
      ]),
    ).not.toThrow();
  });

  test('two files at the same path with different contents are refused, naming the path', () => {
    expect(() =>
      assertNoPathCollisions([
        { path: '.claude/x.md', contents: 'one' },
        { path: '.claude/x.md', contents: 'two' },
      ]),
    ).toThrow(/emitted path collision.*\.claude\/x\.md/);
  });

  test('two files at the same path with identical contents are refused too', () => {
    expect(() =>
      assertNoPathCollisions([
        { path: 'AGENTS.md', contents: 'same' },
        { path: 'AGENTS.md', contents: 'same' },
      ]),
    ).toThrow(/emitted path collision.*AGENTS\.md/);
  });
});
