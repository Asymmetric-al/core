## AL-2683 outside journal for confidential Support handovers

| Function                                                                      | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.outside_journal_source()`                                            | DEFINER  | `postgres` (owner)                      |
| `private.outside_journal_handover()`                                          | DEFINER  | `postgres` (owner)                      |
| `private.outside_journal_handover_state()`                                    | INVOKER  | `postgres` (owner)                      |
| `tenant_guard.support_bulk_move_conversations(uuid,text[],text,text,boolean)` | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357366701_al2683_journal_handover.sql` adds two trigger functions so the existing Support and Care commands can maintain the private source identity and outbox without receiving privileges on either. The owner alone compares the restored custody evidence with the last writer checkpoint. No application role receives access to the new table, functions or journal.

The existing bulk move command keeps its grants. A selection made before a transfer still gets the ordinary unavailable response. The saved batch and any retry exclude the transferred conversation. The command saves no batch when the whole selection has already transferred.
