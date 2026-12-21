## Why

Support Hub can exhaust its routing retries after an email body has arrived. Mission Control still shows the run as processing and a body retry correctly declines to fetch it again. Issue #3304 needs a separate recovery path.

## What Changes

- Record terminal routing failure on the owning inbound email and in Support Hub audit history. Recover an already inserted message when possible.
- Show the failed run through existing workflow summaries. Accept a routing retry through the existing staff endpoint and queue it for the normal recovery scan.
- Preserve body, attachment, route review, dispatch and delivery semantics. No new screens or provider configuration.

## Capabilities

### Modified Capabilities

- `workflow-orchestration` gains a terminal outcome and authorized replay for Support Hub routing.

## Impact

This affects the inbound worker, Support Hub retry endpoint, Mission Control summaries and Postgres commands. Deploy the additive migration before the application. For rollback, return to the previous application and retain the failure records and audit history. The companion rollback removes the new commands once callers have drained.
