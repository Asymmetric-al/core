## AL-3564 private file store

| Function                                                                      | Security | EXECUTE grantees (exact)            |
| ----------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `add_staff_document(uuid,text)`                                               | INVOKER  | `authenticated`, `postgres` (owner) |
| `claim_file_removal(uuid)`                                                    | INVOKER  | `postgres` (owner), `service_role`  |
| `discard_file(uuid,text)`                                                     | INVOKER  | `postgres` (owner), `service_role`  |
| `due_file_cleanup(integer)`                                                   | INVOKER  | `postgres` (owner), `service_role`  |
| `finish_file_removal(uuid,integer,text)`                                      | INVOKER  | `postgres` (owner), `service_role`  |
| `list_staff_documents()`                                                      | INVOKER  | `authenticated`, `postgres` (owner) |
| `open_staff_document(uuid)`                                                   | INVOKER  | `authenticated`, `postgres` (owner) |
| `pending_staff_document(uuid)`                                                | INVOKER  | `authenticated`, `postgres` (owner) |
| `private.queue_stored_file_removal()`                                         | INVOKER  | `postgres` (owner)                  |
| `private.stored_file_is_written_once()`                                       | INVOKER  | `postgres` (owner)                  |
| `record_checked_file(uuid,text,bigint,text)`                                  | INVOKER  | `postgres` (owner), `service_role`  |
| `remove_staff_document(uuid)`                                                 | INVOKER  | `authenticated`, `postgres` (owner) |
| `start_staff_document(text,text,bigint)`                                      | INVOKER  | `authenticated`, `postgres` (owner) |
| `tenant_guard.add_staff_document(uuid,uuid,text)`                             | DEFINER  | `authenticated`                     |
| `tenant_guard.claim_file_removal(uuid,uuid)`                                  | DEFINER  | `service_role`                      |
| `tenant_guard.discard_file(uuid,uuid,text)`                                   | DEFINER  | `service_role`                      |
| `tenant_guard.finish_file_removal(uuid,uuid,integer,text)`                    | DEFINER  | `service_role`                      |
| `tenant_guard.keep_file(tenant_guard.command_context,text,uuid)`              | INVOKER  | `postgres` (owner), `tenant_guard`  |
| `tenant_guard.list_staff_documents(uuid)`                                     | DEFINER  | `authenticated`                     |
| `tenant_guard.open_file(tenant_guard.command_context,text,uuid)`              | INVOKER  | `postgres` (owner), `tenant_guard`  |
| `tenant_guard.open_staff_document(uuid,uuid)`                                 | DEFINER  | `authenticated`                     |
| `tenant_guard.pending_file(tenant_guard.command_context,text,uuid)`           | INVOKER  | `postgres` (owner), `tenant_guard`  |
| `tenant_guard.pending_staff_document(uuid,uuid)`                              | DEFINER  | `authenticated`                     |
| `tenant_guard.record_checked_file(uuid,uuid,text,bigint,text)`                | DEFINER  | `service_role`                      |
| `tenant_guard.remove_file(tenant_guard.command_context,text,uuid)`            | INVOKER  | `postgres` (owner), `tenant_guard`  |
| `tenant_guard.remove_staff_document(uuid,uuid)`                               | DEFINER  | `authenticated`                     |
| `tenant_guard.require_file_right(tenant_guard.command_context,text,text)`     | INVOKER  | `postgres` (owner), `tenant_guard`  |
| `tenant_guard.start_file(tenant_guard.command_context,text,text,text,bigint)` | INVOKER  | `postgres` (owner), `tenant_guard`  |
| `tenant_guard.start_staff_document(uuid,text,text,bigint)`                    | DEFINER  | `authenticated`                     |

`20270320010000_al3564_private_file_store.sql` adds the store: the two trigger functions, six helpers that only the guard may run, four worker commands with their `public` wrappers, and `due_file_cleanup(integer)`, which lists the cleanup work. `20270320020000_al3564_staff_documents.sql` adds the six commands for staff documents. A signed-in caller gets no function that takes a kind of file as an argument: each kind has its own commands, and the guard names the kind.
