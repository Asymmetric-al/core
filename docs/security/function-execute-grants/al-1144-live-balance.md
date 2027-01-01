## AL-1144, AL-1146, AL-1147 and AL-1142 live Field Account activity

| Function                                                  | Security | EXECUTE grantees (exact)               |
| --------------------------------------------------------- | -------- | -------------------------------------- |
| `private.check_field_account_occurrence(uuid, uuid)`      | INVOKER  | `postgres` (owner)                     |
| `private.field_account_gift_targets(uuid, uuid)`          | INVOKER  | `postgres` (owner)                     |
| `private.field_account_line_changes(uuid, uuid)`          | INVOKER  | `postgres` (owner)                     |
| `private.settle_field_account_gift(uuid, uuid)`           | INVOKER  | `postgres` (owner)                     |
| `private.process_field_account_gift(uuid, uuid, boolean)` | INVOKER  | `postgres` (owner)                     |
| `private.field_account_after_giving()`                    | DEFINER  | `postgres` (owner)                     |
| `private.field_accounts_have_started(uuid, uuid, text)`   | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `private.field_accounts_have_started_for(uuid, uuid)`     | INVOKER  | `postgres` (owner)                     |
| `private.field_account_live_balance(uuid, uuid)`          | INVOKER  | `postgres` (owner)                     |
| `private.unlinked_field_account_gifts(uuid, uuid, text)`  | INVOKER  | `postgres` (owner)                     |
| `private.retry_field_account_gift(uuid, uuid)`            | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.settle_due_field_account_gift(uuid, uuid)`  | DEFINER  | `tenant_guard` (owner), `service_role` |
| `public.due_field_account_gifts(integer)`                 | INVOKER  | `postgres` (owner), `service_role`     |
| `public.settle_due_field_account_gift(uuid)`              | INVOKER  | `postgres` (owner), `service_role`     |

Migration `20270357366785_al1144_live_balance.sql` adds thirteen functions and replaces the occurrence check without changing its grants. The four deferred triggers and the scheduled retry use the same settlement and the existing owner-only occurrence append. A trigger queues nothing for an entity that has not started, so it asks that first, with the rights of the role that posts. The guard therefore may call `field_accounts_have_started`, which answers yes or no. The start decision stays with Operational Cutover. The private figures are for future authorized projections. No human entry point can read them.

Only the server sees the work anchors (`tenant_guard.field_account_gift_anchors`, backed by `private.field_account_work_anchors`) and the due view (`tenant_guard.field_account_due_gifts`, backed by `private.field_account_due_work`), which hold a tenant, a gift ID, a due time and whether the gift can wait. The retry wrapper derives the tenant from the anchor view, while `due_field_account_gifts` reads the due view (scheduled rows via `next_attempt`, plus delayed rows woken by links recorded in the last 31 days). The guard enters the tenant and takes Giving's gift lock before locking the work row under tenant isolation. It may read the two IDs and has UPDATE on attempts solely for that lock. The retry helper compares the entered tenant with the locked row’s tenant and checks the due time again. It reads the owner-only private view that supplies the four columns of the server view. It accepts no amount, account or destination. The gift owner records a retry reason and SQLSTATE on failure. A changed link makes related work due without a finance command taking the gift lock.

Time alone never places a gift without a link or one from before the start. A new link makes such a gift due at once. Otherwise it is asked about once more on the next run and then monthly, always after the gifts that can be placed, so it never delays them.

A gift stays on the work list while its origin or an earlier move has an uncovered arrival that a first link or a missing currency account could resolve. The worker can discover that first link even after the line has moved again. An explicit stop remains in force for placements made during the stop. Settlement checks departure and arrival coverage separately, including when both funds eventually resolve to one account. The successor goes with the arrival.

When a line first enters support on a move, the check requires both matching Giving legs, the destination's link at placement, and the exact credit with coverage for its arrival and successor. This proves the basis for that account while leaving earlier placements and their changes available for their own first links. The original line, each entry and each successor still count at most once per line. Pending counts include each gift once per account with unresolved activity, including zero-net history, even after a lock conflict or a failed append. A failed reconciliation also counts a holder whose recorded amount differs from Giving's current placement.

Operational Cutover supplies the start instant and the frozen business time zone. Settlement compares the posting instant and the payment’s local business day against that boundary. It uses Giving’s frozen staged payment time when present and keeps the supplied day for a date-only import. Giving’s receipt date and issuer zone stay unchanged. Settlement uses the entry’s effective time for corrections and voids. No ledger, accounting release or opening balance supplies a date or amount.

For a refund or dispute, the first share that posts fixes the day for its tenant, gift, entry kind and provider source. The same transaction appends the resolved instant from `private.gift_change_happened_at`, normalized evidence, cutover zone and first occurrence reference to `private.field_account_provider_dates`. Reinstatements have their own keys. A delayed share uses the original occurrence's day. The owner-only view `private.field_account_provider_date_conflicts` compares it with current evidence even when Giving writes no further entry. Any change of period requires a separate authorized append-only correction. This migration cannot close or reopen a period. The down file refuses work or activity and restores the original AL-1140 check on an unused installation.
