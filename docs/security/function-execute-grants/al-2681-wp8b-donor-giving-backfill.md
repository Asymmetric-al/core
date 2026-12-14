## AL-2681 WP8b donor giving backfill

| Function                                    | Security | EXECUTE grantees (exact) |
| ------------------------------------------- | -------- | ------------------------ |
| `private.check_donor_giving_coverage(uuid)` | INVOKER  | `postgres` (owner)       |

Migration `20270196010000_al2681_donor_giving_backfill.sql` adds the owner's check that `private.donor_giving` is complete for one organization, the gate every later reader of the table waits for. It recomputes every expected row from the posted ledger without the reducer the triggers and the rebuild share, compares it with the stored rows both ways and returns counts only. It is owned by `postgres` and revoked from `PUBLIC`, `anon`, `authenticated`, `service_role` and `tenant_guard`; the release operator calls it through `scripts/db/backfill-donor-giving.mjs` as `postgres`. The same migration revokes `USAGE` on the row type `private.donor_giving_change` from `PUBLIC` and the four request roles. Down drops the check and gives the row type back its default `USAGE` for `PUBLIC`.
