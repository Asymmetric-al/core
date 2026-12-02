# Function EXECUTE grant fragments

When a migration adds, replaces or drops a function, create one Markdown file for the pull request. Name it with the issue and work-package slug, for example `al-2681-wp8d-1-org-funds.md`. Keep the filename when a migration is re-dated.

Use a section heading naming the issue and work package. Include one row per function signature. Record its `DEFINER` or `INVOKER` mode and every exact grantee, including the owner where applicable. For a drop, identify the former mode and state that the dropped function has no grantees. In a paragraph below the table, name the migrations and explain the change.

| Function               | Security | EXECUTE grantees (exact) |
| ---------------------- | -------- | ------------------------ |
| `schema.example(uuid)` | INVOKER  | `postgres` (owner)       |

If a standing function's grants change, also update its row in the [Contract table](../function-execute-grants.md#contract). For each function recorded in both places, at least one fragment must match its current Contract row. Earlier fragments preserve the grants that applied at the time. When a function is dropped, remove its Contract row and its corresponding #2270 pin. Security reviewers use the catalog checks against the migrated database to verify actual permissions.
