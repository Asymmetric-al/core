# Delta for Contribution Operations

## MODIFIED Requirements

### Requirement: Bulk Contribution Actions Use The Single-Action Contract

Receipt resend MUST be the only bulk contribution action, and each of its records MUST execute through the same Contribution Operations Core action contract used by the single receipt resend action.

Every clause in `openspec/contracts/contribution-operations.md#contract-4fb8c2eb863bd60fe990` MUST apply without exception.

#### Scenario: Staff runs bulk receipt resend

- GIVEN staff selects multiple contribution records
- WHEN they confirm a bulk receipt resend
- THEN one command on their own session records the batch and queues a receipt
  for each record it can resend
- AND the batch result records queued, skipped, and failed records with their
  reasons
- AND the screen reports the receipts as queued

#### Scenario: Staff sends the same confirmation again

- GIVEN a bulk receipt resend whose answer did not reach the screen
- WHEN staff send it again with the same confirmation
- THEN the command replays the batch or finishes it
- AND no receipt is queued a second time

#### Scenario: A high-risk bulk action runs

- GIVEN staff selects multiple contribution records for a high-risk action: a
  refund, a donor relink, or an amount, designation, or fund correction
- WHEN a request asks the batch API to run it
- THEN the server refuses it before any batch, record, or provider write
- AND staff can still make each change one gift at a time through the
  single-action path, which keeps its own capability, reason, and confirmation
  rules; a donor relink exists only before a gift is posted
