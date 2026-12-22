## AL-3339 refund activation on refund requests (ISM-39)

| Function                                                                                          | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.request_contribution_change(uuid, uuid, text, jsonb, text, boolean, uuid, boolean)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_contribution_change_approvals(uuid, uuid, boolean)`                            | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270254010000_al3339_ism39_refund_activation_request_guard.sql` replaces both functions in place as their owner. Their signatures, marks and grants do not change, and the migration issues no function grant or revoke. A new refund request now needs the organization's `private.staff_refund_activation` row, which the refund reservation already requires. Without it, the request is refused with `Refund unavailable` (55000) and nothing is written. `canRefund` in the posted-changes read now applies the same check. The rollback file restores both earlier bodies with the same grants.
