## AL-2141 a private check-in

| Function                                             | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.check_ins_offered(uuid)`               | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_check_in_draft(uuid)`             | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.save_check_in_draft(uuid, text, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.check_ins_offered(uuid)`                     | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_check_in_draft(uuid)`                   | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.save_check_in_draft(uuid, text, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.delete_expired_check_in_drafts()`            | DEFINER  | `postgres` (owner), `service_role`      |

Migration `20270357422600_al2141_private_check_in.sql` adds three guarded human commands with their `public` wrappers and one function for the daily job. A missionary writes, changes and removes one private check-in in the organization of the request, and only that person can read it: the three commands name the person from the session and take no person argument, only `tenant_guard` reaches `private.check_in_drafts`, and its policy admits only the caller's own row. No staff reader, view, export, search or audit entry exists, and a database test lists every function that names the table.

`private.check_in_draft_period` holds the number of days a check-in is kept after its last change. The migration leaves it empty, and until it has a row every command answers `not_offered`, because AC28-C33-05 asks for a finite period before activation and names none. Each stored row carries the date it was given, so a later change or removal of the period neither hides nor keeps it longer. `delete_expired_check_in_drafts` deletes the rows whose period has ended and returns a count, never a text or a person.
