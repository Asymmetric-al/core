# Spec Delta

## Purpose

Allow Core to test delivery improvements without losing visible waiting time,
per-revision evidence or the protections required for commercial release.

## ADDED Requirements

### Requirement: Recover submitted work without duplicate actions

The delivery coordinator SHALL account for active, blocked and waiting
changes. A snapshot MUST distinguish running checks, queue membership and
incomplete evidence and MUST NOT mutate GitHub or grant merge clearance.

#### Scenario: The queue exceeds the pilot limit

- **WHEN** existing admissions exceed the active target
- **THEN** the coordinator preserves the queue and holds further starts
- **AND** the original ready time remains visible through repairs

#### Scenario: Evidence belongs to another event

- **WHEN** a named check is missing, ambiguous or from another revision, application or event
- **THEN** its apparent success cannot clear that requirement

### Requirement: Retain database evidence in faster runs

Every measured call SHALL retain the query evidence consumed by the giving
report assertions. A comparison MUST account for every assigned program
test on isolated databases before any blocking assignment changes.

#### Scenario: A preceding query emits a late explanation

- **WHEN** the current call lacks the expected nested evidence
- **THEN** a message left over from an earlier call cannot satisfy its assertions

#### Scenario: A group comparison loses work

- **WHEN** an expected file or test is missing or duplicated, or a result changes
- **THEN** the discrepancy prevents promotion of the candidate schedule

### Requirement: Evaluate additional verification independently

Browser trials SHALL report applicable evidence separately from required
results. Compiler trials MUST retain coverage of central tests. Independent
review and resolution of material findings SHALL remain in force.

#### Scenario: A relevant keyboard example is outside ordinary smoke tests

- **WHEN** a submitted or combined change affects a mapped example
- **THEN** the browser trial includes the example and reports unexpected missing execution

#### Scenario: No workspace owns a changed central test

- **WHEN** the affected workspace query omits the central compiler
- **THEN** a successful workspace-only run cannot substitute for the required root check

#### Scenario: An automated reviewer is silent

- **WHEN** an optional service supplies no usable findings
- **THEN** the independent reader still evaluates the change and records unresolved risks
