## ADDED Requirements

### Requirement: Function grant records follow the work package

A pull request adding, replacing or dropping a database function SHALL record its migration and exact EXECUTE grantees in one work-package Markdown fragment under `docs/security/function-execute-grants/`. Its name SHALL use the issue and work-package slug. Each row SHALL identify the function and its DEFINER or INVOKER security mode.

#### Scenario: Two work packages change functions

- **WHEN** two pull requests add or change functions
- **THEN** each creates its own fragment with a section heading, a migration explanation and a table headed Function, Security, EXECUTE grantees (exact)
- **AND** re-dating a migration keeps the fragment name stable

#### Scenario: An existing standing grant changes

- **WHEN** a migration changes the permissions of a function in the standing Contract table
- **THEN** its row in that table reflects the new standing grant and the fragment records the migration

#### Scenario: A fragment is incomplete

- **WHEN** a fragment lacks the required filename, heading, table, security mode or grantees
- **THEN** documentation validation identifies the fragment and the missing information
