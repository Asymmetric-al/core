## AL-1212 the person who reads the reimbursement lists is looked up once

| Function                                                     | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------ | -------- | --------------------------------------- |
| `tenant_guard.read_reimbursements(uuid, text, uuid, uuid)`   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_reimbursement_packages(uuid, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357366984_al1212_person_once.sql` changes one thing in both lists: the sign-ins that count as the caller are read once, before the list, instead of inside the condition on `public.account_links`. Who may read, what is shown, the owner and the grants stay the same. Before, the number of lookups depended on what the planner knew about that table. After autovacuum had recorded it as empty, one page looked the caller up once for every linked person of the organization.
