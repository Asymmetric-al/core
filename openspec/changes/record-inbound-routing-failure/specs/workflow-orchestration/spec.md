## ADDED Requirements

### Requirement: Support Hub routing exhaustion and recovery

The inbound worker MUST record a terminal routing failure once for the owning tenant and dispatch, preserve successful retrieval and delivery, and allow authorized tenant staff to request a replay. Only safe identifiers and machine codes may describe the failure in staff summaries and audit history.

#### Scenario: Routing recovers during automatic retries

- **WHEN** a transient routing error is followed by successful routing
- **THEN** one Support Hub message is linked and no terminal failure is recorded

#### Scenario: Routing exhausts automatic retries

- **GIVEN** an active tenant's email with an available body and no linked message or pending routing review
- **WHEN** routing fails on the final attempt and the failure callback is delivered more than once
- **THEN** the matching workflow summary shows a failed run and one tenant audit entry records the failure
- **AND** body, attachments and the actual dispatch outcome are preserved
- **AND** an outstanding handoff acknowledgement does not hide the routing failure

#### Scenario: The organization is suspended before the callback

- **WHEN** the current routing attempt exhausts retries and the tenant is suspended before the worker records the outcome
- **THEN** the email becomes eligible for recovery after reactivation
- **AND** a superseded attempt cannot release the current dispatch

#### Scenario: A delivery already exists

- **WHEN** a late failure or replay finds a linked or previously inserted message
- **THEN** the existing delivery wins and any missing link is recovered without duplicating the message

#### Scenario: Staff request a routing retry

- **WHEN** authorized staff request recovery for an unresolved failure in their active tenant
- **THEN** the product audits the actor and queues the email once for claimed recovery
- **AND** repeat requests and delayed callbacks cannot undo the recovery
- **AND** a foreign tenant or unauthorized caller cannot inspect or change the failure
- **AND** a delayed request for an earlier dispatch cannot consume a later failure
- **AND** replay of a fully retrieved message needs no provider key
