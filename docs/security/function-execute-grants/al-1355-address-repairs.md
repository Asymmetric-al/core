## AL-1355 · Repair one old address and choose a replacement

| Function                                                                                                   | Security | EXECUTE grantees (exact)                                    |
| ---------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------- |
| `private.valid_old_site_path(text)`                                                                        | INVOKER  | `postgres` (owner)                                          |
| `private.address_pages(uuid, uuid, uuid)`                                                                  | INVOKER  | `postgres` (owner)                                          |
| `private.checked_page_address_owner(uuid, uuid, text)`                                                     | INVOKER  | `postgres` (owner)                                          |
| `private.apply_site_address(tenant_guard.command_context, uuid, text, uuid, uuid, text, uuid, uuid, text)` | DEFINER  | `postgres` (owner), `tenant_guard`                          |
| `private.check_site_page_address()`                                                                        | DEFINER  | `postgres` (owner)                                          |
| `private.record_site_page_address()`                                                                       | DEFINER  | `postgres` (owner)                                          |
| `private.site_withdrawal_receipt(uuid, uuid, uuid, uuid, uuid, text)`                                      | DEFINER  | `postgres` (owner), `tenant_guard`                          |
| `public.web_studio_address_source(uuid, uuid, uuid)`                                                       | DEFINER  | `postgres` (owner), `authenticated`                         |
| `public.web_studio_address_targets(uuid, uuid, uuid, text, integer)`                                       | DEFINER  | `postgres` (owner), `authenticated`                         |
| `public.web_studio_old_addresses(uuid, uuid, uuid, integer)`                                               | DEFINER  | `postgres` (owner), `authenticated`                         |
| `public.web_studio_page_links(uuid, uuid, text[], uuid, uuid)`                                             | DEFINER  | `postgres` (owner), `authenticated`                         |
| `public.read_public_old_address(text, text)`                                                               | DEFINER  | `postgres` (owner), `anon`, `authenticated`, `service_role` |
| `tenant_guard.read_site_publish_result(uuid, uuid, uuid, text, boolean)`                                   | DEFINER  | `tenant_guard` (owner), `authenticated`                     |
| `tenant_guard.repair_site_address(uuid, uuid, text, uuid, uuid, uuid)`                                     | DEFINER  | `tenant_guard` (owner), `authenticated`                     |
| `tenant_guard.withdraw_site_page_to(uuid, uuid, uuid, text, uuid, uuid)`                                   | DEFINER  | `tenant_guard` (owner), `authenticated`                     |
| `public.repair_site_address(uuid, uuid, text, uuid, uuid, uuid)`                                           | INVOKER  | `postgres` (owner), `authenticated`                         |
| `public.withdraw_site_page_to(uuid, uuid, uuid, text, uuid, uuid)`                                         | INVOKER  | `postgres` (owner), `authenticated`                         |

The `20270357480520_al1355_address_repairs.sql` migration checks `web_studio.publish` for inspection, selection and each confirmed command. The guard passes the current assignment to a private writer. For a replacement the guard calls the existing withdrawal command and checks its result against the reserved revision in the same transaction. The editor’s link check now also recognizes a repaired address and the address of a withdrawn page with a chosen destination, under the same rules as the public reader. When staff republish a page they withdrew, the check identifies only the submitted addresses that still belong to that page. The page and its paired menu use the planned path for those links. The receipt and address tables stay private. The existing public reader returns only the eligible path, website ID and host generation. Its grants and those of the existing triggers and receipt readers stay unchanged.
