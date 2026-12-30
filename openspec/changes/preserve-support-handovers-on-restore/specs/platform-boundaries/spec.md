## ADDED Requirements

### Requirement: A restore preserves a confidential Support transfer

The one outside journal SHALL record a committed Support transfer once while enabled, using an opaque identity scoped to that organization and incarnation of the source. It MUST NOT disclose correspondence, people, conversation or case identifiers, or expose the existence of a case to ordinary readers. Replay MUST verify containment without creating or deleting care records, assuming a human identity or widening access.

#### Scenario: A backup would expose the conversation

- **GIVEN** an ordinary Support conversation subsequently transferred to Member Care
- **WHEN** the backup is isolated and replayed
- **THEN** a remaining public copy, missing or mismatched proof, skipped position or gap in coverage prevents completion and writer takeover
- **AND** donor stops and closures can still settle independently

#### Scenario: A later copy preserves the handover

- **GIVEN** an isolated copy with evidence through the final writer cut and independently confirmed current authority
- **WHEN** replay verifies the original sealed thread, withdrawn mail and current custody for the expected generation
- **THEN** it can finish without another transfer and the restored database can take over
- **AND** the previous receiver and a removed participant gain no access, ordinary Support retains only the neutral notice and another organization is unchanged

#### Scenario: Operators cancel a restore after custody changes

- **GIVEN** the isolated original writer still holds all decisions, a receiver was removed or a new transfer occurred after its last checkpoint, and replay has settled the other decisions
- **WHEN** custodians verify the original and explicitly resume it
- **THEN** it verifies the prior checkpoint, retained positions and present containment, advances the generation and publishes a new checkpoint without undoing any access change
- **AND** a candidate cleared before cancellation cannot take over, and a different writer, incomplete history or exposed conversation prevents resumption
