# Delta for Platform Boundaries

## ADDED Requirements

### Requirement: Books Of Record Are One Choice Per Legal Entity

Each Legal Entity MUST have its accounting books in exactly one state: not managed in Core, External (one QuickBooks Online company or Xero organization) or Native (Core's own ledger). Outside Native books Core MUST NOT act as a general ledger, close system or payables ledger. No state of the books MAY stop, delay or change a gift, a receipt, a support balance or a donor's access.

#### Scenario: Two entities of one organization choose differently

- **WHEN** one Legal Entity of a tenant keeps Native books and another uses
  QuickBooks Online
- **THEN** Core's ledger has authority over the books of the first entity only
- **AND** QuickBooks Online keeps its authority over the books of the second

#### Scenario: Books are broken

- **WHEN** an entity's books are closed, on hold, failing or absent
- **THEN** a donor can still give, be refunded and get a receipt
- **AND** the missionary's support balance still updates
