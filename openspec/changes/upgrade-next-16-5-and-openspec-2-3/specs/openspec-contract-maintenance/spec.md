## ADDED Requirements

### Requirement: Lifecycle guidance follows the operation and its evidence

Core SHALL distinguish the lifecycle of an assigned implementation slice from that of its parent change. Project actions SHALL supply stage-specific instructions to the agent. Independent review and archive eligibility SHALL continue to use their governing evidence.

#### Scenario: An agent resumes a task slice

- **WHEN** an agent starts or resumes applying a named slice within an active change
- **THEN** it reconciles current artifacts, governing contracts and the assigned scope
- **AND** its handoff identifies the verified work and outstanding tasks

#### Scenario: A reviewer inspects implementation context

- **WHEN** independent verification reads implementation instructions
- **THEN** it treats implementation actions as context
- **AND** it preserves the implementation files and task state

#### Scenario: A closing workflow considers archive

- **WHEN** an agent considers archiving an implemented change
- **THEN** it checks evidence for the entire change, including acceptance and merge
- **AND** outstanding gates keep the change active
- **AND** an archive record identifies the disposition supported by the evidence
