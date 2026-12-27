# Design

## Context

### What was read

- Upstream: the five skills, every document and all source of
  `@tanstack/oracles` 0.0.1 and `@tanstack/eslint-plugin-oracles` 0.0.1 as
  published, upstream `main` at `ba926fa` (2026-12-03), the announcement, the
  website documents and the open issues.
- Core: the OpenSpec index, configuration, accepted specs and bound contract
  sections for the areas below, the accepted ADRs they rest on, the rulebooks,
  the Vitest configuration, the runners, `ci.yml`, the preflight, the lint and
  comment-ban rules, the skill system, and the code and tests of six candidate
  areas.

### State of the tool

- 0.0.1 is the first release, published 2026-12-03, and calls itself a
  preview. The published skills equal upstream `main` byte for byte. The
  website documents are outlines; the skills carry the method.
- Implemented today: `oracleProperty` (laws, generated, constructed, fixed and
  enumerated histories, calibrations, reach, replay), the `oracle-gaps` gap
  check and seven lint rules. Research only: agent-driven optimization, formal
  tools, other languages.
- Upstream tests Vitest 5 on Linux only. It has no CI recipe, no Bun guidance
  and no run against ESLint 10 or TypeScript 6. Its adoption guide says to
  verify a CI recipe before claiming enforcement.
- The setup skill is wrong in two places against the code: the gap check does
  not report TypeScript errors, and it does write a session directory
  (`.oracle-gaps-<pid>/`) inside the package while it runs.

### Compatibility, measured in a Linux clone of `develop` at `0b062bf7e`

| Question               | Result                                                                                                                                                                                                                                            |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Install with Bun 1.4.3 | Three packages added, `lockfileVersion` stays 1, `verify:bun-lock-drift` and `verify:workspace-contract` pass. The gap check's own TypeScript 5.9.3 installs under an alias and leaves the root `tsc` alone.                                      |
| Run under Vitest 5.0.5 | A trial oracle over `quoteGiftProcessingFee` registers 9 tests and passes in about 20 ms.                                                                                                                                                         |
| Gap check              | Completes in 5 to 8 s for one 343-line source file: 166 changes tried, 51 in owned functions; 14 noticed by a law, 21 crashed production, 37 gaps in all. Exit status 0.                                                                          |
| Gap check layout       | Works with a package-local `vitest.oracle.config.mjs` whose Vitest root is the package and which imports one shared factory at the root. It refuses a config outside the package and finds no oracle file through the root config from a package. |
| File name              | `tests/oracles/<name>.oracle.ts` is collected by the oracle config and by the gap check, and is not listed by the root unit config.                                                                                                               |
| Typecheck              | `packages/api`'s own `tsc --noEmit` (native compiler) covers `packages/api/tests/**` and passes with the oracle file in 2 s. The root program covers the shared factory. Central `tests/**` has no compile gate (#2732).                          |
| Lint                   | The plugin loads under ESLint 10.13 with typescript-eslint 8.72 and TypeScript 6.0.3 and reports a planted raw `fc.assert`. Central `tests/**` is not linted in CI; workspace files are.                                                          |
| Seeds                  | `ORACLE_SEED=<n>` makes the random campaign repeat exactly.                                                                                                                                                                                       |
| Comment ratchet        | Passes with comment-free oracle files.                                                                                                                                                                                                            |

Not measured yet: a law failing on purpose and its replay line, native
Windows, hosted CI duration.

### Constraints in Core

- **Authority.** Accepted intent is `openspec/specs/**`, the contract sections
  those requirements bind, accepted ADRs and recorded owner decisions. An
  active change is proposed. Requirements have no identifiers: a requirement
  is its `### Requirement:` heading, and contract digests change with every
  amendment.
- **Comments are banned** in TypeScript and JavaScript under `apps/`,
  `packages/`, `scripts/`, `tests/`, `tooling/` and the root. A new file may
  hold none. Upstream writes each oracle's law text as the file's opening
  comment and short notes beside its parts. No upstream tool reads them.
- **"Oracle" already means something.** The factory has an `oracle` route on
  which its acceptance role corrects tests, and three existing files have
  `oracle` in their names. The plugin's default file pattern would treat them
  as oracle files.
- **An instruction-system pull request leaves product code alone.** Accepted
  requirement "Instruction-System Changes Are Verified Safely"
  (`openspec/specs/agent-instruction-system/spec.md`).
- **Pins.** Tests fix the Vitest include list, the preflight stage order and
  count, the local test-discovery helper, the skill inventory and the size of
  `AGENTS.md`.
- **Shared machine.** Whole suites are CI's. Local checks are sized by the
  change.

### Where current tests are strong and weak

Strong: tenant isolation and row security (190 real-stack files, the API
contract sweep), CI structure, acceptance criteria per issue. Weak: pure logic
is judged by a handful of chosen values; 35% of unit files replace modules with
mocks; 406 read source text; nothing generates inputs; nothing but three
hand-built mutant suites asks whether a test would notice a wrong answer.

## Goals / Non-Goals

Goals:

- A law states an accepted requirement and can be traced to it by a check.
- One agent can write, run, challenge and repair an oracle with root scripts.
- A red result tells its reader which of five things is wrong and how to
  replay it.
- The cost stays small enough to run on every pull request.

Non-goals are in `proposal.md`.

## Decisions

### D1. Exact pins, moved as one cohort

`@tanstack/oracles` 0.0.1, `@tanstack/eslint-plugin-oracles` 0.0.1 and
`fast-check` 4.11.0 are exact root development dependencies, as Core pins its
other preview tools. An upgrade moves the two packages, the router skill's
list of shipped skills, its audit record and the pin read by the drift test in
one change, after a trial in a scratch checkout and a full gap run.

Alternative rejected: `@latest`, as the upstream skills install. A preview
whose gap check reads Vitest and Vite internals must not move by itself.

### D2. Oracles live in the workspace that owns the code

`<workspace>/tests/oracles/<name>.oracle.ts`, run by
`<workspace>/vitest.oracle.config.mjs`, a three-line file that calls one
shared factory at the root (`vitest.oracle.shared.mts`). The factory reuses
the root configuration's plugins and aliases, sets the Vitest root to the
workspace and includes only `tests/oracles/**/*.oracle.ts`. `owns` entries are
relative to the workspace (`src/money/index.ts#parseMoneyToMinorUnits`).

Why the workspace: its files are already compiled by the workspace's
`typecheck` and linted by its `lint` in required CI; central `tests/**` has
neither gate. The gap check also needs the Vitest root to be the package it is
given.

Why `.oracle.ts` and not `.oracle.test.ts`: the root configuration's
`packages/auth/**/*.test.ts` pattern would collect an auth oracle into the
unit suite with a random seed. A name the unit patterns cannot match keeps the
suites apart by construction, with no exclusion to maintain and no edit to the
root Vitest configuration. Upstream names this choice for this case.

Alternative rejected: `tests/oracles/` at the root with `--package .`. It
works, but it needs a new compile program, a new lint path and root-relative
`owns`, and it puts the files where neither gate reaches today.

Limit: logic that lives only in an app has no oracle home yet. Core's
data-ownership rule already sends shared business logic to packages; an app
oracle waits for a first case.

### D3. Law text lives in strings and in a companion file; the comment ban stands

- Each law's sentence, authority and limits are the `law` strings of its
  `oracleProperty`. The model, driver, check and history source of each
  property are named declarations, so prose can point at them.
- The prose upstream puts in comments goes in `<name>.oracle.md` beside the
  file, under fixed headings: what the oracle owns; the contract at a glance;
  where it is easy to get wrong; the laws; the model; the histories; the
  driver and the check; limits.
- The structure check requires the companion, its headings, every property id
  under "the laws", and every named model, driver, check and history source of
  the oracle file under the heading that explains it. So each executable part
  has prose that names it, and a renamed or added part fails the check until
  the prose follows.
- The rulebook tells authors and reviewers that in Core the "law block" and
  the "prose beside each part" are the companion file, and that a law change
  updates both files in one commit. A reviewer following the upstream review
  skill reads both.

This is a stated deviation from upstream's checklist item ORC-003, which asks
for an opening comment and short notes beside the code.

Alternative not taken: allow comments in `*.oracle.ts`. It matches upstream to
the letter, but it changes a rule the owner set on 2026-11-22. It stays open
as an owner option (Open Questions, Q2).

### D4. A citation that a check can follow

Each line of `law.authority` is one citation:

- `openspec/specs/<capability>/spec.md § <Requirement heading> :: "<clause>"`
- `openspec/contracts/<capability>.md#contract-<digest> :: "<clause>"`, valid
  only while an accepted requirement binds that section
- `<path to an ADR> :: "<clause>"`, valid only while the ADR's status line
  says Accepted and the record does not say it ratifies no product intent
- `Decision by <name> (GitHub <login>), <date>, <where it is recorded>: <rule>`

`bun run verify:oracles` reads every oracle file with the TypeScript compiler
API and Core's own requirement and contract parser
(`scripts/lib/openspec-contracts.mjs`). It fails when a path is missing or
lies under `openspec/changes/`, when a requirement heading is gone, when a
contract section is not bound by an accepted requirement, when an ADR is not
Accepted, when an owner decision names no record, or when the quoted clause is
not in the cited text. Matching folds whitespace and ignores Markdown
emphasis, code marks and list markers, so a re-wrapped paragraph still
matches.

What this check establishes, and what it does not: it is provenance. It shows
that each law citing a requirement, a contract section or an ADR points at
accepted text that still contains the words it rests on. For an owner decision
it shows only that the citation names a record: a GitHub issue, an HTTPS
address or a repository path that exists. It does not read that record. It
does not show that the law is a correct reading, and it cannot see an
exception added elsewhere in the requirement. So the check also prints, for
the diff under review, every law whose cited requirement, contract section or
ADR changed anywhere in its text, and every active change whose delta
modifies, removes or renames a cited requirement. Those lines go into the pull
request for the reviewer; reconciling the law with changed text is a review
duty, stated in the rulebook.

Why a quote and not a hash: a hash of the whole requirement breaks on any
edit, including ones the law does not rest on, which is the byte-pin pattern
Core retired. A quoted clause reads its source and breaks only when that
clause changes.

`bun run verify:oracles -- --list` prints each property: id, law, citations,
owned code and limits. That listing is the index; no generated catalog file is
committed.

### D5. Three commands

| Command                                             | What it does                                                                                                                                               | What a pass establishes                                                                                                                              |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run test:oracles [workspace] [-- vitest args]` | Runs each workspace's oracle configuration with Vitest under the repository seed. `--explore` uses a random seed and a run multiplier and prints the seed. | Every law held on the fixed, constructed and seeded inputs. Nothing about inputs not tried, and nothing about sensitivity.                           |
| `bun run oracles:gaps [workspace]`                  | Runs `oracle-gaps` per workspace over every file its oracles own, reads `results.json` and applies the ledger.                                             | The laws hold, and every change the tool made to owned code is noticed by a law or listed, with a class, a reason and its observed outcome, as open. |
| `bun run verify:oracles`                            | The structure check of D3, D4 and D7. No test runs.                                                                                                        | Citations resolve; companions and ledgers are well formed.                                                                                           |

All three are Node scripts under `scripts/oracles/` with unit tests. None
needs a service, a login or a second agent.

Replay. Upstream prints `vitest run -t …` with replay variables; run from the
repository root that command finds no oracle file. The runner therefore prints
a Core replay line under each failure, with the workspace and the same
variables: `ORACLE_SEED=… ORACLE_PATH=… ORACLE_PROPERTY=… ORACLE_UNIT=… bun run
test:oracles <workspace> -- -t '<pattern>'`. A task below proves it on a law
made to fail on purpose.

### D6. Fixed seeds for the gate, random seeds for exploration

The routine run sets `ORACLE_SEED` to one repository value unless the caller
sets it, so required CI is a function of the commit. Each oracle also declares
its own `fixedSeeds`, constructed histories and fixed regressions; those are
what the method counts as reach. Random exploration is
`bun run test:oracles --explore`, run by an author while building an oracle
and weekly in CI. A counterexample found there becomes a named `fixed` history
before or with the repair.

Alternative rejected: random seeds in required CI. A true counterexample
would then fail an unrelated pull request and could not be reproduced by
rerunning it.

A known cost of this choice: every oracle's `fixedSeeds` holds the same value
as the repository seed, so the routine run generates each campaign twice from
one seed, once under the name "fixed seed" and once under "random seed". A
second distinct value would double the generated cases of a routine run for
the same time. It is not done here because a new seed can close or open gaps
in every ledger and deserves its own look; it is listed under Follow-up.

### D7. The gap gate reads results and a ledger

`oracle-gaps` exits 0 for any completed run: with gaps open, with a law
failing on unchanged code (a "provisional" report) and for a partial run. Its
one coverage check is that some source has some owner. So the gate computes
what it expects before it runs and compares afterwards.

Expected, from the oracle files of the workspace: the oracle files, their
property ids, and every source file an `owns` entry names. The gate always
passes all of those sources; a caller cannot narrow them for a gate run.

The gate fails unless all of these hold:

1. exit status 0 and one `done completed` line;
2. `results.json` has results and no `status` field;
3. `provisional` is false, and no baseline file failed;
4. the run was not partial (`--only`, `--sample`, `--diff-base`);
5. every expected oracle file is in the baseline with tests passed and none
   skipped, and no test is listed as nondeterministic;
6. every expected source has at least one judged result that is not
   `unowned` (upstream issue #75: a non-literal `owns` gives a clean empty
   result);
7. every result that is neither `killed` nor `unowned` nor probe-only matches
   a ledger entry by key, operator, original text, replacement and observed
   outcome or class;
8. every ledger entry for a source in this run matches such a result.

So a survivor that turns into a crash, a timeout (twice, see D17) or a setup
error fails until someone looks, and an entry outlives neither its gap nor a change to it.
Unit tests give the gate each failing shape from recorded results, including
an omitted source and a survivor that became a crash.

One verdict of the tool is not a law's verdict. The tool stops a changed copy
whose tests do more than ten times the work of the unchanged run (with a
floor of 100,000 calls) and records it as killed by its own `bounded work`
law (`node_modules/@tanstack/oracles/oracle-gaps/check.mjs`, `workBudgetOf`).
The budget counts each oracle file by its single most-working test, while the
work held against it is summed over every test of the copy, so a file with
many generated runs is cut on changes its laws would have judged. Measured on
the capability oracle at 100 generated runs: three changes were recorded as
killed by `bounded work` alone, and their ledger entries went stale without
the oracle or the code having changed. No Core law judged those copies, and
an unlisted gap could hide behind one. The gate therefore reads a result
killed only by `bounded work`, in a run whose evidence counts a budget cut,
as an open gap with the outcome `work-budget`. It needs a ledger entry like
any other open gap, and the gate prints how many were stopped. A change that
also failed a Core law keeps its kill, and so does a change the tool stopped
for spinning. The tool's report counts loops and budget cuts for the whole
run and does not say which change was stopped for which. When one run has
both, the gate runs each change the tool alone stopped again by itself and
reads that run's counts: a change its own run shows looping keeps its kill,
and any other stays a budget cut. The remedy is in the oracle: lower the file's generated run
count until no change is cut, which is why the capability oracle runs 40.

Each oracle keeps its own ledger beside it, `<name>.oracle.gaps.json`, so an
entry sits with the laws it is filed under and two oracles never edit one
file. The gate reads the ledgers of every oracle in the workspace; a key
listed in two of them fails. A ledger entry has the mutant's `key`,
`operator`, `original`, `replacement`, the observed `outcome`, the `law` id
(one of that oracle's), a `reason`, a `reference` and one `class`:

- `allowed-alternative`: the law permits both behaviors, and nothing outside
  the owned code reads the difference; cite the clause.
- `tool-limitation`: a case upstream documents as its own (a guard that
  narrowing makes constant, a synchronous loop); cite it.
- `owner-question`: closing it needs a rule no accepted text states; cite the
  issue that asks.
- `outside-limits`: only inputs outside the law's stated limits expose it, or
  a reader outside the owned code depends on a value the law leaves open (a
  caller that forwards a returned tag, a projection that reads a stored
  column); name the inputs or the reader, and the test that holds the
  behavior.
- `redundant-code`: the code the change removes cannot alter a result,
  because another check on the same path already decides it; cite the issue
  that tracks removing the code, so the entry ends when the code does.

There is no class for "equivalent" or "not worth it". The pilot showed why
`redundant-code` is needed and is not that: a second range check after one
that already refused the same values is a fact about the code, with a
removal to track, where "equivalent" is a judgment with nothing to follow
up. An entry is an open gap
that is reported, not a closed one; that is what upstream asks for a gap that
can be neither killed nor removed. The count per workspace is printed on
every run. Keys are stable across reformatting; a repeated statement gets a
positional suffix, and a shift there fails condition 7 and asks for a look.

The wrapper passes `--seed`, `--config`, `--pool forks` and a bounded
`--contexts`, gives each run its own log and output directory and never uses
the daemon for a gate.

### D8. CI in two tiers, and a weekly look

- **Required now.** One unconditional step in the existing `acceptance-tests`
  job runs `bun run test:oracles`. The full preflight profile gains the same
  stage. It is plain Vitest with fixed seeds and takes seconds.
- **Advisory now.** A new workflow, `oracles.yml`, runs `bun run oracles:gaps`
  on same-repository pull requests and `develop` pushes. The merge queue keeps the required laws and omits the advisory gap run (AL-3450). Weekly it also
  runs `bun run test:oracles --explore` and writes the seeds to the job
  summary. It follows the API contract check's path: advisory first. It
  becomes required when the owner rules so; the proposed condition is 30
  consecutive completed runs on `develop` with no failure caused by the tool.
  Promotion is an admin edit of branch protection, as it was for
  `api-contract`.
- `bun run verify:oracles` joins the `integrity` job and the preflight
  verifiers.

Alternative rejected: add the gap job to `ci-gate` at once. A 0.0.1 tool with
open issues about internal errors under load would then be able to block every
merge. The first measured run already shows why the gap check is the deeper
tier: 21 of 37 gaps in the trial were crashes, which only a better driver
closes.

### D9. Lint

The residual ESLint bridge uses the plugin's `recommended` preset with its file
pattern narrowed to `**/tests/oracles/**/*.oracle.ts`, so the three existing
files named `oracle` are untouched. Inline directives have no effect in oracle
files; the bulk-suppression file must hold no `oracle/*` entry, and a test
asserts that. The `production` preset (the form of a production probe) is
enabled for a workspace when it first adds a probe; no oracle here needs one.

### D10. Guidance: a rulebook, one routing row and one router skill

- `docs/ai/rules/oracles.md` is Core's reconciliation of the upstream method:
  when an oracle is the right tool, the authority rule, where files go, the
  companion file, the commands, what each result establishes, the triage of a
  red result, the ledger, and what to keep from existing tests.
- `AGENTS.md` gains one row in the domain routing table. The upstream block
  for instruction files is not pasted: it would exceed the file's size limit
  and conflicts with Core in four places (`@latest` installs, "a big refactor
  is fine", "the oracle is the review", and running only through the gap
  check). The rulebook states Core's version of each.
- One canonical skill, `oracles`, routes by task to the skill that ships in
  the installed package: explore, design, review, evaluate a review, set up or
  upgrade. It says: read the rulebook; then read
  `node_modules/@tanstack/oracles/skills/<name>/SKILL.md` in full; in a
  checkout with no `node_modules`, run `bun install --frozen-lockfile` first.
- `tests/unit/docs/oracles-skill.test.ts` reads the installed package and
  fails when the router's list differs from the skills the package ships or
  when the installed version differs from the pin.

Alternatives rejected: vendoring the skill bodies (they link to the package's
`docs/` by relative path, and a copy drifts); five pointer skills, one per
upstream skill (five more entries in a listing clients already truncate, and
five copied descriptions to keep in step).

How this reconciles the upstream trial: the explore skill starts by installing
the package and asks a developer to approve each law. In Core the package is
installed by this change, and approval is already given for laws that
translate accepted requirements. The rulebook says so: a law with an accepted
citation is adopted without asking; a law with none is a question for the
owner and is not built.

### D11. General instructions stop depending on the factory

| Where                                                                                             | Today                                                                                                    | Change                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/ai/rules/testing.md`, acceptance expectations                                               | Change "only in a factory round, when Ezra corrects it on the `oracle` route", or under a program record | The rule of the requirement "An Expectation Changes Only With Authority", for any contributor. The reason stays in the test's title or assertion message, as today. The factory route is named as the factory's way of doing it.            |
| `docs/ai/rules/testing.md`                                                                        | Independence appears only as role separation                                                             | A paragraph "Independent expected results", from the requirement of that name                                                                                                                                                               |
| `docs/ai/rules/testing.md`, preview smoke                                                         | "Claude should read/comment"                                                                             | "An agent reads and comments"                                                                                                                                                                                                               |
| `docs/ai/rules/openspec.md`                                                                       | Delivery milestones described as factory events                                                          | Milestones rest on evidence; the factory records it when a factory runs                                                                                                                                                                     |
| `docs/ai/rules/openspec-guardian.md`, `docs/ai/rules/async-qa-foreman.md`, `openspec/config.yaml` | Require spawning a background subagent that only two harnesses define                                    | Use the subagent where the harness has one. Otherwise run the same read-only checklist as a separate pass and report it as a self-check. A self-check never stands in for an independent review or for a second reviewer someone asked for. |

Left alone, with reasons:

- `scripts/archon-factory/**`, the Samson skill, `.codex/agents/**`: factory
  files, correctly scoped.
- "Independent review" in `docs/ai/rules/general.md` is undefined. It does not
  name a factory, and its table is an owner decision of 2026-12-02. A proposed
  definition is in Open Questions (Q4).
- The `code-review` skill requires parallel subagents with no fallback. It is
  vendored and explicit to its own use; recorded as a follow-up.

### D12. What gets an oracle first, and what waits

Chosen by accepted authority, harm of a defect, recurrence of fixes, and
whether the code can be driven in process. Each row names only laws that
accepted text decides; what it does not decide is a limit.

| Oracle                        | Owns                                                                                                                                                  | Authority (accepted)                                                                                                                                                                                                                                                                                                                                                                                  | Laws                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Model and boundary                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Money units (the pilot)       | `packages/api/src/money/index.ts#parseMoneyToMinorUnits` and the provider conversions                                                                 | ADR-0208 (Accepted): "Parsing must preserve exact units and reject invalid precision or values rather than silently round"                                                                                                                                                                                                                                                                            | Exact units survive a parse of their exact decimal; more fraction digits than the currency has, and unknown codes, are refused; a provider amount converts back to the units it came from.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Exact arithmetic on strings and big integers over every currency in the metadata. Direct calls. Does not establish Stripe's own tables or any stored column.                                                                                                                                                                                                                                                                              |
| Gift processing-fee quote     | `packages/api/src/donate/fee-policy.ts#quoteGiftProcessingFee`                                                                                        | ADR-0118 (Accepted): the rate per method "in integer cents"; without the flags the charge is the posted gift; cover is a gross-up (its own figure: 100 becomes 103.30)                                                                                                                                                                                                                                | The estimate is the stated rate on the charge to the cent, either rounding; ACH never above its cap; wallet as card; without cover the charge is the gift; with cover the charge less an estimate the rate allows is the gift.                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Allowed sets, because the ADR does not fix the rounding. Direct calls. Does not establish what Stripe settles, the SQL bounds or the fee line. The ADR's stale parts (a removed file, a dollar request shape) are not used.                                                                                                                                                                                                               |
| Capability grants             | `packages/auth/capabilities/effective-capabilities.ts#resolveEffectiveCapabilities`, `#resolveAssignmentCapabilities`                                 | ADR-0210 (Accepted): "Resolve only applicable grant sources inside one current server-validated Tenant Authorization Context… Unrelated memberships never union implicitly", and its lists of default holders; ADR-0227 (Accepted): "Authority is an active, unrevoked row", "A request that names no tenant returns nothing"; `identity-and-access` tenant isolation; `platform-boundaries` care     | A source of another tenant, a source that is not active, a second assignment, an unknown subject, an unnamed tenant or invalid assignment input grants nothing at all; the result is the union of what each source grants, whatever their order; an assignment grants its hat's bundles and, on a staff row only, the administrator's; `care.access` only through the member-care sub-role, never through tenant administration; the eleven capabilities ADR-0210 lists have exactly their listed default holders; nobody holds the widening approval before Phase 12; tenant overrides stay without effect.                                                                         | Set algebra over the sources, and a holder table written from ADR-0210's lists over the seven hats and the flag; neither reads the bundle table for the answer. Direct calls. Does not establish that the SQL resolver agrees (the real-stack parity suite does), who holds the contribution capabilities (#2983), or how a truthy flag that is not `true` is read (#3000).                                                               |
| Contribution effective values | `packages/api/src/admin/contribution-shared/effective-values.ts#deriveEffectiveContribution` (the adjustment fold used for gifts not yet on postings) | `contribution-operations`: "they MUST show the same canonical gift truth", "derive from the same corrected contribution truth"; ADR-CD-004 (Accepted): "CRM, Hub, detail and reporting consume the same effective fold"                                                                                                                                                                               | The effective values do not depend on the order corrections were read in; the later confirmed correction of a field is the one in effect, later meaning the order the receipt reader already uses (creation time at the database's precision, then id); the original values come back unchanged.                                                                                                                                                                                                                                                                                                                                                                                     | A map of the latest value per field under that order, and relations between runs. Direct calls. Does not establish which rows each reader loads, nor the per-line posting model, which is SQL and which the ADR makes the target.                                                                                                                                                                                                         |
| Workflow dispatch ledger      | `packages/api/src/workflows/ledger.ts#requestWorkflowDispatch`, `#dispatchLedgerRequest`, `recovery.ts#runDispatchRecoveryScan`                       | `workflow-orchestration`: "Every request to hand work to workflow orchestration MUST be recorded in the shared product-owned workflow dispatch ledger"; "duplicate handoffs are prevented by the ledger status"; the envelope requirement; "the dispatch recovery scan later finds the request and completes the handoff"; ADR-0233 (Accepted): "After a fixed number of attempts a row dead-letters" | One durable request per tenant and key, present before any send; one deduplication token per request, distinct across requests and tenants, and no send after a recorded delivery; every accepted send recorded on its row with its receipt ids, a refusal never recorded as delivered; the sent and stored envelope carry the originating request's tenant, subject and safe context; a prohibited payload is rejected before sending, reported, and never copied into a write, a diagnostic or a later send; a due outstanding request is retried by the scan under its tenant and subject claim, the claim is released, and delivered, future, held or exhausted work is skipped. | Obligations computed from the planned commands: which keys must exist, which sends are owed, what each receipt was. Real functions over an in-memory table that models rows, constraints, tenant matches and scripted storage faults and refuses what it does not model, a scripted dispatcher and a controlled clock. Does not establish Postgres atomicity, row security, concurrent writers, the claim SQL or Inngest's dedupe window. |

Three of these laws fail on unchanged production when stated in full. Each is
a finding, each is held as a stated limit of its law in the first pull
request, and each is repaired oracle first in the third (see Migration Plan):

- **Effective values depend on read order.** Two corrections stored in the
  same millisecond tie in the TypeScript fold, which compares `Date` values,
  while the database keeps microseconds and the receipt reader orders by full
  creation time and then id
  (`supabase/migrations/20261202020000_wp8b_2b_effective_view_and_readers.sql`).
  Measured: `…00.000101Z` and `…00.000901Z` in the two orders give 202 and 101
  cents. Every current reader loads its rows ordered by `created_at` at full
  precision and the sort is stable, so no live surface has been shown to
  differ. An exact tie would split them, because some readers order by id
  next and others leave it to the database. It is a defect of the function,
  recorded as #2981. Repair: order by creation time at full precision, then
  id, as the receipt reader does.
- **A send the ledger does not record.** A request that reuses the key of a
  dead-lettered row calls the dispatcher; when the send succeeds the row stays
  `dead_letter` and the caller is told `failed`
  (`packages/api/src/workflows/ledger.ts:373-377` with `:206-212`). Repair:
  record an accepted send on that row. What is sent does not change. Whether
  such a key should be sendable at all is a narrower question for the owner
  (Q1). The defect is #2979 and the question #2980.
- **A signed URL passes the envelope validator.** The requirement lists
  signed URLs among what the validator "MUST reject". The validator judges
  context by key name and has no entry for one, so `signedUrl` is stored and
  sent (`packages/api/src/workflows/events.ts:20-21`). No current caller
  passes one. Repair: add the key family. A signed URL under a neutral key
  cannot be told from routing text by its key; whether values are inspected
  is left to the owner in #2998.

Found by the oracles or their reviews, recorded and not changed here:

- A request rejected for prohibited content leaves a request with empty
  context that the next scan sends (#2999, an owner question: the text says
  the event is rejected before dispatch and does not say what becomes of the
  intent).
- A prohibited request on an already delivered key returns no error, and the
  scan's clock is not passed to the outcome it records (#3001).
- The capability resolver accepts a whitespace-only tenant id and any truthy
  administrator flag (#3000), grants `tenant_admin` from a named source with
  no staff assignment beside it (#2991) and keeps an unreachable grant for a
  staff row with no sub-role (#2990). None is reachable from a current
  caller.

One reading was disputed and went to a separate reader for a ruling: whether
ADR-0210's lists of default holders are complete or only a floor. The first
repair of the capability oracle read them as a floor, and a version that let
a donor add partners passed. A reader given the ADR and the bundle table,
and not the oracle, ruled that the lists are complete for all eleven
capabilities across the seven named hats and the flag, that a staff row
with no sub-role is outside them (#2990), and that the text gives a member
row carrying the flag no elevation without choosing between refusing it
and ignoring the flag. The law holds the lists exactly and allows both
outcomes for that row.

Not asserted, because accepted texts disagree or are silent:

- Who holds `contributions.run_refunds` and `contributions.use_provider_actions`.
  The bound contribution contract says "not baseline finance staff"; ADR-0245
  (Accepted 2026-11-30) says the starter Finance role includes approval.
  Asked in #2983. No accepted text names which staff sub-roles hold the other
  contribution capabilities, so a version that gives a mobilizer the finance
  bundle passes the capability oracle.
- How an active flag or an administrator flag that is truthy and not `true`
  is read.
- Retry backoff, scan order, summary counters, returned tags and error
  wording of the dispatch ledger, and whether an exhausted request held by
  another claim dead-letters now or after release.
- What a `reversed` adjustment does, and whole-array replacement of
  designation lines, which ADR-CD-004 now rules out for the target model.
  Asked in #2982.
- Which of two corrections with the same creation time and id order wins
  beyond agreement with the receipt reader.

Waiting, and for what:

| Candidate                                                                     | Why not now                                                                                                                                                                                                             |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Money kernel, refunds' SQL commands, row security, sign-in limits             | SQL. The gap check changes TypeScript only.                                                                                                                                                                             |
| Contribution action authorization across the viewer, route and executor gates | Accepted, the most-fixed area, and next in line. A research probe found the viewer and executor gates disagree in 2,048 of 43,008 cases; that needs its own change, with the refund-holder text settled (#2989, #2983). |
| Donor-visible money projections                                               | Accepted and valuable; after the above.                                                                                                                                                                                 |
| Missionary giving metrics, period arithmetic                                  | Month bucketing, comparison windows and rounding have no accepted statement. Two suspected defects need an owner rule first (#2986).                                                                                    |
| Mission Control CRM list paging and filters                                   | Completeness and filter meaning are proposed only. Two demonstrated findings are recorded as issues (#2984, #2985).                                                                                                     |
| Safe return URLs                                                              | No accepted requirement states the origin rule; the records that do say they ratify no product intent.                                                                                                                  |
| Duplicate scoring, donor merge planners, fee metadata helpers                 | No production caller. An oracle would own dead code.                                                                                                                                                                    |

Known implementation gaps found on the way, recorded as issues and not
changed here: the default correction-approval mode (the accepted contract says
`one_approver` and notes the code has not caught up; provisioning also writes
`no_approval_required`; #2896 and #2911 track it); the accepted "Gift Intake
Begin Command" requirement names a database function a later migration drops
(#2987); and ADR-0118 still describes code that has been removed (#2988).

### D13. Reading a red result

A failing law names its statement, its authority and a replay command. Before
anything changes, the reader decides which of five is wrong:

1. **The oracle's setup**: an import, a driver that calls the code wrongly.
   Not a finding.
2. **The observation**: the driver records the wrong fact or misses one.
3. **The comparison**: the check accepts or rejects for the wrong reason; a
   calibration settles it.
4. **The model**: it encodes a rule the authority does not state, or misses
   one it does.
5. **The requirement or the code**: if the cited text decides the case, the
   code is wrong; fix it oracle first (red on unchanged code, then the
   smallest production change, then green, then the original defect as a
   mutant that the oracle rejects). If the text does not decide it, it is an
   owner question and the law states it as a limit.

A crash, a timeout, a setup failure and a change that never ran are not
kills, and none of them shows a law rejected anything. The wrapper reports
them apart.

### D14. Existing tests

Nothing is removed. The example tests of the five owned areas keep the named
cases their fix history earned; each oracle rebuilds those cases as fixed
histories, so a future removal can be shown to lose nothing. The real-stack
and API contract suites stay the only evidence for SQL and row security. The
rulebook gives the rule for a later replacement: the obligation behind the
test is a law, the oracle rejects the original defect, and only then does the
test go.

One acceptance test is amended, by an exception to the rule that governs it.
`tests/unit/acceptance/issue-492/isolation.acceptance.test.ts` (criterion 13)
lists every file under `packages` and `apps` that imports the capability
registry and required that list to be `packages/auth/context.ts` alone. The
capability oracle is a test file under `packages/auth` that imports the
resolver, so the test failed on its letter. The accepted spec for #492 says
that nothing outside the registry's directory "and tests" imports it, while
its criterion scans `packages/**` and `apps/**`. Every test that spec named
sat under the root `tests/`, so the two sentences never met, and the spec
does not decide a test inside a package.

The reading went to a separate reader, who was given the spec, the test, the
rule and the record. The ruling:

- The criterion's subject is shipped wiring. A test that drives the resolver
  is not wiring.
- The rule in `docs/ai/rules/testing.md` as it stands gives two routes for
  changing an acceptance expectation: a factory round, and a plan package
  that replaces the seam (D-18 of
  `docs/audits/core-crm-cms-database-implementation-record.md`). This change
  is neither, so the amendment needs the owner's authority.
- The amendment is right if it keeps every importer named and adds an
  assertion that nothing imports an oracle file. Moving the oracle out of the
  package (D2) or hiding its import from the scan was ruled out.

The authority used is the owner's standing instruction of 17 November 2026
(D-16 of the same record): a question that would go to the owner goes to a
separate reader, whose ruling is final and is reported. That instruction was
given in another program, and applying it here is this change's reading. The
pull request therefore names the amendment under its own heading. If the
owner overrules it, the capability oracle leaves the first pull request and
returns together with the amendment.

The amended test is not weaker. Every importer that is not an oracle file
counts as shipped, and that list is still exactly `packages/auth/context.ts`.
The oracle files that import the registry are exactly
`packages/auth/tests/oracles/capability-grants.oracle.ts`. No file under
`packages` or `apps` imports an oracle file. Six planted violations fail it:
a shipped importer by alias and by relative path, a second oracle, a helper
beside the oracle, and two imports of an oracle file.

### D15. Cost as coverage grows

Today: laws in milliseconds, gap runs in seconds per file. The multiplier is
changes tried times oracle time, so each oracle file aims to finish in a few
seconds and lowers `runs` before it drops a dimension. The workflow runs every
oracle workspace while that stays under five minutes. Past that, it runs
pull requests only for workspaces whose owned files or oracle files changed
and keeps the full run on `develop` pushes and weekly. Turborepo tasks with
caching are the step after that; they are not needed for five oracles.

### D16. Naming and machines

General text says "behavior oracle" or "oracle file" and "the factory's
`oracle` route". Gap runs are for Linux: CI, WSL or a Linux checkout. On
native Windows `test:oracles` runs; the gap wrapper warns that upstream does
not supervise child processes there.

### D17. Upgrade to 0.0.9 (2026-12-23, #3587)

`@tanstack/oracles` moves from 0.0.1 to 0.0.9 and
`@tanstack/eslint-plugin-oracles` to 0.0.2, which needs 0.0.7 or later. This
replaces what D1, D5, D7 and D16 say about the following.

- **Replay (D5).** Upstream now prints a command that finds the workspace's
  oracle configuration from the repository root and exits 0 only when the
  named law ran and passed. The runner's own replay line is removed.
- **Outcome names (D7).** `unowned` is now `uncovered`. Upstream also uses it
  for a missed change in a function that owned code calls and `owns` does not
  list, and reports that as a warning. The gate keeps such a change as an open
  gap with the outcome the tool detected. As before, only files that an `owns`
  entry names are changed. Alternative rejected: list every
  helper in `owns`. It gives the same result today, and a helper added later
  would drop out of the gate without a failure.
- **Stored results (D7).** The tool now reuses results between runs. The gate
  passes `--no-store`: the counts it reads to tell a loop from a budget cut
  cover only what the run itself computed.
- **Fewer tests per change (D7).** The tool now runs only the tests that
  reach a change, in small groups. Its own reach check is not among them, so
  24 listed gaps of the operator oracle move from `framework-error` to
  `not-judged`. They stay open, and `test:oracles` still runs the reach check.
- **A patched record (D7).** When a group leaves out a file's first test, the
  release writes a blank record for it over the real one and then reports a
  value that did not change. 44 listed gaps got a false `not-judged` this way,
  and the grouping follows how fast the tests ran.
  `tooling/quality/patches/@tanstack%2Foracles@0.0.9.patch` keeps a test that
  never began from being recorded. Alternative rejected: write the false
  outcomes into the ledgers.
  `tests/unit/scripts/oracles-capture-patch.test.ts` fails when the pin moves
  or the release no longer needs the patch.
- **Time limit (D7).** Each change has ten seconds of run time. One that uses
  them without a kill is a `timeout`, which the gate already reads as an open
  gap.
- **A timeout is asked again once (D7, 2026-12-25).** The limit is clock time,
  so a stalled machine can use it up. In run 51708627707 a listed change that
  took 1.1 to 1.9 seconds in 24 other runs was stopped at ten before its first
  test began, and the job failed with no law or code at fault. Run 51736186317
  failed the same way on a change in `workflows/ledger.ts`, where a slow
  runner normally takes up to 8.7 of the ten seconds. The gate now
  runs each change that timed out, and that the ledger does not list as a
  `timeout`, once more by itself, and puts the second result in the place of
  the first. Conditions 7 and 8 then apply unchanged. The first result stands
  when the second run did not complete, was provisional, had a
  nondeterministic test, or did not judge the change. A second run stopped at
  the work budget is a `work-budget` gap. Unlisted changes are included,
  because a timeout is no verdict on them either; one leaves the open gaps
  only when its own run records a kill, by a law or, as in the full run, by
  the tool's stop for looping or idling. Above ten timeouts none is run again: that many
  is a slow machine, tool or law, not a stall. A rerun costs about 40 seconds
  on GitHub, so ten fit in the job's 30 minutes. Every rerun is printed. Alternatives rejected: accept a
  timeout as a match for any listed outcome, which would hide a changed
  outcome; a longer limit, which is a constant in the tool and would need a
  second patch; do nothing, which leaves a job that fails at random and
  teaches readers to rerun it unread.
- **Lint (D3).** The plugin's new `oracle/owns` rule is on. Its new
  `oracle/law-block` rule requires an opening comment in each oracle file, so
  it is off while the comment ban stands there (#2995, question 1).
- **Windows (D16).** The tool now ends its child processes on native Windows
  itself. Core has not run the gap check there, so the gate still asks for
  Linux.

## Risks / Trade-offs

- **A preview tool.** The gap check reads Vitest and Vite internals and can
  end in an internal error after an upgrade of either. Mitigation: exact pins,
  the cohort rule, and the gap check outside the required gate until it has a
  record.
- **A wrong law looks like protection.** Mitigation: every law quotes its
  clause, every law has a calibration, and each oracle gets a review with the
  upstream review skill by a reader who starts from the requirement.
- **A green oracle with a clean gap check can still be weak.** The first
  reviews showed it in every oracle they read: with all gates green, each
  accepted hand-made implementations the accepted text forbids. The causes
  were samples where the text says all (one currency, one surface, one
  amount range), values that never varied, a calibration that did not
  exercise the check it was written for, a ledger reason that was false, and
  laws that asserted more than the text. The gap check changes one statement
  at a time and cannot see a case the histories never produce. Mitigation:
  the reviewer writes wrong versions from the requirement before reading the
  oracle and runs them; a repair re-runs every one of them and adds
  neighbors. The rulebook makes this part of the method.
- **The ledger could become a dump.** Mitigation: five classes only, each
  needing evidence; the count is printed on every run; stale and changed
  entries fail.
- **Two statements of one requirement.** A law restates a clause in testable
  form. Mitigation: the quote check, the changed-source lines for the diff,
  and the review duty in the rulebook.
- **Simulated stores.** The ledger oracle runs over an in-memory table. Its
  companion says what that does not establish.
- **High review class.** The work touches a required job, the local gate and
  money code. Mitigation: three pull requests, each with one purpose.

## Migration Plan

Three pull requests, because an accepted requirement keeps product code out of
an instruction-system pull request, and because the repairs deserve their own
review:

1. **Tooling, oracles and CI.** Pins, configuration, scripts with their
   tests, the five oracles with every law that holds today, their companions
   and ledgers, lint, the `acceptance-tests` step, the preflight stage, the
   workflow, `docs/ci.md`, and this change. No product code, no instruction
   file.
2. **Guidance.** The rulebook, the routing row, the edits of D11, the router
   skill with its mirrors and audit record, and the drift test. Stacked on the
   first. No product code.
3. **Repairs, oracle first.** For each of the three findings: a commit that
   states the law in full with its smallest history, failing on unchanged
   production, then the production change. Stacked on the first.

Rollback is a revert of each; the repairs stand without the tool.

## Open Questions

For the owner. None blocks this change; each has a default that changes no
product behavior beyond the three repairs above.

- **Q1. May a dead-lettered dispatch be sent again when its key is reused?**
  Today it is. The repair keeps that and makes the ledger say so. Refusing it
  would be a behavior change and needs a ruling. Asked in #2980.
- **Q2. Law text in comments.** Keep D3, or exempt `*.oracle.ts` from the
  comment ban. Q2, Q3 and Q4 are asked in #2995.
- **Q3. When does the gap check become required?** Proposed: after 30
  consecutive clean `develop` runs.
- **Q4. A definition of "independent review".** Proposed wording is in the
  research record; it would be an edit to `docs/ai/rules/general.md`.
- **Q5. Who holds the refund and provider-action capabilities?** The bound
  contract and ADR-0245 point different ways for the starter Finance role.
  No law is built on either until one text governs. Asked in #2983.
