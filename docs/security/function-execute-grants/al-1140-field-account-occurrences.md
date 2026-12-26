## AL-1140 and AL-1143 occurrences under Field Accounts and the zero assessment

| Function                                                                                            | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.append_field_account_occurrence(uuid, uuid, text, text, uuid, date, jsonb, jsonb)`         | INVOKER  | `postgres` (owner)                      |
| `private.field_accounts_started_at(uuid, uuid, text)`                                               | INVOKER  | `postgres` (owner)                      |
| `private.check_field_account_occurrence(uuid, uuid)`                                                | INVOKER  | `postgres` (owner)                      |
| `private.field_account_occurrence_closed()`                                                         | INVOKER  | `postgres` (owner)                      |
| `private.field_account_occurrence_complete()`                                                       | DEFINER  | `postgres` (owner)                      |
| `tenant_guard.create_field_support_assignment(uuid, uuid, text, text, bigint, boolean, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `private.accounting_earlier_activity(uuid, uuid, date)`                                             | DEFINER  | `postgres` (owner), `tenant_guard`      |

Migration `20270357407000_al1140_field_account_occurrences.sql` adds the first five. `append_field_account_occurrence` is the one way to write an occurrence with its entries and the facts it counts. It checks no person and no organization, so nobody but its owner may call it, and nothing calls it yet. `field_accounts_started_at` answers `NULL`, not started, for every Legal Entity. `check_field_account_occurrence` refuses an occurrence that does not balance, counts no fact, or stores other amounts than the facts it names. The append calls it before it returns. One trigger refuses entries and coverage from a different transaction. It also refuses any more entries or coverage after the first statement that writes entries, even if the same transaction checked its constraints early. The completion function checks every header when its constraint comes due. An after-statement trigger on entries and coverage also checks each affected occurrence with entries once, including additions after an early constraint check inside a single statement.

The migration replaces the last two whole, with the same owner and grants. `create_field_support_assignment` also writes the first assessment policy of a Legal Entity, which says that there is no assessment, together with its first confirmed currency. `accounting_earlier_activity` also finds occurrences, as the kind `field_accounts`. It still returns which kinds of activity there are, never a row.

No role reads or writes `private.field_account_occurrences`, `private.field_account_entries` or `private.field_account_coverage`, neither `service_role` nor `tenant_guard`. `tenant_guard` may read and append assessment policies of the entered organization. Triggers that stay on in replica mode refuse every change of a row in the four tables for every role.
