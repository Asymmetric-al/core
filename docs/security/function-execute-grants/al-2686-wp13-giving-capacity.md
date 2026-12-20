## AL-2686 WP13 giving capacity

| Function                                    | Security | EXECUTE grantees (exact)           |
| ------------------------------------------- | -------- | ---------------------------------- |
| `private.import_giving_overflow(uuid,uuid)` | DEFINER  | `postgres` (owner), `tenant_guard` |

Migration `20270240010000_al2686_wp13_contract.sql` gives the import commands a boolean check for the validating or committing batch in the entered organization. The helper checks the new gifts against donor and monthly giving capacity without granting the guard access to the private giving tables or their ledger reducers. Migration `20270243010000_al2686_wp13_posting.sql` repeats the check after claiming the commit slot. Existing command grants stay unchanged.
