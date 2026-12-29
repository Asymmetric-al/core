## ADDED Requirements

### Requirement: Give every confirmed defect immediate attention

Coding agents SHALL confirm defects against agreed behavior, the roadmap and owning spec. Critical defects interrupt work immediately. High-impact fixes precede new features. Address moderate defects at the earliest opportunity, in parallel where possible, and minor defects promptly. Severity governs interruption. During authorized implementation start even unrelated, noncritical fixes immediately, keeping them separately reviewable. Preserve verification and release controls.

#### Scenario: Reporting work reveals a critical money error

- **WHEN** the agent confirms that a defect can misattribute gifts
- **THEN** interrupt planned feature work, pursue the correction within authority and verify it against the owning contract
- **AND** retain normal review and release gates

#### Scenario: A review finds a defect outside its authority

- **WHEN** a read-only review, explicit scope restriction or role boundary precludes a fix
- **THEN** report the evidence, impact and required action promptly
- **AND** neither edit nor delegate around that restriction

### Requirement: Challenge improvements before offering follow-up

Agents MUST distinguish confirmed defects from enhancements beyond the agreed outcome. Try to disprove an improvement using the roadmap, owning spec, existing capabilities, evidence of impact, simpler alternatives, cost and risk. Drop speculative suggestions and minor preferences. Clearly highlight each meaningful survivor, who benefits, evidence, strongest objection and why it still matters. Offer a separate agent immediately and keep the original task moving.

#### Scenario: Extra reads look inefficient

- **WHEN** duplicate reads are suspected and no requirement is known to fail
- **THEN** check their actual impact against a simpler alternative before recommending work
- **AND** discard the suggestion if the claimed benefit does not hold up

#### Scenario: A verified improvement is deferred

- **WHEN** a worthwhile improvement is deferred after the offer or a separate agent cannot start
- **THEN** check GitHub for existing coverage and record the opportunity in the appropriate issue or open one if missing, within authorization
- **AND** if filing is blocked, report the specific blocker and evidence ready to file
- **AND** an offer, a finding or an issue grants no implementation or policy approval

### Requirement: Own independent defect repairs through verification

During authorized implementation, agents MUST automatically delegate a confirmed unrelated defect in a separate worktree when parallel work is safe and an eligible agent is available. Supply the evidence, reproduction and scope. Continue the original task unless impact requires interruption. If delegation is unsafe, unavailable or fails, handle the repair directly within authority. The original agent remains responsible for verifying the fix, regression coverage and reporting the result.

#### Scenario: Saved sorting resets during unrelated reporting work

- **WHEN** a minor regression is reproduced, independent work is safe and an eligible agent is available
- **THEN** start the separate repair now without asking for another routine approval
- **AND** verify the correction and regression test before reporting completion

#### Scenario: Independent repair cannot proceed

- **WHEN** no eligible agent is available or the handoff fails
- **THEN** the original agent takes the authorized fix through verification
- **AND** neither an issue nor a handoff alone completes the repair
