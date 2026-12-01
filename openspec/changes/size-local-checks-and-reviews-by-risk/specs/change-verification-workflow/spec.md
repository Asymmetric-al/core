# Spec Delta

## ADDED Requirements

### Requirement: Local Checks Before A Handback Are Sized By The Change

An agent or developer SHALL run, before a handback or a push, the checks its
own change calls for and the fast preflight profile, and SHALL NOT be required
to run a whole suite locally. The rule sizes what is re-run. It MUST NOT be
read as permission to leave a change without a test, to skip a failing or
touched test, or to bypass a hook.

#### Scenario: A helper changes and a unit test names it

- **WHEN** a change edits a file that a test file names by path, by path
  without its extension or by its name after a slash
- **THEN** that test file is among the checks run before the handback

#### Scenario: A screen changes

- **WHEN** a change edits a page, a route or a component a person sees
- **THEN** the browser spec that drives that screen is run before the
  handback, with the command its CI step runs
- **AND** the handback names the specs that were run

#### Scenario: A pinned name or a migration changes

- **WHEN** a change edits a symbol, option, script name, workflow step or
  database object that a test pins, or adds a migration
- **THEN** the tests that pin it are run, and for a migration the replay and
  the change's own real-stack suites

#### Scenario: A machine is shared with other agents

- **WHEN** several agents work on one machine
- **THEN** none of them runs the whole unit suite, the whole acceptance suite
  or the full preflight profile there before a pull request
- **AND** each handback says what was run and that the whole suites are CI's

#### Scenario: New behaviour still starts with a failing test

- **WHEN** a change adds or alters behaviour
- **THEN** its test is written first and seen to fail, as before this rule

### Requirement: Required CI Is The Whole-Suite Gate And Reports Every Failure

Required CI SHALL run the whole unit and acceptance suites, the builds, the
migration job and the browser smoke on every push to a pull request, and a
pull request SHALL be ready only when the required checks are green on its
exact head. A step that runs after an earlier failure MUST NOT turn its job
green and MUST NOT run against a stack or server that did not start.

#### Scenario: One suite of the stack job fails

- **WHEN** one test step of the Local Supabase Stack job fails
- **THEN** every other test step of that job still runs in the same run
- **AND** the job fails

#### Scenario: The stack does not start

- **WHEN** the stack's start step, or a step before it, fails
- **THEN** every test step of that job is skipped
- **AND** the job fails without any step waiting out a time limit

#### Scenario: A reader asks whether a pull request is ready

- **WHEN** a pull request's readiness is judged
- **THEN** it is read from the required checks on the exact head on GitHub
- **AND** a local run of the full profile is not asked for

### Requirement: Review Depth Follows What The Diff Touches

The review of a pull request SHALL be sized by the paths its diff changes,
in three classes: high, standard and light. Every pull request SHALL get an
independent review.

#### Scenario: A diff touches a high-risk area

- **WHEN** a diff touches money, identity and sessions, permissions, tenant
  isolation or row security, a migration, `docs/security/**`, the release
  path, or a test that guards any of these
- **THEN** it gets an independent review and an adversarial read on its first
  head, one fix round, and a confirmation that checks each named fix and
  attacks the fix round's new code

#### Scenario: A pull request changes only tests

- **WHEN** a pull request changes only test files
- **AND** those tests guard money, identity or permissions
- **THEN** it gets the review of the high class

#### Scenario: A pull request changes only documents or CI scripts

- **WHEN** a pull request changes documents and nothing under
  `docs/security/**`, or CI scripts and workflow files that touch no gate
  job, no required check's definition and no release step
- **THEN** one independent review is enough

### Requirement: A Release Is Cut From A Commit That Does Not Move

A production release SHALL be cut from a chosen commit of `develop` through a
pull request whose head branch stays at that commit. The release command SHALL
refuse unless the checks `production` requires are green on that exact commit,
and the full local preflight profile SHALL run once per release, at the push.

#### Scenario: Merges continue during a release

- **WHEN** a release's source pull request is open
- **THEN** a merge into `develop` does not move the release's head or restart
  its checks

#### Scenario: A required check is not green on the commit

- **WHEN** a required check is missing, queued, running, cancelled, skipped
  or neutral on the pull request's own runs, or a check of a required name is
  unfinished, failed or cancelled anywhere on the commit
- **THEN** the release command refuses before the push

#### Scenario: A release blocker is labelled while the profile runs

- **WHEN** an issue is labelled `release-blocker` while the push's full
  profile runs
- **THEN** the push is refused when the profile has passed
