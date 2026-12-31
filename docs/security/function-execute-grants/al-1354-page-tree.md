## AL-1354 page tree · Publishing a branch

| Function                                                                          | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.move_offline_site_page()`                                                | DEFINER  | `postgres` (owner)                      |
| `private.site_page_branch_base(uuid, uuid, uuid)`                                 | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.check_site_page_parent(uuid, uuid, uuid, text, text)`                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.site_page_branch(uuid, uuid, uuid, text)`                                | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.move_site_page_branch(public.publish_intents, timestamp with time zone)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.site_page_follows_release(uuid, uuid, uuid, text, uuid, uuid)`           | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.review_site_page_branch(uuid, uuid, uuid, text, text, integer)`     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.review_site_page_branch(uuid, uuid, uuid, text, text, integer)`           | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.web_studio_page_links(uuid, uuid, text[], uuid, uuid)`                    | DEFINER  | `postgres` (owner), `authenticated`     |

Migration `20270357366793_al1354_page_tree.sql` lets a website publisher review and move a branch in one publication. The address lookup takes only paths supplied by that publisher and returns eligible live destinations on that website. The private readers check the tenant set by the publication command. Outside a command the branch base uses the current assignment’s tenant. The trigger transfers the reservation when a manually withdrawn page follows its parent. Cleared spellings stay empty. Only the existing fulfilment command moves live releases. Its public signature and grants are unchanged.
