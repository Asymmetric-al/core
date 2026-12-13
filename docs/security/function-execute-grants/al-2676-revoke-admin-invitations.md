## AL-2676 revoke open invitations on administrator loss

| Function                                                                                  | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.revoke_invitations_on_admin_loss()`                                              | DEFINER  | `postgres` (owner)                      |
| `private.revoke_invitation_on_issuer_cleared()`                                           | DEFINER  | `postgres` (owner)                      |
| `tenant_guard.revoke_membership_invitation(uuid, uuid, text)`                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.change_membership_role(uuid, uuid, text, text, boolean, text, timestamptz)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `platform.issue_admin_invitation(uuid, text, text, text)`                                 | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.tenant_membership_invitations_list(uuid)`                                         | DEFINER  | `postgres` (owner), `authenticated`     |

Migration `20270174010000_al2676_revoke_admin_invitations.sql` adds two `postgres`-owned
`private` trigger functions with empty `search_path` and closed `EXECUTE` grants (revoked
from `PUBLIC`, `anon`, `authenticated`, `service_role`, and `tenant_guard`) so that losing
live `is_tenant_admin` status in an organization revokes every open `member_invite` issued
by that administrator in the same transaction regardless of mutation path or `auth.users`
deletion foreign-key trigger order, while leaving `operator_admin_invite` rows untouched
per ADR-0228. It replaces `tenant_guard.revoke_membership_invitation`,
`tenant_guard.change_membership_role`, and `platform.issue_admin_invitation` in place
without changing their signatures, owners, or `EXECUTE` grants so `revocation_reason` is
persisted and staff sub-role changes that retain `is_tenant_admin` never momentarily drop
live administrator status. It keeps `public.tenant_membership_invitations(uuid)` intact
for rolling deployments and adds the expand-only reader
`public.tenant_membership_invitations_list(uuid)` (`postgres` owner, `SECURITY DEFINER`,
`SET search_path = ''`, executable only by `authenticated`) with identical
`people.manage_members` authorization to return `revoked_at` and `revocation_reason`.
Companion rollback lives in `rollback_20270174010000_al2676_revoke_admin_invitations.sql`.
