## ADDED Requirements

### Requirement: Give ministries a strong default

Core SHALL give organizations a good default way to work. Offer configuration when legitimate operations differ and the platform cannot reasonably determine the right behavior. A legacy habit or personal preference alone does not justify a setting.

#### Scenario: Two organizations need different release schedules

- **WHEN** organizations have different accounting release policies that Core cannot infer
- **THEN** support the permitted policy choices with a sensible default
- **AND** preserve the approval and reconciliation requirements for each

#### Scenario: A user wants to choose the receipt jurisdiction

- **WHEN** the verified issuer determines the applicable jurisdiction
- **THEN** use that fact and exclude a preference that could contradict it

### Requirement: Evaluate ministry needs within the roadmap

A single ministry can reveal a meaningful problem. Decisions MUST weigh severity, mission fit, potential benefit across ministries and lifetime support cost. Prefer a reusable solution. Neither request volume nor revenue alone sets priority. For fixes and features, consult the whole roadmap, owning phase, dependencies, specification and accepted decisions. Surface gaps for an owner decision before expanding scope.

#### Scenario: One organization needs better evidence during migration

- **WHEN** a ministry reports missing required import evidence and requests a bespoke dashboard
- **THEN** treat missing evidence in an existing import as a Phase 30 (Imports & Migration Tools) defect once confirmed
- **AND** assess the underlying reporting need against Phase 33 (Reporting & BI / Report Studio) and existing capabilities separately
- **AND** the request alone changes neither scope nor delivery order

### Requirement: Deliver complete independently planned capabilities

Each independently planned capability MUST meet its agreed scope, dependencies, tests, product quality and release requirements before it ships. A temporary substitute or unilateral reduction cannot satisfy that commitment. A complete capability may ship before the rest of its phase when the plan permits. Fix defects in existing behavior promptly without waiting for the next capability.

#### Scenario: Standard reporting precedes the custom builder

- **WHEN** the complete planned standard report library is ready and its gates pass
- **THEN** it can ship before the separately planned custom report builder
- **AND** omitting required reports to meet a date would require an explicit change of scope

### Requirement: Retain control while reusing proven capabilities

Core MUST retain control of business rules, data and critical product decisions. Where the owner leaves a choice, prefer reuse, extension, proven open source, a specialized service or a custom build, in that flexible order. Weigh lifetime cost, upkeep, security, privacy, reliability, performance, dependence and strategic value. Build when requirements or a meaningful advantage warrant it.

#### Scenario: A specialized service can deliver messages

- **WHEN** a service can handle delivery reliably at lower lifetime cost within the approved boundaries
- **THEN** it may handle delivery while Core controls eligibility, consent and records
- **AND** a cheap initial implementation cannot justify surrendering that control

### Requirement: Preserve future options within the agreed task

Decisions MUST consider the full roadmap and the later uses that affect today's work. Lay foundations now where a confirmed requirement would otherwise face irreversible choices, lost information or substantial rework. Defer speculative abstractions and future features. Keep delivery tied to the current outcome and completion criteria.

#### Scenario: Later accounting needs facts captured now

- **WHEN** converting a gift would lose the original currency or attribution needed downstream
- **THEN** preserve those facts at capture
- **AND** leave later accounting workflows to their owning phase

### Requirement: Respect attention and make outcomes easy to verify

Core SHALL automate routine work and keep successful background activity quiet and verifiable. Confirm user actions immediately with the true state. Route actionable exceptions with a next step and alert the responsible person immediately for critical problems. Keep informational results available in reports or dashboards. Preserve required notices, warnings, approvals and organization choices.

#### Scenario: A background batch finishes with exceptions

- **WHEN** most items succeed and an exception requires staff action
- **THEN** make the successes inspectable without interrupting staff for each one
- **AND** direct the exception to someone who can resolve it, immediately for a critical problem

#### Scenario: A donor starts a payment that is still pending

- **WHEN** the donor submits a gift and settlement remains unknown
- **THEN** confirm submission and show the pending state immediately
- **AND** preserve required subsequent messages

### Requirement: Strengthen relationships and preserve human judgment

Core MUST protect human dignity and reserve judgments about relationships for people, even at a cost to short-term fundraising. Give people trustworthy context for thoughtful action. A person's financial contribution cannot determine their worth. Distinguish observations from inferences about motives and relationships.

#### Scenario: A supporter gives less and has no recent logged contact

- **WHEN** authorized users review the relationship
- **THEN** show the recorded history and relevant commitments
- **AND** infer neither neglect from missing entries nor the reason for changed giving
- **AND** leave the personal response to the user within consent and communication rules
