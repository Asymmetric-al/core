## Functions added or changed by AL-2681 (WP8b pull request 3, P1: item zero)

| Function                                                                         | Security | EXECUTE grantees (exact)                |
| -------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.line_worker_id(uuid, uuid, uuid)`                                       | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.receipt_fact_lines(uuid, uuid)`                                         | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.auto_post_failed_runs(uuid, uuid)`                                      | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.count_auto_post_failure(uuid, uuid, integer, text)`                     | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.money_apply_payment_event(uuid)`                                   | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.auto_post_staged_gift(uuid, uuid)`                                 | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.approve_and_post_staged_gift(uuid, uuid, timestamptz, uuid, text)` | DEFINER  | `tenant_guard` (owner), `authenticated` |

`20261206020000_wp8b_3_p1_item_zero.sql` adds four helpers that only the guard
may execute (D-18), each refusing `42501` unless the entered organization is the
one named. `private.line_worker_id` answers a line's worker: the line's own
worker, or else the worker of the line's fund in the same organization. Intake's
restricted-worker hold, the posting worker's check and both writers of receipt
facts resolve a line's worker through it. `private.receipt_fact_lines` builds a
gift's frozen lines for both writers: a line whose worker it resolves is
labelled by the worker's public name, never the fund's free-text name, and keeps
its Fund ID. `private.auto_post_failed_runs` and
`private.count_auto_post_failure` read and count a gift's failed automatic posts
in `private.staged_gift_auto_post_failures`, a table no role but its owner
reads or writes. The intake, the worker and approval are replaced with their
signatures, security and grants unchanged. The migration revokes `PUBLIC`,
`anon`, `authenticated`, `service_role` and `tenant_guard` by name before
granting. No grant on any existing table changes.
