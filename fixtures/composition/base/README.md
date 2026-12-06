# `fixtures/composition/base/` — neutral base of the composition fixture

A **base** setup, minimal but complete, in the sense of base ⊕ overlay composition
(IR-SPEC §11bis): `model-policy.toml`, a pool of reusable roles (`bases/`), a few generic
agents and commands, and a T1 guardrail. It is **not** emitted directly: it only makes
sense **composed** with a project overlay through `<project>/setup.toml [setup] extends`.

It serves as the **parity fixture** for composition: the projections composed with
`fixtures/composition/overlay/` are **tracked** under `fixtures/composition/out/` and checked
by `magcc check fixtures/composition/overlay` (0 drift).
