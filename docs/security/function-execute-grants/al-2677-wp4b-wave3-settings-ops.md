## AL-2677 WP4b Wave 3 — Settings and operations

Functions added or replaced by the Wave 3 migration, with their EXECUTE grants after it runs.

## Contract

| Function                                                                                                              | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.upsert_admin_location(uuid, uuid, text, double precision, double precision, text, text, text, text)`    | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.delete_admin_location(uuid, uuid)`                                                                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.save_mission_control_automation_rule(uuid, uuid, text, text, jsonb, jsonb, jsonb, text, boolean, text)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.upsert_workflow_notification_policy(uuid, jsonb)`                                                       | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.create_pdf_template(uuid, jsonb)`                                                                       | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.update_pdf_template(uuid, uuid, jsonb)`                                                                 | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.archive_pdf_template(uuid, uuid)`                                                                       | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.update_admin_post_comment(uuid, uuid, text)`                                                            | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.delete_admin_post_comment_thread(uuid, uuid, text, text)`                                               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.create_email_template(uuid, jsonb, jsonb)`                                                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.update_email_template(uuid, uuid, integer, jsonb, jsonb, boolean)`                                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.delete_email_template(uuid, uuid)`                                                                      | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.duplicate_email_template(uuid, uuid, integer, jsonb)`                                                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.restore_email_template_version(uuid, uuid, integer, integer, jsonb, boolean)`                           | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.upsert_tenant_email_settings(uuid, jsonb)`                                                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.disconnect_tenant_email_settings(uuid)`                                                                 | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.mark_tenant_email_settings_inbound_proven(uuid, uuid, timestamptz, text)`                               | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.mail_read_test_sender(uuid, uuid, uuid)`                                                                | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.record_tenant_email_provider_facts(uuid, uuid, uuid, timestamptz, jsonb)`                               | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.record_export_audit(uuid, uuid, uuid, text, text, text, jsonb, text, text)`                             | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.record_mail_suppression_audit(uuid, uuid, jsonb)`                                                       | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.change_membership_role(uuid, uuid, text, text, boolean, text, timestamptz)`                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.upsert_admin_location(uuid, uuid, text, double precision, double precision, text, text, text, text)`          | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.delete_admin_location(uuid, uuid)`                                                                            | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.save_mission_control_automation_rule(uuid, uuid, text, text, jsonb, jsonb, jsonb, text, boolean, text)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.upsert_workflow_notification_policy(uuid, jsonb)`                                                             | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.create_pdf_template(uuid, jsonb)`                                                                             | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.update_pdf_template(uuid, uuid, jsonb)`                                                                       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.archive_pdf_template(uuid, uuid)`                                                                             | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.update_admin_post_comment(uuid, uuid, text)`                                                                  | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.delete_admin_post_comment_thread(uuid, uuid, text, text)`                                                     | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.create_email_template(uuid, jsonb, jsonb)`                                                                    | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.update_email_template(uuid, uuid, integer, jsonb, jsonb, boolean)`                                            | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.delete_email_template(uuid, uuid)`                                                                            | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.duplicate_email_template(uuid, uuid, integer, jsonb)`                                                         | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.restore_email_template_version(uuid, uuid, integer, integer, jsonb, boolean)`                                 | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.upsert_tenant_email_settings(uuid, jsonb)`                                                                    | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.disconnect_tenant_email_settings(uuid)`                                                                       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.mark_tenant_email_settings_inbound_proven(uuid, timestamptz, text)`                                           | INVOKER  | `postgres` (owner), `service_role`      |
| `public.mail_read_test_sender(uuid, uuid)`                                                                            | INVOKER  | `postgres` (owner), `service_role`      |
| `public.record_tenant_email_provider_facts(uuid, uuid, timestamptz, jsonb)`                                           | INVOKER  | `postgres` (owner), `service_role`      |
| `public.mail_read_tenant_sender(uuid)`                                                                                | INVOKER  | `postgres` (owner), `service_role`      |
| `public.record_export_audit(uuid, uuid, text, text, text, jsonb, text, text)`                                         | INVOKER  | `postgres` (owner), `service_role`      |
| `public.record_mail_suppression_audit(uuid, jsonb)`                                                                   | INVOKER  | `postgres` (owner), `service_role`      |
| `public.admin_comment_authors(uuid[])`                                                                                | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.admin_workflow_run_summaries()`                                                                               | DEFINER  | `postgres` (owner), `authenticated`     |

Migration `supabase/migrations/20270140010000_wp4b_wave3_settings_ops.sql` is expand-only. It moves Mission Control locations, automations, the workflow notification policy, workflow summaries, comment moderation, Email Studio templates, the Resend connection, test sends, email assets and PDF Studio off the service key. Staff writes become `tenant_guard` human commands, each taking `p_tenant_id` first and opening with `begin_human_command` and `lock_live_assignment`; the administrator-only ones re-check `is_tenant_admin` under a share lock. Their `public` wrappers are `SECURITY INVOKER` and granted to `authenticated`. The mail and export workers are `tenant_guard` commands granted to `service_role`, reached through `public` wrappers that anchor the tenant on a settings row, membership or send record. The human command `upsert_tenant_email_settings` takes only the sender, the encrypted key and its hint, and refuses the provider's facts (`22023`): it stores the connection with its sending domain unverified and no inbound proof. Only `tenant_guard.record_tenant_email_provider_facts`, called by the mail hub after the connect route has asked the provider, writes the domain, DKIM, SPF, score, validation snapshot and inbound proof; its wrapper takes the tenant from the membership row, and the command re-checks the actor's live tenant-administrator membership under a share lock, matches the row's `connection_verified_at` (a stale write changes nothing and answers NULL), refuses a proof that is not the sender's domain, and marks a proven connection `inbound_recovery_pending`. The PDF commands refuse a new template id that already exists in any tenant, and a draft or published version pointer that is not a version of the caller's tenant, with `22023`; `tenant_guard` reads only `id` and `tenant_id` of `public.pdf_template_versions`, under its own isolation policy. `public.admin_comment_authors` and `public.admin_workflow_run_summaries` are `postgres`-owned definers that read only the caller's selected tenant; the first refuses a caller without `authz.staff_read()` and returns no private media custody path as an avatar, and the second refuses a caller whose assignment does not hold `admin.dashboard.access`. `tenant_guard.change_membership_role` is replaced with the same signature and grants; it now refuses a missing or NULL `p_expected_updated_at` with `22004`.
