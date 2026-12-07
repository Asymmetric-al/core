## AL-2676 WP3c invitation dispatch activation

| Function                                                                       | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------ | -------- | --------------------------------------- |
| `public.create_member_invitation(uuid,text,text,text,boolean,text,uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.create_member_invitation(uuid,text,text,text,boolean,text,uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_member_invitation_dispatch(uuid,uuid,uuid)`                       | INVOKER  | `postgres` (owner), `service_role`      |
| `tenant_guard.read_member_invitation_dispatch(uuid,uuid,uuid)`                 | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `public.tenant_membership_invitations(uuid)`                                   | DEFINER  | `postgres` (owner), `authenticated`     |

Migration `20270115010000_wp3c_invitation_dispatch_activate.sql` activates the caller-token command for an administrator with fresh proof. The stored request selects its delivery mode on retry. The worker's pre-mint read derives the tenant from the dispatch and reads the issuer from its related invitation. Drain queued deliveries before Down removes the reader. Existing invitation and dispatch rows are retained.

The existing authenticated Members reader adds a bounded mail outcome for each pending dispatch. Its owner, grant, capability check and routine settings are preserved. Down restores the previous result columns.
