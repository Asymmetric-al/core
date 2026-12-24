## AL-2671 the suspended member notice (FR-130) and typed work after a revoked session (FR-155)

| Function                                              | Security | EXECUTE grantees (exact)            |
| ----------------------------------------------------- | -------- | ----------------------------------- |
| `public.current_user_in_suspended_organization(text)` | DEFINER  | `postgres` (owner), `authenticated` |
| `public.current_user_never_staff()`                   | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270357363100_al2671_suspended_member_notice.sql` adds two reads. Both are `STABLE`, `postgres`-owned definers with an empty search path, keyed on `auth.uid()`. They take no person and no organization, name neither, and read no request header. For both, `PUBLIC`, `anon`, `authenticated` and `service_role` are revoked by name before the one grant.

`current_user_in_suspended_organization` answers `true` or `false`: whether the signed-in caller holds a live `staff` or `missionary` membership, the one named in its argument, in a `suspended` organization. It answers `false` without a signed-in caller, for a membership that has ended, for an organization in any other state, for any other role, and while the caller needs a new staff sign-in, by the rule of `tenant_guard.begin_human_command`.

`isSuspendedMember` in `packages/auth/suspended-member.ts` is its one caller. It chooses the sentence of the `/no-access` pages of Mission Control and the missionary workspace on an address that names no organization, and admits nobody.

`current_user_never_staff` answers `true` only when the signed-in caller has no `staff` membership at all: not live, not ended, and not in a suspended or closed organization. The proxy (`hasNeverBeenStaff` in `packages/auth/staff-bearer-session.ts`) asks it with the token of a session the sign-in service has just ended, and tells the page to keep typed work only after `true`. It opens no page and admits nobody.

The rollback drops both functions. The two pages then show their general text, and every page is wiped when the sign-in service ended its session.
