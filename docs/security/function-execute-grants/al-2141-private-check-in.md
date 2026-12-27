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

Migration `20270357366583_al2141_private_check_in.sql` adds three guarded human commands with their `public` wrappers and one function for the daily job. A missionary writes, changes and removes one private check-in in the organization of the request, and only that person can read it: the three commands name the person from the session and take no person argument, only `tenant_guard` reaches `private.check_in_drafts`, and its policy admits only the caller's own row. No staff reader, view, export, search or audit entry exists, and a database test lists every function that names the table.

### How long a check-in is kept

A private check-in is kept for 90 days after its last change (decided on #2141 on 27 December 2026; AC28-C33-05 asks for a finite period before activation and names none). The reasons:

- it has no sending date to count from, so its last change is the only date there is;
- somebody who writes about once a quarter still finds the last one;
- confidential text does not stay for years.

This is the period of private check-ins alone. It is not taken from another phase and sets no rule for any other text (AC28-C49-09).

`private.check_in_draft_period` holds the period in days, and the page says it before the first word. This migration leaves the table empty, and without a row no text is taken: a save answers `not_offered`. A later migration adds the 90 days, once the daily job runs. Each stored row carries the date it was given, so a later change or removal of the period neither hides nor keeps it longer: once the period is removed, its writer can still read and delete it. `delete_expired_check_in_drafts` deletes the rows whose period has ended and returns a count, never a text or a person.
