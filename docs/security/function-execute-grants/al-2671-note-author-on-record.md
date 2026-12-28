## AL-2671 note author on a person's record

| Function                                       | Security | EXECUTE grantees (exact)            |
| ---------------------------------------------- | -------- | ----------------------------------- |
| `public.staff_donor_activities(uuid, integer)` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270357366584_al2671_note_author_on_record.sql` adds the author's name to the JSON of a note, by the rule of `public.crm_notes_page` and through `authz.crm_note_author_names()`. The conditions under which a note is returned do not change. The rollback restores the text of `20270357366546`. Both preserve the signature, owner, `SECURITY DEFINER`, search path and grants.
