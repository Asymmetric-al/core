# Restrict Contribution Batches To Receipt Resend

## Why

The staff contribution batch API accepted bulk refunds, bulk donor relinks and
bulk amount, designation and fund corrections on posted gifts. None of them is
offered in Mission Control: the screen sends only receipt resends, and each of
the others answers today with a refusal or a missing dependency. A second,
batch-only path to money changes on posted gifts is a risk with no user, and the
accepted requirement still describes high-risk bulk actions as live.

## What Changes

- Receipt resend becomes the only bulk contribution action. The batch API
  refuses every other action with 400 before it creates a batch, writes a record
  or calls a provider.
- Refunds, donor relinks and posted-gift corrections stay available one gift at
  a time through the single-action path, with its own capability, reason and
  confirmation rules. A donor relink exists only before a gift is posted.
- A batch of another action stored before this change no longer acts when
  processing reaches it. Processing closes it and ends each open item with the
  reason, and the follow-up task where there was one, that the batch API gave
  that operation before.
- A data migration closes every batch of another action that is still running
  when it applies, ends its open items, and opens one follow-up task for each
  item that was mid-change.
- The clause requiring high-risk bulk actions to need preview and run in the
  background is removed, because no high-risk bulk action remains. The
  confirmation, preview-skipping and result-recording clauses stay.

## Non-goals

- Changing the single-action refund, relink or correction paths.
- Changing receipt resend itself, its limits or its screen.
- Deleting stored batches, items or follow-up tasks.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `contribution-operations`: the requirement "Bulk Contribution Actions Use The
  Single-Action Contract" names receipt resend as the only bulk action and says
  how a stored batch of another action ends.

## Impact

- `packages/api/src/admin/contribution-batches/**` and
  `packages/api/src/admin/contribution-operations/actions.ts`.
- One rows-only migration over `contribution_operation_batches`,
  `contribution_operation_batch_items` and the Mission Control task tables.
- The active change `add-staff-refunds` still lists bulk refunds in task 2.2
  and in its binding contract section. Task 2.2 is marked superseded by this
  change; its spec delta is left for its owner to reconcile.

## Rollback

Revert the code before archive. The migration's batch closures and follow-up
tasks stay: a closed batch is not reopened.
