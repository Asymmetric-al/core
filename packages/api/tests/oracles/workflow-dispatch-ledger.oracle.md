# Workflow dispatch ledger

## What this oracle owns

Core records intent before it calls the executor. It reuses the tenant's durable request, sends its identifier envelope, and records acceptance. The recovery scan can finish the same handoff after an immediate send fails. The entry points are `requestWorkflowDispatch`, `createOrReuseDispatchRequest`, `dispatchLedgerRequest` and `runDispatchRecoveryScan`. The send paths also exercise the private `recordDispatchOutcome`.

## The contract at a glance

```text
request(A, key, refuse)       → durable request for A still exists
request(B, key, accept)       → distinct request for B records delivery
scan(all due, accept)         → A's request records delivery
request(A, key, accept)       → no further send
request(A, other, emailBody)  → durable intent without the prohibited payload
```

## Where it is easy to get wrong

The same idempotency key can belong to two tenants. Looking it up without its tenant can cause a valid envelope to point at another tenant's work. A scan has to honor both the stored delivery status and the claim on the particular tenant and subject. A thrown send can leave a durable intent even when the caller never gets a result.

## Laws

- `workflow.ledger.records-intent` checks durable identity before each send and after each command, including a transport exception.
- `workflow.ledger.deduplicates-handoffs` checks the event deduplication identity across attempts and excludes sends after recorded delivery.
- `workflow.ledger.records-acceptance` checks the delivered row and event IDs against the dispatcher's receipt. An immediate acceptance also reaches the caller with its event IDs.
- `workflow.ledger.sends-recorded-envelope` binds the event, subject, schema version and routing context to the original request and its durable row.
- `workflow.ledger.rejects-prohibited-payload` checks transient writes, durable rows and send inputs for prohibited content, including during later recovery.
- `workflow.ledger.recovers-eligible-requests` checks which due requests may be retried and which rows are delivered or exhausted at each checkpoint.

## Model

`resolveDispatch` preserves command order. `requestedKeys` builds the set of tenant and idempotency-key pairs owed after each prefix. `firstRequests` remembers the request under which each handoff originated. `prohibitedAt` labels the inputs containing synthetic prohibited content. `scriptedOutcomes` reads acceptance from the history's executor script.

`resolveRecovery` starts two tenants in the money-area exhaustion scenario with the same key and subject, then applies the generated scans. `recoveryObligations` counts the scripted refusals for each outstanding handoff. An acceptance removes that handoff from outstanding work. A scan compares that count with its supplied budget, and the external claim can withhold one tenant's subject. `resolvePayload` appends a pre-existing request from storage so the low-level handoff must validate its envelope again. The model predicts sets of eligible requests, exhausted rows and deliveries without using production's attempt counters, status filters or SQL.

## Histories

`dispatchHistories` draws request and scan sequences, varies routing and prohibited context, and also draws a short route through exhaustion and key reuse. Another construction submits prohibited content for a previously delivered key. The constructed two-tenant sequence includes a thrown send, rejected payload, refused send followed by recovery, repeated key, and an exhausted row. `dispatchStates` confirms these states from the command and the actual rows and calls.

`recoveryHistories` varies initial outcomes, the scan's budget, an external claim, the clock offset and the next send outcome. Its constructed history refuses both tenants, holds one claim and retries the other at its last opportunity. The following scan encounters both an eligible handoff and an exhausted one. `recoveryStates` reads the resulting sends and row states.

`recordedEnvelopeHistories` seeds an existing row with routing fields. `envelopeStates` confirms that the send read that populated row. The law checks those fields against the sent envelope and leaves insertion policy for optional input context open.

`payloadHistories` combines fresh submissions with a separately seeded durable row, including malformed stored data. `payloadStates` requires rejections through both entry points.

## Driver and check

`runDispatch` runs the real request and scan functions, envelope validator and claim wrappers over one table per history. The strict table supports the production upsert, reads, filtered updates and claim RPCs. It uses Core's flat-row query fixture, detaches returned and stored data, and refuses unfamiliar query chains. A pre-existing row is installed before its command and excluded from new writes. The driver passes the scan either the current instant or the latest stored due time plus its offset. It advances the virtual wall clock after the command so substituting the ambient clock for the scan input is observable. It records a single history observation with each command's durable rows, writes, dispatcher calls with pre-send rows, claim evidence and caller result. Unexpected exceptions become failed observations. Only the injected transport exception may end a command without a result.

`checkIntent` compares the identity set and checks that the row already existed when sent. `checkDuplicates` traces stable event identities and previously delivered requests. `checkReceipt` matches the accepted receipt to the row and immediate caller. `checkEnvelopes` compares the originating request, stored identifiers and sent envelope. `checkPayload` inspects writes as well as persisted rows so a transient leak is observable. `checkRecovery` compares the sets of eligible sends, exhausted rows and deliveries and checks that each recovery send held its own claim.

Calibrations alter the recorded history, including losing intent on a throw, sending before insertion, resending a delivered key, colliding tenant tokens, dropping an accepted receipt, changing the envelope tenant, persisting or sending rejected data, retrying exhausted work and sending without the right claim.

## Limits

Immediate reuse of a dead-lettered request is excluded from acceptance recording. If the executor accepts that send today, the status guard leaves the row dead-lettered and the caller receives failure. Whether immediate reuse should send at all remains an owner question.

The simulation covers serial application calls. Postgres atomicity, the claim SQL and its TTL, row security, provider acceptance and Inngest's deduplication window require other evidence. The all-due scan histories have sufficient batch capacity. The accepted text leaves numeric defaults, exact backoff, diagnostic wording, and the treatment of a sanitized intent after rejection open. Synthetic prohibited context covers the representative field classes in the grammar. Business effects and staff notifications take place beyond the handoff.
