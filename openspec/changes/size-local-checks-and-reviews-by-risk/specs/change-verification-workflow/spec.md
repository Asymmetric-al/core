# Spec Delta

## ADDED Requirements

### Requirement: Local Checks Before A Handback Are Sized By The Change

An agent or developer SHALL run, before a handback or a push, the checks its
own change calls for and the fast preflight profile, and SHALL NOT be required
to run a whole suite locally. The rule sizes what is re-run. It MUST NOT be
read as permission to leave a change without a test, to skip a failing or
touched test, or to bypass a hook.

#### Scenario: A helper changes and a unit test names it

- **WHEN** a change edits a file that a test file names by its path, or by
  the end of its path that tells it apart from every other file, with or
  without its extension
- **THEN** that test file is among the checks run before the handback

#### Scenario: A change is not yet committed

- **WHEN** a file is edited or added and not yet committed
- **THEN** the search for the test files that name it covers it

#### Scenario: A manifest, a dot-file or a file with a common name changes

- **WHEN** a change edits a manifest, a dot-file or a file whose name many
  files share
- **THEN** the search does not return the whole suite
- **AND** for a manifest the tests that guard it are among the checks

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

Required CI SHALL run the whole unit and acceptance suites, the migration job
and the browser smoke on every push to a pull request, and the build of the
apps the change calls for, and a pull request SHALL be ready only when the
required checks are green on its exact head. A step that runs after an
earlier failure MUST NOT turn its job green and MUST NOT run after the setup
it needs failed.

#### Scenario: One suite of the stack job fails

- **WHEN** one test step of the Local Supabase Stack job fails
- **THEN** every other test step of that job still runs in the same run
- **AND** the job fails

#### Scenario: The stack does not start

- **WHEN** the stack's start step, or a step before it, fails
- **THEN** every test step of that job is skipped
- **AND** the job fails without any step waiting out a time limit

#### Scenario: Setup that test steps need fails after the stack started

- **WHEN** a setup step that test steps need fails after the stack or a
  server started
- **THEN** the test steps that need it are skipped
- **AND** the job fails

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
  isolation or row security, a migration, `docs/security/**`, a path that
  runs with production secrets or write permission, a path that decides what
  a required check or the local gate runs or who must review, or a test or a
  test helper that guards any of these
- **THEN** it gets an independent review and an adversarial read on its first
  head, one fix round, and a confirmation that checks each named fix and
  attacks the fix round's new code

#### Scenario: A pull request changes only tests

- **WHEN** a pull request changes only test files or test helpers
- **AND** those guard a high-risk area
- **THEN** it gets the review of the high class

#### Scenario: A new file of a high-risk kind is not on a list

- **WHEN** a diff touches a file that can do what a high-risk path does and
  that no list names
- **THEN** it gets the review of the high class

#### Scenario: A pull request changes only documents or CI scripts

- **WHEN** a pull request changes documents and nothing under
  `docs/security/**`, or CI scripts and workflow files in no high-risk area
- **THEN** one independent review is enough

#### Scenario: A pull request changes the rule that sizes reviews

- **WHEN** a pull request changes the classes of review or the list of
  high-risk areas
- **THEN** it gets the review of the high class, although it changes only a
  document

### Requirement: A Release Is Cut From A Commit That Does Not Move

A production release SHALL be cut from a chosen commit of `develop` through a
pull request whose head branch stays at that commit. The release command SHALL
refuse unless the checks `production` requires are green on that exact commit,
and the full local preflight profile SHALL run once per release, in the
release command, before the push.

#### Scenario: Merges continue during a release

- **WHEN** a release's source pull request is open
- **THEN** a merge into `develop` does not move the release's head or restart
  its checks

#### Scenario: A required check is not green on the commit

- **WHEN** a required check is missing, queued, running, cancelled, skipped
  or neutral on the pull request's own runs, or a check of a required name is
  unfinished, failed or cancelled anywhere on the commit
- **THEN** the release command refuses before the push

#### Scenario: The commit has no single pull request

- **WHEN** no open pull request into `production` has the commit as its
  head, or the release branch has another open pull request
- **THEN** the release command refuses before the push and names them

#### Scenario: No pre-push hook runs for the release's push

- **WHEN** the release checkout has no pre-push hook, or its hooks are off
- **THEN** the release command has still run the full profile once before
  the push

#### Scenario: The hook meets the command's own push

- **WHEN** the release command pushes the commit its full profile passed on
- **THEN** the pre-push hook does not run the profile a second time
- **AND** every other push to any branch runs what it ran before

#### Scenario: The commit, the pull request or its runs change during the release

- **WHEN** the checkout leaves the checked commit, or the pull request or its
  runs change between the command's read and the hook's last read
- **THEN** the push is refused

#### Scenario: A release blocker is labelled while the profile runs

- **WHEN** an issue is labelled `release-blocker` while the push's full
  profile runs
- **THEN** the push is refused when the profile has passed
