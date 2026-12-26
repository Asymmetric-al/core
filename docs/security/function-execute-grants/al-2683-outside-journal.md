## AL-2683 the outside journal

| Function                                                                        | Security | EXECUTE grantees (exact) |
| ------------------------------------------------------------------------------- | -------- | ------------------------ |
| `private.outside_journal_apply(bigint, text, uuid, uuid, timestamptz, boolean)` | INVOKER  | `postgres` (owner)       |
| `private.outside_journal_holds_closing(uuid)`                                   | INVOKER  | `postgres` (owner)       |
| `private.outside_journal_record()`                                              | DEFINER  | `postgres` (owner)       |

Migration `20270357423100_al2683_outside_journal.sql` adds the outbox of the outside journal. `outside_journal_record` is the trigger function that records a closing or a donor's stop. It is DEFINER because a donor's stop runs as `tenant_guard`, which may not reach the outbox. `outside_journal_apply` applies one decision of the store again after a restore. `outside_journal_holds_closing` is a condition of the trigger `require_settled_recurring_gifts` on `public.tenants` and runs with the rights of the role that changes the status. `platform.set_tenant_status` does that as `postgres`. A role without EXECUTE is refused, `service_role` too, where the platform's default privileges let it update the table. No application role reaches the functions or the two tables, `private.outside_journal_kinds` and `private.outside_journal_records`.
