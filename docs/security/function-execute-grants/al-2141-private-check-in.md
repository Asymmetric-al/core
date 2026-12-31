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

Migration `20270357366716_al2141_private_check_in.sql` adds three guarded human commands with their `public` wrappers, one private lock helper and one function for the daily job. The commands derive the writer from the session and check the missionary assignment in the requested organization. The policy on `private.check_in_drafts` admits only that writer's row in that organization. The guard can select, insert and update it. The same writer and organization policy protects `private.check_in_draft_operations`. The guard can select, insert and delete these IDs. Both tables force row security and grant no access to `anon`, `authenticated` or `service_role`. Deleting a login deletes both kinds of row. Organization recovery excludes both tables. No staff reader, view, export, search or audit entry exists.

Opening check-ins writes nothing. When the writer has a live empty row, an offered read returns `draft: null` and the row's `blank_revision`. A successful clear and a conflict against an empty row return the same pair. A fresh tab can use that revision directly for its next save. The field is absent when the writer has text or no live row. An empty row alone never makes check-ins available.

Only a writer who found no revision needs to reserve one. With a period in force and no live row, an empty body and a null expected revision create an empty row and return `ready`. Only a retry of that same reservation while it is current can recover its `ready` response. While writing is offered, a different reservation or a reservation arriving after any save or clear returns a conflict, even if the text is empty again. Without a period, every reservation except the exact current retry returns `not_offered`, even for a writer with retained text. A clear always names a revision, distinguishing its receipt from a reservation even if the operation ID is reused.

Every save or clear requires a live expected revision and a non-null operation ID. It replaces the revision even when the text is unchanged. A retry gets the last acknowledgement only when its operation ID, original expected revision and body all match. The row keeps the ID, expected revision and acknowledged period alongside the current body. There is no previous body or separate text history. A conflict returns the currently authorized draft, if any, and the last accepted operation ID, if any.

When a save or clear replaces a revision, the same transaction records only the superseded operation ID, writer, organization, draft ID and that revision's original deadline. A lookup by the primary key (writer, organization and operation ID) prevents reuse against a newer revision of the same draft until that deadline. Later writing never extends an older receipt. Unchanged writes and clears inherit the existing deadline. The current receipt lives on the draft itself. No limit based on the number of edits evicts a valid ID.

A fresh reservation after complete expiry starts a new draft ID. This also handles a shortened period that lets the draft end before an older receipt's deadline. That receipt no longer protects the new draft. It stays eligible for indexed cleanup at its original deadline, or the writer can reclaim its exact key sooner when rotating the new operation. A save drains up to two expired IDs from the writer's own expiry index and reclaims at most one such duplicate key. It inserts one ID. The size of the draft row is independent of the number of edits.

The save takes the live assignment and writer locks before `private.share_lock_check_in_draft_period()` reads the period under `FOR SHARE`. This orders a save against a concurrent disable or period change. Only the helper's owner and `tenant_guard` may call it. The guard has only `SELECT` on the period table. The save checks expiry after locking the writer's row.

### How long a check-in is kept

A private check-in is kept for 90 days after its last change (decided on #2141 on 27 December 2026). AC28-C33-05 asks for a finite period before activation and names none. The decision reflects how missionaries use drafts.

- A draft has no sending date, so the period starts at its last change.
- Somebody who writes about once a quarter still finds the last one.
- Confidential text does not stay for years.

The 90 days apply only to private check-ins (AC28-C49-09). Core places no hold on this private writing. A staff hold would reveal who writes.

`private.check_in_draft_period` holds the period in days. The page shows it before the first word. This migration leaves the table empty. Ship the daily cleanup job separately and verify a successful run before adding the 90-day row. Without a period, new writing and reservations are unavailable. A writer can still read and clear existing text and recover an exact acknowledgement until expiry. A retained read returns `read_only: true` (the API returns `readOnly: true`). The writer can copy the text or delete it. A clear or withdrawal refreshes the page and menu. Any newer unacknowledged input stays available to copy or discard.

Before activation, prove that [backup recovery](../../../openspec/contracts/missionary-workspace-depth.md#contract-a42c8c65661d5e4170ea) preserves the original deadline and respects later clears, expiry and loss of access. Keep restored check-ins unavailable until those decisions can be reconciled. Removing the period alone leaves unexpired text readable.

A new blank revision starts with the configured lifetime. Only changed, nonempty text starts a new period. Repeated reservations, retries, unchanged writing and clears preserve the deadline. Clearing removes the text immediately. A subsequent period change leaves stored deadlines intact. Expiry invalidates the revision and receipt even before cleanup. Each call to `delete_expired_check_in_drafts` removes at most 100 rows in total. It takes expired drafts and empty revisions first, then spends the remaining capacity on expired operation IDs, including those of active writers. Each queue uses its own expiry index, oldest unlocked row first. The result counts rows across both queues. Expiring one draft cannot cascade into an unbounded delete. Repeat full batches and monitor the backlog, including receipts. A short batch can still leave locked rows for the next pass. Verify the job's capacity against autosave volume before activation.

After expiry the database has no history to distinguish an old reservation request from a first one. If writing is offered and the row is still absent or expired, that request can create only a new empty revision. Replaying a save or clear against any expired revision still conflicts. Sending text with the new revision is a new command.

After callers retire, `rollback_20270357366716_al2141_private_check_in.sql` can discard empty revisions and their receipts. It refuses while any writing remains, including expired text awaiting cleanup.

### Daily cleanup access

**D-2671-Q13, 27 December 2026.** The [earlier decision, D-2671-Q12](../../audits/core-crm-cms-database-implementation-record.md#switches-that-ship-off), called for clearing the entire backlog on the first run. The coordinator for [#2671](https://github.com/Asymmetric-al/core/issues/2671) replaced that requirement with the limits below. The owner can override this decision. It covers one `workflow_admin_wrapper` site in [check-in-cleanup.ts](../../../packages/api/src/workflows/functions/check-in-cleanup.ts). The job runs daily at 04:30 UTC with no input, one run at a time and no automatic retries. It may call only `public.delete_expired_check_in_drafts()`, at most ten times in sequence. Each call may permanently delete up to 100 expired drafts or empty revisions across all organizations, oldest unlocked first. A short count ends the run. Ten full calls leave the outcome inconclusive. Logs may contain a confirmed count, a generic status or a safe database code.

**Receipt selection reviewed 31 December 2026.** Migration `20270357366716` gives superseded operation IDs a separate deadline. The same call may spend the places left after drafts on IDs whose `expires_at` has passed, including those of active writers. Both queues use the start of the statement as the cutoff and skip locked rows. This keeps the limit at 100 rows in total and avoids deleting a writer's live retry evidence. The job gets no direct table access. A change to the selection, budget, schedule, privileges or output needs another review. This decision leaves writing off.

### Local cleanup measurements (REQ28-Q26)

The [daily job](../../ops/release-job.md#when-check-in-cleanup-is-inconclusive-al-2141) shares ten calls across all organizations. At 999 due drafts it deleted 999 without a warning. At both 1,000 and 1,001 it reported `page_limit_reached`. The next runs deleted zero and one respectively. Each queue separately returned 99, 100 and 100 on the first call with 99, 100 and 101 due.

The [PostgreSQL test](../../../tests/unit/acceptance/issue-2141/private-check-in.realstack.acceptance.test.ts) models two missed daily starts. At the next start, one organization has 500 drafts due 54 hours ago and 500 due 30 hours ago, each with two receipts due at the same instant. Another has one draft due 6 hours ago and a receipt due 66 hours ago. All 2,048 live drafts and 4,096 live receipts survived.

| Run   | Confirmed deletions | Due drafts left (oldest) | Due receipts left (oldest) | Quiet organization |
| ----- | ------------------: | -----------------------: | -------------------------: | ------------------ |
| Start |                   — |             1,001 (54 h) |               2,001 (66 h) | Both due           |
| 1     |               1,000 |                  1 (6 h) |               2,001 (66 h) | Both still due     |
| 2     |               1,000 |                        0 |               1,002 (54 h) | Both removed       |
| 3     |               1,000 |                        0 |                   2 (30 h) | Clear              |
| 4     |                   2 |                        0 |                          0 | Clear              |
| 5     |                   0 |                        0 |                          0 | Clear              |

The test calls the job loop back to back in one transaction with no arrivals. Ages use the fixed transaction start minus the oldest remaining deadline. At daily intervals the last two receipts would already be 78 hours overdue after run three. Continued draft saturation can starve receipts indefinitely. Neither queue reserves a share for a quieter organization.

**Use a fresh, isolated local PostgreSQL instance and synthetic records only.** Verify the loopback host, unique port and database, `platform.environment_kind() = 'disposable'` and empty check-in tables after migration and seed. Set `TENANT_GUARD_IT_ADMIN_DATABASE_URL` to that database. Run `bunx vitest run --maxWorkers=1 --no-file-parallelism tests/unit/acceptance/issue-2141/private-check-in.realstack.acceptance.test.ts`. For the table above, filter with `-t 'drains both queues'`. Prefix that command separately with each of the following settings. Discard the logs with the database.

- For plans set `PGOPTIONS='-c session_preload_libraries=auto_explain -c auto_explain.log_nested_statements=on -c auto_explain.log_analyze=on -c auto_explain.log_buffers=on -c auto_explain.log_min_duration=0 -c auto_explain.log_timing=off -c auto_explain.log_parameter_max_length=0 -c auto_explain.log_format=json'` for the filtered run. Inspect the nested `WITH ended` plans. All 32 calls used index scans under `LockRows` and `Limit`, then TID scans for deletion. No sequential scan or sort appeared. The first ten calls skipped the receipt index. Call 11 took one draft via `check_in_drafts_kept_until_idx` and 99 receipts via `check_in_draft_operations_expiry_idx`.
- For time use only `PGOPTIONS='-c log_min_duration_statement=0 -c log_parameter_max_length=0'`. Across the 32 logged `select public.delete_expired_check_in_drafts() as r` statements there were zero errors. Nearest-rank p50 was 1.048 ms, p95 was 1.751 ms and the maximum was 2.853 ms. The five runs summed to 8.055, 12.529, 11.532, 1.134 and 1.260 ms of database time respectively.

**Locks increase scan work.** In a separate two-session check, give each draft one receipt at the same deadline. Commit 512 pairs overdue by 54 hours and 2,048 pairs due in 30 days in one organization and one pair overdue by 6 hours in another. Run `ANALYZE` on both tables. Hold all 512 older pairs with `FOR UPDATE` on both tables in session A. In B, call the RPC twice as `service_role` with a one-second lock timeout and the plan settings above.

The first call removed the quiet pair. The second returned zero. The two expiry index scans visited 513 rows each on the first call and 512 each on the second. After releasing A, ten calls removed 512 drafts and 488 receipts, leaving 24 receipts still 54 hours overdue. The next call removed those 24. The row cap bounds deletions. It does not bound the locked entries a scan may pass.

These are local observations on PostgreSQL 17.11 with one CPU, 2.5 GiB, tmpfs, the API contract stack's durability settings and warm buffers. They exclude transport, per-page commits and scheduler delays. No rollout cohort, autosave rate or latency and recovery budgets were supplied. Before activation the owners still need to declare those inputs and repeat the measurements under that load, verify deployed execution and reconcile restore.
