## AL-1082 balance windows

| Function                                                                                             | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.keep_settlement_balance_page(private.settlement_accounts, jsonb, timestamp with time zone)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.settlement_balance_window(uuid, text)`                                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.settlement_catalog_version()`                                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_payout(uuid, uuid, text, text, integer)`                                          | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.record_settlement_page(uuid, uuid, uuid, jsonb)`                                       | DEFINER  | `tenant_guard` (owner), `service_role`  |

Migration `20270357366753_al1082_balance_windows.sql` keeps activity through the second of each transfer. The existing worker checks the lease and the locked test account before recording a page. Only a complete set of pages with distinct movement IDs yields a window. The tables keep the same tenant isolation and append-only protections as the payout snapshots.

A new reading replaces observations within its own range. Its final page carries forward the pinned revisions that just left the overlap, separately for each currency and balance type on that account. The interval starts just after the previous transfer second or at the first observed movement. A gap breaks continuity. The page count and read time describe the latest reading. The digest covers all movements in the interval and the classification catalog version.

The payout reader requires `accounting.view` for the legal entity. It returns amounts and counts for one bounded interval of one balance. The internal observation IDs, provider digests and account references stay private. A window never gives authority to post the transfer or assign any movement to it.

The rollback removes the classification version grant added here. It refuses once a balance page has been recorded.
