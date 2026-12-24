## AL-2671 FR-130 the suspended notice for staff and missionaries

| Function                                              | Security | EXECUTE grantees (exact)            |
| ----------------------------------------------------- | -------- | ----------------------------------- |
| `public.current_user_in_suspended_organization(text)` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270357361500_al2671_suspended_member_notice.sql` adds one read. It answers `true` or `false`: whether the signed-in caller holds a live `staff` or `missionary` membership, the one named in its argument, in a `suspended` organization. It is a `STABLE`, `postgres`-owned definer with an empty search path, keyed on `auth.uid()`. It takes no person and no organization, names neither, and reads no request header. It answers `false` without a signed-in caller, for a membership that has ended, for an organization in any other state, for any other role, and while the caller needs a new staff sign-in, by the rule of `tenant_guard.begin_human_command`.

`isSuspendedMember` in `packages/auth/suspended-member.ts` is its one caller. It chooses the sentence of the `/no-access` pages of Mission Control and the missionary workspace on an address that names no organization, and admits nobody. `PUBLIC`, `anon`, `authenticated` and `service_role` are revoked by name before the one grant. The rollback drops the function; the two pages then show their general text.
