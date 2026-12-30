## AL-2899 Files of a sealed case

| Function                                                          | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.add_sealed_care_file(uuid,uuid,text)`                     | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.open_sealed_care_file(uuid)`                              | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.pending_sealed_care_file(uuid)`                           | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.sealed_care_case_files(uuid,timestamptz,uuid)`            | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.start_sealed_care_file(text,text,bigint)`                 | INVOKER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.add_sealed_care_file(uuid,uuid,uuid,text)`          | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.open_sealed_care_file(uuid,uuid)`                   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.pending_sealed_care_file(uuid,uuid)`                | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.sealed_care_case_files(uuid,uuid,timestamptz,uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.sealed_care_case_log(uuid,uuid,timestamptz,uuid)`   | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.start_sealed_care_file(uuid,text,text,bigint)`      | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357366682_al2899_case_files.sql` adds all of them except `tenant_guard.sealed_care_case_log`, which it replaces with its grants unchanged. Every entry point starts with the human preamble for `care.access`. `start` and `pending` serve the person who uploads and name no case. `add` needs a place on an open case; the list and the opening need a place on the case or an open emergency access that covers it. Everybody else gets the answer an unknown id gets. An opening is recorded in `private.sealed_care_log` and not in `public.audit_logs` (`docs/security/private-files.md`, "The record of openings"). The `public` functions are wrappers for the Data API and run as the caller.
