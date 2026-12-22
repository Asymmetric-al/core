## AL-2671 FR101 anonymous giver in Contributions

| Function                                                         | Security | EXECUTE grantees (exact)            |
| ---------------------------------------------------------------- | -------- | ----------------------------------- |
| `public.staff_contribution_list(uuid[], uuid[], text[], uuid[])` | DEFINER  | `postgres` (owner), `authenticated` |
| `public.staff_filtered_contributions(uuid[], uuid[], text[])`    | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270277010000_al2671_fr101_anonymous_giver_contributions.sql` adds `public.staff_contribution_list`, the one reader of Contributions' list and one-gift answer. It is `STABLE`, `SET search_path = ''`, owned by `postgres` and listed in `AUTHENTICATED_DEFINERS`. It takes the organization from the request's assignment (`authz.current_tenant_id()`), requires a staff assignment holding `admin.gifts.manage`, and masks an anonymous gift's `donor_id`, `pledge_id` and intake contact unless the caller is finance staff or the organization's administrator. The migration revokes the new function's default `EXECUTE` from `PUBLIC` and the other API roles and grants it to `authenticated` only, in the transaction that creates it. It replaces `public.staff_filtered_contributions` in place so that it returns the new reader's masked rows; its signature, owner, marks and grant do not change. The rollback file restores the earlier body of `public.staff_filtered_contributions` and drops `public.staff_contribution_list`.
