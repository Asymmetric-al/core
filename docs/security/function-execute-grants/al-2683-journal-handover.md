## AL-2683 confidential Support handover recovery

| Function                                   | Security | EXECUTE grantees (exact) |
| ------------------------------------------ | -------- | ------------------------ |
| `private.outside_journal_source()`         | DEFINER  | `postgres` (owner)       |
| `private.outside_journal_handover()`       | DEFINER  | `postgres` (owner)       |
| `private.outside_journal_handover_state()` | INVOKER  | `postgres` (owner)       |

Migration `20270357366709_al2683_journal_handover.sql` adds two trigger functions so the existing Support and Care commands can maintain the private source identity and outbox without receiving privileges on either. The owner alone compares the restored custody evidence with the last writer checkpoint. No application role receives access to the new table, functions or journal.
