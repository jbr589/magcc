// effort.test.ts — closed `Effort` vocabulary + `resolveEffort` resolution (§5.1).
// Covers: precedence declared field > policy default > nothing; a declared `effort: inherit`
// cancels the policy default; `tier: inherit` ⇒ no effort whatever the policy; tier
// fallback (`fallbacks`) without an extra WARN; closed vocabulary (WARN + drop,
// agent/command AND the `[efforts.<provider>]` table); policy without an `efforts` table ⇒
// total silence. PURE: no I/O, `console.warn` captured manually (same pattern as
// parse-policy.test.ts/composition.test.ts: more reliable here than bun:test's `spyOn`).
import { test, expect, describe } from 'bun:test';
import {
  resolveEffort, resolveModel, isValidEffort, isValidTier,
  parseAgent, parseCommand, parsePolicy, setupFeatureDemands,
  type ModelPolicy, type Effort, type Agent, type Command, type Setup,
} from '@jbr589/core';

function spyOnWarn() {
  const calls: string[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => { calls.push(a.map(String).join(' ')); };
  return { calls, restore: () => { console.warn = orig; } };
}

const POLICY: ModelPolicy = {
  default_provider: 'anthropic',
  tiers: { anthropic: { fast: 'claude-haiku-4-5', standard: 'claude-sonnet-5', deep: 'claude-opus-4-8' } },
  efforts: { anthropic: { standard: 'high', deep: 'xhigh' } },
};

describe('isValidEffort — closed vocabulary', () => {
  test('accepts low|medium|high|xhigh|max|inherit, rejects the rest', () => {
    for (const v of ['low', 'medium', 'high', 'xhigh', 'max', 'inherit']) expect(isValidEffort(v)).toBe(true);
    for (const v of ['hard', 'HIGH', '', 'extreme']) expect(isValidEffort(v)).toBe(false);
  });
});

describe('resolveEffort — precedence declared field > policy default > nothing', () => {
  test('nothing declared, tier "standard" → policy default ("high")', () => {
    expect(resolveEffort(POLICY, 'anthropic', 'standard', undefined)).toBe('high');
  });

  test('nothing declared, tier "deep" → policy default ("xhigh")', () => {
    expect(resolveEffort(POLICY, 'anthropic', 'deep', undefined)).toBe('xhigh');
  });

  test('declared field "max" on a tier that does have a policy default → the declared one wins', () => {
    expect(resolveEffort(POLICY, 'anthropic', 'standard', 'max')).toBe('max');
  });

  test('declared field "low" on a tier WITHOUT a policy default (fast, absent from the table) → the declared one wins', () => {
    expect(resolveEffort(POLICY, 'anthropic', 'fast', 'low')).toBe('low');
  });
});

describe('resolveEffort — "efforts" table DELIBERATELY PARTIAL: absence ≠ fallback to "standard"', () => {
  // Real project policy (setup/model-policy.toml): "fast" resolves its model
  // DIRECTLY via [tiers.anthropic] but is ABSENT from [efforts.anthropic], which
  // only carries "standard"/"deep". This is the exact case of the bug:
  // `resolveEffort` then wrongly fell back to the effort of "standard".
  test('tier "fast" (direct model, absent from [efforts.anthropic]), nothing declared, "standard" has an effort → undefined (NOT the "standard" catch-all)', () => {
    expect(resolveEffort(POLICY, 'anthropic', 'fast', undefined)).toBeUndefined();
  });

  test('non-regression: the fallback via "fallbacks" keeps working (tier absent from [tiers.*], fallback with an effort)', () => {
    const policyWithFallback: ModelPolicy = {
      default_provider: 'anthropic',
      tiers: { anthropic: { fast: 'haiku', standard: 'sonnet' } }, // no "deep"
      fallbacks: { anthropic: { deep: 'standard' } },
      efforts: { anthropic: { standard: 'high' } }, // no "deep" entry either
    };
    expect(resolveEffort(policyWithFallback, 'anthropic', 'deep', undefined)).toBe('high');
  });
});

describe('resolveEffort — a declared "effort: inherit" cancels the policy default', () => {
  test('declared "inherit" on a tier that would have a policy default → no effort (undefined)', () => {
    expect(resolveEffort(POLICY, 'anthropic', 'standard', 'inherit')).toBeUndefined();
    expect(resolveEffort(POLICY, 'anthropic', 'deep', 'inherit')).toBeUndefined();
  });
});

describe('resolveEffort — "tier: inherit" ⇒ no effort whatever the policy', () => {
  test('tier "inherit", nothing declared → undefined, even with a policy rich in efforts', () => {
    expect(resolveEffort(POLICY, 'anthropic', 'inherit', undefined)).toBeUndefined();
  });

  test('tier "inherit" BUT a declared non-inherit field → the declared field still wins', () => {
    // The precedence declared field > tier holds: an agent with tier inherit can still
    // explicitly set its own effort.
    expect(resolveEffort(POLICY, 'anthropic', 'inherit', 'low')).toBe('low');
  });
});

describe('resolveEffort — tier fallback (fallbacks), without an extra WARN', () => {
  const policyWithFallback: ModelPolicy = {
    default_provider: 'anthropic',
    tiers: { anthropic: { fast: 'haiku', standard: 'sonnet' } }, // no "deep"
    fallbacks: { anthropic: { deep: 'standard' } },
    efforts: { anthropic: { standard: 'high' } }, // no "deep" entry either
  };

  test('tier "deep" absent from [tiers.anthropic]/[efforts.anthropic] but folded back to "standard" via fallbacks → effort of "standard"', () => {
    const { calls, restore } = spyOnWarn();
    const effort = resolveEffort(policyWithFallback, 'anthropic', 'deep', undefined);
    restore();
    expect(effort).toBe('high');
    // resolveModel already WARNs for this same tier elsewhere (not called here): resolveEffort
    // itself must emit STRICTLY NO WARN, even on a fallback.
    expect(calls).toHaveLength(0);
  });
});

describe('closed vocabulary at parse — agent/command', () => {
  test('agent "effort: hard" (outside the vocabulary) → WARN + dropped, no effort', () => {
    const { calls, restore } = spyOnWarn();
    const agent = parseAgent(`---\nid: rogue-agent\neffort: hard\n---\nbody`, 'rogue-agent');
    restore();
    expect(agent.effort).toBeUndefined();
    expect(calls.some((c) => c.includes('WARN') && c.includes('effort "hard"'))).toBe(true);
  });

  test('agent "effort: max" (valid) → kept, no WARN', () => {
    const { calls, restore } = spyOnWarn();
    const agent = parseAgent(`---\nid: careful-agent\neffort: max\n---\nbody`, 'careful-agent');
    restore();
    expect(agent.effort).toBe('max');
    expect(calls).toHaveLength(0);
  });

  test('command "effort: nope" (outside the vocabulary) → WARN + dropped', () => {
    const { calls, restore } = spyOnWarn();
    const cmd = parseCommand(`---\nid: rogue-cmd\neffort: nope\n---\nbody`, 'rogue-cmd');
    restore();
    expect(cmd.effort).toBeUndefined();
    expect(calls.some((c) => c.includes('WARN') && c.includes('effort "nope"'))).toBe(true);
  });

  test('agent without an "effort" field → undefined, no WARN', () => {
    const { calls, restore } = spyOnWarn();
    const agent = parseAgent(`---\nid: plain-agent\n---\nbody`, 'plain-agent');
    restore();
    expect(agent.effort).toBeUndefined();
    expect(calls).toHaveLength(0);
  });
});

describe('closed vocabulary at parse — [efforts.<provider>] table of model-policy.toml', () => {
  test('invalid leaf in [efforts.anthropic] → WARN + key dropped, valid keys survive', () => {
    const { calls, restore } = spyOnWarn();
    const policy = parsePolicy(`
default_provider = "anthropic"
[tiers.anthropic]
standard = "claude-sonnet-5"
deep = "claude-opus-4-8"
[efforts.anthropic]
standard = "high"
deep = "extreme"
`);
    restore();
    expect(policy.efforts?.anthropic).toEqual({ standard: 'high' });
    expect(calls.some((c) => c.includes('WARN') && c.includes('efforts.anthropic.deep') && c.includes('"extreme"'))).toBe(true);
  });

  test('tier key outside fast|standard|deep in [efforts.anthropic] → WARN + dropped', () => {
    const { calls, restore } = spyOnWarn();
    const policy = parsePolicy(`
default_provider = "anthropic"
[tiers.anthropic]
standard = "claude-sonnet-5"
[efforts.anthropic]
standard = "high"
ultra = "max"
`);
    restore();
    expect(policy.efforts?.anthropic).toEqual({ standard: 'high' });
    expect(calls.some((c) => c.includes('WARN') && c.includes('"ultra"'))).toBe(true);
  });

  test('"efforts" present but not an object → WARN + falls back to undefined (not {})', () => {
    const { calls, restore } = spyOnWarn();
    const policy = parsePolicy(`
default_provider = "anthropic"
efforts = ["nope"]
[tiers.anthropic]
standard = "claude-sonnet-5"
`);
    restore();
    expect(policy.efforts).toBeUndefined();
    expect(calls.some((c) => c.includes('WARN') && c.includes('"efforts"'))).toBe(true);
  });
});

describe('policy WITHOUT an "efforts" table → neither WARN nor effort', () => {
  test('no [efforts.*] section declared → policy.efforts undefined, no WARN, resolveEffort returns undefined', () => {
    const { calls, restore } = spyOnWarn();
    const policy = parsePolicy(`
default_provider = "anthropic"
[tiers.anthropic]
fast = "claude-haiku-4-5"
standard = "claude-sonnet-5"
deep = "claude-opus-4-8"
`);
    restore();
    expect(policy.efforts).toBeUndefined();
    expect(calls).toHaveLength(0);
    expect(resolveEffort(policy, 'anthropic', 'standard', undefined)).toBeUndefined();
  });
});

describe('resolveEffort — defensive guard on an out-of-vocabulary "declared"', () => {
  // `resolveEffort` is exported by the public barrel: no current parse path
  // (`parseAgent`/`parseCommand`) can produce an invalid `declared` (already validated
  // upstream), but a future caller could pass an arbitrary string — it must
  // NEVER come back out verbatim, written into a generated output.
  test('declared "bidon" (outside the vocabulary) → WARN + dropped, falls back to the policy default', () => {
    const { calls, restore } = spyOnWarn();
    const effort = resolveEffort(POLICY, 'anthropic', 'standard', 'bidon' as Effort);
    restore();
    expect(effort).toBe('high'); // policy default for "standard", "bidon" treated as absent
    expect(calls.some((c) => c.includes('WARN') && c.includes('"bidon"'))).toBe(true);
  });

  test('declared "bidon" on a tier WITHOUT a policy default → dropped, undefined (not "bidon")', () => {
    const { calls, restore } = spyOnWarn();
    const effort = resolveEffort(POLICY, 'anthropic', 'fast', 'bidon' as Effort);
    restore();
    expect(effort).toBeUndefined();
    expect(calls.some((c) => c.includes('WARN') && c.includes('"bidon"'))).toBe(true);
  });
});

// ─── 4th rung `apex` (§5): closed vocabulary + fallback semantics ─────────────
// The ladder goes from three to four rungs (`fast < standard < deep < apex`).
// These tests PIN the semantics decided with the addition of `apex`: a NON-transitive
// fallback chain (one hop + generic safety net on the model side, a single bare hop on
// the effort side), and an effort NOT coupled to the tier actually retained by `resolveModel`.
describe('isValidTier — 4th rung "apex"', () => {
  test('accepts fast|standard|deep|apex|inherit, rejects the rest', () => {
    for (const v of ['fast', 'standard', 'deep', 'apex', 'inherit']) expect(isValidTier(v)).toBe(true);
    for (const v of ['APEX', 'summit', '', 'ultra']) expect(isValidTier(v)).toBe(false);
  });
});

describe('parse — an agent with "tier: apex" is no longer folded back to "standard"', () => {
  test('frontmatter "tier: apex" → tier kept, NO WARN', () => {
    const { calls, restore } = spyOnWarn();
    const agent = parseAgent(`---\nid: apex-agent\ntier: apex\n---\nbody`, 'apex-agent');
    restore();
    expect(agent.tier).toBe('apex');
    expect(calls).toHaveLength(0);
  });

  test('non-regression: a bogus tier is still WARN + folded back to "standard"', () => {
    const { calls, restore } = spyOnWarn();
    const agent = parseAgent(`---\nid: rogue\ntier: ultra\n---\nbody`, 'rogue');
    restore();
    expect(agent.tier).toBe('standard');
    expect(calls.some((c) => c.includes('WARN') && c.includes('tier "ultra"'))).toBe(true);
  });
});

// Mirror of the real target policy (setup/model-policy.toml): anthropic
// carries all 4 rungs; neither github-copilot nor deepseek exposes `deep` or `apex`,
// both declaring the chain `apex → deep → standard`.
const POLICY_APEX: ModelPolicy = {
  default_provider: 'anthropic',
  tiers: {
    anthropic: {
      fast: 'claude-haiku-4-5', standard: 'claude-sonnet-5',
      deep: 'claude-opus-5', apex: 'claude-fable-5',
    },
    'github-copilot': {
      fast: 'github-copilot/claude-haiku-4.5', standard: 'github-copilot/claude-sonnet-4.5',
    },
    deepseek: { fast: 'deepseek-v4-flash', standard: 'deepseek-v4-pro' },
  },
  fallbacks: {
    'github-copilot': { deep: 'standard', apex: 'deep' },
    deepseek: { deep: 'standard', apex: 'deep' },
  },
  efforts: {
    anthropic: { standard: 'medium', deep: 'high', apex: 'xhigh' },
    deepseek: { standard: 'high', deep: 'xhigh' }, // no `apex` entry
  },
};

describe('resolveModel — tier "apex": NON-transitive fallback chain', () => {
  test('provider that exposes apex → its apex model, NO WARN', () => {
    const { calls, restore } = spyOnWarn();
    const model = resolveModel(POLICY_APEX, 'anthropic', 'apex');
    restore();
    expect(model).toBe('claude-fable-5');
    expect(calls).toHaveLength(0);
  });

  test('github-copilot (apex → deep chain declared, deep absent from [tiers]) → "standard" model + WARN naming the dead chain', () => {
    const { calls, restore } = spyOnWarn();
    const model = resolveModel(POLICY_APEX, 'github-copilot', 'apex');
    restore();
    // The single `apex → deep` hop does not succeed (no `tiers[deep]`): it is the
    // generic safety net that returns the model — same value as a transitive walk.
    expect(model).toBe('github-copilot/claude-sonnet-4.5');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('tier "apex"');
    expect(calls[0]).toContain('"deep"');       // the DECLARED fallback is named…
    expect(calls[0]).toContain('NOT transitive'); // …and the exact cause is stated
    // The WARN must NOT claim that no fallback is declared: `apex = "deep"`
    // IS in model-policy.toml, a reader would "fix" a healthy policy.
    expect(calls[0]).not.toContain('not supported');
  });

  test('deepseek (same dead chain) → "standard" model', () => {
    const { calls, restore } = spyOnWarn();
    const model = resolveModel(POLICY_APEX, 'deepseek', 'apex');
    restore();
    expect(model).toBe('deepseek-v4-pro');
    expect(calls.some((c) => c.includes('tier "apex"') && c.includes('deepseek'))).toBe(true);
  });

  test('non-regression: a declared fallback THAT SUCCEEDS keeps its "unavailable → fallback <tier>" WARN', () => {
    const { calls, restore } = spyOnWarn();
    const model = resolveModel(POLICY_APEX, 'github-copilot', 'deep');
    restore();
    expect(model).toBe('github-copilot/claude-sonnet-4.5');
    expect(calls.some((c) =>
      c.includes('tier "deep" unavailable for github-copilot') && c.includes('fallback "standard"'),
    )).toBe(true);
    expect(calls.some((c) => c.includes('NOT transitive'))).toBe(false);
  });

  test('non-regression: NO declared fallback → generic "unsupported" WARN unchanged', () => {
    const noFallback: ModelPolicy = {
      default_provider: 'anthropic',
      tiers: { deepseek: { fast: 'deepseek-v4-flash', standard: 'deepseek-v4-pro' } },
    };
    const { calls, restore } = spyOnWarn();
    const model = resolveModel(noFallback, 'deepseek', 'apex');
    restore();
    expect(model).toBe('deepseek-v4-pro');
    expect(calls.some((c) =>
      c.includes('tier "apex" not supported for deepseek') && c.includes('fallback "standard"'),
    )).toBe(true);
  });
});

describe('resolveEffort — tier "apex": a single bare hop, NOT coupled to the tier retained by resolveModel', () => {
  test('anthropic apex → effort declared for apex ("xhigh")', () => {
    expect(resolveEffort(POLICY_APEX, 'anthropic', 'apex', undefined)).toBe('xhigh');
  });

  test('deepseek apex → "xhigh" (effort of the fallback tier `deep`), whereas the MODEL lands on "standard"', () => {
    const { calls, restore } = spyOnWarn();
    const effort = resolveEffort(POLICY_APEX, 'deepseek', 'apex', undefined);
    const model = resolveModel(POLICY_APEX, 'deepseek', 'apex'); // WARN captured by the spy
    restore();
    expect(effort).toBe('xhigh');
    expect(model).toBe('deepseek-v4-pro'); // = the model of the "standard" tier
    expect(calls).toHaveLength(1); // the ONLY WARN comes from resolveModel, not from resolveEffort
    // ACCEPTED, pre-existing divergence, not a regression of `apex`: the `deep`
    // tier ALREADY produces exactly this pair for this provider (cf. the committed
    // output .pi/agents/architect-agent.md: deepseek-v4-pro + thinking xhigh).
    expect(resolveEffort(POLICY_APEX, 'deepseek', 'deep', undefined)).toBe('xhigh');
  });

  test('github-copilot apex → undefined (no [efforts.github-copilot] table: absence ≠ fallback)', () => {
    expect(resolveEffort(POLICY_APEX, 'github-copilot', 'apex', undefined)).toBeUndefined();
  });

  test('effort declared on the entity also wins on an apex tier', () => {
    expect(resolveEffort(POLICY_APEX, 'anthropic', 'apex', 'max')).toBe('max');
    expect(resolveEffort(POLICY_APEX, 'anthropic', 'apex', 'inherit')).toBeUndefined();
  });
});

describe('setupFeatureDemands — projection of the "effort" demand (§5.1)', () => {
  const policyWithEffort: ModelPolicy = {
    default_provider: 'anthropic',
    tiers: { anthropic: { fast: 'claude-haiku-4-5', standard: 'claude-sonnet-5' } },
    efforts: { anthropic: { standard: 'high' } }, // "fast" deliberately ABSENT
  };

  const mkAgent = (over: Partial<Agent> = {}): Agent =>
    ({ id: 'a', name: 'a', description: 'd', tier: 'standard', capabilities: [], body: 'body', ...over });

  const setupOf = (over: Partial<Setup> = {}): Setup =>
    ({ agents: [], commands: [], policy: policyWithEffort, hooks: [], mcp: [], ...over } as Setup);

  test('agent of tier "standard" + policy with an effort → exactly 1 "effort" demand', () => {
    const setup = setupOf({ agents: [mkAgent()] });
    const demands = setupFeatureDemands(setup).filter((d) => d.feature === 'effort');
    expect(demands).toHaveLength(1);
  });

  test('agent of tier "fast" not covered by [efforts.anthropic] → 0 "effort" demands', () => {
    const setup = setupOf({ agents: [mkAgent({ tier: 'fast' })] });
    const demands = setupFeatureDemands(setup).filter((d) => d.feature === 'effort');
    expect(demands).toHaveLength(0);
  });

  test('command WITHOUT "tier" but with a declared "effort" → 1 "effort" demand (covers c.tier ?? "inherit")', () => {
    const cmd: Command = { id: 'c', description: 'd', args: [], body: 'body', effort: 'high' };
    const setup = setupOf({ commands: [cmd] });
    const demands = setupFeatureDemands(setup).filter((d) => d.feature === 'effort');
    expect(demands).toHaveLength(1);
  });
});
