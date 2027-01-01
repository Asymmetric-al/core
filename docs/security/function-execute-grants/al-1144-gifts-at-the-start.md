## AL-1144 gifts at the start of Field Accounts

| Function                                                          | Security | EXECUTE grantees (exact)           |
| ----------------------------------------------------------------- | -------- | ---------------------------------- |
| `private.field_account_start_lock(uuid, uuid, text)`              | INVOKER  | `postgres` (owner)                 |
| `private.field_account_test_payment(uuid, uuid)`                  | INVOKER  | `postgres` (owner)                 |
| `private.field_account_late_sources(uuid, uuid)`                  | INVOKER  | `postgres` (owner)                 |
| `private.hold_field_account_gift_links(uuid, uuid)`               | INVOKER  | `postgres` (owner)                 |
| `private.process_field_account_gift(uuid, uuid, boolean, uuid)`   | INVOKER  | `postgres` (owner)                 |
| `private.field_account_waiting_changes(uuid, uuid)`               | INVOKER  | `postgres` (owner)                 |
| `private.field_account_gifts_are_held(uuid, uuid, text)`          | INVOKER  | `postgres` (owner)                 |
| `private.hold_field_account_gifts(uuid, uuid, text)`              | INVOKER  | `postgres` (owner)                 |
| `private.queue_field_account_gifts_since_start(uuid, uuid, text)` | INVOKER  | `postgres` (owner)                 |
| `private.field_accounts_have_started(uuid, uuid, text)`           | DEFINER  | `postgres` (owner), `tenant_guard` |
| `private.field_accounts_have_started_for(uuid, uuid)`             | INVOKER  | `postgres` (owner)                 |
| `private.process_field_account_gift(uuid, uuid, boolean)`         | INVOKER  | `postgres` (owner)                 |
| `private.field_account_after_giving()`                            | DEFINER  | `postgres` (owner)                 |
| `private.field_account_live_balance(uuid, uuid)`                  | INVOKER  | `postgres` (owner)                 |

Migration `20270357366917_al1144_gifts_at_the_start.sql` adds the first nine functions and replaces the last five without changing their grants. Migration `20270357366918_al1144_validate_gift_work_reason.sql` only validates a check. Neither starts an entity, opens a new way in for a person or a server, or counts any money.

The start of a Tenant, Legal Entity and currency (AL-1221) calls `hold_field_account_gifts` first and `queue_field_account_gifts_since_start` last. The hold waits for the postings of that scope that have written a row. Before the first start it also removes what a failed start left on the work list, because the opening that is proved next holds those gifts. A posting that comes later doesn't wait for the start. It queues its gift, and the existing retry decides it. The one exception is a posting that changes a gift whose row on the work list the start has just written or removed. It waits until the start ends. The last step queues what was recorded since the boundary and committed before the hold. It appends nothing, and it refuses when the hold is missing. `field_account_gifts_are_held` answers that from the locks of the session itself. All three run as the owner inside the start's own command, which proves the caller's authority first.

`field_accounts_have_started` still answers one yes or no to the role that posts. It now takes a shared transaction lock, so a posting that hears no is finished before a start can commit. While a start is open it answers yes, which only means that the gift is queued. The lock's key is a hash of the scope and gives nothing away.

A row that heard yes comes to `field_account_after_giving`. That trigger puts the ID of the gift or the entry on the work list, in the new column `late_sources`, through the longer form of `process_field_account_gift`. No role but the owner can read or write that column. `field_account_late_sources` names the facts of a gift that its opening does not hold: each original line and each entry that was recorded since the boundary or marked there, and each entry that Giving wrote after such a one. A gift that came late as a whole answers with all of its lines and entries. These are the IDs that an occurrence covers. The list, the pending number, the retry and the close of a Support Cycle (AL-1148) all ask it. AL-1148 has a first version of this function that goes by the instants alone. This migration takes it over.

A gift from before the start stays out of every balance. What came of it since then raises the pending number of the accounts it touches, by one per gift. `field_account_waiting_changes` gives the owner the reason, in the order in which Giving wrote it: each change with its account, line, kind, signed amount, instant and the facts that an occurrence for it must cover, and no donor. The account is empty while the fund or worker has no link yet, or while the linked assignment has no account in the currency. A gift for which it lists nothing leaves the work list. `hold_field_account_gift_links` makes sure that no link of the gift changes while that is decided. The published support balance keeps showing one number, to the same people under the same publication choice.

The down file puts back the earlier texts and check, and AL-1148's version of `field_account_late_sources` where that close is installed. It keeps every gift of a started entity on the work list. The column `late_sources` stays too, because nothing else tells which postings came too late.
