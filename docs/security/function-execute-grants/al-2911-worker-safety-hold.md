## AL-2911 worker safety hold

| Function                                                             | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.worker_may_publish_without_review(uuid,uuid)`               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.posts_review_on_write()`                                    | DEFINER  | `postgres` (owner)                      |
| `tenant_guard.submit_profile_revision(uuid, text, text, text, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270268030000_al2911_worker_safety_hold.sql` adds the one rule that says whether a worker's update or public profile may publish without staff review: staff have reviewed the worker as standard and the worker is not marked do not publish. The posts trigger and the profile command call it and are replaced in place, keeping their owners and grants. No request role may call the rule. `tenant_guard` may, because the profile command runs as that role.
