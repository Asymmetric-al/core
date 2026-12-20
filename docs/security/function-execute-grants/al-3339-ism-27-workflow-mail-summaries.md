## AL-3339 ISM-27 — Workflow mail summaries

| Function                                               | Security | EXECUTE grantees (exact)            |
| ------------------------------------------------------ | -------- | ----------------------------------- |
| `public.admin_workflow_run_summaries()`                | DEFINER  | `postgres` (owner), `authenticated` |
| `private.receipt_request_work(uuid, uuid, uuid, text)` | DEFINER  | `postgres` (owner), `tenant_guard`  |
| `private.preserve_receipt_dispatch_outcome()`          | INVOKER  | `postgres` (owner)                  |
| `private.record_attachment_retry_outcome()`            | DEFINER  | `postgres` (owner)                  |

Migration `supabase/migrations/20270269010000_al3339_workflow_mail_summaries.sql` retains the existing reader and receipt worker signatures, ownership and grants. The reader keeps the selected tenant, `admin.dashboard.access` check, 50-request limit and result columns. It projects the matching invitation, receipt and attachment retry outcomes without returning mail content, recipient details or provider errors.

The receipt worker stores an explicit stop decision when it releases the pinned request. The receipt trigger preserves a failure or expired lease when another request replaces it. The attachment trigger runs as `postgres` to retain the result of the exact tenant, message and retry attempt without granting the command role access to the private table. Both trigger functions have an empty search path and owner-only execution. The forced-RLS table `private.workflow_mail_outcomes` holds only tenant, dispatch and a bounded outcome, with a cascading same-tenant foreign key. It has no policies or caller grants. No recovery or delivery command reads these records.

The private singleton `private.attachment_retry_capture` records when capture began, with forced RLS, no policies and owner-only access. For an earlier dispatched attachment retry with a support link, no captured outcome and no dispatch error, the reader projects an unconfirmed reason through the existing code column. The API removes that marker and reports the run as unconfirmed. Any current attachment availability describes the message only. The old callback lacked a dispatch ID, so even a redelivery of the original event can leave the same attempt count, status and timestamps. Body retries and saved routes can also list attachments. No historical success or failure is inferred. During rollout an old worker can still produce an indistinguishable same-count callback until those workers drain.

### Rollback and reactivation

For an in-place rollback, restore `public.admin_workflow_run_summaries()` from `20270144010000` and `private.receipt_request_work(uuid, uuid, uuid, text)` from `20270223010000` with `CREATE OR REPLACE FUNCTION`. Remove the two triggers before their trigger functions in the same transaction. Keep both private tables and their constraints. Requests handled while evidence capture is disabled can lack a terminal outcome.

Before reactivating, verify the retained outcomes table against `20270269010000`, including its columns, outcome check, tenant and dispatch keys, cascading dispatch deletion, owner, forced RLS, absence of policies and owner-only privileges. Verify the capture table also has exactly one row, forced RLS and owner-only access. Confirm the worker is restored and both triggers and trigger functions are absent. In a forward migration, apply only the worker patch, trigger functions and their revokes, triggers and reader from that migration, in one transaction with the original lock timeout. Skip the table creations and initial grants. Reset the single capture timestamp to `pg_catalog.clock_timestamp()` after restoring the triggers so the inactive interval is covered. Stop if the retained schema or permissions differ. Fresh installs use the complete migration.
