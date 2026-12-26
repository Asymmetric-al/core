## AL-1081 payout composition: which movements make up a payout, by gift and Fund

| Function                                                                           | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.keep_payout_members(uuid, uuid, text, jsonb, timestamptz)`                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.keep_settlement_snapshot(uuid, uuid, text, text[], integer, timestamptz)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.settlement_component_class(text, text)`                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.settlement_next_read(uuid)`                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.settlement_payout_bank_lines(uuid, uuid, text, bigint, date, text)`       | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.settlement_payout_composition(uuid, uuid, text, integer, text, integer)`  | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.settlement_payout_entries(uuid, uuid, text, timestamptz, text, integer)`  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.settlement_payout_listed(boolean, text, text)`                            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.settlement_payout_problems(uuid, text, integer, text[])`                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.settlement_payouts_to_list(uuid, jsonb)`                                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.settlement_snapshot_stale(uuid, text)`                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `public.read_payout(uuid, uuid, text, text, integer)`                              | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_payouts(uuid, uuid, timestamptz, text, integer)`                      | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.read_payout(uuid, uuid, text, text, integer)`                        | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_payouts(uuid, uuid, timestamptz, text, integer)`                | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.record_settlement_page(uuid, uuid, uuid, jsonb)`                     | DEFINER  | `tenant_guard` (owner), `service_role`  |

Migration `20270357420020_al1081_payout_composition.sql` replaces `private.settlement_next_read` and `tenant_guard.record_settlement_page` with their owners and grants unchanged, lets `tenant_guard` run `private.settlement_component_class`, and adds the rest. The two reads answer a signed-in person who may see accounting, for one Legal Entity they may act in. `settlement_payout_composition` is a definer because `tenant_guard` does not read what a gift line names. It refuses any organization but the one entered and answers sums, ids and the names of Funds that have no worker.
