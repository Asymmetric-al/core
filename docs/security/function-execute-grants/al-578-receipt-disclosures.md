## AL-578 receipt disclosures (what a receipt says the donor received, and when it waits)

| Function                                                                       | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------ | -------- | --------------------------------------- |
| `private.receipt_disclosure(text, text, text, bigint, jsonb, boolean)`         | INVOKER  | `postgres` (owner)                      |
| `private.receipt_leaves_out_an_answer(uuid, uuid)`                             | INVOKER  | `postgres` (owner)                      |
| `private.receipt_file_template(gift_receipt_facts)`                            | INVOKER  | `postgres` (owner)                      |
| `private.answered_receipt_lines(gift_receipt_facts, boolean)`                  | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.release_answered_receipt(uuid, uuid, boolean)`                        | INVOKER  | `postgres` (owner)                      |
| `private.release_answered_receipts(integer)`                                   | INVOKER  | `postgres` (owner)                      |
| `private.release_receipt_of_answer(uuid, uuid)`                                | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.receipt_answer_task()`                                                | DEFINER  | `postgres` (owner)                      |
| `private.receipt_deductibility(jsonb, bigint)` (replaced)                      | INVOKER  | `postgres` (owner)                      |
| `private.serialize_receipt_fact_version()` (replaced)                          | DEFINER  | `postgres` (owner)                      |
| `private.gift_receipt_files_seed()` (replaced)                                 | DEFINER  | `postgres` (owner)                      |
| `private.receipt_file_admitted(gift_receipt_files)` (replaced)                 | INVOKER  | `postgres` (owner)                      |
| `private.receipt_target_admission(uuid, uuid)` (replaced)                      | INVOKER  | `postgres` (owner)                      |
| `private.current_receipt_file_projection(uuid, uuid)` (replaced)               | INVOKER  | `postgres` (owner)                      |
| `public.gift_receipt_file_claim(integer, integer, uuid[])` (replaced)          | DEFINER  | `postgres` (owner), `service_role`      |
| `public.gift_receipt_file_hold()` (replaced)                                   | DEFINER  | `postgres` (owner), `service_role`      |
| `tenant_guard.set_gift_line_deductibility(uuid, uuid, jsonb, text)` (replaced) | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.gift_deductibility_inputs(uuid, uuid)` (replaced)                | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270350090000_al578_receipt_disclosures.sql` makes a U.S. receipt say
what the donor received, and holds the receipt of a gift of 250 US dollars or
more until staff have answered. The ten replaced functions keep their
signature, owner, mode and grants.

`private.release_receipt_of_answer` is the one new function a request can reach.
`tenant_guard` runs it at the end of `set_gift_line_deductibility`, which needs
`contributions.apply_corrections`. It refuses any tenant but the one of the
request, and it can only add the next receipt version of that donation's gift,
with the answers already saved. The other new functions run inside it, inside
the receipt job, or as a trigger.

`tenant_guard` also runs `private.answered_receipt_lines`, inside
`gift_deductibility_inputs`, to say whether staff's present answers differ from
the ones a receipt keeps. It is `STABLE`, reads with the guard's own rights and
changes nothing.

`private.receipt_answer_task` is the trigger that opens and closes one task for a
gift whose receipt waits. The task names no amount and no answer. Its attention
item is visible only with `contributions.apply_corrections`.

`authenticated` and `anon` get no privilege on the four new columns of
`public.gift_receipt_facts`.

The rollback file restores the ten functions and the read policy, and drops the
eight new functions and the trigger. It keeps the columns and what they hold.
