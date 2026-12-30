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

Migration `20270357366684_al2899_case_files.sql` adds all of them except `tenant_guard.sealed_care_case_log`, which it replaces with its grants unchanged. Every entry point starts with the human preamble for `care.access`. `start` and `pending` serve the person who uploads and name no case. A participant can add a new file only while the case is open. If the case closes after the addition succeeds, the original uploader can still retry `add` while they remain a participant. The same upload, case and trimmed file name return the saved file ID without adding another file. Emergency access is read-only.

Participants and people with current emergency access to the case can list and open its files. Everybody else gets the same answer as for an unknown ID. An opening is recorded in `private.sealed_care_log` and not in `public.audit_logs` (`docs/security/private-files.md`, "The record of openings"). The `public` functions are wrappers for the Data API and run as the caller.
