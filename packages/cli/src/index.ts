// @jbr589/cli — library: orchestration and I/O for the compiler (the core stays pure).
// Side-effect-free barrel; the process entry point is `bin.ts`.

export { runCli, COMPILE_COMMANDS } from './run';
export { VERSION } from './version';
export {
  resolveProjectSetup, runBuild, runCheck, runDeps, checkProjectDrift, findOrphanOutputs,
  loadSetupManifest, loadEmitOptions, withSilencedLog,
} from './project';
export type {
  BuildOptions, BuildResult, ProjectDriftResult, OrphanOutputsResult, SetupManifest,
} from './project';
