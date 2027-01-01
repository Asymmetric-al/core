# Testing Rules — Rules

**Name:** `testing-rules`
**Purpose:** Define how to run and write tests (Playwright E2E, a11y, and perf gates).
Use this when adding tests, modifying critical flows, or verifying changes.

**Applies when:** Adding/updating tests, touching critical user flows, preparing a PR for review, or asked to run tests.
**Do not use when:** Changes are purely documentation or non-functional and do not require tests.

## Rules

- **E2E framework:** Playwright (configured in `playwright.config.ts`).
- **Unit tests:** Vitest (`vitest.config.mts` collects `tests/unit/**/*.test.ts(x)`, `packages/api/tests/unit/**`, and `packages/auth/**/*.test.ts`).
- **Unit-test skill:** Use `docs/ai/skills/vitest/SKILL.md` for Core-specific
  Vitest 5 test placement, filtering, mocking, environments, isolation, and
  measured coverage scope. Required CI runs `bun run test:unit` for the full gate; do not use
  `bun test`, which selects Bun's test runner without the unit network guard
  (`bunfig.toml` refuses it in the repository root). Without test filters,
  `test:unit` leaves `tests/unit/acceptance/` to `bun run test:acceptance` (CI
  runs it once, in the `acceptance-tests` job). With filters
  (`bun run test:unit <filter>`) Vitest's own filter matching decides which
  files run, acceptance files included; options such as `-t` are not filters.
  On each eligible event, CI splits every non-acceptance unit test across the
  `test-unit` matrix (`bun run test:unit --no-coverage --shard=<i>/<N>`, where
  `N` is the matrix size). Fork pull requests skip the unit job and still run
  the acceptance job.
- **Unit test env defaults:** `vitest.config.mts` provides `SKIP_ENV_VALIDATION=1` plus placeholder public Supabase values so unit tests can import env-sensitive modules. Tests that validate env schema behavior must override or clear those values intentionally. These defaults do not replace integration or production env validation, and no real secrets belong in test config.
- **Node compile cache.** Vitest workers reuse compiled modules under `node_modules/.cache/vitest-compile`. The setup file clears the setting before tests spawn child processes. Vitest disables the cache for V8 coverage. Set `NODE_DISABLE_COMPILE_CACHE=1` to compare a run without it.
- **Accessibility:** `@axe-core/playwright`.
- **Accessibility review:** Use
  `docs/ai/skills/accessibility-review/SKILL.md` for remediation and manual
  keyboard/focus checks; an axe pass alone is not a WCAG conformance claim.
- **Interactive browser automation:** Use
  `docs/ai/skills/playwright-cli/SKILL.md` for ad hoc live inspection and
  evidence. It complements but never replaces committed `@playwright/test`
  specs or the package scripts below.
- **Test-Driven Development:** Use `docs/ai/skills/tdd/SKILL.md` as the
  default for substantive behavior-changing work. Documentation-only,
  formatting-only, generated-mirror, and provenance updates use the strongest
  relevant deterministic verification instead of an artificial RED test.
- **Tenant isolation:** The [table sweep](../../security/tenant-guard.md#the-tenant-table-sweep) and [foreign-ID sweep](../../security/tenant-guard.md#the-foreign-id-sweep) pick up new tenant tables and commands open to visitors or signed-in callers. Add the fixture rows, ID mappings or JSON arguments they ask for. If the grant check names a table or view in any schema, remove the grant or bring the table into the sweep. Only reviewed reads may have an exception with a reason. For a service-role path, add a two-organization test at its entry point. The service role bypasses row security.
- **Behavior oracles:** an oracle file
  (`<workspace>/tests/oracles/<name>.oracle.ts`) states an accepted
  requirement as an executable law and checks the code against a result
  reasoned from that requirement. `bun run test:oracles` runs them with a
  fixed seed in the required `acceptance-tests` job; the unit and acceptance
  suites do not collect them. Rules, commands and what each result
  establishes: `docs/ai/rules/oracles.md`.
- **Performance:** Playwright-based Web Vitals assertions.
- **Instant navigation:** Use the `instant()` helper from `@next/playwright`
  (root devDependency) to assert what must render immediately after a link
  click, without waiting for the network (pattern:
  `tests/e2e/instant-navigation.spec.ts`; rules:
  `docs/ai/rules/frontend.md` → Instant Navigation). Add `instant()` coverage
  when building or changing navigation-critical routes.
- **Local checks before a handback:** sized by the change, never the whole suites: the tests you added or changed, every test file that names a file you changed, the browser spec that drives a screen you changed, the pins, and for a migration the replay and your own real-stack suites. `git push` runs the fast profile itself, so do not run it separately. The merge queue runs the whole suites once, before the change lands; a same-repository pull request runs only the fast checks unless it targets `production`. Of the tests, those include only the unit tests that name a changed file or scan the source (`affected-tests`) and, for a change to the database, the real-stack suites it edits and the ones that read the whole schema (`affected-database`). Of the browser specs, they include only the Web Studio ones, for a change to Web Studio (`affected-cms`). Any other test runs before the queue only if you run it here. The rule is in `docs/ai/rules/general.md` (CI gate); the searches are in `docs/ci.md` ("Local checks before a handback"). The full profile (`bun run ci:preflight`; `-- --full` compiles every app) stays the local mirror of CI for a push to `production`, the Samson workflow's publish step and a machine you do not share.
- **Whole-suite local gate:** `bun run check` runs `lint`, `typecheck`, the whole `test:unit` and `verify:down-sql-ownership`. Use it only on a machine you do not share with other agents.
- **Pre-push gate:** `git push` runs the fast profile (`bun run ci:preflight -- --fast`) automatically: changed-file formatting, lint of the changed files and affected workspaces (the whole repository when lint configuration changes), affected typechecks, and the verifiers whose inputs the push changed, with no unit, acceptance or build stage. Required CI runs the whole-repository lint on every pull request. Stages and coverage: `docs/ci.md`.
- **Full mirror:** `bun run ci:preflight` runs `scripts/verify/ci-preflight.mjs`, which mirrors the blocking stages in `.github/workflows/ci.yml` (through `test:unit` and `test:acceptance`). It does **not** run `verify:deployment-discipline`; use `bun run verify:deployment-discipline` or `bun run release:production` when branch-protection or Vercel release posture changes.

## Unit network isolation

The unit setup blocks global `fetch` and outgoing TCP connections by default,
including calls made while importing a module. It applies to each CI unit
shard. The separate `tests/unit/acceptance/` suite, `*.realstack.test.ts`
suites and behavior oracles keep their own setup. Exercise real providers
and databases only through their dedicated integration suites.

For a local fixture, bind to port zero on `127.0.0.1` or `::1`. After the
listener reports its port, import `allowUnitLoopback` from
`tests/setup/unit-network.mjs` and call it in the test or in `beforeEach`.

```ts
const origin = `http://127.0.0.1:${address.port}`;
const revoke = allowUnitLoopback(origin);

try {
  await exerciseFixture(origin);
} finally {
  revoke();
}
```

Each grant covers one IP and port. The setup removes remaining grants after
each test. Close servers and wait for children before returning. Keep local
negative controls capable of detecting a bug by registering the decoy listener
too and asserting that it received no connections.

The setup adds preloads to Node and Bun launches through `node:child_process`,
even with a replacement environment. Node workers inherit the same grants
and refusal reporting through `node:worker_threads`, including nested workers
and workers using `SHARE_ENV`. Use global `fetch` in Bun fixtures and
inspect redirects with `redirect: "manual"`. The native `Bun.fetch` entry
point goes to a local refusal proxy. A refused attempt fails the test even
if application code catches the error. The diagnostic includes the process ID
and omits request paths, query strings and headers.

These JavaScript checks cover accidental service access. Native programs,
custom transports and a shell that discards its environment can bypass
preloads. Use local resources for probes and run
`bunx vitest run tests/unit/setup/unit-network.test.ts` to check the guard.

## What a check proves

Report the strongest tier you actually exercised, and name it. A green lower
tier is not evidence for a higher one.

| Tier                      | Proves                                                                                                         | Does not prove                                |
| ------------------------- | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Structural                | Files, mirrors, formatting, spec structure and hash ledgers agree (`format:check`, `skills:verify`, OpenSpec). | Any runtime behavior.                         |
| Unit or contract          | The logic at the tested seam, with the doubles that test declares.                                             | Wiring, providers, the database or a browser. |
| Smoke or reachability     | A route loads, redirects or renders its shell.                                                                 | The journey behind it.                        |
| Runtime behavior          | The changed behavior, observed in a running app or script.                                                     | Other surfaces that show the same record.     |
| Real stack or provider    | Behavior against the named database, Stripe, Inngest or Supabase environment.                                  | Another environment, tenant or provider mode. |
| Cross-application journey | One fact followed across every surface that shows it.                                                          | Journeys or surfaces that were not exercised. |

Two examples of reading a green check correctly:

- `tests/e2e/donate.spec.ts` proves that a signed-out checkout goes to sign-in
  and that a signed-in one with giving off offers no payment. It records no
  gift. `bun run test:e2e:guest-giving` (CI's local Supabase job) stubs
  Stripe.js at the network and clears the Level 2 flag, so it takes no real
  payment. Only `bun run proof:giving:stripe-test` runs Level 2
  (`GIVING_STRIPE_TEST_PROOF=1`, Stripe test accounts): a Stripe test-mode
  payment and a readback of the paid row.
  `bun run proof:recurring-controls:stripe-test`
  (`RECURRING_CONTROLS_STRIPE_TEST_PROOF=1`, one connected account marked
  `core_proof`) runs the monthly gift controls' own Stripe adapter on test
  clocks and checks what Stripe does with a skipped date.
  No browser journey follows a gift across surfaces: gift, refund and posting
  continuity rest on the API unit suites and the `issue-2681/wp8b-*`
  real-stack suites.
- The default `@cms` smoke proves reachability and unauthenticated redirects.
  `tests/e2e/cms-local-happy-path.spec.ts` (`bun run test:e2e:cms:local`)
  proves seeded Web Studio reads and editing, and CI's publish-flow spec stubs
  the publish call. No spec shows a Web Studio publish rendered on a donor
  page. The happy path's donor step posts a missionary update and checks that
  like and unlike apply to it through the donor app's API, not that a donor
  feed renders it.

When a change touches a fact that more than one surface shows (a gift, a
refund, a published update), name the acceptance criteria or journey it belongs
to and the surfaces you observed. An isolated local edit does not need all
three apps.

A test proves something only when a wrong answer fails it:

- Where tenant or owner filtering applies, seed a second tenant, and another
  donor or worker in the same tenant, and assert their rows stay out. With one
  tenant, a dropped tenant filter passes.
- Give each row and field its own value, with money in exact cents (`1050`,
  not `1000`), so a swapped field, a lost cent or a wrong sum fails.
- Assert at the contract boundary: the response, the persisted row's
  meaningful fields (tenant, owner, cents, status) or the rendered role and
  state. An exact sentence or an incidental call shape breaks on harmless
  changes and still misses wrong data.

**Independent expected results.** An expected result judges code only when it
is worked out independently of that code: from the requirement, a hand-worked
literal, a reference table, or a small model that reasons by another route.
The expected side does not import, call or copy the classifier, comparator,
transition or calculation under test. Independence is a property of how the
expected result is reasoned and calculated, not of who wrote it. A separate
agent that restates the implementation's algorithm writes a tautological
test. One agent that derives the expected result from the requirement, and
does not change it to pass, writes an independent one. A separate author,
session, model family or person can strengthen a review of the expected
side: where one is used, say so, and where none is, call it a self-check.

## A test that every CI run skips

A skipped test looks like a passed one, so `bun run verify:typescript-programs`
(CI's `integrity` job) reports a test that no CI run ever runs. For each test it
reads the conditions of its skips (`skip`, `fixme`, `skipIf`, `runIf`, a skip in
the body or in a hook, a test added under an `if`) and the settings that each CI
step which picks up the file has. A job that only starts by hand does not count.
When a skip holds in every one of those runs:

- let a CI job run the test, if one can at a fair cost; or
- put `@manual` in the title of the test or its group, and add an entry to
  `tooling/quality/manual-tests.json` with the reason and how to run it:
  `"<file> @manual"` when CI still runs the rest of the file, `"<file>"` when it
  runs none of it.

The local Supabase suites have a second check, on their own run's report:
`scripts/github/run-local-stack-suites.mjs` fails when the stack skipped a test.
A check that only runs when its setup is missing says "(fails, never skips)" in
its title, and that runner accepts it.

What the check cannot see:

- a condition that is only known while the test runs: the project, the app under
  test, a session, an answer from a server, the operating system;
- a setting that a CI step or its scripts name but leave empty or give another
  value, such as a secret that is not there;
- a skip that a loop, a `try`, a `switch` or an earlier way out of the test may
  pass by, and one that hangs on a list the file changes or hands to a function;
- a skip inside a helper function that the test calls;
- a CI step whose own `if` never holds;
- `it.todo`, which holds no test, and the oracles, whose own gate refuses skips.

## Acceptance tests assert behavior, not bytes

An acceptance or regression test fails when behavior or a structural invariant
breaks, never because a file's bytes changed. The owner retired byte pins on
2026-11-18 (#2706), and a value another file owns is read from that file, not
restated (`tests/docs/adr/0005-pins-read-their-source.md`).

- Do not hash or fingerprint a whole file, compare a file byte for byte with a
  stored copy or prefix, keep a list of "reviewed" fingerprints, or pin line
  numbers or step positions.
- Do not scan the repository with `git grep` or `readFileSync` against a list
  of files and match counts when an import, an export or a database catalog
  query can prove the invariant: such lists break on refactors and unrelated
  additions. Assert security, tenant and route-mount wiring by import
  identity, `Object.keys` of the imported route or `existsSync`.
- Do not add a `readFileSync` test of JSX shape or class names when a render or
  browser test can observe the behavior. A negative check (a retired route or
  a demo model stays gone) is fine.
- When a test must read files, list them with `git ls-files` and a narrow
  pathspec, or name them. Reading every file under `tests/` or the repository
  times out under load (`tests/unit/helpers/migrate-jobs.test.ts`). To find
  files by what they contain, one `git grep -l` with source-file pathspecs is
  allowed: git searches in one native process, and the test reads only the
  files it lists. What stays forbidden is the test reading a tree file by file.
- Do not add a test that reads a merged migration's SQL text: CI replays the
  chain and the real-stack suites test the result. Checks that only the text
  can make (`lock_timeout`, `NOT VALID` before `VALIDATE`, rollback order) are
  fine. Before deleting a `tests/unit/supabase/*-migration.test.ts`, keep its
  assertions about other files.
- Do not assert that a merged change touched nothing else. Diff scope
  (`git diff`, `git merge-base`, declared-edit lists) is checked in review of
  the pull request, not in a permanent test.
- Assert the meaning instead. For a CI step: it exists in the required job, blocks on failure,
  and runs the named command or files
  (`tests/unit/acceptance/shared/realstack-step.ts`). For a document: the
  section exists and says what the criterion requires. Verification steps run unconditionally except for database proofs after the seed. Their one condition is `${{ !cancelled() && steps.seed.outcome == 'success' }}`.
- A hash is fine when the hash is the behavior under test, for example a
  provenance chain, an applied migration that must never change, or a security
  gate's reviewed function-body digests
  (`tests/unit/scripts/tenant-rls-catalog.test.ts`): without that independent
  copy, a body changed together with its verifier's digest would pass.
- Put a test's reason in its `describe` or `it` title and its assertion
  messages, never in a comment (`core/no-comments` covers `tests/`).
- An acceptance expectation states what its requirement demands, worked out
  from the requirement and not from the implementation. Change one only when
  the requirement changed through the decision process, when the expectation
  is shown to contradict its requirement, or when an authorized change
  replaces the seam it pins. Put the reason in the test's title or an
  assertion message, keep an assertion at least as strong as the one it
  replaces, and name the change in the handback or pull request so the review
  checks it. Never weaken, skip or quarantine one to make your own change
  pass. This holds for every contributor. The same rule governs a law in an
  oracle file (`docs/ai/rules/oracles.md`).

## Giving journey across four surfaces

Run `node scripts/e2e/run-one-gift.mjs` against a disposable local Supabase
stack with the migrations and seed applied. Use `AUTH_MAIL_SUPABASE_WORKDIR`
to select an isolated stack. The test leaves posted gifts in that database.
It simulates Stripe, Turnstile, Resend and DocRaptor. Qualify real test
accounts separately.

The merge queue runs the journey in `local-supabase-journey`. The required
`local-supabase-auth-mail-b` check needs that job and all five mail shards.
Keep the complete case list in `tests/e2e/helpers/one-gift/journey-steps.ts`.
The reporter checks the collected results against that list, so a filter,
a skipped case or a retry cannot make an incomplete run pass.

## What a browser runner hands the servers it starts

A browser runner never hands an app server its own environment: a login shell
may hold live provider credentials (FR-106). `scripts/e2e/server-env.mjs`
builds every such environment from an allowlist, and the caller names
everything else:

- `playwrightServerEnv(values)` is the `env` of a Playwright `webServer`.
  Playwright adds its own `process.env` under that `env`, so this one also
  unsets every name it does not pass; leaving a name out is not enough.
- `testRunEnv(values)` is for the Playwright process a runner starts.
  `serverEnv(values)` is for a server a script starts itself.
- `appSettings()` offers the shell's test settings for the apps, and
  `localStackKeys()` the Supabase keys, only beside a
  `NEXT_PUBLIC_SUPABASE_URL` on this machine. A `PAYLOAD_DATABASE_URI` that is
  not on this machine is never passed.
- A shell launcher starts its app with
  `node scripts/run-with-ci-env.mjs --app-server[=<NAME,...>] -- <command>`,
  which names the further variables the app needs.

A server that needs one more setting gets it by name: in the caller's values,
or in `appSettings()` when every runner should offer it. A provider key goes
only through an opt-in the runner names, as `GIVING_STRIPE_TEST_PROOF=1` does.
`tests/unit/e2e/server-env.test.ts` and
`tests/unit/scripts/browser-runner-env.test.ts` start each environment with
planted credentials and fail on any that arrives. The apps still read the
repository's `.env.local` themselves; that file is yours to keep free of live
keys.

## The tenant-address specs on production builds

`tests/e2e/admin-tenant-address.spec.ts` and
`tests/e2e/missionary-tenant-address.spec.ts` run on a development server in
CI's end-to-end job. Their production block (the one prerendered shell for
every tenant, holding no tenant; sign-in through the form; the D-19 guard on a
server bound to `127.0.0.1`) runs only on production builds:
`bun run test:e2e:tenant-address:production [admin|missionary] [-- <playwright args>]`
(`scripts/e2e/tenant-address-production.sh`). It builds each app against the
Supabase stub and needs `PAYLOAD_DATABASE_URI` naming a Payload database on
this machine, migrated with `bun run cms:migrate`. The Mission Control run also
takes the "stub only" case of `tests/e2e/cms-web-studio-tenant.spec.ts`.

CI runs them in two places:

- `instant-nav`, on a `develop` pull request that can affect Mission Control:
  Mission Control's spec, on the build that the staff idle limit spec already
  makes. Two cases skip there: Web Studio needs a Payload database, and
  `instant()` needs the testing API in the build. The request-scope spec,
  `tests/e2e/admin-request-scope.spec.ts`, runs next on the same build.
  The runner sets `PLAYWRIGHT_REQUIRE_EXISTING_SERVER=1` so Playwright cannot
  start a development server if that build stops. Only the build and server
  get a non-listening database address to prevent a local Payload connection.
  Playwright gets no database address. With stub sign-in, a change of user in
  another tab must stop requests with the old assignment and show the
  permission message on the No access page.
  The development bypass can detect the change only when the server refuses
  a request bearing the previous assignment.
- `tenant-address-production`, for a production release: everything, both apps.
  Pushes to `develop` compile nothing, so it does not run there. When you change
  the missionary cases or what they guard, run the command yourself or start
  `ci-integration.yml` by hand on your branch.

The runner sets `VERCEL_ENV=preview` for the build alone, where each app's
`next.config.ts` needs it to compile the instant-navigation testing API in. It
never reaches a started server or Playwright: with any `VERCEL_ENV` set the
apps accept only the `__Host-` session cookie, so on `http://localhost` every
signed-in test would read as signed out. The started server gets
`SUPABASE_SERVICE_ROLE_KEY=stub-service-role-key`, the stub's own key and never
the shell's, because the sign-in form reserves each attempt through Core's
sign-in limits. The stub answers those functions for that key only, checks
their arguments and keeps no count, so it never refuses an attempt as one too
many.

Read a prefetch's body by answering the request through `page.route`, as
`recordPrefetches` in `tests/e2e/admin-tenant-address.spec.ts` does. The router
cancels a streamed App Shell as it ends, so `response.text()` often has nothing
to return, and a check that finds no tenant data in an empty string proves
nothing.

## The content policy on production builds

`tests/e2e/helpers/content-policy.ts` exports a Playwright `test` whose
fixture fails a test on any content policy violation: one a page or frame
raises (`securitypolicyviolation`, which a report-only policy raises too) or
one a report to `/api/csp-report` carries. A spec that runs a flow the policy
must admit imports `test` from it; `tests/e2e/guest-giving.spec.ts` does, so
both levels of the giving proof fail on a violation. `contentPolicy.take()`
drains what was seen, for a test that causes a violation on purpose; such a
test counts only the violation it meant, by its directive and its blocked
origin (`sortViolations` in `tests/e2e/helpers/policy-violation.ts`), and
fails on any other. The fixture keeps each address without its query or
fragment from the moment it records it (`violationLog`), so neither what
`take()` returns nor any failure holds one. `contentPolicy.reportEvidence()`
gives the `Origin`, `Sec-Fetch-Site` and `Referer` each report carried, as far
as Playwright sees them.

`tests/e2e/content-policy.spec.ts` runs the policy's flows on production
builds of the three apps:
`bun run test:e2e:content-policy:production [admin|missionary|donor] [-- <playwright args>]`
(`scripts/e2e/content-policy-production.sh`). It builds each app against the
Supabase stub, with its error key on a loopback ingest stub
(`tests/e2e/fixtures/error-ingest-stub.mjs`, on `CONTENT_POLICY_ERROR_PORT`)
that records what each app's error tunnel forwards, and with the signed-in
person's avatar on the stub's Storage
(`SUPABASE_STUB_AVATAR_URL`), and needs no database. CI does not run it yet: it needs three extra
production builds in a job of its own.

## Parallel worktrees

Several agents may test in separate worktrees on one machine. Each worktree
needs its own ports and names, set through these variables (often in that
worktree's `.env.local`). Unset, each keeps the single-checkout default that
CI uses.

| Used by                          | Variables                                                                                                         | Defaults                          |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| Playwright dev servers           | `PLAYWRIGHT_PORT`, `PLAYWRIGHT_ADMIN_PORT`, `PLAYWRIGHT_BASE_URL`, `PLAYWRIGHT_{DONOR,ADMIN,MISSIONARY}_BASE_URL` | 3005, 3030                        |
| Auth-mail journeys               | `AUTH_MAIL_DONOR_PORT`, `AUTH_MAIL_ADMIN_PORT`, `AUTH_MAIL_MISSIONARY_PORT`                                       | 3105, 3130, 4100                  |
| `bun run dev:*`, `dev:workflows` | `CORE_DEV_ADMIN_PORT`, `CORE_DEV_DONOR_PORT`, `CORE_DEV_MISSIONARY_PORT`, `CORE_DEV_INNGEST_PORT`                 | 3030, 3000, 4000, Inngest's 8288  |
| API contract stack               | `API_CONTRACT_NAME`, `API_CONTRACT_PG_PORT`, `API_CONTRACT_REST_PORT`                                             | `core-api-contract`, 54400, 54401 |
| Base UI compliance fixture       | `BASE_UI_COMPLIANCE_PORT`                                                                                         | 5198                              |

- Outside CI, Playwright reuses a server already on its port only when this
  checkout's Next.js dev lock (`apps/<app>/.next/dev/lock`) names that server.
  Otherwise it stops and names the variables to set.
  `PLAYWRIGHT_REUSE_EXISTING_SERVER=1` reuses the server anyway, for one you
  started from this checkout, such as a production build; `=0` always starts
  this checkout's own.
- Outside CI, the root Vitest config defaults to at most two workers in
  linked Git worktrees so parallel runs share the machine. Set
  `CORE_VITEST_MAX_WORKERS=N` or pass `--maxWorkers=N` to adjust the limit.
  Regular checkouts and CI keep their existing defaults. Do not use
  `VITEST_MAX_WORKERS` because it overrides the serial api-contract project.
- The API contract stack keeps its Postgres on a tmpfs and removes its
  containers with their volumes, so a run leaves no Docker volume behind.
- `verify:supabase-migrations` refuses a database whose `public` schema already
  holds tables, such as the shared local stack at `127.0.0.1:54322`. Give it a
  new, empty database. Optional machine tooling outside this repository,
  `core-wt testdb run -- bun run verify:supabase-migrations`, provides a
  disposable one.
- The strict local CMS run (`bun run test:e2e:cms:local`) and the CMS local
  defaults follow loopback `PLAYWRIGHT_*`, `SUPABASE_DB_URL` and
  `NEXT_PUBLIC_SUPABASE_URL` values and ignore hosted ones.
- Keep artifacts apart with `PLAYWRIGHT_REPORT_DIR`.
- A new worktree has no `node_modules`. Run `bun run verify:runtime` and
  `bun install --frozen-lockfile` before relying on installed docs or pinned
  tools. Until then, use `.next-docs/` for Next.js guidance.

## PR preview smoke label policy

Apply the GitHub label `qa:smoke` to ready PRs targeting `develop` when they
affect user-facing runtime flows:

- `apps/admin/**`, `apps/donor/**`, or `apps/missionary/**`
- `packages/ui/**`, `packages/auth/**`, or `packages/api/**`
- routing, middleware, login/session, dashboards, giving flows, or the shared
  UI shell

Do not apply `qa:smoke` for docs-only, evidence-only, formatting-only, or other
non-runtime changes. The label is the gate for
`.github/workflows/qa-smoke-preview-deploy.yml`; Vercel itself does not filter
Preview Deployments by GitHub label.

The preview smoke workflow requests hosted builds from the exact API-selected PR SHA and branch, then verifies the returned project, repository, SHA, branch and Preview target before accepting READY. Application Secrets remain with Vercel. Automatic develop Git deployments are disabled. It keeps the deployed Playwright URL handoff on these
variables:

- `QA_ADMIN_BASE_URL`
- `QA_DONOR_BASE_URL`
- `QA_MISSIONARY_BASE_URL`

GitHub Actions owns the preferred PR preview smoke execution. The workflow uses
`QA_TEST_EMAIL`, `QA_TEST_PASSWORD`, and per-surface Vercel automation bypass
secrets only inside the Playwright step; bypass secrets must be sent as
`x-vercel-protection-bypass` headers, never URL query parameters. An agent
reads and comments on the GitHub Actions result; it runs the preview smoke
itself only when it is explicitly configured as the Playwright runner.

See `docs/qa/pr-preview-smoke.md` and
`docs/qa/claude-pr-preview-smoke-routine.md`.

## Branch protection (required)

GitHub's live branch rules determine required contexts. See
`docs/ci.md#branch-protection` for the dated inventory; workflow job existence
alone does not prove that GitHub requires a context. The deployment-discipline
verifier enforces repository-declared policy, not live platform configuration.
Disable force pushes and deletion on `develop` and `production`. The `format`
job checks formatting, while `integrity` checks skill and spec contracts; both
gate `ci-gate`. The required production `release-source-gate` runs from the
trusted default branch with read-only GitHub access and proves the PR head is
already reachable from `develop`.

## Production E2E scope

- The required `e2e-smoke-gate` workflow job on `develop` runs
  `bun run test:e2e:smoke`
  (demo auth preflight paths, usability smoke, donate, upload-crop, Support Hub
  smoke, and the sign-in setup and tenant-scope helper specs). It blocks merges
  without running the full broad Playwright inventory.
- The smoke gate is not an accessibility, hydration, performance, or full auth
  gate. For a change in those areas, run the specs that cover it by path (the
  browser-spec lookup in `docs/ci.md`), `bun run test:a11y` or
  `bun run test:perf`; run the broad `bun run test:e2e` inventory only on a
  machine you do not share.
- The required `e2e-gate` on `production` must run a bounded production-release suite, not the
  full broad local Playwright inventory. Use `bun run test:e2e:production-gate`
  for the release gate and keep local-seed-only CMS proof under
  `bun run test:e2e:cms:local`.
- Broad suites (`bun run test:e2e`, `bun run test:e2e:cms`,
  `bun run test:perf`) do not replace the required gate jobs in branch
  protection. On a shared machine, run the specs that drive your change by
  path; run the broad `bun run test:e2e` inventory only on a machine you do not
  share.

## Development deployment smoke

- A separate headless smoke suite targets the live development hosts
  (`development-admin` / `development-donor` / `development-missionary`).
- Config: `playwright.development-smoke.config.ts`. Specs:
  `tests/e2e/development-smoke/*.spec.ts`.
- Run with committed package scripts after exporting local-only secrets:
  `bun run test:e2e:development-smoke[:admin|:donor|:missionary]`.
- Uses Vercel Protection Bypass for Automation via **headers**
  (`x-vercel-protection-bypass`, `x-vercel-set-bypass-cookie`), never query
  params. Secrets live in `.claude/settings.local.json`, which the repository
  `.gitignore` does not list; confirm `git check-ignore .claude/settings.local.json`
  before adding secrets. Do not commit secrets and do not put bypass tokens in
  URLs, scripts, or CI logs.
- This is a **smoke** suite, not regression coverage, and is not required for
  branch protection. See `docs/qa/development-headless-smoke.md` for details.

## Workflow

1. Decide the test scope (unit, e2e, a11y, perf, or specific user flow).
2. Add coverage to the appropriate Playwright specs if needed.
3. Run the local checks sized by your change before the handback (`docs/ai/rules/general.md`, CI gate); the merge queue runs the whole suites.
4. Run the relevant Playwright command(s) before marking a PR ready.
5. Fix failures before proceeding.
6. For user-facing/runtime PRs targeting `develop`, apply `qa:smoke` when the
   PR is ready for preview smoke QA.

## Checklists

### Implementation checklist

- [ ] New pages added to `tests/e2e/accessibility.spec.ts` and checked with
      `bun run test:a11y` (no CI job runs it)
- [ ] Performance thresholds are preserved
- [ ] Critical user flows have Playwright coverage
- [ ] Unit tests added for new logic/utils where applicable
- [ ] Local checks sized by the change run and named; required CI green on the exact head
- [ ] `qa:smoke` applied for eligible user-facing/runtime PRs, or skipped with
      docs-only/non-runtime rationale
- [ ] PR preview smoke reports use no credentials, no secret values, and no
      bypass URLs in comments or artifacts

### Review checklist

- [ ] Tests are isolated and deterministic
- [ ] Locators use `getByRole` or `getByText`
- [ ] No XPath or brittle CSS selectors
- [ ] Test commands captured in PR summary when closing issues
- [ ] Unit tests avoid network calls and shared state

## Minimal examples

### Run the browser spec for a changed screen

Use the lookup in [Local checks before a handback](../../ci.md#local-checks-before-a-handback) to find the spec and its owning CI step. For a Chromium smoke spec, substitute its path for `<spec>`.

```bash
node scripts/run-with-ci-env.mjs -- node node_modules/@playwright/test/cli.js test <spec> --project=chromium --workers=1
```

### Run affected unit tests

```bash
node scripts/verify/tests-naming-changes.mjs --run
```

### Run a11y checks

```bash
bun run test:a11y
```

### Run perf checks

```bash
bun run test:perf
```

### Run in UI mode

```bash
bun run test:e2e:ui
```

### Debug mode

Substitute the spec path for `<spec>` and, for `<project>`, the Playwright
project of the script that runs the spec in CI; pass that script's `-c <config>`
too when it has one. The browser-spec lookup in `docs/ci.md` ("Local checks
before a handback") finds the script and its CI step. For example,
`tests/e2e/upload-crop.spec.ts` runs only under `chromium-donor`.

```bash
node scripts/run-with-ci-env.mjs -- node node_modules/@playwright/test/cli.js test <spec> --project=<project> --workers=1 --debug
```

### View report

```bash
npx playwright show-report
```

## E2E stability (required)

- Prefer `expect.poll`, `page.waitForURL`, or `page.waitForLoadState` over
  `page.waitForTimeout` fixed sleeps. Fixed sleeps hide race conditions and
  slow CI without improving signal.
- After an assertion already polls for readiness, do not add a redundant sleep.
- A sign-out can start two page loads: its own, and the session guard's reload.
  The later one cancels the earlier. `page.waitForURL`, and `toHaveURL` given a
  function or a `URLPattern`, fail at the first cancelled load, and the
  `toHaveURL` message then quotes the full timeout as if it had waited. Give
  `expect(page).toHaveURL` text or a regular expression there, which keeps
  checking until the timeout. `tests/unit/e2e/e2e-flake-guards.test.ts` fails if
  a check that can stop early follows a click on Sign out or Log out, before the
  next click, page load or sign-in.
- An open page loads itself again within about three seconds once the signed-in
  person stops being an administrator or loses their place in the organization.
  A `page.reload()` or `page.goto()` at that moment can fail with
  `net::ERR_ABORTED`. Wait for what the new page shows instead.
- CI enables Playwright retries (`retries: 2` when `CI=1`); keep specs
  idempotent so retries remain meaningful. A Playwright run whose config
  attaches the shared summary reporter
  (`scripts/verify/failure-summary-reporter.cjs`) names in its job summary the
  tests that passed only on retry, up to 50 per category with the rest in the
  job log, and an incomplete run that started the reporter says so.
  `playwright.development-smoke.config.ts` uses its own reporter.
- `tests/unit/e2e/e2e-flake-guards.test.ts` fails if `waitForTimeout` re-enters
  `tests/e2e/**/*.spec.ts`.
- With `CORE_SERVE_UNDER_PATHS` off, a choice on the Web Studio organization
  chooser pushes the page and then loads the document again. Exercise the
  chooser on Core in `cms-web-studio-tenant.spec.ts`: an organization's name
  refuses every signed-in session.
  `page.waitForURL` can resolve on that push, and a navigation a case sends
  while the load commits can be lost. Choose with `chooseOrganization` or
  `chooseNamedOrganization` (`tests/e2e/helpers/web-studio.ts`): they return
  once the new document has loaded and either answered its own session read,
  or shown the database failure card or logged or thrown an error that names
  the Payload database failure. A step that must run between the click and
  that load goes in their `whileChoosing` option.
  `tests/unit/e2e/web-studio-organization-choice.test.ts` fails if a spec clicks
  a chooser option without them, or calls them or `switchOrganization` without
  `await`.
- A helper leaves nothing of its own waiting on the page when it returns.
  Playwright runs the `page.addLocatorHandler` check in every pending action
  and retrying locator wait, such as `locator.waitFor` and an
  `expect(locator)` assertion, but not in `isVisible()` or an assertion on a
  value. Two checks at once can both start the handler: the second run then
  clicks a dialog the first one closed, or an action waits for a run that
  never ends. Await every wait a helper starts; to look once, use
  `isVisible()`.

## Unit and gate regression guards (required)

- `tests/unit/workflows/required-ci-checks.test.ts` fails when a required
  check on `develop` (the eight of `docs/ci.md` § Live required checks:
  `ci-gate`, `e2e-smoke-gate`, `migrate`, `smoke`, `local-supabase`,
  `local-supabase-auth-mail-a`, `local-supabase-auth-mail-b`, `api-contract`)
  or a job it needs becomes non-blocking (`continue-on-error`, a run line that
  swallows failure such as `|| true`, `|| echo`, `; true` or `set +e`, a step
  that never runs, or a call to a reusable workflow), when a required job
  other than a gate has a job `if` that can skip it on a `develop` pull
  request, push or merge-queue run (the long tests may skip a pull request,
  and only by the exact merge-queue rule in `docs/ci.md`), when a step of a required job or of a job
  it needs is skipped on one of those events although every job it needs
  succeeded and no step before it failed, when a gate stops needing or reading a job
  it gates or is not `if: always()` (`e2e-smoke-gate` and `local-supabase-auth-mail-b`:
  `always()` and the merge-queue rule), when the script of either of those
  two gates, run once per outcome, passes although a job it gates did not succeed, when a required
  job id disappears, or when the helper's `REQUIRED_CHECKS` and that dated
  list in `docs/ci.md` differ. A step reads, for each earlier step id, the
  outcome that step has on that event in a healthy job (`success` where its
  own condition holds, `skipped` where it does not), so a step that waits on
  a skipped one is reported. A step or required job condition may read only
  what one develop event fixes (the helper's `FIXED_MEMBERS`: the event name,
  the repository, the base ref, the head repository of a pull request, and
  the ref only on a push), plus status functions, `needs.<job>.result` and
  earlier steps' outcomes; a read of anything else (a head ref, a pull
  request number, the actor, a variable, a step output) is reported as
  "reads <member>". Three kinds of step may be skipped by design: a step
  whose condition is exactly `failure()` or `failure() || cancelled()`, the fork reject (the pinned
  fork-only condition and exactly the two lines `echo "fork PRs need a
  maintainer to run CI"` and `exit 1`), and the steps the helper's
  `EVENT_ALTERNATIVES` names (today the affected typecheck on pull requests
  and the full typecheck on pushes and in the merge queue), each carried by
  exactly one step, of which one must run on every `develop` event; a new
  pair is added there by name. A step that uses a local action the loader
  does not expand is reported. Every file under `.github/workflows/` is read
  for one more rule: each guarded job reports exactly its required context
  (no `name:` other than its id, no matrix), and no other job in any
  workflow reports a required context. It is a heuristic with known limits.
  It reads other run scripts as text, against a denylist that misses a pipe
  without `pipefail`, `|| exit 00`, `if ! cmd`, `trap 'exit 0' EXIT`, a
  trailing `&` and `|| true` inside a quoted command substitution; it
  accepts work placed under exactly one of those conditions, which never runs on a green
  job; it reads a step id inside an expanded composite action as a step
  of the job; it compares a job's `name:` as written, so a name that an
  expression or a matrix value builds on another job is not matched; and it
  reads workflow files only, so it cannot see a commit status that a step
  posts under a required check's name.
  A workflow that needs more than this gets its own assertion that reads the
  workflow (`tests/docs/adr/0005-pins-read-their-source.md`). The step
  positions, commands and job conditions that
  `tests/unit/helpers/workflow-yaml.ts` still pins (`PINNED_STEP_BODIES`,
  `PINNED_JOB_IFS`) predate that rule; do not add to them.
- `tests/unit/scripts/ci-preflight.contract.test.ts` locks the stage order of
  both `ci:preflight` profiles against `docs/ci.md`, the fast profile's scoping,
  the failure output and the pass lines, and ensures deployment discipline
  stays out of preflight. `tests/unit/scripts/pre-push-handoffs.test.ts` locks
  which profile a push runs.
- `tests/unit/scripts/local-gates.contract.test.ts` locks `bun run check` and
  per-app `lint:*` / `typecheck:*` scripts for donor and missionary.
- `tests/unit/apps/donor-missionary-unit-smoke.contract.test.ts` keeps baseline
  donor/missionary unit smoke files, `tests/setup/unit-env.ts`, and the
  `importOriginal` `@asym/email` mock pattern in `connect.test.ts`.
- `tests/unit/packages/api/email/resend-snapshot-contract.test.ts` guards the
  Resend snapshot helpers used by `packages/api` email connect flows.
- `tests/unit/scripts/deployment-discipline.test.ts` and
  `scripts/verify/deployment-discipline.mjs` enforce the repository-declared
  desired context policy. They do not prove live GitHub configuration;
  `docs/ci.md#branch-protection` records the current drift.
- `tests/unit/unit-test-harness.test.ts` and `tests/setup/unit-env.ts` keep unit
  tests off live secrets (`SUPABASE_SERVICE_ROLE_KEY` cleared globally).
  `unit-env.ts` also clears hook-local `GIT_*` variables via
  `repositoryGitEnvironment()`, so temp-repo tests cannot write into the
  launching checkout (#2526).
- TanStack DB browser data changes should add or update focused unit coverage
  for collection wrapper behavior, collection registry completeness, live query
  joins, optimistic mutation rollback, data-boundary enforcement, and
  RLS/Realtime migration guardrails where feasible.

## Common mistakes / pitfalls

- Adding a second test runner (Jest, `bun test`) instead of Vitest
- Ignoring a11y failures
- Writing brittle selectors or XPath
- Allowing tests to depend on each other
- Using `page.waitForTimeout` instead of polling for real UI or URL state
