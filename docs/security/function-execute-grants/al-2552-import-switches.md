## AL-2552 import switches, unlocks and gate evidence

| Function                                                                                      | Security | EXECUTE grantees (exact)                |
| --------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.imports_environment()`                                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.imports_reversal_everywhere()`                                                       | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.imports_global_evidence_recorded(text, text)`                                        | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.imports_switch_states(uuid)`                                                    | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.write_imports_switch(uuid, uuid, text, text, boolean, integer, jsonb, boolean)` | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.write_imports_gate_evidence(uuid, uuid, text, text, text)`                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_imports_switches(uuid)`                                                    | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.read_job_imports_switches(uuid, uuid)`                                          | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.halt_imports_kind(uuid, uuid, text, text, integer)`                             | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `platform.change_imports_switch(uuid, text, boolean, integer, jsonb, boolean)`                | DEFINER  | `postgres` (owner), `authenticated`     |
| `platform.record_imports_gate_evidence(uuid, text, text, text)`                               | DEFINER  | `postgres` (owner), `authenticated`     |
| `platform.imports_switches(uuid)`                                                             | DEFINER  | `postgres` (owner), `authenticated`     |
| `platform.set_import_reversal_everywhere(boolean, integer)`                                   | DEFINER  | `postgres` (owner), `authenticated`     |
| `platform.record_global_imports_gate_evidence(text, text, text)`                              | DEFINER  | `postgres` (owner), `authenticated`     |
| `public.change_imports_switch(uuid, text, boolean, integer, jsonb, boolean)`                  | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.record_imports_gate_evidence(uuid, text, text, text)`                                 | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.imports_switches(uuid)`                                                               | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.set_import_reversal_everywhere(boolean, integer)`                                     | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.record_global_imports_gate_evidence(text, text, text)`                                | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_imports_switches(uuid)`                                                          | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.read_job_imports_switches(uuid)`                                                      | INVOKER  | `postgres` (owner), `service_role`      |
| `public.halt_imports_kind(uuid, text, text, integer)`                                         | INVOKER  | `postgres` (owner), `service_role`      |

Migration `20270313050000_al2552_import_switches.sql` adds the switches of the Phase 30 import kinds, their unlocks, import reversal's own off switch and the gate evidence. It switches nothing on.

The five platform commands run on an operator's own token and start with `platform.require_operator()`. They reach an organization's rows only through the three helpers in `tenant_guard`. A helper runs as its caller: as the guard, under row security, in a `tenant_guard` entry point, and as `postgres` in a platform command. So each helper enters the organization first and names it in every read and write. `private.imports_reversal_everywhere()` and `private.imports_global_evidence_recorded(text, text)` are definers because the guard holds no privilege on the two tables without an organization; each returns one answer. `halt_imports_kind` lets a job switch People import or Gift file off for the organization of its stored dispatch request, and nothing else.
