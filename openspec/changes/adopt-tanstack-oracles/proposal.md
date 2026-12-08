# Proposal

## Why

Core judges almost all of its logic with hand-picked examples. No test in the
repository generates its inputs, and nothing measures whether a test would
notice a wrong answer, apart from a few hand-built mutants in three acceptance
suites. In the last six months 653 of the 1,206 commits that touched
`packages/api/src` were fixes, and the same rules were repaired surface by
surface (corrections, refunds, money projections, permissions).

TanStack Oracles (`@tanstack/oracles` 0.0.1, a preview first published on
2026-12-03) gives a coding agent a way to check behavior against a stated
rule: a law in one sentence with its authority, an independent model that
predicts the result, generated and constructed inputs, a driver that calls the
real code, and a gap check that changes the owned code and reports each change
no law notices.

Core already has what such a tool needs most and what it must not replace: an
authority for intended behavior. OpenSpec requirements, their bound contract
sections and accepted ADRs say what the product promises. This change adopts
Oracles as the executable form of those promises, usable by one coding agent
with the repository's own commands, and equally by any group of agents.

## What Changes

- Add `@tanstack/oracles` 0.0.1, `@tanstack/eslint-plugin-oracles` 0.0.1 and
  `fast-check` 4.11.0 as exact root development pins.
- Add a place and a shape for oracle files: `<workspace>/tests/oracles/`, one
  `<name>.oracle.ts` with a companion `<name>.oracle.md`, run by a
  package-local `vitest.oracle.config.mjs`. The unit and acceptance suites
  cannot collect them.
- Add three commands: `bun run test:oracles` (the laws, deterministic),
  `bun run oracles:gaps` (the gap check, judged by its results and a ledger of
  classified open gaps, never by the tool's exit status) and
  `bun run verify:oracles` (structure: every law cites accepted authority with
  a quoted clause that the cited text still contains).
- Add five oracles over behavior with accepted authority: money units, the
  gift processing-fee quote, capability resolution, contribution effective
  values and the workflow dispatch ledger with its recovery scan.
- Repair two defects that two of those laws show on unchanged code, oracle
  first: the effective-values fold gives a result that depends on the order
  its corrections were supplied in when two were stored in the same
  millisecond or at the same instant (a defect of the function: every current
  reader pre-sorts its rows and no live surface has been shown to differ);
  and a workflow send for a dead-lettered request is not recorded in the
  ledger.
- Add agent guidance: a rulebook (`docs/ai/rules/oracles.md`), one routing row
  in `AGENTS.md`, and one router skill that points at the skills shipped
  inside the installed package, with a check that fails when it drifts.
- Remove the dependence of general testing rules on the software factory: an
  acceptance expectation may be corrected by any contributor under a stated
  rule, model independence is defined by how the expected result is reasoned,
  and the OpenSpec Guardian and QA foreman checks gain a single-agent form.
- Wire CI: the laws run in the required `acceptance-tests` job; the gap check
  runs in a new advisory workflow, with the conditions for making it required
  written down.

## Capabilities

### New Capabilities

- `behavior-oracles`: how executable laws relate to accepted requirements,
  how they run, how their results gate, and how their guidance stays tied to
  the installed tool.

### Modified Capabilities

None. The oracles check existing accepted requirements; they change no
product requirement. The three repairs restore accepted requirements
(`contribution-operations`, "the same canonical gift truth";
`workflow-orchestration`, "MUST be recorded in the shared product-owned
workflow dispatch ledger" and "MUST reject ... signed URLs").

## Authority

Owner request of 2026-12-04 (this change's issue): "I want to fully adopt
TanStack Oracles as a useful, durable part of how Core is developed, tested,
and improved."

On independence from orchestration: "This must work equally well with a single
coding agent or with multiple agents under any orchestrator. It must not
depend on Eve, Archon, a software factory, named agent roles, or a particular
AI vendor."

On laws: "I authorize translating already accepted Core requirements into
executable oracle laws without asking me to approve the same requirement
again. That does not authorize inventing new product behavior or silently
resolving genuine contradictions in the requirements."

On general instructions: "If existing general instructions unnecessarily tie
ordinary acceptance or testing work to a factory, identify that coupling and
address it through the appropriate scoped workflow changes. Preserve the
underlying protections around requirements, evidence, review, and authorized
changes. Keep genuinely factory-specific instructions scoped to factory use."

On independence of the expected result: "Model independence concerns how
expected behavior is reasoned about and calculated. Separate agents are
neither required nor sufficient to establish it."

On defects: "Address confirmed defects within the established scope and
record material findings that need separate work."

Scope taken from that request: the tooling, five oracles, three repairs, the
guidance and the CI wiring listed above. Behavior whose only statement is an
active change, a code comment or current output gets no law here, and neither
does behavior on which two accepted texts disagree; `design.md` lists each
such case and what it waits for.

## Non-goals

- No conversion of existing tests. Unit, acceptance, real-stack, API contract
  and browser suites stay as they are; `design.md` says what each establishes
  that an oracle does not.
- No oracle over SQL. The money kernel, row-level security and the claim and
  lease commands live in PL/pgSQL; the gap check changes TypeScript only. The
  real-stack suites remain their evidence.
- No law from proposed text. A requirement that exists only in an active
  change, and a contract section no accepted requirement references, is not
  authority.
- No change to the comment ban. Law text lives in strings and in the companion
  Markdown file.
- No change to factory files (`scripts/archon-factory/**`, the Samson skill,
  `.codex/agents/**`) and no change to the review-depth table in
  `docs/ai/rules/general.md`.
- No resolution of the disagreements this research found between accepted
  texts, and no repair of implementation gaps outside the five owned areas.
  They are recorded in `design.md` and filed as issues.
- No required status for the gap check yet, and no change to branch
  protection.

## Impact

- New development dependencies (three exact pins; MIT). No runtime dependency
  and no product bundle change.
- Delivery in three pull requests, because an accepted requirement keeps
  product code out of an instruction-system pull request: tooling, oracles and
  CI; guidance; the three repairs.
- New files: oracle files, companions and ledgers under `packages/api` and
  `packages/auth`, two package-local Vitest configs, a shared config factory,
  scripts under `scripts/oracles/`, their unit tests, a rulebook, one skill
  and its mirrors, one workflow.
- Edited files: root `package.json`, `bun.lock`, the shared ESLint base,
  `.gitignore`, `AGENTS.md`, four rulebooks, `openspec/config.yaml`,
  `docs/ci.md`, `ci.yml` (one step), `scripts/verify/ci-preflight.mjs` (one
  stage), `scripts/verify/tests-naming-changes.mjs` and the tests that pin
  them. Four production files:
  `packages/api/src/admin/contribution-shared/effective-values.ts`,
  `packages/api/src/giving/receipts.ts` (it selects the correction id the
  fold now orders by), `packages/api/src/workflows/ledger.ts` and
  `packages/api/src/workflows/events.ts`.
- Review class High: the work touches tests of money and permissions, money
  code, a required job and the local gate.
- CI cost: the laws add seconds to `acceptance-tests`. The gap workflow is one
  hosted job of about two minutes of setup plus under a minute of checks today.
- Rollback: revert each pull request. Nothing in product code depends on the
  packages; the repairs stand without the tool.
