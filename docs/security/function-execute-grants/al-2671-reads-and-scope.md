## AL-2671 reads and scope (gift lines, gift holds and Eve model policies)

| Function                                                                                                                                                      | Security | EXECUTE grantees (exact)            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `private.eve_model_policy_mutate(text, uuid, uuid, text, jsonb)`                                                                                              | DEFINER  | `postgres` (owner), `tenant_guard`  |
| `public.activate_eve_model_policy(uuid, uuid, uuid, text, uuid, text, uuid, text, text)`                                                                      | DEFINER  | `postgres` (owner), `service_role`  |
| `public.apply_eve_model_budget_override(uuid, uuid, text, text, bigint, bigint, bigint, bigint, timestamptz, text, uuid, text, uuid, text, uuid, text, text)` | DEFINER  | `postgres` (owner), `service_role`  |
| `public.create_eve_model_budget_override(uuid, text, text, bigint, bigint, bigint, bigint, timestamptz, text, uuid, text, uuid, text, uuid, text, text)`      | DEFINER  | `postgres` (owner), `service_role`  |
| `public.evaluate_eve_model_policy_draft(uuid, text, text, jsonb, uuid, text, uuid, text, uuid, text, text)`                                                   | DEFINER  | `postgres` (owner), `service_role`  |
| `public.line_based_gift_lines(uuid, uuid[])`                                                                                                                  | DEFINER  | `postgres` (owner), `service_role`  |
| `public.staff_staged_gift_holds(uuid)`                                                                                                                        | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270357359000_al2671_reads_and_scope.sql` changes no signature, owner
or grant. `line_based_gift_lines` gets two planner settings, so a page of gifts
reads only the lines of that page. `staff_staged_gift_holds` answers a payment
dispute hold only to staff who may apply corrections. The evaluate, activate and
budget-override functions act on platform model policies only.

The rollback file takes the two settings away and restores the earlier bodies.
