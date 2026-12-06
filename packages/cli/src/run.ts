// @jbr589/cli — dispatch of the compile commands (`build`, `check`, `deps`, `pipeline-run`).
// `runCli(argv)` returns an exit code: 0 success, 1 check failure, 2 invalid usage
// (including any unknown command). No side effect on import: the process entry point is
// `bin.ts`.

import { resolve } from 'node:path';
import { runBuild, runCheck, runDeps } from './project';
import { pipelineRun } from './pipeline-run';
import { VERSION } from './version';

/** Compile commands exposed by the public CLI. */
export const COMPILE_COMMANDS = ['build', 'check', 'deps', 'pipeline-run'] as const;

const USAGE = [
  'usage: magcc <command> [options]',
  '',
  'commands:',
  '  build [--prune [--dry-run]] [dir]   emits the files of each target (--prune: removes orphans)',
  '  check [dir]                         checks parity (0 drift) and orphan outputs, read-only',
  '  deps [--json] [dir]                 dependency graph between entities, read-only',
  '  pipeline-run --json|--init|--set|--step <id> [...]   runs a compiled pipeline',
  '  help, --help, -h                    this help',
  '  --version                           package version',
  '',
  '`dir` is the project directory (default: current directory).',
].join('\n');

/** Runs a command; returns the process exit code. */
export async function runCli(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
    console.log(USAGE);
    return 0;
  }
  if (cmd === '--version') {
    console.log(VERSION);
    return 0;
  }
  if (cmd === undefined) {
    console.error(USAGE);
    return 2;
  }
  if (!(COMPILE_COMMANDS as readonly string[]).includes(cmd)) {
    console.error(`unknown command "${cmd}"\n${USAGE}`);
    return 2;
  }
  if (cmd === 'pipeline-run') {
    pipelineRun(rest);
    return 0;
  }
  const dirArg = rest.find((a) => !a.startsWith('--'));
  const dir = resolve(dirArg ?? process.cwd());
  if (cmd === 'build') {
    runBuild(dir, { prune: rest.includes('--prune'), dryRun: rest.includes('--dry-run') });
    return 0;
  }
  if (cmd === 'check') return runCheck(dir);
  runDeps(dir, rest.includes('--json'));
  return 0;
}
