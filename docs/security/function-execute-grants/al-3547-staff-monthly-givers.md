## AL-3547 the donor of a monthly gift for finance staff and administrators

| Function                                                              | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.staff_recurring_commitments(uuid, uuid, text, integer)` | DEFINER  | `authenticated`, `tenant_guard` (owner) |

Migration `20270268053000_al3547_staff_monthly_givers.sql` replaces the body of the staff list of monthly gifts and keeps its signature, marks, owner and grants. The list names the donor of an anonymous gift to finance staff and to holders of `contributions.manage_settings`. It still requires `contributions.view_detail`.
