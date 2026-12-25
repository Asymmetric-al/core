## AL-3592 Eve model policy lock order

| Function                                                                                 | Security | EXECUTE grantees (exact)           |
| ---------------------------------------------------------------------------------------- | -------- | ---------------------------------- |
| `public.activate_eve_model_policy(uuid, uuid, uuid, text, uuid, text, uuid, text, text)` | DEFINER  | `postgres` (owner), `service_role` |
| `public.rollback_eve_model_policy(uuid, uuid, text, uuid, text, uuid, text, text)`       | DEFINER  | `postgres` (owner), `service_role` |

Migration `20270357386000_al3592_eve_policy_lock_order.sql` changes no
signature, owner, grant or `search_path`. Both functions now lock the row of
`public.eve_governance_state` `FOR UPDATE` at the start instead of `FOR SHARE`,
so two of them at the same moment no longer deadlock.

The rollback file restores the shared lock.
