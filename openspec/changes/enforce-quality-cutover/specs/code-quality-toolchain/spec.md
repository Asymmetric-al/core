## ADDED Requirements

### Requirement: Effective runtime identity

The repository SHALL verify the running Bun and Node versions before installation in managed setup and SHALL verify the executable identities of both compilers used for type checks.

#### Scenario: A shim selects an older tool

- **WHEN** a declared pin is correct but a command resolves to the wrong runtime or compiler
- **THEN** the corresponding check fails and identifies the mismatch

### Requirement: Reviewed changes to exceptions

The quality checks SHALL reject unauthorized suppression inputs and compare protected UI and ordinary comment allowances against the target history in required checks.

#### Scenario: A patch replaces a legacy comment

- **WHEN** a developer removes an ordinary source comment and adds different prose in the same file without increasing the count
- **THEN** the comment check rejects the new prose even if the patch also updates the baseline

#### Scenario: A patch expands a UI allowance

- **WHEN** a patch increases the permitted violations for a file and rule or introduces a new entry
- **THEN** the UI comparison rejects that increase independently of totals elsewhere

#### Scenario: The requested comparison is missing

- **WHEN** a required comparison cannot resolve its base revision
- **THEN** verification fails with a diagnostic

### Requirement: Central test coverage

The repository SHALL classify TypeScript sources by exact program membership, compile active central test roots and apply browser rules to the performance specs.

#### Scenario: A browser fixture regresses

- **WHEN** a compiled browser fixture has a type error or a performance spec violates a Playwright rule
- **THEN** the corresponding type or lint check fails

### Requirement: Explicit and safe edit feedback

The repository SHALL provide the same explicit verification path to developers and agents, report unavailable or excluded targets, and preserve partially staged changes during repairs.

#### Scenario: A client does not deliver an edit hook

- **WHEN** an editor makes a change without reporting lint results
- **THEN** the developer can run the documented checks on the file and see any failure before submitting it

#### Scenario: An automated repair could change behavior

- **WHEN** an otherwise valid repair command encounters a rule requiring a change to program behavior
- **THEN** it preserves that code for review

### Requirement: Unit test network isolation

The unit harness SHALL refuse unexpected external service requests and distinguish intentionally authorized local test servers from external integrations.

#### Scenario: A test ignores a failed network request

- **WHEN** a unit test catches an unexpected network failure
- **THEN** the harness still reports the unexpected request and fails the test
