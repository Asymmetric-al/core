# Platform Principles And Decision Criteria

## Purpose

Provide durable **decision criteria** for product-facing and cross-cutting
engineering choices. This spec is the “when in doubt” layer for intent.

Day-to-day tooling, lint rules, and stack-specific procedures remain in
`AGENTS.md`, `docs/ai/rules/*`, and canonical skills under `docs/ai/skills/*`.

## Requirements

### Requirement: Safety And Permission Correctness Over Convenience

When priorities conflict, the platform MUST apply one canonical priority ladder: tenant safety and permission correctness first; financial and operational truth second, with donation-flow integrity as its sharpest product instance; donor-facing clarity and trust third; and convenience last.

Every clause in `openspec/contracts/platform-principles.md#contract-8b6afaacb2f5eb889ed5` MUST apply without exception.

#### Scenario: A shortcut would make development faster but weaken safety

- GIVEN an implementation shortcut would avoid stricter permission checks,
  weaken role isolation, or blur who is allowed to see or do something
- WHEN an agent compares that shortcut with a safer path
- THEN the agent chooses the safer path even if it is slower to implement
- AND they treat convenience as subordinate to tenant safety and permission
  correctness

#### Scenario: Two specs appear to give different priority orderings

- GIVEN two requirements seem to rank safety, money truth, donor experience, or
  convenience differently
- WHEN an agent must resolve the conflict
- THEN they apply this canonical ladder as the tie-breaker
- AND they propose an OpenSpec update for the spec whose wording caused the
  apparent conflict

### Requirement: Operational Truth And Money Integrity

The platform MUST preserve financial and operational truth across gifts, designations, recurring state, refunds, receipts, statements, donor linkage, fund ownership, missionary visibility, and administrative visibility.

Every clause in `openspec/contracts/platform-principles.md#contract-73df5470eb4a82a7423e` MUST apply without exception.

#### Scenario: A change would help one user group but weaken money truth

- GIVEN a proposed change would make a workflow easier for one audience
- WHEN it would also make donations, designations, refunds, recurring state, or
  receipt behavior less accurate or less unambiguous
- THEN the agent rejects the convenience or redesigns it so operational truth
  stays correct
- AND they do not ship a path that leaves money state open to interpretation

### Requirement: Administrative Foundation With Surface-Appropriate Simplicity

Admin and operational truth are foundational to the platform.

Every clause in `openspec/contracts/platform-principles.md#contract-ac1c0c1f13e002605c3e` MUST apply without exception.

#### Scenario: A feature would give admins more power but make downstream surfaces too deep

- GIVEN a proposed capability benefits staff operations
- WHEN exposing the same depth in donor or missionary experiences would make
  those surfaces feel staff-like, confusing, or overloaded
- THEN the agent keeps the operational depth in the staff layer
- AND they expose only the focused downstream behavior needed by the donor or
  missionary experience

#### Scenario: A misread of admin-first judgment would weaken donor clarity

- GIVEN an agent is tempted to mirror staff complexity in a donor-facing or
  missionary-facing path for the sake of parity
- WHEN that parity would make the narrower experience harder to understand
- THEN they protect donor clarity and missionary focus instead of copying staff
  depth
- AND they do not treat this requirement as permission to make every surface
  equally powerful

### Requirement: Donor Trust Through Honest States And Clear Handoffs

Donor trust MUST be protected through honest and prompt money states, obvious
immediate failure states when known, clear identity and permission handling,
and very clear handoffs between steps and surfaces.

The platform SHALL not soften, hide, or cosmetically blur real payment or
identity state when doing so would make the experience feel safer than it
actually is.

#### Scenario: A payment or identity flow might hide the real state

- GIVEN a flow could conceal a failure, delay, permission issue, or incomplete
  payment state behind reassuring language or vague UI
- WHEN an agent decides how to present that state
- THEN they show the real state clearly, with the next action or handoff made
  explicit
- AND they do not mask uncertainty in ways that would weaken donor trust

### Requirement: System Behavior Over Repeated Manual Glue Work

The platform MUST prefer turning repeated manual work into clear system
behavior whenever doing so improves trust, consistency, and cross-surface
clarity without weakening safety.

The platform SHALL reduce clicks, reduce manual glue work, and make the next
action easy to find and easy to complete. An agent MUST not accept repeated
human reconciliation as the normal answer when a durable system behavior is the
better product direction.

#### Scenario: A repeated manual action could be absorbed into system behavior

- GIVEN staff, donors, or missionaries repeatedly perform the same corrective,
  linking, or follow-up action by hand
- WHEN the platform could absorb that repetition into a durable and safe system
  behavior
- THEN the agent favors the system behavior over continued human glue work
- AND they use manual repetition only when safety or explicit review truly
  requires it

### Requirement: Clarity, Accessibility, And Perceived Speed Over Decorative Richness

The platform MUST favor clarity, accessibility, and perceived speed when visual
richness conflicts with any of them.

User joy and ease matter, but decorative richness SHALL remain subordinate to
clarity, accessibility, and perceived speed.

The next action SHALL be easy to find and easy to complete. A richer
interaction MUST not be preferred if it makes the product slower, harder to
understand, less accessible, or less obviously actionable.

#### Scenario: A rich interaction would reduce clarity or speed

- GIVEN a visually attractive interaction would add motion, density, or visual
  complexity
- WHEN that interaction would slow the product down, reduce accessibility, or
  make the next action less obvious
- THEN the agent chooses the clearer, faster, and more accessible direction
- AND they treat decorative richness as subordinate to usable product flow

### Requirement: Shared Language, Shared Behavior, And Cross-Surface Coherence

Shared language and shared behavior across the platform MUST matter as much as local optimization.

Every clause in `openspec/contracts/platform-principles.md#contract-47b3120d0359f1804537` MUST apply without exception.

#### Scenario: The same concept appears across more than one surface

- GIVEN the same concept appears in multiple surfaces
- WHEN an agent considers using different names, state rules, or behaviors for
  local optimization
- THEN they preserve shared language and shared behavior unless there is a
  clear, product-valid reason not to
- AND they bias toward one coherent platform rather than many locally optimized
  experiences

### Requirement: Product-Level Definition Of Done

A feature MUST NOT be considered done merely because it is technically
functional. At the product level, it is not done if it still feels clunky,
confusing, fragile, inconsistent across surfaces, unclear in error states, or
untrustworthy in money or identity flows.

A feature SHALL be treated as incomplete when it works in isolation but still
feels fragmented, unlike the rest of the platform, or too dependent on user
guesswork to complete confidently.

#### Scenario: A feature technically works but still feels fragmented

- GIVEN a feature passes technical checks and can be used end to end
- WHEN it still feels unlike the rest of the platform, fragile in error states,
  confusing in money or identity behavior, or inconsistent across surfaces
- THEN the agent treats it as product-incomplete rather than finished
- AND they continue refining until the experience is trustworthy, coherent, and
  usable as part of one platform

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
