## AL-3547 the donor of a monthly gift for other staff, outside finance

| Function                                                              | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.donor_chose_anonymity_by_id(uuid, uuid)`                     | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.staff_recurring_commitments(uuid, uuid, text, integer)` | DEFINER  | `authenticated`, `tenant_guard` (owner) |

Migration `20270276090000_al3547_other_staff_monthly_givers.sql` replaces the body of the staff list of monthly gifts and keeps its signature, marks, owner and grants. Staff outside finance see the donor of a confirmed gift unless that gift is anonymous or the donor turned on one of the two anonymity settings. The new helper answers only whether one of those settings is exactly `true`; `tenant_guard` runs it because it may not read the settings itself.
