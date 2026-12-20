# Delta for Contribution Operations

## MODIFIED Requirements

### Requirement: Bulk Contribution Actions Use The Single-Action Contract

Receipt resend MUST be the only bulk contribution action, and each of its records MUST execute through the same Contribution Operations Core action contract used by the single receipt resend action.

Every clause in `openspec/contracts/contribution-operations.md#contract-6da604211a63ce6eb4d1` MUST apply without exception.

#### Scenario: Staff runs bulk receipt resend

- GIVEN staff selects multiple contribution records
- WHEN they run a bulk receipt resend
- THEN each record is planned through the bulk preview model
- AND each executed item calls the shared Contribution Operations Core action
  contract
- AND the batch result records success, skipped, failed, audit, and task
  outcomes

#### Scenario: A high-risk bulk action runs

- GIVEN staff selects multiple contribution records for a high-risk action: a
  refund, a donor relink, or an amount, designation, or fund correction
- WHEN a request asks the batch API to run it
- THEN the server refuses it before any batch, record, or provider write
- AND staff can still make each change one gift at a time through the
  single-action path, which keeps its own capability, reason, and confirmation
  rules; a donor relink exists only before a gift is posted

#### Scenario: Processing reaches a stored batch of another action

- GIVEN a batch of another action was stored before receipt resend became the
  only bulk action
- WHEN processing reaches that batch
- THEN no record changes and no provider is called
- AND the batch closes with each open item ended by the reason the batch API
  gave that operation before
- AND a follow-up task opens for an item only where that operation opened one
  before
