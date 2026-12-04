# Spec Delta

## Purpose

Define how Core checks important behavior against its accepted requirements
with executable laws: where a law gets its authority, how its expected result
stays independent of the code it judges, how the checks run for one coding
agent or many, what their results establish, and how their guidance stays tied
to the installed tool.

## ADDED Requirements

### Requirement: Oracle Laws Cite Accepted Authority

Every oracle law SHALL name where its promise is written: an accepted OpenSpec
requirement, a contract section an accepted requirement binds, an accepted
ADR, or an owner decision with the place it is recorded. A citation of a
document SHALL quote the clause it relies on, and a repository check MUST fail
when the cited source is missing, is only proposed, or no longer contains the
quoted clause. Each law SHALL also state what it does not establish.

#### Scenario: A law cites a requirement that only an active change proposes

- **GIVEN** an oracle law whose authority names a file under `openspec/changes/`
- **WHEN** the oracle structure check runs
- **THEN** the check fails and names the law and the citation

#### Scenario: An accepted requirement is reworded after a law was written

- **GIVEN** a law quotes a clause of an accepted requirement
- **WHEN** an archived change rewrites that clause
- **THEN** the oracle structure check fails and names the law, so the change that rewrites the clause must revisit the law

#### Scenario: Cited text changes around the quoted clause

- **GIVEN** a pull request edits a requirement, contract section or ADR that a law cites, and the quoted clause still stands
- **WHEN** the oracle structure check runs for that pull request
- **THEN** it lists the law and the changed source for the reviewer, who confirms the law still reads the text correctly

#### Scenario: Current behavior has no stated authority

- **GIVEN** production code does something that no accepted requirement, bound contract section, accepted ADR or owner decision states
- **WHEN** an oracle is written for that code
- **THEN** the behavior is recorded as a limit or an owner question and no law asserts it

#### Scenario: Two accepted texts disagree

- **GIVEN** two accepted sources state different rules for one behavior
- **WHEN** an oracle is written for that behavior
- **THEN** no law asserts either rule, and the disagreement is recorded for the owner

### Requirement: Expected Results Are Reasoned Independently Of The Code They Judge

An oracle's expected result SHALL be worked out from the requirement by a
model that does not import, call or copy the classifier, comparator,
transition or calculation it judges. Independence is a property of how the
expected result is reasoned and calculated, not of who wrote it: a separate
author is neither required nor sufficient. Each law SHALL carry a calibration
that shows its check rejects a wrong answer.

#### Scenario: One agent writes both the oracle and the code

- **GIVEN** a single agent derives a model from the requirement and writes the production change
- **WHEN** the model shares no semantic machinery with the code and a calibration shows the check rejects a wrong answer
- **THEN** the oracle counts as an independent judge

#### Scenario: A separate agent copies the implementation

- **GIVEN** a different agent writes a model that restates the production algorithm
- **WHEN** the oracle is reviewed
- **THEN** it is rejected as tautological even though a different author wrote it

### Requirement: Oracle Checks Run With The Repository's Own Commands

The oracle checks SHALL run through scripts declared in the root
`package.json` with the repository's installed tools. They MUST NOT require a
software factory, an orchestrator, a named agent role, a dashboard or a
particular AI vendor. A factory or orchestrator MAY call the same commands.

#### Scenario: A single agent works in a fresh checkout

- **GIVEN** a checkout with dependencies installed and no factory service
- **WHEN** the agent runs the oracle commands
- **THEN** the laws, the gap check and the structure check run and report with no other service

### Requirement: Routine Oracle Runs Are Deterministic And Replayable

The routine run that required CI executes SHALL use fixed seeds, so the same
commit gives the same result. A failing law MUST print the law, its authority,
the smallest failing input found and a command that replays it. Exploration
with fresh random seeds SHALL be a separate, named mode.

#### Scenario: A law fails in the routine run

- **WHEN** production breaks a law on a fixed-seed input
- **THEN** the run fails with the law's statement, its authority, the reduced input and a replay command that reproduces the failure on the same commit

#### Scenario: Exploration finds a new counterexample

- **GIVEN** an exploration run with a random seed
- **WHEN** it finds an input that breaks a law
- **THEN** the input is kept as a named fixed case of that oracle before or with the repair

### Requirement: Gap Results Gate On Outcomes, Not Exit Status

The gap gate SHALL decide from the gap check's recorded results. It MUST fail
when the run did not complete, when a law fails on unchanged code, when an
oracle file or an owned source the workspace declares was not judged, or when
a change no law notices is not listed in the owning oracle's ledger of open gaps
with the outcome observed. Each ledger entry SHALL carry a class and a reason,
and an entry that no longer matches an open gap MUST fail the gate.

#### Scenario: The gap check exits zero with unnoticed changes

- **GIVEN** the gap check completes and reports changes that no law notices
- **WHEN** one of them is not in the ledger
- **THEN** the gate fails and prints that change with its rerun command

#### Scenario: A law fails on unchanged code

- **WHEN** the gap check's baseline reports a failing law
- **THEN** the gate fails, whatever the tool's exit status

#### Scenario: A ledger entry is stale

- **GIVEN** a ledger entry for a change that a law now notices
- **WHEN** the gate runs
- **THEN** it fails until the entry is removed

#### Scenario: An owned source is left out of the run

- **GIVEN** an oracle declares that it owns a function in a source file
- **WHEN** the gap run judged no change in that file
- **THEN** the gate fails and names the file

#### Scenario: A listed gap changes its outcome

- **GIVEN** a ledger entry recorded as a surviving change
- **WHEN** the same change now crashes production or fails setup
- **THEN** the gate fails until the entry is reviewed

### Requirement: Oracle Files Are Compiled, Linted And Kept Apart From Other Suites

Oracle files SHALL be compiled by a typecheck gate and linted with the oracle
rules in required CI. They SHALL register tests only as oracle properties, and
the unit and acceptance suites MUST NOT collect them.

#### Scenario: An ordinary unit test is added to an oracle file

- **WHEN** an oracle file registers a plain test or a raw property campaign
- **THEN** lint fails on that file

#### Scenario: The unit suite runs

- **WHEN** required CI runs the unit suite
- **THEN** no oracle file is collected by it

### Requirement: An Expectation Changes Only With Authority

An acceptance expectation or an oracle law SHALL change only when its
requirement changed through the decision process, when it is shown to
contradict its requirement, or when an authorized change replaces what it
pins. The change MUST state its reason and keep a check at least as strong. A
contributor MUST NOT weaken, skip or quarantine one to make their own change
pass. This rule SHALL hold for any contributor, with or without a factory.

#### Scenario: An agent finds a wrong expectation outside any factory

- **GIVEN** an expectation that contradicts its governing requirement
- **WHEN** an ordinary coding agent corrects it
- **THEN** the correction states the requirement and the contradiction, keeps a check at least as strong, and is named in the handback for review

#### Scenario: A change fails an oracle

- **WHEN** a production change breaks a law
- **THEN** the contributor diagnoses whether the code, the model, the observation, the comparison or the requirement is wrong, and does not edit the law to pass

### Requirement: Installed Oracle Guidance Matches The Installed Release

Agents SHALL read the oracle skills and documents that ship inside the
installed package. The repository's oracle skill SHALL point at those files,
and a repository check MUST fail when the skills it names differ from the
ones the installed release ships or when the installed release differs from
the pinned one.

#### Scenario: The package is upgraded without its guidance

- **GIVEN** the pinned oracle package version changes
- **WHEN** the installed release ships a skill the repository's oracle skill does not name
- **THEN** the repository check fails and names the skill

#### Scenario: A checkout has no installed packages

- **GIVEN** a fresh worktree without `node_modules`
- **WHEN** an agent follows the repository's oracle skill
- **THEN** the skill tells it to install with the frozen lockfile before reading the installed guidance
