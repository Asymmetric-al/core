## AL-575 deductibility policy (what the donor received in return)

| Function                                                                                | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.deductibility_answer(text, bigint, text, text)`                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.donation_intake_lines_sealed()` (trigger, replaced)                            | INVOKER  | `postgres` (owner)                      |
| `private.read_deductibility_answer(jsonb)`                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.read_deductibility_reason(text)`                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.set_tenant_deductibility_default(uuid, text)`                                  | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.tenant_deductibility_default(uuid)`                                            | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `public.deductibility_defaults(uuid)`                                                   | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.gift_deductibility_inputs(uuid, uuid)`                                          | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.set_deductibility_default(uuid, uuid, text, text)`                              | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.set_fund_deductibility(uuid, uuid, jsonb, text)`                                | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.set_gift_line_deductibility(uuid, uuid, jsonb, text)`                           | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.deductibility_defaults(uuid)`                                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.gift_deductibility_inputs(uuid, uuid)`                                    | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.log_deductibility(tenant_guard.command_context, text, text, uuid, jsonb)` | INVOKER  | `tenant_guard` (owner)                  |
| `tenant_guard.set_deductibility_default(uuid, uuid, text, text)`                        | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.set_fund_deductibility(uuid, uuid, jsonb, text)`                          | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.set_gift_line_deductibility(uuid, uuid, jsonb, text)`                     | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270268184000_al575_deductibility_policy.sql` adds the answer to
"what did the donor receive in return" and the commands that keep it. The three
commands and the two readers are human commands. `set_fund_deductibility`,
`set_deductibility_default` and `deductibility_defaults` need
`contributions.manage_settings`, like every other fund command; only
administrators hold it. `gift_deductibility_inputs` and
`set_gift_line_deductibility` need `contributions.apply_corrections`, which
Finance holds too. Each command writes one `crm_command_logs` row and one `audit_logs` row with the
answer before, the answer after and the reason. The `private` functions are
helpers and no request role may run them. `tenant_guard` runs the two that read
and write the organization's default, because it holds no privilege on
`public.tenants`.

`private.donation_intake_lines_sealed()` is replaced in place with the same
owner, mode and grants. It still refuses every DELETE and every UPDATE that
changes what the donor gave. It lets only the four answer columns change.

`tenant_guard` gains `SELECT` and `UPDATE` of the four answer columns on
`public.funds`, `UPDATE` of the four on `public.donation_intake_lines`, and
`UPDATE (deductibility_policy)` on `public.legal_entities`. `authenticated` gets
no direct write.

The rollback file drops the added functions and restores the trigger function.
It keeps the columns and the answers in them.
