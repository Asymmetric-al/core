## AL-2671 partner recurring answer

| Function                                                           | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------ | -------- | --------------------------------------- |
| `private.donor_named_to_worker_by_id(uuid, uuid, uuid)`            | DEFINER  | `tenant_guard`, `postgres` (owner)      |
| `tenant_guard.missionary_recurring_support(uuid, uuid[], integer)` | DEFINER  | `authenticated`, `tenant_guard` (owner) |

Migration `20270357310000_al2671_partner_recurring_answer.sql` makes the partner recurring reader answer named partners by the shared naming rule. It adds `private.donor_named_to_worker_by_id`, a `STABLE` reader with an empty search path that answers `private.donor_named_to_worker` for one donor of one organization, and false when there is no such donor. It replaces `tenant_guard.missionary_recurring_support` in place: `donor_id` is given for a gift made by name whose partner the rule names, and `p_donor_ids` selects by that `donor_id`. The replaced function keeps its signature, rows, marks, owner, grants and search path, and `public.missionary_recurring_support` is unchanged.
