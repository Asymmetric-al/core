## AL-2899 Member Care access for the only administrator

| Function                                              | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.set_own_member_care(uuid,boolean,text)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.set_own_member_care(uuid,boolean,text)`       | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270268210000_al2899_own_member_care_access.sql` adds both. The guard command gives the caller a `staff:member_care` membership beside their administrator row, or ends it. It takes no person, role or membership id, so it can reach only the caller's own row. It needs `people.manage_members`, a fresh staff proof and a reason, refuses to give the role while another live administrator exists, and writes one `public.audit_logs` row for each change. The `public` function is its wrapper for the Data API and runs as the caller. The rollback file drops both and leaves the memberships and records they wrote.
