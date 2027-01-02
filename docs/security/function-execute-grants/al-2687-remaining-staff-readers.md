## AL-2687 (WP14): the remaining staff readers of a protected or erased person

| Function                                   | Security | EXECUTE grantees (exact)           |
| ------------------------------------------ | -------- | ---------------------------------- |
| `private.shown_staff_name(uuid,uuid,text)` | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.unpublished_login(uuid,uuid)`     | INVOKER  | `postgres` (owner), `tenant_guard` |

`20270357366963_al2687_remaining_staff_readers.sql` adds both functions. `private.shown_staff_name` gives a name back, or the public alias or "Name withheld" when `private.withheld_login` says that the organization withholds the login. `private.unpublished_login` says whether a person must not be published, for Support and the Member Care directory. Both run with the rights of their caller: for `tenant_guard`, row security limits what they read to the organization of the command. No request or service role can run them.

The migration also changes the text of eighteen functions. Their signatures, owners, security modes and grants stay as they were:

- `private.posted_gift_change_history(uuid,uuid)`
- `private.support_person_name(uuid,uuid)` and `private.support_staff(uuid,uuid)`
- `private.support_reply_author(uuid,uuid)`
- `public.member_care_directory_rows(uuid,uuid,integer)`
- `platform.tenant_operators(uuid)`
- `tenant_guard.sealed_care_case(uuid,uuid,integer)`
- `tenant_guard.sealed_care_case_log(uuid,uuid,timestamp with time zone,uuid)`
- `tenant_guard.sealed_care_case_files(uuid,uuid,timestamp with time zone,uuid)`
- `tenant_guard.sealed_care_people(uuid,uuid)`
- `tenant_guard.sealed_care_reviews(uuid)`
- `tenant_guard.sealed_care_receiving(uuid)`
- `tenant_guard.sealed_care_intake(uuid,uuid,integer)`
- `tenant_guard.add_sealed_care_entry(uuid,uuid,uuid,text,integer)`
- `tenant_guard.add_sealed_care_file(uuid,uuid,uuid,text)`
- `tenant_guard.create_care_thread_post(uuid,uuid,text)`
- `tenant_guard.create_care_private_note(uuid,uuid,text)`
- `tenant_guard.log_care_activity(uuid,uuid,text,text)`
