# Proposal

## Why

Core's quality gates were built for hand-written code reviewed line by line.
Most code is now written by agents, and the gates miss what agents get wrong
most often: unchecked type assertions, widened types, swallowed failures and
unhandled promises. The current tools also cost more than they return:

- `bun run lint` runs each workspace's ESLint config. Bans declared only in the
  root config are not enforced in CI, and typed rules are slow enough that most
  are off.
- When this change was proposed (19 November 2026), root configuration, scripts
  and tooling were not compiled by any `tsc` run. TS-3 has since added those
  programs, and they compile in the unit run of every same-repository pull
  request (design section 7, E92).
- The edit hook uses the incumbent tools. Its diagnostics and the checks in
  CI need to follow the same policy when the new tools become authoritative.

Ultracite packages Oxlint and Oxfmt presets with 18 anti-slop rules aimed at
those failure modes. The initial TSRS comparison predates the current pins
and source tree. BC-1 repeats the comparison at cutover.

The owner asked for a complete, coherent adoption: the tools installed, the
policy enforced, and the existing code repaired until it passes, not a
baselined pass, and for the simplest setup that does it.

## What Changes

- **One root quality policy.** Ultracite 8.3.2 presets on Oxlint 1.96.0 (1.98.0
  since decision 6.21, below), in one root configuration file used by every command, hook and editor. A lint run
  fails on warnings, and a crashing rule is a tool failure, never a pass.
- **Typed lint on TSRS.** TSRS `7.1.0-beta.tsrs7` (7.1.0 since decision 6.21,
  which also makes it the type checker of every gate) is the only installed
  typed-lint backend, selected by a small launcher. A check shows that it is
  the program that executes, on Windows and Ubuntu.
- **Compiler on TypeScript 7.1 beta.** The native compiler checks all 14
  product workspaces (E102), root configuration, scripts and tooling. Since
  decision 6.21 the pin is 7.1.2, and TSRS 7.1.0, which ports it, runs those
  checks.
  Classic `typescript@6.0.3` stays for the API, parser and editor consumers.
- **BREAKING (workflow): Core retires its direct use of Prettier and the general ESLint rules.**
  Oxfmt 0.81.0 formats Core with Prettier's current style kept. ESLint keeps
  three narrow jobs. The Query bridge enforces two type-aware rules. The UI
  bridge enforces six shadcn rules. The residual bridge preserves the oracle,
  JavaScript and React checks listed in design L10.
- **A reviewed patch for a crashing rule pair.** Two bundled anti-slop rules
  overflow the stack on valid code and then hide real findings. A small patch
  with a regression test fixes both until upstream does.
- **Zero debt at completion, without a baseline of its own.** New-policy rules with findings were listed in
  `tooling/quality/pending.json`, which the root config read. The paths where the policy is not enforced never
  grew: an entry was added only to list, once, the findings of a rule that was already off there with no entry,
  capped at its measured count and never on a path where the rule is enforced (two dated exceptions, design L5).
  Each repair pull request cleaned an entry and deleted it. The list reached zero and `f5b88a6007` deleted it and
  its check on 17 December 2026. Two inherited baselines remain with their owners: the shadcn ledger
  (`integrate-design-system-lint`) and the per-file comment counts (`ban-source-comments`).
- **Module mocks are repaired.** A test that mocks one of Core's own modules
  is rewritten to drive the real module, and is shown to still fail for the
  wrong behavior. A mock of a real external boundary may stay with a reviewed
  reason.
- **Repairs that preserve behavior.** A finding is never repaired by `any`, a
  disguised assertion, an always-true guard, an empty directive reason, a way
  around mock detection, a loosened test or a removed runtime check. Repairs
  that change emitted code are made test-first, and each is reviewed by a model
  other than its author.
- **Amendment of 19 December 2026 (decision 6.21): a newer cohort and TSRS as the
  type checker.** The owner moved the cohort to Oxlint 1.98.0, TSRS 7.1.0 and
  TypeScript 7.1.2, the version TSRS 7.1.0 ports, and made TSRS the type checker
  of every type-check gate through a small launcher. Microsoft's compiler 7.1.2
  stays for the Next builds, editors and type tests; Ultracite 8.3.2 and Oxfmt
  0.81.0 stay. Bun moves from 1.4.3 to 1.5.0. The cohort qualification of design
  L1 ran on Ubuntu; its native Windows half gave no result and is recorded as not run
  (design, amendments of 19 December 2026; evidence E139).

## Non-goals

- Changing product behavior. A repair that would change what a user sees, such
  as showing a `$0` gift amount, is filed as a follow-up. Two owner decisions of
  10 December 2026 touch this rule in different ways:
  - The staff idle-limit sign-out retry follows the rule. It was taken as a
    behavior fix and split out of the lint repairs into its own pull request,
    #3147 (decision 6.17). No failed request reaches its new handler today
    (E101).
  - The donor overview's failed-gift alert window in #3144 is an exception the
    owner authorized. It changes what a donor sees and still lands with the lint
    repairs (decision 6.18).
- Replacing Vitest or Playwright.
- Compiling the central tests under `tests/`. They get strict lint-only
  programs here; their compile gate is a named follow-up change.
- Repairing the existing shadcn findings or moving those rules to Oxlint. The
  repair and the ledger's retirement belong to `integrate-design-system-lint`.
- A process-wide network guard for unit tests.
- Import sorting, Tailwind class sorting and the `prefer-query-options` rule.
- Adopting the optional Landmines preset wholesale. At the linter cutover each
  of its rules is judged on its own, and none may add a pending scope (design
  section 10, decision 6.13).
- A move to a stable TypeScript 7.1 compiler or to newer tool releases. The
  compiler stays at the 7.1 beta and the upgraded cohort is frozen through the
  repairs (decision 6.16). Amended on 19 December 2026: after the repairs the
  owner decided that move (decision 6.21, above).
- Owning the pre-push profile, the structure of CI jobs or the agent edit hook,
  which the changes in pull request #2726 own. This change updates the
  commands those gates call, and makes the edit hook name a tool that is not
  installed instead of exiting quietly (design L11).
- Deciding whether accessibility lint gains an ESLint debt baseline, as the
  proposed change `enforce-jsx-a11y-lint` asks. That is an owner decision.

## Authority

The owner's assignment of 2026-11-18 authorizes the research, the plan and the
implementation, including changes to dependencies, compiler pins, version
policies, verifiers, scripts, configurations, tests, CI, engineering guidance
and integrations. It requires that product behavior, tenant isolation,
authorization, financial precision, runtime validation, accessibility and
meaningful regression coverage be preserved, and that protected records,
licensed content and provenance not be rewritten to produce a pass.

A council of three reviewers on three providers examined the plan over ten
rounds. No round reached the assignment's threshold of a 9.2 mean with no hard
gate; the owner directed that round 10 be the last and ratified plan v10 on
2026-11-19. The owner then judged that plan over-engineered. Three independent
reviewers agreed, a fourth tested each proposed cut, and an arbiter ruled on
three questions of scope, keeping module mocking in scope against the
coordinator's recommendation. Plan v11, the design of this change, is the result.
`council-record.md` gives the rounds, the scores and the simplification review.

Related active changes: `integrate-design-system-lint`,
`make-react-doctor-advisory`, `make-shadscan-advisory`,
`complete-repository-modernization`, `verify-toolchain-runtime-pins`, and those
proposed in open pull requests on 2026-11-19: `speed-up-local-gates`,
`rebalance-ci-test-scope`, `enforce-jsx-a11y-lint` and
`add-api-contract-verification`.

## Capabilities

### New Capabilities

- `code-quality-toolchain`: how Core lints, formats and type-checks its own
  source, and how lint findings may be repaired.

### Modified Capabilities

None.

## Impact

- **Dependencies:** adds `ultracite`, `oxlint`, `oxfmt`, `tsrs`,
  `@tanstack/eslint-plugin-query` and `eslint-plugin-playwright`; moves 17
  TypeScript pins to 7.1.0-beta; removes the direct Prettier dependency and
  every general ESLint plugin and shared config. Since decision 6.21 the
  TypeScript pins are 7.1.2, Oxlint is 1.98.0, TSRS is 7.1.0 and Bun is 1.5.0.
- **Root configuration:** `oxlint.config.mts`, `oxfmt.config.mts`,
  `.prettierignore`, and compiled programs for root configuration, scripts and
  tooling.
- **New tooling:** a lint launcher and the Query bridge config under
  `tooling/quality/`, a format adapter under `scripts/lib/`, and one dependency
  patch.
- **Every workspace:** `lint` and `typecheck` scripts; in the six UI
  workspaces `lint` also runs the UI bridge; the three product apps run
  `next typegen` before compiling.
- **Source and tests:** formatting changes in about 233 files at the cutover;
  one mechanical spacing commit; then repairs in product code by area, with
  tests.
- **Hooks and CI:** the `lint-staged` commands, the lint and format jobs in
  `ci.yml`, and the tool calls of the agent edit hook and its report of a
  missing tool.
- **Editors:** new `.vscode/extensions.json` and `.vscode/settings.json`.
- **Docs and skills:** a code-quality rulebook, the TypeScript guidance, the
  workspace `AGENTS.md` commands, and the Ultracite skill with its mirrors.

## Rollback

Each layer rolls back on its own. The compiler returns to 7.0.2 in one forward
commit that keeps the fixtures and repairs; since decision 6.21 that commit
returns the cohort to the 7.1.0-beta pins and keeps the type-check launcher
(design L8, amendment of 19 December 2026). The typed-lint backend has a
documented pinned replacement. The formatter cutover can be reverted before
its formatting commit; after it, problems are fixed forward. The linter cutover
is one pull request, and repairs made since stay valid under ESLint. Section 9
of the design gives each procedure.
