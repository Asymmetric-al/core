## AL-2896 amount above which a second approver is needed

| Function                                                                                                           | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------------------------ | -------- | --------------------------------------- |
| `private.contribution_approval_policy_revision(uuid)`                                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.contribution_approval_policy_was_chosen(uuid)`                                                            | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.posted_change_needs_approval(uuid, text, uuid, bigint, uuid)`                                             | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.posted_correction_was_written(uuid, uuid, uuid)`                                                          | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.posted_gift_approval_facts(uuid, uuid, boolean)`                                                          | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.posted_gift_present_cents(uuid, uuid)`                                                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.posted_gift_refunded_cents(uuid, uuid)`                                                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.proposed_cents(jsonb)`                                                                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.reserve_direct_refund(tenant_guard.command_context, uuid, bigint, jsonb, uuid, text, integer)`            | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.save_contribution_approval_policy(uuid, text, text[], text[], text, boolean, bigint, boolean, text)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_contribution_approval_policy(uuid)`                                                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.set_contribution_approval_policy(uuid, text, text[], text[], text, boolean)`                         | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.request_gift_refund(uuid, uuid, bigint, jsonb, uuid, text, boolean)`                                 | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.correct_posted_gift(uuid, uuid, integer, uuid, text, jsonb, text, boolean)`                          | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.apply_posted_gift_item(uuid, uuid, uuid, text, jsonb, integer, text, boolean)`                       | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.request_contribution_change(uuid, uuid, text, jsonb, text, boolean, uuid, boolean)`                  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.preview_posted_gift_split(uuid, uuid, integer, text, bigint)`                                        | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_contribution_change_approvals(uuid, uuid, boolean)`                                             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.set_contribution_approval_policy(text, text[], text[], text, boolean, bigint, text)`                       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_contribution_approval_policy()`                                                                       | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270356710000_al2896_second_approver_amount.sql` adds the nine `private` functions, the two `public` functions, `tenant_guard.save_contribution_approval_policy` and `tenant_guard.read_contribution_approval_policy`. It replaces the other seven `tenant_guard` functions in place; their signatures, marks, owners and grants do not change.

`private.posted_change_needs_approval` is where the database decides whether a change to a posted gift needs another person. It keeps the answer of `private.posted_action_needs_approval` and also asks for a second person when the organization has set an amount and the change goes above it. `private.contribution_approval_policy_was_chosen` and `private.posted_correction_was_written` are definer functions because `tenant_guard` has no read on `public.audit_logs` and `public.posted_gift_successors`; each answers yes or no, and only for the organization the request has entered. The save and read commands need `contributions.manage_settings` on the selected assignment. The older save command and its `public` wrapper stay for the running release and keep the amount that is stored. The rollback file restores the earlier bodies with the same grants.

Migration `20270357260000_al2896_waiting_refund_revision.sql` replaces the bodies of `private.posted_gift_refunded_cents` and `private.reserve_direct_refund`. Their signatures, marks, owners and grants do not change.
