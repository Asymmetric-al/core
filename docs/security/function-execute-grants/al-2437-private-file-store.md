## AL-2437 private file store

| Function                                                                                 | Security | EXECUTE grantees (exact)               |
| ---------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `private.file_hold_is_released_once()`                                                   | INVOKER  | `postgres` (owner)                     |
| `private.queue_stored_file_removal()`                                                    | INVOKER  | `postgres` (owner)                     |
| `private.stored_file_is_kept()`                                                          | INVOKER  | `postgres` (owner)                     |
| `private.stored_file_is_written_once()`                                                  | INVOKER  | `postgres` (owner)                     |
| `private.stored_object_generation(uuid, uuid)`                                           | DEFINER  | `tenant_guard`, `postgres` (owner)     |
| `public.claim_file_removal(uuid)`                                                        | INVOKER  | `service_role`, `postgres` (owner)     |
| `public.discard_file(uuid, text)`                                                        | INVOKER  | `service_role`, `postgres` (owner)     |
| `public.due_file_cleanup(integer)`                                                       | INVOKER  | `service_role`, `postgres` (owner)     |
| `public.finish_file_removal(uuid, integer, text)`                                        | INVOKER  | `service_role`, `postgres` (owner)     |
| `public.record_checked_file(uuid, text, bigint, text, text)`                             | INVOKER  | `service_role`, `postgres` (owner)     |
| `tenant_guard.claim_file_removal(uuid, uuid)`                                            | DEFINER  | `service_role`, `tenant_guard` (owner) |
| `tenant_guard.discard_file(uuid, uuid, text)`                                            | DEFINER  | `service_role`, `tenant_guard` (owner) |
| `tenant_guard.file_right(tenant_guard.command_context, text, text)`                      | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `tenant_guard.finish_file_removal(uuid, uuid, integer, text)`                            | DEFINER  | `service_role`, `tenant_guard` (owner) |
| `tenant_guard.hold_file(tenant_guard.command_context, text, uuid, text)`                 | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `tenant_guard.keep_file(tenant_guard.command_context, text, uuid)`                       | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `tenant_guard.open_file(tenant_guard.command_context, text, uuid, text)`                 | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `tenant_guard.pending_file(tenant_guard.command_context, text, uuid)`                    | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `tenant_guard.record_checked_file(uuid, uuid, text, bigint, text, text)`                 | DEFINER  | `service_role`, `tenant_guard` (owner) |
| `tenant_guard.record_file_opening(tenant_guard.command_context, text, uuid, text, text)` | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `tenant_guard.release_file_hold(tenant_guard.command_context, text, uuid)`               | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `tenant_guard.require_file_right(tenant_guard.command_context, text, text)`              | INVOKER  | `tenant_guard`, `postgres` (owner)     |
| `tenant_guard.start_file(tenant_guard.command_context, text, text, text, bigint)`        | INVOKER  | `tenant_guard`, `postgres` (owner)     |

Migration `20270357354000_al2437_private_file_store.sql` adds all of them: four trigger functions, the reader of a stored object's generation, nine helpers that only the guard may run, and the worker commands with their `public` wrappers. A signed-in caller gets no function here: each kind of file brings its own commands, and the guard names the kind.
