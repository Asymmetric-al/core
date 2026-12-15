## AL-2681 WP8b receipt file after reversal

| Function                                                    | Security | EXECUTE grantees (exact)           |
| ----------------------------------------------------------- | -------- | ---------------------------------- |
| `public.gift_receipt_file_claim(integer, integer)`          | DEFINER  | `postgres` (owner), `service_role` |
| `public.gift_receipt_file_claim(integer)`                   | DEFINER  | `postgres` (owner), `service_role` |
| `public.gift_receipt_file_finish(uuid, uuid, text, bigint)` | DEFINER  | `postgres` (owner), `service_role` |
| `public.gift_receipt_file_hold()`                           | DEFINER  | `postgres` (owner), `service_role` |
| `private.gift_receipt_files_seed()`                         | DEFINER  | `postgres` (owner)                 |
| `private.receipt_file_admitted(public.gift_receipt_files)`  | INVOKER  | `postgres` (owner)                 |
| `private.receipt_file_template(integer)`                    | INVOKER  | `postgres` (owner)                 |
| `private.receipt_prior_delivery_event(uuid, uuid)`          | INVOKER  | `postgres` (owner)                 |

Migration `20270205010000_al2681_receipt_file_after_reversal.sql` adds the two-argument claim and the three private helpers, and replaces the one-argument claim, the finish, the hold and the seed trigger function whole. Every function keeps or gets owner `postgres` and an empty `search_path`; the seed keeps its `lock_timeout` of one second. The migration restates every grant: `REVOKE ALL` from `PUBLIC`, `anon`, `authenticated` and `tenant_guard` on the four public functions, each then granted to `service_role` alone, and `REVOKE ALL` from `PUBLIC`, `anon`, `authenticated`, `service_role` and `tenant_guard` on the seed and the three helpers, which only the owner runs. No other grant changes.

The one-argument claim of the previous release now calls the two-argument claim with template 1, so a worker of that release claims only template-1 rows of admitted version-1 heads. The rollback `rollback_20270205010000_al2681_receipt_file_after_reversal.sql` restores the previous bodies and grants and drops the two-argument claim, the three helpers and the evidence check, keeping the two evidence columns and every file row.
