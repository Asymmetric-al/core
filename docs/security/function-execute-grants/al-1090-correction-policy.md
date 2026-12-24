## AL-1090 the correction posting policy

| Function                                                                                                                           | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.correction_causes()`                                                                                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_policy_choices()`                                                                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_policy_content(text, integer, jsonb)`                                                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_policy_books_problem(uuid, uuid, text, jsonb)`                                                                 | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.correction_answer(uuid, uuid, jsonb, text, text, date, date, date, text, text, tenant_guard.command_context)`             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.correction_policy_evaluation(uuid, uuid, text, text, date, date, date, bigint, text, text, tenant_guard.command_context)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.correction_preview(uuid, uuid, jsonb, jsonb)`                                                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_accounting_policy(uuid, uuid, text, integer, jsonb)`                                                            | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.confirm_accounting_policy(uuid, uuid, text, integer, jsonb, bigint, text, boolean, text, uuid, uuid)`                | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357372000_al1090_correction_policy.sql` adds one more kind of rules, `corrections`, to the policy versions of AL-1052. It adds no request-callable function. Four standing functions are replaced with the same signature, owner, mode and grantees: `private.accounting_policy_choices()`, `private.accounting_policy_content(text, integer, jsonb)` and the two guarded commands. The rules for gifts and their text stay as they were.

`private.correction_policy_evaluation` is the one question every command that books a correction asks about its date. It reads the confirmed version, refuses what the list doesn't offer, and writes nothing. No request role can call it. `private.correction_answer` applies one text and also serves the preview, where nobody has confirmed the text yet.
