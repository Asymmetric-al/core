## AL-2671 person record notes

| Function                                                             | Security | EXECUTE grantees (exact)            |
| -------------------------------------------------------------------- | -------- | ----------------------------------- |
| `authz.crm_note_author_names()`                                      | DEFINER  | `postgres` (owner), `authenticated` |
| `public.staff_donor_activities(uuid, integer)`                       | DEFINER  | `postgres` (owner), `authenticated` |
| `public.crm_notes_page(uuid, text, text, boolean, integer, integer)` | INVOKER  | `postgres` (owner), `authenticated` |

Migration `20270357366586_al2671_person_record_notes.sql` adds `authz.crm_note_author_names()`, owned by `postgres` with `SET search_path = ''` and revoked by name from `PUBLIC`, `anon`, `authenticated`, `service_role` and `tenant_guard` before its one grant. It takes no argument. It resolves the organization with `authz.current_tenant_id()` and requires `authz.staff_read()`. It returns a profile ID and display name only if that profile wrote a note the caller can read. A restricted note qualifies only for an administrator of the organization. An author who has a record of their own in the organization whose security level is not standard or sensitive is named by the public alias, or as "Name withheld", for every reader. Every other author is named from the profile, or as "Name not set". The schema `authz` is not served by the Data API, so the function is reached only from SQL run for a signed-in user. It is on `AUTHENTICATED_DEFINERS`.

The other two functions keep their signatures, owners, marks, search paths and grants.

The new detail service sends `x-asym-crm-notes: 1` only on its call to `public.staff_donor_activities`. This selects a timeline with typed `crm_note` and `crm_note_restricted` rows. The header grants no access. The definer requires active staff of the request's organization and repeats the conditions of `crm_notes_tenant_select`, including the administrator check for restricted notes. The same limit applies to the combined timeline. Any other header value or no header keeps the former activity window intact, including after an application rollback. Earlier databases ignore the header.

`public.crm_notes_page`, the notes list, reads under that policy as before. It now names a note's author through `authz.crm_note_author_names()` and, where a note has a stored link to a person and no stored label, names the person from `public.donors` under the caller's own row access. The rollback file restores both texts and drops the new function and the index `crm_notes_tenant_linked_record_idx`.
