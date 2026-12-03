## AL-2671 N6 staff database companion

| Function                                                                            | Security | EXECUTE grantees (exact)                                            |
| ----------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------- |
| `tenant_guard.activate_domain(uuid,text)`                                           | DEFINER  | `tenant_guard` (owner), `authenticated`                             |
| `tenant_guard.begin_human_command(uuid,text)`                                       | INVOKER  | `postgres` (owner), `tenant_guard`                                  |
| `tenant_guard.begin_payment_account_onboarding(uuid,uuid,boolean,text)`             | DEFINER  | `tenant_guard` (owner), `authenticated`                             |
| `tenant_guard.cancel_domain_verification(uuid,uuid)`                                | DEFINER  | `tenant_guard` (owner), `authenticated`                             |
| `tenant_guard.change_membership_role(uuid,uuid,text,text,boolean,text,timestamptz)` | DEFINER  | `tenant_guard` (owner), `authenticated`                             |
| `tenant_guard.create_site(uuid,text)`                                               | DEFINER  | `tenant_guard` (owner), `authenticated`                             |
| `tenant_guard.designate_home(uuid,text)`                                            | DEFINER  | `tenant_guard` (owner), `authenticated`                             |
| `tenant_guard.invite_member(uuid,text,text,text,boolean,text)`                      | DEFINER  | `tenant_guard` (owner), `authenticated`                             |
| `tenant_guard.invite_worker(uuid,text,uuid,text,text,text,text,uuid,text)`          | DEFINER  | `tenant_guard` (owner), `authenticated`                             |
| `authz.caller_assignment(uuid,authz.membership_role)`                               | INVOKER  | `postgres` (owner)                                                  |
| `authz.caller_tenant_ids()`                                                         | DEFINER  | `postgres` (owner), `authenticated`, `service_role`, `tenant_guard` |
| `authz.request_assignment()`                                                        | DEFINER  | `postgres` (owner), `authenticated`, `service_role`                 |
| `private.require_fresh_staff_proof(uuid,uuid)`                                      | INVOKER  | `postgres` (owner), `tenant_guard`                                  |
| `tenant_guard.revoke_membership(uuid,uuid,text)`                                    | DEFINER  | `tenant_guard` (owner), `authenticated`                             |
| `tenant_guard.revoke_membership_invitation(uuid,uuid,text)`                         | DEFINER  | `tenant_guard` (owner), `authenticated`                             |
| `tenant_guard.set_account_brand(uuid,text)`                                         | DEFINER  | `tenant_guard` (owner), `authenticated`                             |
| `tenant_guard.set_legal_entity_tax_id(uuid,uuid,text,text)`                         | DEFINER  | `tenant_guard` (owner), `authenticated`                             |
| `tenant_guard.set_site_status(uuid,uuid,text)`                                      | DEFINER  | `tenant_guard` (owner), `authenticated`                             |
| `private.staff_request_session_id()`                                                | INVOKER  | `postgres` (owner), `tenant_guard`                                  |
| `private.staff_session_required(uuid,uuid)`                                         | DEFINER  | `postgres` (owner), `tenant_guard`                                  |
| `tenant_guard.start_domain_verification(uuid,text,uuid,text[],text)`                | DEFINER  | `tenant_guard` (owner), `authenticated`                             |
| `tenant_guard.touch_domain_verification_check(uuid,uuid)`                           | DEFINER  | `tenant_guard` (owner), `authenticated`                             |

Migration `20261205010100_n6_staff_database_gate.sql` checks the provider session for commands from people with live staff membership or a recorded staff session, and for reads through a staff assignment. Fifteen commands also check the proof for their organization and session before executing their business logic. The added helpers read the request session ID and enforce the existing private proof predicate.

The public wrappers `create_care_thread_post`, `create_care_private_note`, `upsert_care_goal`, `log_care_activity`, `upsert_care_requirement` and `set_manual_attention_flag` resolve the active tenant first, so an expired staff session receives their existing `42501` without a hint before the inner command runs.
