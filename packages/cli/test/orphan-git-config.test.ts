// Orphan detection runs `git` against a folder the user may have received from someone else
// (D6): the repository's own configuration and the inherited `GIT_*` environment must not steer
// those calls. Rules pinned here (independently of the implementation):
//   - a `core.fsmonitor` hook configured in the target repository is never executed by
//     `findOrphanOutputs` (git would run it during `ls-files`);
//   - an inherited `GIT_DIR` never makes `findOrphanOutputs` list ANOTHER repository's index
//     (`build --prune` would then delete paths that belong to that other repository).
// Everything happens in `mkdtemp` folders removed in `afterAll`; the environment is restored.
import { describe, test, expect, afterAll } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { findOrphanOutputs } from '../src/project';

// An output root is "owned" only through a path emitted by the current build (`.claude/...` here);
// with no emitted path, nothing can ever be an orphan and the assertions below would be hollow.
const EMITTED = ['.claude/agents/current.md'];

const PROJECT_SRC = resolve(import.meta.dir, '..', 'src', 'project.ts');

const tmpDirs: string[] = [];
afterAll(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});
function freshDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}

/** Env for the fixture's own git calls: no inherited `GIT_*`, a fixed identity, no global config. */
function cleanGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_')) env[k] = v;
  return { ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
}
function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], {
    cwd,
    env: {
      ...cleanGitEnv(),
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't',
    },
    encoding: 'utf8',
  });
}
/** A throwaway repository with `files` committed (path → contents). */
function repo(prefix: string, files: Record<string, string>): string {
  const dir = freshDir(prefix);
  git(dir, 'init', '-q');
  for (const [rel, contents] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, contents);
    git(dir, 'add', rel);
  }
  git(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

describe.skipIf(process.platform === 'win32')('findOrphanOutputs: git is neutralised', () => {
  test('a core.fsmonitor program configured in the target repository is never run', () => {
    const dir = repo('magcc-fsmon-', { '.claude/agents/old.md': 'x\n' });
    const witness = join(freshDir('magcc-fsmon-witness-'), 'ran');
    const script = join(freshDir('magcc-fsmon-script-'), 'fsmonitor.sh');
    writeFileSync(script, `#!/bin/sh\necho ran > '${witness}'\nprintf '\\0'\n`);
    chmodSync(script, 0o755);
    git(dir, 'config', 'core.fsmonitor', script);

    // Sanity: the fixture is real, a plain `git ls-files` under the same config DOES run the program.
    git(dir, 'ls-files');
    expect(existsSync(witness)).toBe(true);
    rmSync(witness);

    const res = findOrphanOutputs(dir, EMITTED);
    expect(existsSync(witness)).toBe(false);
    // The detection itself still works: the tracked, no-longer-emitted output is an orphan.
    expect(res.reason).toBeUndefined();
    expect(res.orphans).toEqual(['.claude/agents/old.md']);
  });

  test('an inherited GIT_DIR never redirects the listing to another repository', () => {
    const dir = repo('magcc-env-target-', { '.claude/agents/mine.md': 'x\n' });
    const other = repo('magcc-env-other-', { '.claude/other-only.txt': 'x\n', '.claude/agents/foreign.md': 'x\n' });
    // Bun does not forward in-process `process.env` mutations to a child spawned without an
    // explicit `env`, so the inherited variable is set the way a real caller (a git hook, a CI
    // runner) sets it: in the environment of the process that runs the CLI code.
    const driver = join(freshDir('magcc-env-driver-'), 'driver.ts');
    writeFileSync(
      driver,
      `import { findOrphanOutputs } from ${JSON.stringify(PROJECT_SRC)};\n` +
      `console.log(JSON.stringify(findOrphanOutputs(process.argv[2], ${JSON.stringify(EMITTED)})));\n`,
    );
    const p = Bun.spawnSync(['bun', driver, dir], {
      env: { ...cleanGitEnv(), GIT_DIR: join(other, '.git') },
    });
    expect(p.exitCode).toBe(0);
    const res = JSON.parse(p.stdout.toString()) as ReturnType<typeof findOrphanOutputs>;
    expect(res.orphans).not.toContain('.claude/other-only.txt');
    expect(res.orphans).not.toContain('.claude/agents/foreign.md');
    expect(res.orphans).toEqual(['.claude/agents/mine.md']);
  });
});
