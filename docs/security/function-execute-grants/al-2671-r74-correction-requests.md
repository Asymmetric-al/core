## AL-2671 R74 correction requests

| Function                                                                                          | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.read_contribution_change_approvals(uuid, uuid, boolean)`                            | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.request_contribution_change(uuid, uuid, text, jsonb, text, boolean, uuid, boolean)` | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357365800_al2671_r74_correction_requests.sql` replaces both functions in place with the same signature, owner, marks and grants. `tenant_guard.read_contribution_change_approvals` adds `giftChanged` to each request: true for a request that waits and was made on an earlier revision of the gift, which can only be refused. `tenant_guard.request_contribution_change` refuses a new amount correction below the money on hold with `22023`, by the calculation that decides the same at approval, `private.dispute_cash_margin`. The refusal says only that some of the gift is on hold. A repeated request still answers the one it made. The rollback file restores both.
