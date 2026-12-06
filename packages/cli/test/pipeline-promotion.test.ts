// Pipeline — promotion idea → plan (capture[idea] → triage[branch] → plan[plan-action]).
// Checks that the idea front end validates, that the `branch` node routes on the `promote` state
// WITHOUT generating/calling a `phase_<branch>` (fixed bug: a branch is a control
// router, not a work node), and that the driver stays valid bash.
import { test, expect } from 'bun:test';
import {
  parsePipeline, validatePipeline, emitPipelineDriver, parsePolicy,
  type Setup, type Agent, type Command, type Pipeline, type EmittedFile,
} from '@jbr589/core';

const policy = parsePolicy(`
default_provider = "anthropic"
[tiers.anthropic]
standard = "claude-sonnet-5"
`);
const agent = (id: string): Agent => ({
  id, name: id, description: '', tier: 'standard', capabilities: [], body: '',
});
const command = (id: string): Command => ({ id, description: '', args: [], body: '' });

const PROMO = `[pipeline]
id = "plan-pipeline"
description = "capture(idea) → triage → promotion(plan-action)"

[state.promote]
type = "enum"
values = ["yes", "no"]
default = "no"

[[node]]
id = "start"
type = "start"
[[node]]
id = "capture"
type = "command"
ref = "idea"
[[node]]
id = "triage"
type = "branch"
[[node]]
id = "plan"
type = "command"
ref = "plan-action"
agent = "planner-agent"
[[node]]
id = "end"
type = "end"

[[edge]]
from = "start"
to = "capture"
[[edge]]
from = "capture"
to = "triage"
[[edge]]
from = "triage"
to = "plan"
condition = "promote == 'yes'"
[[edge]]
from = "triage"
to = "end"
condition = "promote == 'no'"
[[edge]]
from = "plan"
to = "end"
`;

const setupOf = (): Setup => ({
  agents: [agent('planner-agent')],
  commands: [command('idea'), command('plan-action')],
  policy, hooks: [], hookLibs: [], mcp: [], pipelines: [],
});
const find = (fs: EmittedFile[], path: string): EmittedFile => fs.find((f) => f.path === path)!;
const shOf = (pipeline: Pipeline): string => find(emitPipelineDriver(pipeline), `pipelines/${pipeline.id}.sh`).contents;

test('validatePipeline: the idea→plan front end is valid (0 problems)', () => {
  expect(validatePipeline(parsePipeline(PROMO, 'x'), setupOf())).toEqual([]);
});

test('driver: the triage branch routes on `promote` (if/elif), without phase_triage', () => {
  const sh = shOf(parsePipeline(PROMO, 'x'));
  expect(sh).toContain('[ "$(state_get promote)" = "yes" ]');
  expect(sh).toContain('[ "$(state_get promote)" = "no" ]');
  expect(sh).toContain('ROUTING triage (branch)');
  // a `branch` is a control router: NO phase_ function or call.
  expect(sh).not.toContain('phase_triage');
  // work nodes (command), on the other hand, do get their phase_.
  expect(sh).toContain('phase_capture');
  expect(sh).toContain('phase_plan');
});

test('driver: the promotion produces syntactically valid bash', () => {
  const sh = shOf(parsePipeline(PROMO, 'x'));
  const proc = Bun.spawnSync(['bash', '-n', '/dev/stdin'], { stdin: Buffer.from(sh) });
  expect(proc.exitCode).toBe(0);
});
