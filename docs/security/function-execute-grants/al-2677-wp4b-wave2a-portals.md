## AL-2677 WP4b Wave 2A — Missionary Workspace, Donor Portal, Social, and Profile

| Function                                                                                                  | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.donor_is_restricted_by_id(uuid, uuid)`                                                           | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.donor_is_anonymous_to_recipient_by_id(uuid, uuid)`                                               | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.require_caller_missionary_worker()`                                                              | INVOKER  | `postgres` (owner)                      |
| `private.require_caller_donor_scope()`                                                                    | INVOKER  | `postgres` (owner)                      |
| `private.require_caller_staff_scope()`                                                                    | INVOKER  | `postgres` (owner)                      |
| `private.caller_can_read_post(uuid, uuid, authz.membership_role, uuid, public.posts)`                     | INVOKER  | `postgres` (owner)                      |
| `tenant_guard.decide_follower_request(uuid, text, uuid, text, text)`                                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.decide_follower_request(uuid, text, uuid, text, text)`                                            | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.update_missionary_partner(uuid, uuid, jsonb)`                                               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.update_missionary_partner(uuid, uuid, jsonb)`                                                     | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.record_missionary_partner_activity(uuid, uuid, text, text, text, timestamp with time zone)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.record_missionary_partner_activity(uuid, uuid, text, text, text, timestamp with time zone)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.write_missionary_task(uuid, text, uuid, jsonb)`                                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.write_missionary_task(uuid, text, uuid, jsonb)`                                                   | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.delete_own_ministry_update(uuid, uuid, text, text)`                                         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.delete_own_ministry_update(uuid, uuid, text, text)`                                               | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.missionary_own_workspace_record()`                                                                | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.missionary_tenant_directory(integer, integer)`                                                    | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.missionary_posted_effective_lines(date)`                                                          | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.missionary_own_partners(uuid[], integer, integer)`                                                | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.missionary_own_donor_activities(uuid[])`                                                          | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.missionary_own_tasks()`                                                                           | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.missionary_own_follower_requests()`                                                               | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.donor_own_gift_page(text, integer)`                                                               | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.donor_own_lifetime()`                                                                             | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.donor_own_pledges(integer)`                                                                       | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.donor_own_refund_entry_count(uuid[])`                                                             | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.donor_own_receipt_file_states(uuid[])`                                                            | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.donor_own_avatar_state()`                                                                         | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.donor_own_donations(integer, integer)`                                                            | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.donor_own_feed_context()`                                                                         | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.update_donor_portal_profile(uuid, jsonb, jsonb)`                                                  | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.feed_post_authors(uuid[])`                                                                        | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.react_to_ministry_update(uuid, uuid, text)`                                                       | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.update_own_profile(uuid, jsonb, jsonb)`                                                           | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.staff_resolve_metrics_worker(uuid)`                                                               | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.staff_donor_recipient_anonymity(uuid[])`                                                          | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.user_membership_tenants(uuid)`                                                                    | DEFINER  | `postgres` (owner), `service_role`      |

Migration `supabase/migrations/20270136010000_wp4b_wave2a_portals.sql` is expand-only: it moves missionary workspace, follower requests, donor portal, donations, posts, reactions, and profile reads and writes off the service key onto caller-token `tenant_guard` human commands and scoped `postgres`-owned `SECURITY DEFINER` readers/commands, aligns `public.field_policies` for `missionaries.social_links` with `docs/security/field-policies/manifest.json`, and adds `service_role`-only `public.user_membership_tenants(uuid)` for `cleanup-demo-users.ts`. The 15 retired `service_role`-only functions (`public.missionary_workspace_*`, `authz.workspace_assignment`, `authz.workspace_place_for_write`, `public.missionary_directory`, `public.missionary_own_record`, `public.missionary_own_record_write`) have zero application callers and are scheduled for contract drop in WP5 once Wave 2A is live. No standing function's EXECUTE grants changed.
