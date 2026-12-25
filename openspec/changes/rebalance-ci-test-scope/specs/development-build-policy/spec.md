## ADDED Requirements

### Requirement: Instant-navigation guards compile donor on develop pull requests

As one of the two exceptions to the "Ordinary application code changes"
scenario of "Routine development uses conditional compilation" (the other is
"The staff idle limit spec compiles Mission Control on develop pull
requests"), CI SHALL make one donor production build for the `instant()`
navigation guards on a same-repository pull request into `develop` whose
changes can affect them, and on each push to `develop`. That job SHALL NOT be a required check or part of any
gate job on `develop`.

#### Scenario: A develop pull request changes donor or shared inputs

- **WHEN** a same-repository pull request into `develop` changes donor source,
  a shared package, a toolchain input, the guards, their Playwright harness or
  the job itself, or its change set cannot be computed
- **THEN** CI builds donor once in production mode and runs the `instant()`
  guards against it
- **AND** a guard failure shows as a failed check that does not block merging

#### Scenario: A develop pull request cannot affect the guards

- **WHEN** a same-repository pull request into `develop` changes none of those
  inputs
- **THEN** the job skips the donor build and the guards and its log says why

#### Scenario: The change-set decision is missing

- **WHEN** the step that decides whether a `develop` pull request can affect
  the guards writes no decision
- **THEN** the job builds donor and runs the guards

#### Scenario: The change-set decision fails

- **WHEN** the step that decides whether a `develop` pull request can affect
  the guards fails
- **THEN** the job fails

#### Scenario: A commit lands on develop

- **WHEN** a commit is pushed to `develop`
- **THEN** the job builds donor and Mission Control once each in production
  mode and runs the guards and the staff idle limit spec, whatever changed,
  without the change-set decision step
- **AND** a failure fails that push's CI Integration run and blocks no merge
- **AND** the merge queue does not run the job

#### Scenario: Release verification

- **WHEN** a pull request targets `production`, a push reaches `production`,
  or the job is dispatched manually
- **THEN** the guards run unconditionally and the production E2E gate still
  requires them
- **AND** the change-set decision step does not run, so whether the guards
  run does not depend on it

### Requirement: The staff idle limit spec compiles Mission Control on develop pull requests

As the other exception to the "Ordinary application code changes" scenario of
"Routine development uses conditional compilation", CI SHALL make one Mission
Control production build for the staff idle limit spec on a same-repository
pull request into `develop` whose changes can affect it, and on each push to
`develop`, in the same
non-required job as the `instant()` guards and on its own change-set decision.

#### Scenario: A develop pull request changes Mission Control, a proxy or shared session code

- **WHEN** a same-repository pull request into `develop` changes Mission
  Control, any app's proxy, a shared package (among them the idle reporter
  and its request reader in `packages/ui`,
  `packages/database/session-activity.ts`, `packages/auth` and
  `packages/api/src/auth`), a toolchain input, the spec, its Playwright
  harness or the job itself, or its change set cannot be computed
- **THEN** CI builds Mission Control once in production mode against the
  Supabase stub and runs the staff idle limit spec against it
- **AND** a spec failure shows as a failed check that does not block merging

#### Scenario: A develop pull request changes only a Mission Control screen

- **WHEN** a same-repository pull request into `develop` changes Mission
  Control source and nothing the `instant()` guards depend on
- **THEN** the job builds Mission Control and runs the staff idle limit spec
- **AND** it skips the donor build and the guards

#### Scenario: A develop pull request cannot affect the staff idle limit spec

- **WHEN** a same-repository pull request into `develop` changes none of
  those inputs, for example only a donor screen
- **THEN** the job skips the Mission Control build and the spec and its log
  says why

#### Scenario: The staff idle limit decision is missing

- **WHEN** the step that decides whether a `develop` pull request can affect
  the staff idle limit spec writes no decision for it
- **THEN** the job builds Mission Control and runs the spec

#### Scenario: Release verification of the staff idle limit

- **WHEN** a pull request targets `production`, a push reaches `production`,
  or the job is dispatched manually
- **THEN** the staff idle limit spec runs unconditionally and the production
  E2E gate still requires the job
- **AND** the change-set decision step does not run, so whether the spec runs
  does not depend on it
