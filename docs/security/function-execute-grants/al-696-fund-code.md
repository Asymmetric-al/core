## AL-696 fund code (the readable, stable name of a fund)

| Function                                                    | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------- | -------- | --------------------------------------- |
| `private.fund_code_is_fixed(uuid, uuid)`                    | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.fund_code_names_worker(uuid, text)`                | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.funds_default_fund_code()` (trigger)               | INVOKER  | `postgres` (owner)                      |
| `public.organization_fund_fixed_codes(uuid)`                | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.set_organization_fund_code(uuid, uuid, text)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.organization_fund_fixed_codes(uuid)`          | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.set_organization_fund_code(uuid, uuid, text)` | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270313010000_al696_fund_code.sql` adds `public.funds.fund_code` and
the one command that changes it. The trigger gives every new fund a code made
from its own ID, whoever inserts it. `set_organization_fund_code` and
`organization_fund_fixed_codes` need `contributions.manage_settings`, like every
other fund command; only administrators hold it. The command writes one
`crm_command_logs` row and one `audit_logs` row with the code before and after.
A code that is taken, that has the form of another fund's first code, or that
names a withheld worker gets one refusal (`fund_code_unavailable`).

The two `private` helpers answer only true or false, refuse a tenant other than
the one the guard set, and no request role may run them. `tenant_guard` runs
them because it cannot read corrections of posted gifts or withheld names.

`tenant_guard` gains `SELECT` and `UPDATE` of `fund_code` on `public.funds`.
`authenticated` gets no direct write.

The rollback file drops the command, the reader and the two helpers. It keeps
the column, the codes, the trigger, the `field_policies` rows and the guard's
`SELECT`, and takes back the guard's `UPDATE`, so every new fund can still be
saved and no code can change.
