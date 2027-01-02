## Functions added or replaced by AL-2671 (foundation review FR-226, joining characters in protected names)

| Function                                                                                                        | Security | EXECUTE grantees (exact)            |
| --------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `private.fold_name_with_joints(text)`                                                                           | INVOKER  | `postgres` (owner), `tenant_guard`  |
| `private.line_names_with_joints(text, text)`                                                                    | INVOKER  | `postgres` (owner), `tenant_guard`  |
| `private.plain_screened_line(text)`                                                                             | INVOKER  | `postgres` (owner), `tenant_guard`  |
| `private.release_names_withheld(text, text, jsonb, text, text[])`                                               | INVOKER  | `postgres` (owner)                  |
| `private.same_screened_name(text, text, text)`                                                                  | INVOKER  | `postgres` (owner), `tenant_guard`  |
| `private.screened_line_names_any(text, text[])`                                                                 | INVOKER  | `postgres` (owner)                  |
| `private.screened_line_names(text, text)`                                                                       | INVOKER  | `postgres` (owner), `tenant_guard`  |
| `private.web_address_segment_with_joints(text)`                                                                 | INVOKER  | `postgres` (owner), `tenant_guard`  |
| `private.alias_is_confirmable(text, text)`                                                                      | INVOKER  | `postgres` (owner), `tenant_guard`  |
| `private.alias_repeats_name(text, text)`                                                                        | INVOKER  | `postgres` (owner), `tenant_guard`  |
| `private.extract_release_screened_text(text, jsonb)`                                                            | INVOKER  | `postgres` (owner), `tenant_guard`  |
| `private.extract_screened_entries(text, text, jsonb)`                                                           | INVOKER  | `postgres` (owner), `tenant_guard`  |
| `private.fund_code_names_worker(uuid, text)`                                                                    | DEFINER  | `postgres` (owner), `tenant_guard`  |
| `private.judge_live_site_heads(uuid, uuid[], text[])`                                                           | DEFINER  | `postgres` (owner)                  |
| `private.move_site_page_branch(public.publish_intents, timestamptz)`                                            | INVOKER  | `postgres` (owner), `tenant_guard`  |
| `private.refuse_worker_name_in_fund(uuid, text, text)`                                                          | DEFINER  | `postgres` (owner), `tenant_guard`  |
| `private.screened_address_lines(text)`                                                                          | INVOKER  | `postgres` (owner), `tenant_guard`  |
| `private.screened_release_labels(uuid, uuid, uuid[])`                                                           | DEFINER  | `postgres` (owner)                  |
| `private.screen_publish_withheld_names(uuid, text, jsonb, jsonb)`                                               | DEFINER  | `postgres` (owner), `tenant_guard`  |
| `private.site_page_branch(uuid, uuid, uuid, text)`                                                              | DEFINER  | `postgres` (owner), `tenant_guard`  |
| `private.texts_naming_withheld_worker(uuid, text[])`                                                            | DEFINER  | `postgres` (owner), `tenant_guard`  |
| `private.walk_lexical_screened(jsonb)`                                                                          | INVOKER  | `postgres` (owner), `tenant_guard`  |
| `private.walk_screened_json(text, integer, text, jsonb)`                                                        | INVOKER  | `postgres` (owner), `tenant_guard`  |
| `private.withdraw_site_releases_for_parties(uuid, uuid[], boolean)`                                             | DEFINER  | `postgres` (owner)                  |
| `private.withheld_folded_names_as_if(uuid, uuid[], uuid, text, text, boolean)`                                  | DEFINER  | `postgres` (owner)                  |
| `private.withheld_worker_names(uuid)`                                                                           | INVOKER  | `postgres` (owner)                  |
| `public.fund_names_to_review()`                                                                                 | DEFINER  | `postgres` (owner), `authenticated` |
| `public.site_pages_withdrawn_for_safety()`                                                                      | DEFINER  | `postgres` (owner), `authenticated` |
| `public.web_studio_page_links(uuid, uuid, text[], uuid, uuid)`                                                  | DEFINER  | `postgres` (owner), `authenticated` |
| `private.import_create_person_or_fund(uuid, uuid, bigint)`                                                      | DEFINER  | `postgres` (owner), `tenant_guard`  |
| `private.write_worker_identity(uuid, uuid, uuid, uuid, text, text, text, text, text, text, text, uuid, bigint)` | INVOKER  | `postgres` (owner), `tenant_guard`  |
| `tenant_guard.describe_import_rejection(uuid, uuid, bigint, text, text, jsonb, jsonb)`                          | INVOKER  | `postgres` (owner), `tenant_guard`  |
| `tenant_guard.validate_import_row(uuid, uuid, bigint, jsonb)`                                                   | INVOKER  | `postgres` (owner), `tenant_guard`  |

Migration `20270357366915_al2671_protected_name_joiners.sql` adds the first eight functions. They compare a protected name with a text, whether a joining character (U+200C or U+200D) in either is written, left out, or written as a space or a hyphen. No request role can run them. `tenant_guard` can run the ones that its commands reach. `private.release_names_withheld` and `private.screened_line_names_any` run only inside functions that run as `postgres`. The same migration replaces the next 21 functions in place, so that each uses the one comparison.

Migration `20270357366916_al2671_legal_name_joiners.sql` replaces the last four in place. They keep the joining characters of a worker's legal name when it is saved or imported.

The replaced functions keep their signatures, owners, security modes, search paths and grants. Each rollback restores the earlier bodies byte for byte, and that of `20270357366915` drops the added functions. Roll back `20270357366916` first.
