## AL-2141 a private check-in

| Function                                                   | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.check_ins_offered(uuid)`                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_check_in_draft(uuid)`                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.save_check_in_draft(uuid, text, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `private.share_lock_check_in_draft_period()`               | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `public.check_ins_offered(uuid)`                           | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_check_in_draft(uuid)`                         | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.save_check_in_draft(uuid, text, uuid, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.delete_expired_check_in_drafts()`                  | DEFINER  | `postgres` (owner), `service_role`      |

Migration `20270357366687_al2141_private_check_in.sql` adds three guarded human commands with their `public` wrappers, one private lock helper and one function for the daily job. The commands derive the writer from the session and check the missionary assignment in the requested organization. The policy on `private.check_in_drafts` admits only that writer's row in that organization. The guard can select, insert and update it. No staff reader, view, export, search or audit entry exists.

Opening check-ins writes nothing. When the writer has a live empty row, an offered read returns `draft: null` and the row's `blank_revision`. A successful clear and a conflict against an empty row return the same pair. A fresh tab can use that revision directly for its next save. The field is absent when the writer has text or no live row. An empty row alone never makes check-ins available.

Only a writer who found no revision needs to reserve one. With a period in force and no live row, an empty body and a null expected revision create an empty row and return `ready`. Only a retry of that same reservation while it is current can recover its `ready` response. A different reservation or a reservation arriving after any save or clear returns a conflict, even if the text is empty again. A clear always names a revision, distinguishing its receipt from a reservation even if the operation ID is reused.

Every save or clear requires a live expected revision and a non-null operation ID. It replaces the revision even when the text is unchanged. A retry gets the last acknowledgement only when its operation ID, original expected revision and body all match. The row keeps the ID, expected revision and acknowledged period alongside the current body. Earlier operations leave only their IDs so that reusing one against a newer revision conflicts. These IDs expire with the draft. There is no previous body or separate text history. A conflict returns the currently authorized draft, if any, and the last accepted operation ID, if any.

The save takes the live assignment and writer locks before `private.share_lock_check_in_draft_period()` reads the period under `FOR SHARE`. This orders a save against a concurrent disable or period change. Only the helper's owner and `tenant_guard` may call it. The guard has only `SELECT` on the period table. The save checks expiry after locking the writer's row.

### How long a check-in is kept

A private check-in is kept for 90 days after its last change (decided on #2141 on 27 December 2026). AC28-C33-05 asks for a finite period before activation and names none. The decision reflects how missionaries use drafts.

- A draft has no sending date, so the period starts at its last change.
- Somebody who writes about once a quarter still finds the last one.
- Confidential text does not stay for years.

The 90 days apply only to private check-ins (AC28-C49-09). Core places no hold on this private writing. A staff hold would reveal who writes.

`private.check_in_draft_period` holds the period in days. The page shows it before the first word. This migration leaves the table empty. Ship the daily cleanup job separately and verify a successful run before adding the 90-day row. Without a period, new writing and reservations are unavailable. A writer can still read and clear existing text and recover an exact acknowledgement until expiry.

Before activation, prove that [backup recovery](../../../openspec/contracts/missionary-workspace-depth.md#contract-a42c8c65661d5e4170ea) preserves the original deadline and respects later clears, expiry and loss of access. Keep restored check-ins unavailable until those decisions can be reconciled. Removing the period alone leaves unexpired text readable.

A new blank revision starts with the configured lifetime. Only changed, nonempty text starts a new period. Repeated reservations, retries, unchanged writing and clears preserve the deadline. Clearing removes the text immediately. A subsequent period change leaves stored deadlines intact. Expiry invalidates the revision and receipt even before cleanup. Each call to `delete_expired_check_in_drafts` removes up to 100 expired drafts or empty revisions, oldest first, and returns only the count. A row locked by a writer waits for a later pass.

After expiry the database has no history to distinguish an old reservation request from a first one. If writing is offered and the row is still absent or expired, that request can create only a new empty revision. Replaying a save or clear against any expired revision still conflicts. Sending text with the new revision is a new command.

After callers retire, `rollback_20270357366687_al2141_private_check_in.sql` can discard empty revisions and their receipts. It refuses while any writing remains, including expired text awaiting cleanup.
