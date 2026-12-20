## AL-3339 ISM-27 — Workflow mail summaries

| Function                                | Security | EXECUTE grantees (exact)            |
| --------------------------------------- | -------- | ----------------------------------- |
| `public.admin_workflow_run_summaries()` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `supabase/migrations/20270269010000_al3339_workflow_mail_summaries.sql` replaces the reader in place. It retains the selected tenant and `admin.dashboard.access` checks, the 50-request limit, the result columns and the existing grants. It reads invitation and receipt delivery outcomes for the matching dispatch and distinguishes an attachment retry from the original inbound message. No recipient details, provider errors or dispatch context leave the function.
