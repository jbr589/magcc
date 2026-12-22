// @jbr589/core — Neutral IR, parsing, resolution, emitter contract.
// PURE: no I/O (reading/writing the disk is the CLI's role). See ADR-001 §3.4.
//
// PURE barrel: no type/function/const definition, only NAMED re-exports (never
// `export *`, which would widen the public surface to the submodules' internal symbols) of the
// PURE submodules: `./ir-types`, `./pipeline`, `./deps`, `./guardrail-symbols`,
// `./command-body`, `./emit-helpers`, `./parse`, `./resolve`, `./pipeline-driver`,
// `./output-ownership`, `./gitattributes`.

export type {
  Tier, Effort, BaseCapability, Capability, Access, Agent, ModelPolicy, CommandArg, Command,
  HookEvent, HookSelector, HookOnlySelector, Hook, HookLib, McpServer, GuardrailSeverity, Guardrail, Memory,
  Setup, SetupRaw, EmittedFile, Emitter, EmitterOptions, FeatureDemand,
  EntryKind, EntryRef, Layering,
} from './ir-types';
export {
  BASE_CAPABILITIES, isValidCapability, isValidTier, isValidEffort,
  isValidHookEvent, isValidGuardrailSeverity, isValidEntryKind, isHookOnlySelector,
  ENTITY_ID_RE, isValidEntityId, InvalidEntityIdError,
} from './ir-types';

export type { PipelineNodeType, PipelineNode, PipelineEdge, Pipeline } from './pipeline';
export type { PipelineValidationSetup, PipelineStateVar } from './pipeline';
export { validatePipeline, renderPipelineToml, pipelineStepDispatch, PIPELINE_RUNNERS } from './pipeline';
export type { PipelineRunner } from './pipeline';

export type { DepEntityKind, DepRef, DepEdge, DepGraph, DepsSetup, TargetGap } from './deps';
export { projectDependencyGraph, dependentsOf, parseDepRef, dependencyTargetGaps } from './deps';

export type { SymbolCandidate } from './guardrail-symbols';
export { guardrailSymbolCandidates } from './guardrail-symbols';

export type { TranslatedCommandBody, TranslateCommandBodyOptions } from './command-body';
export { translateCommandBody } from './command-body';

export {
  generatedHeader, generatedHeaderFor, provenanceSource, guardrailsSource, yamlString,
  CLAUDE_TOOLS, OPENCODE_TOOLS, claudeToolsForCapabilities,
  HOOK_EVENT_ORDER, CLAUDE_EVENTS, OPENCODE_EVENTS, opencodeMatchTools,
  renderGuardrailsBody, isReadOnly, readOnlyIntentGap, effectiveCapabilities, namesEnvFile, opencodePermission,
} from './emit-helpers';

export {
  parseAgent, parseCommand, parsePolicy, parseHook, parseMcp, parseGuardrail, parseMemory,
  parsePipeline,
} from './parse';

export {
  resolveModel, resolveEffort, resolveMemoryKnowledge, setupFeatureDemands, supportsHookMatch, composeSetups,
  resolveInheritance, resolveSetupInheritance, parseEntryRefs, parseBaseLabel,
} from './resolve';

export {
  emitPipelineDriver, isRecognizedPipelineCondition,
  parsePipelineState, evalPipelineCondition, pipelineExecutionOrder, pipelineNext,
  PIPELINE_RUN_SUPPORTED_NODES, isPipelineRunSupported, pipelineRunUnsupportedNodes,
} from './pipeline-driver';

export { ownedOutputRoots, orphanCandidates } from './output-ownership';
export { GITATTRIBUTES_PATH, gitattributesPatterns, gitattributesContents } from './gitattributes';
