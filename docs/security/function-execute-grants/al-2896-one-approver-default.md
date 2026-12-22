## AL-2896 one approver is the default approval policy

| Function                                                                                          | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.posted_action_needs_approval(uuid, text)`                                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.request_contribution_change(uuid, uuid, text, jsonb, text, boolean, uuid, boolean)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `platform.provision_tenant(text, text, text, text, text, text, text)`                             | DEFINER  | `postgres` (owner), `authenticated`     |

Migration `20270401020000_al2896_one_approver_default.sql` replaces the three functions in place. Their signatures, marks, owners and grants do not change. `private.posted_action_needs_approval` is the one place the database decides whether a posted-gift change needs approval: an organization with no saved policy is treated as `one_approver`, and under `one_approver` a change needs approval unless the selected assignment holds `contributions.approve_corrections`. It reads that capability with `authz.assignment_capabilities` and `tenant_guard.request_assignment_id`, which `tenant_guard` could already execute, and asks for approval when it cannot decide. `tenant_guard.request_contribution_change` now calls it instead of repeating the rule. `platform.provision_tenant` saves `one_approver` for a new organization. The rollback file restores the earlier bodies with the same grants.
