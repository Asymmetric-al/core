## AL-2671 finished workflow runs

| Function                                               | Security | EXECUTE grantees (exact)            |
| ------------------------------------------------------ | -------- | ----------------------------------- |
| `private.receipt_request_work(uuid, uuid, uuid, text)` | DEFINER  | `postgres` (owner), `tenant_guard`  |
| `public.admin_workflow_run_summaries()`                | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270357364100_al2671_finished_workflow_runs.sql` changes no
signature, owner or grant. `receipt_request_work` records that a receipt request
without a receipt version failed. `admin_workflow_run_summaries` reads the
delivery of such a request where it failed or no other request can have made it,
and marks a receipt resend that is still open after a day and a run whose
invitation closed before its email was made, in the caller's own organization
only.

The rollback file restores the earlier bodies.
