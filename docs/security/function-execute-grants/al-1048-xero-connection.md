## AL-1048 one Xero organization as the books of a Legal Entity

| Function                                                                                                                       | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------------------------------------ | -------- | --------------------------------------- |
| `private.accounting_login_family(uuid, text, text, text)`                                                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.drop_accounting_candidates()`                                                                                         | INVOKER  | `postgres` (owner)                      |
| `tenant_guard.read_accounting_connection(uuid, uuid)`                                                                          | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.begin_accounting_connection(uuid, uuid, text, text, text[], text, uuid)`                                         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.reject_accounting_connection(uuid, uuid, text, uuid)`                                                            | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.place_accounting_login(uuid, uuid, text, timestamptz, uuid)`                                                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.stage_accounting_connection(uuid, uuid, jsonb, text[], text, text, timestamptz, timestamptz, timestamptz, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.confirm_accounting_connection(uuid, uuid, uuid, uuid, text, text, uuid, uuid)`                                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.place_accounting_login(uuid, uuid, text, timestamptz, uuid)`                                                           | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.stage_accounting_connection(uuid, uuid, jsonb, text[], text, text, timestamptz, timestamptz, timestamptz, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.confirm_accounting_connection(uuid, uuid, uuid, uuid, text, text, uuid, uuid)`                                         | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270357356000_al1048_xero_connection.sql` adds `place_accounting_login`, drops `stage_accounting_connection` and `confirm_accounting_connection` of AL-1047 and makes them again with other arguments, and replaces the bodies of `read_`, `begin_` and `reject_accounting_connection` in place. Grants and capabilities stay those of AL-1047: every command but the read needs `accounting.manage_setup`, and beginning a sign-in also a fresh proof.

`place_accounting_login` records which login a returned sign-in belongs to, as a salted digest, and when Xero issued it. It ends the waiting sign-ins of that login in the organization that were issued earlier, also when it then refuses the new one, but only for a sign-in the caller began in this session and assignment. It refuses a sign-in that is not the last one issued, and otherwise answers which grant and generation to encrypt the credentials for. It stores no credential and is refused while `private.outside_books_can_connect` answers no.

`private.drop_accounting_candidates` runs only as a trigger, when a command ends a sign-in that waits for a choice.
