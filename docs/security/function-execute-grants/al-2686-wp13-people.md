## AL-2686 WP13 people

| Function                                                     | Security | EXECUTE grantees (exact)            |
| ------------------------------------------------------------ | -------- | ----------------------------------- |
| `private.import_create_person_or_fund(uuid,uuid,bigint)`     | DEFINER  | `postgres` (owner), `tenant_guard`  |
| `private.import_person_latch(uuid,text,text,boolean)`        | INVOKER  | `postgres` (owner)                  |
| `private.import_person_touch()`                              | DEFINER  | `postgres` (owner)                  |
| `tenant_guard.apply_import_person_or_fund(uuid,uuid,bigint)` | INVOKER  | `postgres` (owner), `tenant_guard`  |
| `tenant_guard.archive_import_person(uuid,uuid,bigint)`       | INVOKER  | `postgres` (owner), `tenant_guard`  |
| `unreviewed_worker_security_levels()`                        | DEFINER  | `authenticated`, `postgres` (owner) |

Migration `20270242010000_al2686_wp13_people.sql` replaces the two raising import owners in place, keeping their grants, and adds the private writer they call. The writer runs only inside the organization the transaction entered and only for a batch that is applying. The touch trigger and its latch helper take no grant beyond their owner: they run from AFTER triggers on the person rows and on the tables that name an imported worker, donor or Party. `unreviewed_worker_security_levels()` is replaced in place with its grants unchanged, so a worker archived by an import reversal leaves the signal.
