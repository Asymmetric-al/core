## AL-3339 ISM-19 invitation mint refusal

| Function                                                       | Security | EXECUTE grantees (exact)               |
| -------------------------------------------------------------- | -------- | -------------------------------------- |
| `tenant_guard.read_member_invitation_dispatch(uuid,uuid,uuid)` | DEFINER  | `tenant_guard` (owner), `service_role` |

Migration `20270311090000_al3339_invitation_mint_refusal.sql` adds `live_unminted` to the service-only dispatch read. After a repeated mint refusal the worker can identify an outstanding invitation even if the organization reactivates before the read. Minting still requires an active organization. The public wrapper, function signature, owner and grants are unchanged.
