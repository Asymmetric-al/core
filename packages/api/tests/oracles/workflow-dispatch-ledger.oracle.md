# Workflow dispatch ledger

## What this oracle owns

Core records each valid handoff before contacting the executor. The ledger identifies the originating tenant, carries the safe route, and records the executor's receipt. The oracle drives `requestWorkflowDispatch`, `createOrReuseDispatchRequest`, `dispatchLedgerRequest` and `runDispatchRecoveryScan`, including the internal `recordDispatchOutcome` path.

## The contract at a glance

```text
request(A, key, refuse)       → one durable request remains for A
request(B, key, accept)       → B's distinct request records its receipt
scan(due, accept)             → A's outstanding request records its own receipt
request(A, key, accept)       → no further send
request(A, other, emailBody)  → observable rejection without exposing the body
```

## Where it is easy to get wrong

A key can recur across tenants. An unscoped lookup can match both tenants before the client even tries to decode a single result. A held claim blocks one subject in one tenant. A second subject in that tenant remains eligible. A row can also be pending because the immediate sender threw or because dispatch was disabled when the request was recorded. Recovery owes both rows a handoff when they become due.

## Laws

- `workflow.ledger.records-intent` checks durable identity across commands, the row present before transport, the tenant of each row matched by an immediate lookup, and the absence of fabricated handoff after a failed insert or lookup. A rejected envelope can leave no row (#2999).
- `workflow.ledger.deduplicates-handoffs` checks the token across attempts, across tenants, and before each call within a command. A recorded delivery bars another send.
- `workflow.ledger.records-acceptance` checks status and event IDs against each executor receipt, including at subsequent checkpoints. A refusal cannot record delivery. A failed receipt write must surface an error. Immediate reuse of an already dead-lettered row can leave that exact row unchanged under #2979.
- `workflow.ledger.sends-recorded-envelope` compares the recorded and sent identifiers and safe context with the originating plan, including pre-existing work. Supplying the same fabricated route to the store and sender fails.
- `workflow.ledger.rejects-prohibited-payload` checks both validation entry points, writes, durable rows, transport inputs and caller diagnostics, including after a scan. The two demonstrated exceptions appear under Limits.
- `workflow.ledger.recovers-eligible-requests` checks the set of due handoffs, each tenant and subject claim at send time, and claim release on return or exception. It checks exhaustion against the supplied budget for money-area handoffs.

## Model

`resolveDispatch` preserves the command sequence. `requestedKeys` distinguishes required valid intents from permitted sanitized records. `firstRequests` supplies inputs from the plan. The first request that created a durable key determines its route. For an invalid origin, the input reaching a later handoff can only contain sanitized context. The oracle uses the row's generated ID to relate observations. Its expected context always comes from the plan.

`prohibitedAt` labels invalid shapes. `scriptedOutcomes` supplies transport outcomes, with distinct receipts for each accepted call. `resolvePayload` appends a pre-existing row on a fresh key and drives the stored-envelope boundary.

`resolveRecovery` starts two tenants with the same key and can introduce a sibling subject, a future row, and failed storage operations. `recoveryObligations` counts scripted refusals, removes delivered work, and compares outstanding work to the supplied budget. It uses the prior recorded due time as the schedule the scan must honor. Backoff itself is open. When exhaustion overlaps someone else's claim, either immediate dead-lettering or deferral is admitted. A thrown send can interrupt traversal in any order. No production validator, status classifier, claim filter or retry formula supplies expected results.

## Histories

`dispatchHistories` generates requests, retries, key collisions and scans. The constructed handoffs vary the route by base, and the prohibited-duplicate and storage constructions include generated continuations. `dispatchStates` confirms actual outcomes, including thrown sends and storage errors. It counts a post-send read failure only when the reread command itself sent before its read failed.

`recoveryHistories` varies initial refusal, acceptance, exception or disabled dispatch. Constructions reach the last available attempt, a held claim, a different subject in the same tenant, an eligible pending row from either origin, a future row, a throwing scan, and failures reading the queue or writing an exhausted batch. `recoveryStates` checks those witnesses at the command boundary.

`recordedEnvelopeHistories` supplies a safe, populated row after a generated prefix. `envelopeStates` confirms that the sender observed it. `payloadHistories` includes a fresh and stored case for every prohibited shape in the grammar, alongside seeded campaigns. A separate history interrupts the insert for a prohibited request, then repeats the same input with healthy storage so the calibration can use its genuine validation diagnostic. These cases cover nested records, lists, payment and CRM data, field count, key and value lengths, empty keys, and each sensitive key family. A signed attachment URL under an independently prohibited key is covered. `payloadStates` counts recognized validation rejections on both paths. Generated histories use 20 runs, seed 20261204 and the library default of five constructed bases.

## Driver and check

`runDispatch` calls the production entry points with a deterministic clock, transport and in-memory table. It records matched tenants, transient writes, durable rows, the pre-send row and held claim at each transport call, the remaining claims, errors and returned handoff information. Scripted storage faults occur before mutation. Each transport call records whether a read had already failed in that command. This distinguishes sending after a failed conflict lookup from a receipt read failing after the send. A scan may use an explicit instant later than the wall clock. A disabled handoff uses the real record-only entry point. A scheduled fixture starts with a specified due instant.

`checkIntent` checks tenant isolation, possible and required key sets, and stable row identity. It rejects a send after the conflict lookup failed even when the sender used the correct row and the caller received an error. `checkDuplicates` observes calls in order. `checkReceipt` checks durable status and the exact receipt from the corresponding send, and rejects contradictory caller information, including a failure diagnostic beside an outcome that reports delivery, or on a request with no prohibited content whose row is delivered. A prohibited duplicate of a delivered key may report its rejection. Every dispatched row needs an accepted send for its own ID in this or an earlier command. A duplicate can reuse that receipt. When the caller receives a status or receipt IDs, each supplied value must match the durable row, including on refusal. `checkEnvelopes` judges both storage and transport against the planned route. The driver observes the envelope diagnostic produced during each command and recognizes it on return or throw regardless of wording. It also recognizes a structured Zod validation exception identifying the context field and the explicit `workflow_envelope_invalid` code. A scripted storage failure must surface even when validation has already produced its own diagnostic. A transport exception or unrelated error cannot witness validation. `checkPayload` searches for the prohibited value across persistence, sends, thrown errors, request answers, the returned request's diagnostic fields, fresh request contexts and the recovery scan return value. Fixture rows keep their context unvalidated, including nested stored records. The driver bridges to the production types at the calls that consume these inputs. A malformed pre-existing row is input to the low-level call. The marker search excludes that fixture's original row and returned context. It checks new writes and caller diagnostics on both paths. `checkRecovery` checks eligible sends, terminal states, scoped claims, release and surfaced storage failures.

The calibrations corrupt observations at these checkpoints. They include dropping only the intent whose send threw, returning validation alone after an insert failure, marking an unsent row as dispatched, returning fabricated IDs on refusal or a failed status on delivery, sending before insert, duplicating a send within a command, colliding tokens, losing accepted status or IDs, reporting a delivery with a failure diagnostic, fabricating matching stored and sent context, leaking a transient value, returning the value only in a fresh request's context or in caller diagnostics, dispatching rejected content, retrying exhausted work and using another subject's claim.

## Limits

- #2979 applies only to an accepted immediate send on a row already dead-lettered before that command. The unchanged row is permitted; a new transition into dead letter or corruption of that row is observable. #2980 asks whether reusing that key should send at all.
- #2998 covers a signed URL under an otherwise admissible scalar key. Key names, structure and size expose many prohibited inputs. An opaque scalar under a neutral key has no independently observable meaning here. This includes payment credentials, text from an email or rendered document, or bytes encoded as a short string. Structured full records, CRM lists, nested payment data and identifiable sensitive fields have concrete rejection cases. A small flat record of ordinary scalar keys has no record-type discriminator at this boundary.
- On a prohibited duplicate of an already delivered key, production can omit the rejection diagnostic (#3001). Immediate sends and content leaks are still checked. #2999 leaves storage of a sanitized request and its subsequent eligibility open.
- Returned tags, optional receipt projections, counters, error messages, retry intervals and default budgets have no prescribed representation. An explicit result must agree with the durable handoff. The inbound Resend webhook copies the returned outcome into its JSON response. The ledger and webhook unit tests cover that field separately. A guarded receipt write can be reconciled without a second read. If a receipt read does fail, the caller must receive a failure signal. The stored attempt count after a successful send is unspecified. ADR-0233 sets the retry budget and the attempt number presented at completion. A storage failure must become observable without claiming a recorded delivery.
- The table models serial reads, writes, single-row cardinality, unique tenant/key conflicts, omitted undefined fields, ledger defaults, status and required-field constraints, millisecond timestamp instants, and guarded acquire/release arguments. The status constraint admits `processing`. The ledger code under test does not use that state or WP8a's `lease_expires_at` and `max_attempts` columns. Unsupported columns, operators, RPCs and tables fail. Migrations `20260611134500`, `20260611181000`, `20261024150000` and `20261123030300` describe the database and claim rules.
- The table does not run Postgres, RLS, foreign keys, transactions, concurrent writers, claim expiry, malformed RPC responses, service configuration, or Inngest retention. Simulated scans have capacity for all due rows. Business effects and staff notification delivery need their own evidence.
