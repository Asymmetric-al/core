## AL-2683 the outside journal for identity and access decisions

| Function                                                                                                   | Security | EXECUTE grantees (exact) |
| ---------------------------------------------------------------------------------------------------------- | -------- | ------------------------ |
| `private.outside_journal_apply_identity(bigint, text, uuid, uuid, uuid, timestamptz, boolean, uuid, uuid)` | INVOKER  | `postgres` (owner)       |
| `private.outside_journal_close_login(uuid, timestamptz)`                                                   | INVOKER  | `postgres` (owner)       |
| `private.outside_journal_end_donor_account(uuid, uuid, uuid)`                                              | INVOKER  | `postgres` (owner)       |
| `private.outside_journal_has_donor_account(uuid, uuid)`                                                    | INVOKER  | `postgres` (owner)       |
| `private.outside_journal_login_ended(uuid, boolean)`                                                       | INVOKER  | `postgres` (owner)       |
| `private.outside_journal_record_closed_login()`                                                            | DEFINER  | `postgres` (owner)       |
| `private.outside_journal_record_identity()`                                                                | DEFINER  | `postgres` (owner)       |

Migration `20270357366952_al2683_journal_identity_records.sql` adds nine kinds of decision to the outside journal. `outside_journal_record_identity` is the trigger function that records them, except a closed login, which `outside_journal_record_closed_login` records. Both are DEFINER because these decisions run as `tenant_guard`, `service_role`, the auth server or the owner, and only the owner may reach the outbox. They write ids and a time, and nothing while the journal is off. Migration `20270357366953_al2683_journal_identity_replay.sql` adds the replay. `outside_journal_apply_identity` applies one decision of the store again after a restore, and the other four are its steps. It runs `private.erase_person` and `public.close_account` without a request from the person, so only `postgres` may run it. No application role reaches these functions or the table `private.outside_journal_proofs`.
