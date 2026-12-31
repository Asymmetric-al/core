## AL-3702 openings: a restriction that its date alone ends

| Function                                                    | Security | EXECUTE grantees (exact)           |
| ----------------------------------------------------------- | -------- | ---------------------------------- |
| `private.native_package_findings(uuid, uuid, jsonb, jsonb)` | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.native_package_lines(jsonb)`                       | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.native_package_problem(jsonb)`                     | INVOKER  | `postgres` (owner), `tenant_guard` |
| `private.native_restriction_ends(uuid, uuid, bigint)`       | INVOKER  | `postgres` (owner), `tenant_guard` |

Migration `20270357366796_al3702_opening_ends_by_date.sql` lets a line of an opening say whether its last day alone ends the restriction. `private.native_package_lines` is dropped and created again with the same owner, mode and grantees, because its result has one more column. The other three are replaced in place and keep their grants. All four write nothing and read with the rights of the caller. No table grant changes.
