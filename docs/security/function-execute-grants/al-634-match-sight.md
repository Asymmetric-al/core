## AL-634 who may see a match

| Function                                                                   | Security | EXECUTE grantees (exact)               |
| -------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `tenant_guard.record_restricted_matches(uuid, uuid, uuid, text[], uuid[])` | DEFINER  | `tenant_guard` (owner), `service_role` |
| `public.record_restricted_matches(uuid, uuid, uuid, text[], uuid[])`       | INVOKER  | `postgres` (owner), `service_role`     |
| `public.crm_match_sight(uuid, uuid, uuid[])`                               | DEFINER  | `postgres` (owner), `service_role`     |
| `public.crm_staff_parties(uuid, uuid[])`                                   | DEFINER  | `postgres` (owner), `service_role`     |

Migration `20270357403000_al634_match_sight.sql` adds all four. `record_restricted_matches` is the only writer of `public.sensitive_read_audit`. It takes the acting person from the stored import whose check that person started, and refuses any other. `crm_match_sight` proves the viewer's live staff assignment with `admin.crm.manage` and returns only the people `public.donor_is_restricted_party` does not protect, so the server never receives the details of a protected person. `crm_staff_parties` says which Parties hold a live staff assignment. No browser role executes any of them.
