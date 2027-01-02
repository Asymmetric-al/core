## AL-2687 care read audit and care readers

| Function                                                                                  | Security | EXECUTE grantees (exact)                            |
| ----------------------------------------------------------------------------------------- | -------- | --------------------------------------------------- |
| `public.member_care_directory_rows(uuid, uuid, integer)`                                  | DEFINER  | `postgres` (owner), `authenticated`, `tenant_guard` |
| `public.read_member_care_overview(boolean)`                                               | INVOKER  | `postgres` (owner), `authenticated`                 |
| `public.read_member_care_profile(uuid, text, timestamp with time zone, uuid)`             | INVOKER  | `postgres` (owner), `authenticated`                 |
| `tenant_guard.open_sealed_care_file(uuid, uuid)`                                          | DEFINER  | `tenant_guard` (owner), `authenticated`             |
| `tenant_guard.read_member_care_overview(uuid, boolean)`                                   | DEFINER  | `tenant_guard` (owner), `authenticated`             |
| `tenant_guard.read_member_care_profile(uuid, uuid, text, timestamp with time zone, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated`             |
| `tenant_guard.read_sensitive_reads(uuid, text, timestamp with time zone, uuid, uuid)`     | DEFINER  | `tenant_guard` (owner), `authenticated`             |
| `tenant_guard.record_care_reads(tenant_guard.command_context, uuid[], text)`              | INVOKER  | `postgres` (owner), `tenant_guard`                  |
| `tenant_guard.sealed_care_case(uuid, uuid, integer)`                                      | DEFINER  | `tenant_guard` (owner), `authenticated`             |
| `tenant_guard.sealed_care_intake(uuid, uuid, integer)`                                    | DEFINER  | `tenant_guard` (owner), `authenticated`             |

Migration `20270357366944_al2687_sealed_care_read_audit.sql` adds `tenant_guard.record_care_reads`, the one writer of care lines in `private.sensitive_read_audit`, which only the guard may execute. It replaces `sealed_care_case`, `sealed_care_intake`, `open_sealed_care_file` and `read_sensitive_reads` with the same signatures, owners and grantees. The first three record each opening in the transaction that answers it. The last keeps its filter on one grant and leaves the sealed openings out of the care list.

Migration `20270357366945_al2687_care_readers.sql` adds the two care readers and their `public` wrappers for the signed-in caller, and lets `tenant_guard` execute `public.member_care_directory_rows`. It revokes nothing: `authenticated` keeps its grants on the four `member_care_*` tables and on the directory until a later release, so a direct read of them leaves no line.
