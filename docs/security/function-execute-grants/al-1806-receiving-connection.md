## AL-1806 the receiving side of the Resend connection

| Function                                                                                 | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.asked_in_time(timestamptz)`                                                     | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.drop_receiving_lookups(uuid)`                                                   | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.end_receiving_lookup(uuid, integer, uuid)`                                      | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.end_receiving_secrets(uuid, text, text, text, integer)`                         | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.end_receiving_with_connection()`                                                | DEFINER  | `postgres` (owner)                      |
| `private.last_good_receiving_check(uuid, integer)`                                       | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.lock_mail_receiving(uuid)`                                                      | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.mail_domain_claims(text[])`                                                     | INVOKER  | `postgres` (owner)                      |
| `private.mail_on_shared_path(uuid, text)`                                                | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.mail_receiving_connections(uuid)`                                               | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.mail_receiving_domain_records(uuid, uuid, text)`                                | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.mail_receiving_domains(uuid, integer)`                                          | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.mail_receiving_elsewhere(uuid, text[], text[])`                                 | DEFINER  | `tenant_guard`, `postgres` (owner)      |
| `private.mail_receiving_held(uuid)`                                                      | DEFINER  | `tenant_guard`, `postgres` (owner)      |
| `private.mail_receiving_impact(uuid)`                                                    | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.mail_receiving_reviewed(uuid, jsonb)`                                           | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.mail_receiving_now(uuid)`                                                       | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.mail_receiving_sent(uuid, text)`                                                | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.note_moved_domains(uuid, uuid, text)`                                           | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.note_receiving_change(uuid, uuid, text, jsonb)`                                 | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.owe_receiving_lookup(uuid, integer, timestamptz)`                               | INVOKER  | `tenant_guard`, `postgres` (owner)      |
| `private.receiving_account_in_use(uuid, integer)`                                        | INVOKER  | `postgres` (owner)                      |
| `public.disconnect_tenant_email_after_review(uuid, jsonb)`                               | INVOKER  | `authenticated`, `postgres` (owner)     |
| `public.mail_receiving_change(uuid, uuid, text, integer, text, text, jsonb)`             | INVOKER  | `service_role`, `postgres` (owner)      |
| `public.mail_receiving_check_context(uuid, uuid, text)`                                  | INVOKER  | `service_role`, `postgres` (owner)      |
| `public.mail_receiving_domain_context(uuid, uuid, text)`                                 | INVOKER  | `service_role`, `postgres` (owner)      |
| `public.mail_receiving_key_known(uuid, uuid, text, text)`                                | INVOKER  | `service_role`, `postgres` (owner)      |
| `public.mail_receiving_record_check(uuid, uuid, text, integer, jsonb)`                   | INVOKER  | `service_role`, `postgres` (owner)      |
| `public.mail_receiving_record_domain(uuid, uuid, text, jsonb)`                           | INVOKER  | `service_role`, `postgres` (owner)      |
| `public.mail_receiving_reseal(uuid, uuid, text, text, text)`                             | DEFINER  | `service_role`, `postgres` (owner)      |
| `public.mail_receiving_save_key(uuid, uuid, text, integer, jsonb)`                       | INVOKER  | `service_role`, `postgres` (owner)      |
| `public.mail_receiving_sealed(uuid, integer)`                                            | DEFINER  | `service_role`, `postgres` (owner)      |
| `public.mail_receiving_status(uuid, uuid, text)`                                         | INVOKER  | `service_role`, `postgres` (owner)      |
| `tenant_guard.disconnect_tenant_email_settings(uuid)`                                    | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.disconnect_tenant_email_settings(uuid, jsonb)`                             | DEFINER  | `authenticated`, `tenant_guard` (owner) |
| `tenant_guard.mail_receiving_change(uuid, uuid, uuid, text, integer, text, text, jsonb)` | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.mail_receiving_check_context(uuid, uuid, uuid, text)`                      | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.mail_receiving_domain_context(uuid, uuid, uuid, text)`                     | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.mail_receiving_key_known(uuid, uuid, uuid, text)`                          | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.mail_receiving_record_check(uuid, uuid, uuid, text, integer, jsonb)`       | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.mail_receiving_record_domain(uuid, uuid, uuid, text, jsonb)`               | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.mail_receiving_save_key(uuid, uuid, uuid, text, integer, jsonb)`           | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.mail_receiving_status(uuid, uuid, uuid, text)`                             | DEFINER  | `service_role`, `tenant_guard` (owner)  |
| `tenant_guard.require_receiving_administrator(uuid, uuid, uuid)`                         | INVOKER  | `tenant_guard`, `postgres` (owner)      |

Migration `20270357366822_al1806_receiving_connection.sql` keeps Disconnect on the caller’s session. Both forms lock the connection before comparing the reviewed impact. Instead of an impact the second form also takes exactly `{"unreviewed": true}`: the answer of an administrator who was told that the receiving details could not be read and that all of receiving ends. The earlier one-argument command accepts only a sender with no receiving setup. The migration also replaces the body of `tenant_guard.upsert_tenant_email_settings(uuid, jsonb)` and keeps its grants: in the same transaction it refuses a sending key that is or was saved here for receiving. The two impact helpers run only inside the guard. The receiving wrappers in `public` take an assignment and a person and look up the organization; the commands behind them check again that this person is a tenant administrator there now, so the server key alone opens nothing. `private.mail_receiving_elsewhere` is a DEFINER function because one Resend account may take the mail of one organization only, and the guard cannot see another organization. It answers true or false about the organization entered and names nobody. The two functions it asks, `private.mail_domain_claims` and `private.receiving_account_in_use`, read every organization, so the guard cannot call them. `private.mail_receiving_held` is a DEFINER function because the guard does not read the events that are on hold: it refuses any organization but the one entered and answers how many messages of that organization wait there and since when, never which. `private.end_receiving_with_connection` runs only as a trigger, when an organization disconnects Resend. `public.mail_receiving_sealed` and `public.mail_receiving_reseal` read and store sealed text across organizations, for the change of the encryption key only.
