// The force-push guard shipped as an example (and its copy in the neutral fixture) must
// actually block a forced push and must fail CLOSED (D5). Rules pinned here, independently of
// the hook's regex:
//   - a segment whose command is `git ... push` is blocked when it carries `--force`,
//     `--force-with-lease`, a short flag group containing `f` (`-f`, `-fu`) or a `+refspec`,
//     wherever it sits after `push` and whatever the spacing;
//   - single or double quotes around a token never hide it (`git push "--force"`), a lone `&`
//     (not one inside a redirection such as `2>&1`, `>&2`, `&>file`) separates segments like
//     `&&` does, and a backslash line continuation is joined before the cut;
//   - the command is split on `&&`, `||`, `;`, `|`, `&` and newlines: `-rf` or `-f` in ANOTHER
//     segment never blocks a plain push (no false positive on `git push origin main && rm -rf build`);
//   - the verdict follows the hook contract of IR-SPEC §7.3: `{ block: true, message }`;
//   - unreadable JSON or an empty stdin exits 2 (blocked), never 0.
import { describe, test, expect } from 'bun:test';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dir, '..', '..', '..');
const HOOKS = {
  example: join(ROOT, 'examples', 'minimal', 'setup', 'hooks', 'impl', 'block-force-push.mjs'),
  fixture: join(import.meta.dir, 'fixtures', 'neutral-setup', 'setup', 'hooks', 'impl', 'block-force-push.mjs'),
};

const BLOCKED = [
  'git push --force',
  'git push -f',
  'git push origin main --force',
  'git push origin +main',
  'git  push  origin  -f',
  'git push --force-with-lease',
  'git push -fu origin main',
  'cd x && git push -f',
  'git push "--force"',
  "git push '-f' origin main",
  'git push origin "+main"',
  'true & git push -f',
  'git push -f &',
  'sleep 1 &git push -f',
  'git push 2>&1 --force',
  'git push >&2 -f',
  'git push &>/dev/null -f',
  'git push \\\n --force',
  'git push \\\r\n --force',
];
const ALLOWED = [
  'git push origin main',
  'git push --follow-tags',
  'git status',
  'git push origin main && rm -rf build',
  'git push; ls -f',
  'git push origin main 2>&1',
  'git push origin main >&2',
  'git push origin main &',
];

type Verdict = { block: boolean; message?: string; reason?: string };

describe.each(Object.entries(HOOKS))('%s copy of block-force-push', (_name, file) => {
  const load = async () =>
    (await import(pathToFileURL(file).href)) as { evaluate: (p: unknown) => Verdict };
  const verdictOf = async (command: string) => (await load()).evaluate({ tool_input: { command } });

  test.each(BLOCKED)('blocks %p, with a non-empty message', async (command) => {
    const v = await verdictOf(command);
    expect(v.block).toBe(true);
    expect(typeof v.message).toBe('string');
    expect(v.message!.trim()).not.toBe('');
  });

  test.each(ALLOWED)('lets %p through', async (command) => {
    expect((await verdictOf(command)).block).toBe(false);
  });

  function runHook(stdin: string) {
    const p = Bun.spawnSync(['node', file], { stdin: Buffer.from(stdin) });
    return { exitCode: p.exitCode, stderr: p.stderr.toString() };
  }

  test('a force push on stdin exits 2 and says why on stderr', () => {
    const r = runHook(JSON.stringify({ tool_input: { command: 'git push --force' } }));
    expect(r.exitCode).toBe(2);
    expect(r.stderr.trim()).not.toBe('');
    expect(r.stderr).not.toContain('undefined');
  });

  test('a plain push on stdin exits 0', () => {
    expect(runHook(JSON.stringify({ tool_input: { command: 'git push origin main' } })).exitCode).toBe(0);
  });

  test('unreadable JSON on stdin fails closed (exit 2)', () => {
    expect(runHook('{bad').exitCode).toBe(2);
  });

  test('an empty stdin fails closed (exit 2)', () => {
    expect(runHook('').exitCode).toBe(2);
  });
});
