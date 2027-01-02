## AL-1219 comparing a prepared opening with the real gifts

| Function                                                                                      | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.start_field_account_opening_shadow(uuid, uuid, text, uuid, bigint, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.continue_field_account_opening_shadow(uuid, uuid, text, uuid, uuid)`            | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_field_account_opening_shadow(uuid, uuid, text, uuid)`                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.start_field_account_opening_shadow(uuid, uuid, text, uuid, bigint, uuid, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.continue_field_account_opening_shadow(uuid, uuid, text, uuid, uuid)`                  | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_field_account_opening_shadow(uuid, uuid, text, uuid)`                            | INVOKER  | `postgres` (owner), `authenticated`     |
| `private.field_account_opening_shadow_faults(uuid, uuid, text, uuid, text)`                   | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.field_account_opening_shadow_pins(uuid, uuid)`                                       | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.field_account_opening_shadow_changes(uuid, uuid)`                                    | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.field_account_opening_shadow_expected(uuid, uuid)`                                   | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.field_account_opening_shadow_batch(uuid, uuid)`                                      | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.field_account_opening_shadow_proof(uuid, uuid, timestamptz)`                         | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.field_account_opening_shadow_since(uuid, uuid)`                                      | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.field_account_gifts_since_opening(uuid, uuid, timestamptz, uuid, integer)`           | INVOKER  | `postgres` (owner)                      |
| `private.field_account_opening_shadow_places(uuid, uuid)`                                     | INVOKER  | `postgres` (owner)                      |
| `private.field_account_opening_shadow_stale(uuid, uuid, integer)`                             | INVOKER  | `postgres` (owner)                      |
| `private.field_account_opening_rules_sha256()`                                                | INVOKER  | `postgres` (owner)                      |

Migration `20270357366978_al1219_opening_shadow.sql` adds three human commands for assignments with `field_accounts.prepare_opening`, which only Finance staff hold. Each asks for the live assignment and an explicitly granted legal entity. Starting also requires the prepared opening and the version of the last comparison that the page showed.

Each command goes through every gift since the first day, so its `public` wrapper sets `statement_timeout` to 60 seconds. PostgREST applies that in place of the 8 seconds of `authenticated`.

The guard gets no new right on gifts, links or Field Accounts. The functions that posting uses to place a gift, a gift's moves between funds, and the start of Field Accounts stay closed to it, so the `private` definers ask for it. They refuse another entered organization, and they are `STABLE`, so none of them can write. They answer with IDs, counts, amounts, funds and digests, never with a donor. `private.field_account_opening_shadow_faults` is for the readiness review (#1220) and the start (#1221). It only names what is wrong. No function starts an account, posts a gift or moves money.

The digests touched by `start_field_account_opening_shadow`, `continue_field_account_opening_shadow` and `read_field_account_opening_shadow` are `rules_sha256` (SQL rule definitions only) and `result_sha256` (the sealed comparison summary). Because the sealed summary includes a per-line placement hash, it also carries a random `contentSeal` UUID that is never returned to any caller, so `result_sha256` confirms no guess about which worker a gift was for. Only a holder of `field_accounts.prepare_opening` receives `result_sha256`, alongside the same per-account totals and left-out counts in plain form.
