## Context

The worker writes through anchored P8 commands. Retrieval status, safe routing reviews and dispatch handoffs each have their own meaning. None can represent an exhausted routing step. The server already resumes active, unlinked inbound work through its scheduled recovery scan, ledger, work claim and idempotent routing command.

## Goals / Non-Goals

Record the failed dispatch on the email, expose it through existing summaries, and support an authorized retry without introducing new status values for retrieval or delivery. Keep the existing four retries, provider configuration, staff permissions and UI.

## Decisions

- Classify the routing step before errors cross the executor boundary. Recognize the existing routing error codes for callbacks still in flight at cutover. Preserve lifecycle holds and their existing release behavior. Send only tenant, inbound and dispatch identifiers to the terminal command.
- Anchor the service-only worker command in the persisted email and verify the matching workflow request. Serialize with routing on the email row. Honor successful links and pending reviews, repair an existing message link even after another dispatch failed and audit each unresolved failure once. Store a nullable failure dispatch ID and restrict reads to the existing staff policy.
- Compare the initial link and later staff requests before changing recovery eligibility. If the tenant became inactive after the current run exhausted retries, release the link for the scan after reactivation. A superseded callback cannot release a newer link.
- Mission Control projects only the matching unfinished run as failed, with a fixed code, even while the handoff ledger still shows a pending or retrying send. Completed delivery and pending review take precedence.
- Accept `kind: "routing"`, `inboundEmailRowId` and the summary's `dispatchRequestId` as `failedDispatchRequestId` on the existing inbound retry POST. A separate human command checks and locks the caller's current dashboard permission and the email. It consumes only the expected failure, releases the initial dispatch link and audits the request atomically. The next normal scan creates and claims a fresh resume dispatch. The response reports queued recovery. When retrieval is already complete, replay skips provider initialization.

## Risks / Trade-offs

Recovery can wait up to the next scheduled scan and depends on it being enabled. This preserves the existing claim and dispatch policy. The worker needs a stored dispatch anchor and cannot infer authority from an error message. Existing failures without a durable marker are outside the cutover.

## Migration Plan

Replay on disposable Postgres and verify command grants, tenant isolation, duplicate delivery, recovery and rollback. Regenerate public types. Apply the additive migration before updating the API. To roll back, drain new callers, revert the application, then remove the new entry points and read grant with the companion script. Retain the nullable field and audit history. A forward replay restores access.
