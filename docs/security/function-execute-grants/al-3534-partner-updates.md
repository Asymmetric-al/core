## AL-3534 people who gave read partners-only updates

| Function                                                                                       | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.donor_partner_assignments(uuid, uuid, uuid, boolean)`                                 | INVOKER  | `postgres` (owner)                      |
| `private.update_partner_assignments(uuid, uuid, uuid)`                                         | INVOKER  | `postgres` (owner)                      |
| `authz.caller_partner_assignments()`                                                           | DEFINER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.write_update_reader(tenant_guard.command_context, uuid, uuid, boolean, boolean)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.set_partner_update_access(uuid, uuid, boolean)`                                  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.set_partner_update_access(uuid, uuid, boolean)`                                        | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.missionary_removed_update_readers(uuid[])`                                             | DEFINER  | `postgres` (owner), `authenticated`     |
| `private.worker_may_know_removal(uuid, uuid, uuid)`                                            | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.staff_update_readers(uuid, uuid, boolean, uuid, text, text, uuid, integer)`           | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.staff_set_update_reader(uuid, uuid, uuid, boolean)`                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.staff_set_update_reader(uuid, uuid, uuid, boolean)`                                    | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.staff_update_readers(uuid, text, text, uuid, integer)`                                 | DEFINER  | `postgres` (owner), `authenticated`     |

Migration `20270357366576_al3534_givers_read_partner_updates.sql` adds all of them with `SET search_path = ''`, each revoked by name before its one grant.

`private.donor_partner_assignments` holds the one rule of ADR-0242, decision 2, path 1, for one donor record: an approved follow, or a gift of which something is kept. `private.update_partner_assignments` applies it to the Party of a sign-in and leaves out the ministry assignments the person was removed from. The policy `"posts tenant read"` asks it through `authz.caller_partner_assignments()`, which takes no argument and reads the organization and the sign-in from the request. It answers ministry assignment ids about the caller alone, and never says which of a follow or a gift admitted them. `private.caller_can_read_post` and `private.approved_update_audience` ask the same rule and keep their grants.

`set_partner_update_access` is a human command under `partners.add`. It works only on a partner the calling missionary sees by name and answers `NULL` for anybody else. `staff_set_update_reader` is the same change by staff, under `updates.review`, for the people `staff_update_readers` shows that staff member; it answers `NULL` for anybody else. Both write through `tenant_guard.write_update_reader`: one row of `public.follows` and one audit entry for each change. The audit entry holds ids and no name. Both first take one advisory lock for the person and the missionary. The removal they decide about is then the one they end: a removal that finance staff put in its place in the meantime stays.

A removal by finance staff or an administrator may be explained by an anonymous gift alone. The column `follows.removal_hidden` marks it. The missionary and other staff are told of it only once an approved follow or a gift with a name explains it as well: `private.worker_may_know_removal` decides that for the missionary, `private.staff_update_readers` for staff. When such a missionary removes the person as well, the removal is theirs too and is no longer hidden. When they let the person in, nothing changes, because to them the person was never removed. The restrictive policy `"removals are read by function"` keeps every removal out of direct reads of `public.follows`.

`missionary_removed_update_readers` resolves the caller through `private.require_caller_missionary_worker()`. Of the partner ids it is asked about, at most 250, it answers those the missionary sees by name who were removed. It says nothing about gifts.

`staff_update_readers` resolves the caller through `private.require_caller_staff_scope()` and requires `updates.review`. It answers, for one missionary of the caller's organization, the donor id and name of each person who can read the partners-only updates or was removed, which of the two it is, and whether the person has a sign-in; at most 100 at a time. It never says that somebody gave. A restricted record is not in it. `private.staff_update_readers` decides both: for staff who may not see who gave anonymously (`private.staff_sees_anonymous_giver()`), nothing in the answer depends on an anonymous gift.

`authz.caller_partner_assignments`, `missionary_removed_update_readers` and `staff_update_readers` are on `AUTHENTICATED_DEFINERS`.
