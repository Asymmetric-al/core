## AL-3702 a Legal Entity's books and the start of Native books

| Function                                                                                  | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `private.accounting_books_state(uuid, uuid)`                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.accounting_earlier_activity(uuid, uuid, date)`                                   | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.native_books_can_start(uuid, uuid)`                                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_books_attestation()`                                                      | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_books_opening(uuid, jsonb)`                                               | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_books_refusal(uuid, uuid)`                                                | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `private.native_books_waiting_for(uuid, uuid, bigint, uuid)`                              | INVOKER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.read_accounting_books(uuid, uuid)`                                          | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.prepare_native_books(uuid, uuid, bigint, jsonb, boolean, text, uuid, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.abandon_native_books(uuid, uuid, bigint, text, uuid, uuid)`                 | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.approve_native_books(uuid, uuid, bigint, text, boolean, text, uuid, uuid)`  | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `public.read_accounting_books(uuid, uuid)`                                                | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.prepare_native_books(uuid, uuid, bigint, jsonb, boolean, text, uuid, uuid)`       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.abandon_native_books(uuid, uuid, bigint, text, uuid, uuid)`                       | INVOKER  | `postgres` (owner), `authenticated`     |
| `public.approve_native_books(uuid, uuid, bigint, text, boolean, text, uuid, uuid)`        | INVOKER  | `postgres` (owner), `authenticated`     |

Migration `20270350100000_al3702_accounting_destinations.sql` adds four guarded human commands with their `public` wrappers. `read_accounting_books` needs `accounting.view` and writes nothing. `prepare_native_books`, `abandon_native_books` and `approve_native_books` need `accounting.manage_setup`; approval also needs a fresh sign-in proof. Each appends its own rows and one audit row, or nothing.

`private.accounting_destinations`, `private.accounting_native_preparations` and `private.accounting_native_decisions` are never changed or removed: triggers that stay on in replica mode refuse it for every role. No request role reads them, the service role included.

`private.native_books_can_start` answers no, so no approval succeeds yet. The slice that makes Native books usable replaces it. `private.accounting_earlier_activity` is a definer because the guard cannot see gifts of the older format. It refuses an organization other than the one entered and returns kinds of activity only, never a gift, an amount or a donor.
