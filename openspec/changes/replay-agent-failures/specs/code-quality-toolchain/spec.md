## ADDED Requirements

### Requirement: Scoped repair reports the final file state

The explicit scoped fixer SHALL return success only when the resulting files pass both its lint and format checks. It SHALL retain the existing limits on automatic repairs and preserve staged selections.

#### Scenario: Formatting introduces a new spacing finding

- **WHEN** the formatter wraps an expression and exposes a mechanically fixable spacing finding on an unstaged file
- **THEN** the command applies a bounded second audited repair and verifies the final format
- **AND** a remaining finding prevents a successful exit

#### Scenario: A repair creates a partially staged file

- **WHEN** an initial repair changes a working file that already has staged content
- **THEN** the subsequent lint pass checks the result without writing across the staging boundary
- **AND** the staged version remains unchanged
