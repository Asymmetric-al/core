## AL-695 one split rule and its preview

| Function                                                                                          | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.split_by_weight(bigint,bigint[])`                                                        | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.designated_split(uuid,uuid,bigint)`                                                      | INVOKER  | `postgres` (owner)                      |
| `private.amount_correction_split(uuid,uuid,bigint)`                                               | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.historic_designated_balances(uuid,uuid,uuid[])`                                          | INVOKER  | `postgres` (owner)                      |
| `private.refund_allocations(uuid,uuid,bigint,jsonb)`                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.write_posted_correction(tenant_guard.command_context,uuid,integer,uuid,text,jsonb,text)` | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.preview_posted_gift_split(uuid,uuid,integer,text,bigint)`                           | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.preview_posted_gift_split(uuid,integer,text,bigint)`                                      | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270313030000_al695_one_split_rule.sql` adds the three helpers and the two preview functions, and replaces `private.historic_designated_balances`, `private.refund_allocations` and `private.write_posted_correction` in place with the same signature, owner, marks, grants and empty search path. `private.split_by_weight` holds the ledger's one split rule and touches no table. The preview runs the checks of the posting commands on the caller's own session: `admin.gifts.manage`, and then the capability of the refund or the correction. It answers what each line would lose or gain, and writes nothing. The rollback file restores the three earlier bodies and drops the five new functions.
