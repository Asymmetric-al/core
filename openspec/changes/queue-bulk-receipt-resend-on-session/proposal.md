# Queue Bulk Receipt Resend On The Caller's Session

## Why

The staff contribution batch API sent bulk receipt resends with the server key.
It planned and stored the batch in TypeScript, sent small batches at once and
handed larger ones to a second processing route that the screen called in a
loop. The tenant command `request_receipt_resends` now records a batch and
queues each receipt on the caller's own session, and the `receipt-resend`
worker sends a queued receipt. Keeping the server-key path leaves a second way
to write batches and a staff money path that holds the service key.

## What Changes

- The batch API calls `public.request_receipt_resends` once on the caller's
  session. The command checks the caller, records the batch, and queues one
  receipt for each gift it can resend.
- After the response, the API hands one
  `contributions/receipt-resend.requested` event per queued receipt to the
  worker, in sends of at most 100 events. A failed hand-off is logged with its
  count; the worker's recovery scan picks up a queued receipt that was never
  handed over.
- A retry with the same confirmation replays the batch or finishes it.
- The processing route, the TypeScript batch processor and the batch selection,
  identity, preview, result and action-catalog modules are deleted.
- The screen sends the bulk resend once and reports the receipts as queued.
- A rows-only migration closes every receipt resend batch still running when it
  applies: a running item ends as failed with an unknown outcome, a pending item
  is skipped, and the batch is cancelled with counts taken from its items.
- The batch route's entry in the service-role allowlist and its gate ceiling
  row are removed.

## Non-goals

- Changing the single receipt resend, the worker or the tenant command.
- Adding another bulk action.
- Deleting stored batches or items.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `contribution-operations`: the requirement "Bulk Contribution Actions Use The
  Single-Action Contract" says one command on the caller's session records the
  batch and queues each receipt, a retry with the same confirmation replays or
  finishes it, and the screen reports queued receipts. The clauses on immediate
  and background runs and on processing a stored batch of another action are
  replaced.

## Impact

- `packages/api/src/admin/contribution-batches/**`,
  `packages/api/src/workflows/dispatch.ts`, the admin batch app route and the
  contributions screen.
- One rows-only migration over `contribution_operation_batches` and
  `contribution_operation_batch_items`.
- `docs/security/service-role-client-allowlist.json`, the service-role gate
  ceiling and the runtime map.
- The active change `restrict-contribution-batches-to-receipt-resend` modifies
  the same requirement. It is archived after its release, before this change
  merges.

## Rollback

Revert the code before archive. The previous release cannot read a batch this
release created by its confirmation, so a retry served by it sends the same
receipt copies again. The migration's closed batches stay closed.
