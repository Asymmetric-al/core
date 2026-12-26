## AL-3702 the kind of environment this database is, asked by imports and by accounting

| Function                            | Security | EXECUTE grantees (exact)           |
| ----------------------------------- | -------- | ---------------------------------- |
| `private.environment_kind()`        | DEFINER  | `postgres` (owner), `tenant_guard` |
| `private.environment_kind_marker()` | INVOKER  | `postgres` (owner)                 |
| `private.accounting_environment()`  | DEFINER  | `postgres` (owner), `tenant_guard` |
| `private.imports_environment()`     | INVOKER  | `postgres` (owner), `tenant_guard` |

Migration `20270357365540_al3702_environment_kind.sql` gives the environment marker one neutral reader, so that an import no longer asks an accounting function. It answers `disposable`, `shared` or `production`, or null without a marker, takes no argument and writes nothing. The guard holds nothing in `platform`. The two replaced functions keep their mode, grants and answers.
