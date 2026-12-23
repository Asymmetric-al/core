## AL-1053 a posted gift becomes one balanced accounting effect

| Function                                                                        | Security | EXECUTE grantees (exact)           |
| ------------------------------------------------------------------------------- | -------- | ---------------------------------- |
| `private.accounting_gift_line_terms(uuid, uuid)`                                | DEFINER  | `postgres` (owner)                 |
| `private.accounting_books_position(uuid, uuid, text, date)`                     | INVOKER  | `postgres` (owner)                 |
| `private.accounting_gift_kind(uuid, uuid)`                                      | DEFINER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_gift_content(jsonb, jsonb)`                                 | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_source_evidence(uuid, uuid, text)`                          | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.accounting_posting_intent_closed()`                                    | INVOKER  | `postgres` (owner)                 |
| `private.accounting_posting_intent_complete()`                                  | DEFINER  | `postgres` (owner)                 |
| `tenant_guard.admit_posted_gift_to_accounting(uuid, uuid, uuid, integer, uuid)` | INVOKER  | `postgres` (owner), `tenant_guard` |

Migration `20270356910000_al1053_accounting_effects.sql` adds one step that a guarded command runs after it entered the organization. No command runs it yet: #1063 brings the caller, its capability and its audit row, and runs the step only inside its release transaction, so a refused release rolls the intent back. #1062 reads `private.accounting_gift_kind` and `private.accounting_gift_content`, which store nothing. No request role can run it, the service role included, and it has no `public` wrapper. It refuses to run for an organization that was not entered.

The step appends one intent, its effect lines and its coverage units, or writes nothing and answers why. Triggers that stay on in replica mode refuse a change, a removal and a later addition for every role, and prove at commit that the effect equals the gift and books every line of it once.

`private.accounting_gift_kind` is a definer because the guard reads neither `posted_gift_lines.purpose_snapshot` nor `posted_gift_successors`. It answers for the entered organization only and returns identifiers, amounts, dates, digests and closed words, never a name, a note or the text of a deductibility answer. `private.accounting_source_evidence` returns the revision and digest of the newest readiness record; the step calls it after the source answered `ready`, under the same shared lock. `private.accounting_gift_line_terms` and `private.accounting_books_position` answer that nothing is recorded, so every real gift waits today. Whoever replaces them keeps their grants.
