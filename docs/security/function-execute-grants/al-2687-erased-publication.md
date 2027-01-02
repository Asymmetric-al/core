## AL-2687 and AL-2683 (WP14, WP10): names of erased workers

| Function                                           | Security | EXECUTE grantees (exact) |
| -------------------------------------------------- | -------- | ------------------------ |
| `private.name_spellings(text,boolean)`             | INVOKER  | `postgres` (owner)       |
| `private.mark_erased_names(uuid,uuid[])`           | INVOKER  | `postgres` (owner)       |
| `private.lines_naming_erased(uuid,text[],boolean)` | INVOKER  | `postgres` (owner)       |
| `private.refuse_erased_names()`                    | DEFINER  | `postgres` (owner)       |

`20270357366958_al2687_erased_publication.sql` adds these functions. An erasure marks the worker's withheld names with them, and the publish checks compare the words of a page with the marks. No request, service or guard role can run one, or read `private.erased_name_keys` or `private.erased_name_marks`.

The migration also changes the text of five functions. Their signatures, owners, security modes and grants stay as they were: `private.withdraw_erased_workers(uuid,uuid[],uuid[])`, `private.screen_publish_withheld_names(uuid,text,jsonb,jsonb)`, `private.site_page_branch(uuid,uuid,uuid,text)`, `private.refuse_worker_name_in_fund(uuid,text,text)` and `private.texts_naming_withheld_worker(uuid,text[])`.
