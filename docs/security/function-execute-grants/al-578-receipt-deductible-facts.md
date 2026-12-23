## AL-578 receipt deductible facts (what a receipt states as deductible, and why)

| Function                                                        | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.current_receipt_source(uuid, uuid)` (replaced)         | INVOKER  | `postgres` (owner)                      |
| `private.deductibility_in_force(uuid, uuid, uuid)`              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.gift_line_answers(uuid, uuid, uuid)`                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.receipt_deductibility(jsonb, bigint)`                  | INVOKER  | `postgres` (owner)                      |
| `private.receipt_fact_lines(uuid, uuid)` (replaced)             | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.serialize_receipt_fact_version()` (replaced)           | DEFINER  | `postgres` (owner)                      |
| `tenant_guard.gift_deductibility_inputs(uuid, uuid)` (replaced) | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270277070000_al578_receipt_deductible_facts.sql` freezes, on each
line of a new receipt version, the answer to "what did the donor receive in
return" and the amount that follows from it. The four replaced functions keep
their signature, owner, mode and grants.

`private.deductibility_in_force` picks the answer of a fund, then the default of
the legal entity, then the organization's. `tenant_guard` runs it because
`gift_deductibility_inputs` compares the current answer with the one on the
receipt. `private.gift_line_answers` finds the line the donor gave behind each
line of the staged gift, and staff's own answer for it; the reader needs it for
the same comparison. Both read with the rights of their caller, and write
nothing. `private.receipt_deductibility`
is arithmetic on its arguments, reads no table, and only its owner may run it.

`gift_deductibility_inputs` still needs `contributions.apply_corrections`. It
now also returns the number, version, date, total and deductible amount of the
gift's current receipt, whether the receipt used the answers, whether an answer
differs now, and whether an answer for one line does not fully apply to it.

The migration takes `SELECT (lines_snapshot)` on `public.gift_receipt_facts`
from `authenticated`. The line snapshot is now read by the server only, because
it holds staff's answers. `authenticated` keeps the other columns it had. The
global field policy rows of `lines_snapshot` allow no export any more.

The rollback file restores the four functions and drops the three new ones. It
leaves the answers in the versions already issued, does not give
`SELECT (lines_snapshot)` back, and leaves the field policy rows as they are.
