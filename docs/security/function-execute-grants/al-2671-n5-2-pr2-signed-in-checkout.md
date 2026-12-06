## Functions added or changed by AL-2671 (N5 part 2, pull request 2, signed-in checkout on Core)

| Function                                                                                                                     | Security | EXECUTE grantees (exact)                    |
| ---------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------- |
| `private.lock_donor_assignment(uuid, uuid)`                                                                                  | DEFINER  | `postgres` (owner), `tenant_guard`          |
| `private.own_giving_record(uuid, uuid, jsonb)`                                                                               | DEFINER  | `postgres` (owner), `tenant_guard`          |
| `private.take_intake_attempt_for(uuid, text, text, text, uuid)`                                                              | DEFINER  | `postgres` (owner), `tenant_guard`          |
| `private.giving_config_for(uuid, jsonb, uuid)`                                                                               | DEFINER  | `postgres` (owner), `tenant_guard`          |
| `tenant_guard.signed_in_gift(uuid, jsonb, text, jsonb)`                                                                      | DEFINER  | `tenant_guard` (owner), `service_role`      |
| `public.signed_in_gift_for_fund(uuid, text, jsonb)`                                                                          | INVOKER  | `postgres` (owner), `service_role`          |
| `public.signed_in_gift_for_worker(uuid, text, jsonb)`                                                                        | INVOKER  | `postgres` (owner), `service_role`          |
| `public.take_intake_attempt(text, text, text, text, uuid)`                                                                   | DEFINER  | `postgres` (owner), `service_role`          |
| `public.checkout_giving_config(text, jsonb, text, uuid)`                                                                     | DEFINER  | `postgres` (owner), `anon`, `authenticated` |
| `public.begin_line_gift(text, text, text, jsonb, bigint, text, boolean, text, jsonb, jsonb, uuid)`                           | INVOKER  | `postgres` (owner), `service_role`          |
| `tenant_guard.begin_line_gift(uuid, text, text, text, jsonb, bigint, text, boolean, text, jsonb, jsonb, uuid)`               | DEFINER  | `tenant_guard` (owner), `service_role`      |
| `tenant_guard.check_signed_in_repeat_gift(uuid, text, text, jsonb, bigint, uuid, jsonb)`                                     | DEFINER  | `tenant_guard` (owner), `service_role`      |
| `tenant_guard.begin_checked_line_gift(uuid, text, text, text, jsonb, bigint, text, boolean, text, jsonb, jsonb, uuid, text)` | DEFINER  | `tenant_guard` (owner), `service_role`      |

Migration `20261219010000_n5_2_signed_in_checkout.sql` gives a signed-in gift on Core its organization from the designation, not from the host.

- **The wrappers.** `public.signed_in_gift_for_fund` and `public.signed_in_gift_for_worker` are the two read-only wrappers. They are `SECURITY INVOKER`, run with an empty search path and take no tenant argument. Each reads the tenant of its one fund or worker and passes it to `tenant_guard.signed_in_gift`.
- **The guard command.** `tenant_guard.signed_in_gift` enters that tenant first and holds the organization. It rechecks the designation and, for every step but `guest_way`, holds the verified person's live donor assignment through `private.lock_donor_assignment` and requires a giving record of the login's own there through `private.own_giving_record`. Only then does it answer config, limit, the repeat check or the gift, each under a key that is the login's own (`login:<user>:` and the SHA-256 of the client's key).
- **The login's own record.** `private.own_giving_record` is read only. It is true when settlement will find the gift's donor through the login: its account link, its one worker row or its donor row, or else its own address confirmed by Auth when no donor with that address is owned by another login. A typed address never chooses the donor.
- **The private helpers.** `private.take_intake_attempt_for` and `private.giving_config_for` are the limiter's and the config read's bodies, moved out unchanged so the guest and signed-in paths share them.
- **The guest paths.** `public.take_intake_attempt`, `public.checkout_giving_config` and `public.begin_line_gift` now carry guests only, on the website surface.
- **The guard commands.** The three guard commands move their account branch from the organization's home name to the donor assignment. Each keeps its owner, signature and grants, and was changed as `tenant_guard`.
- **The domain record's lock bound.** `public.record_domain_check(bigint, timestamptz, text, uuid, uuid, jsonb)` now runs with `lock_timeout = '5s'`; its body, owner (`postgres`), `SECURITY INVOKER` mode and `service_role` grant are unchanged. A record held behind another check's lock for 5 seconds is refused with `55P03` and rolls back whole; the service answers `503` `CHECK_RECORD_UNAVAILABLE`, which says nothing was recorded.
- **Dropped.** The host wrappers `public.check_signed_in_repeat_gift(text, text, text, jsonb, bigint, uuid, jsonb)` and `public.begin_checked_line_gift(text, text, text, jsonb, bigint, text, boolean, text, jsonb, jsonb, uuid, text)` are dropped.
