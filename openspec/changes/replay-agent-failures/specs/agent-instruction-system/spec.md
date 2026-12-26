## ADDED Requirements

### Requirement: Coding agent evaluations distinguish observation from reproduction

Core SHALL keep recurring failure cases editable, protect private history and compare agent behavior using consistent checks and isolated tasks.

#### Scenario: Evaluate an instruction change

- **WHEN** an operator requests a live comparison
- **THEN** the same task and checks apply to both environments
- **AND** recorded actions distinguish a repeated failure, recovery and a clean result
- **AND** historical observations alone cannot count as a live reproduction

#### Scenario: Live execution is unavailable

- **WHEN** a requested model or subscription is unavailable or execution cannot be verified
- **THEN** the evaluation reports the gap without substituting a provider or scoring an infrastructure failure as agent behavior

#### Scenario: Reuse the suite

- **WHEN** a maintainer checks the fixtures and scoring offline
- **THEN** no model, credentials or private conversations are required
- **AND** live trials can affect only synthetic task resources
