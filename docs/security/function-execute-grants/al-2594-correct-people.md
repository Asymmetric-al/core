## AL-2594 correct people when an import is taken back

| Function                                                                                                                            | Security | EXECUTE grantees (exact)           |
| ----------------------------------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------- |
| `tenant_guard.correct_people_record(uuid, jsonb)`                                                                                   | INVOKER  | `postgres` (owner), `tenant_guard` |
| `tenant_guard.correct_reversal_item(public.imports_migration_import_reversals, bigint, text, boolean, jsonb)`                       | INVOKER  | `postgres` (owner), `tenant_guard` |
| `tenant_guard.correct_reversal_page(public.imports_migration_import_reversals, integer, uuid, bigint)`                              | INVOKER  | `postgres` (owner), `tenant_guard` |
| `tenant_guard.earlier_value(public.imports_migration_import_reversals, jsonb)`                                                      | INVOKER  | `postgres` (owner), `tenant_guard` |
| `tenant_guard.household_is_emptied(public.imports_migration_import_reversals, jsonb)`                                               | INVOKER  | `postgres` (owner), `tenant_guard` |
| `tenant_guard.lock_people_corrections(uuid, jsonb)`                                                                                 | INVOKER  | `postgres` (owner), `tenant_guard` |
| `tenant_guard.reversal_changes(public.imports_migration_import_reversals, public.imports_migration_reversal_items[], uuid, bigint)` | INVOKER  | `postgres` (owner), `tenant_guard` |
| `tenant_guard.waiting_households(public.imports_migration_import_reversals, public.imports_migration_reversal_items[])`             | INVOKER  | `postgres` (owner), `tenant_guard` |

Migration `20270357470500_al2594_correct_people.sql` adds all of these functions and replaces none.

Nobody can call them from outside: they have no `public` wrapper. The worker entry `apply_reversal_chunk` of AL-2598 calls `correct_reversal_page`, which makes the next corrections of an attempt that its caller has locked, and stores one outcome for each in the same transaction.

`lock_people_corrections` and `correct_people_record` belong to the owner of people. That owner is not connected, so both answer `paused`, and the page then changes nothing. The owner that replaces them runs in the caller's transaction. It takes all locks of a page in its first function, compares the last write under these locks in the second, and returns a receipt or the reason why something stays as it is. An answer that does not fit the correction stops the page and takes it back.

A change carries the earlier value of a field to its owner, and the dispatch request, the generation and the fencing token of the delivery that asks for it. No answer, outcome or refusal repeats the value.
