## AL-2671 note author on a person's record

| Function                                       | Security | EXECUTE grantees (exact)            |
| ---------------------------------------------- | -------- | ----------------------------------- |
| `private.crm_note_author_names(uuid, uuid[])`  | INVOKER  | `postgres` (owner)                  |
| `authz.crm_note_author_names()`                | DEFINER  | `postgres` (owner), `authenticated` |
| `public.staff_donor_activities(uuid, integer)` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270357366584_al2671_note_author_on_record.sql` adds `private.crm_note_author_names(uuid, uuid[])`, the one rule that names a note's author, for the profiles it is given. It is revoked by name from `PUBLIC`, `anon`, `authenticated`, `service_role` and `tenant_guard`. It decides nothing about who may read; the two functions that call it do, and both run as `postgres`, so it needs no rights of its own.

`authz.crm_note_author_names()` takes its names from that rule, for the same callers and the same authors as before. `public.staff_donor_activities` adds the author's name to the JSON of a note: it picks its rows under the conditions it had, and then names the authors of those rows only. The rollback restores both texts of `20270357366546` and drops the private function. Signatures, owners, `SECURITY DEFINER`, search paths and grants of the two stay as they were.
