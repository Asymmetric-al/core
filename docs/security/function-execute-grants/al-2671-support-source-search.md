## AL-2671 support source search without accents

| Function                                                                            | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `tenant_guard.read_field_support_sources(uuid, uuid, text, uuid, text, text, uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20270357366585_al2671_support_source_search_without_accents.sql` compares the shown name with the term through `authz.search_term` and `authz.search_matches`, which `tenant_guard` may already execute. The rollback restores the text of `20270357365582`. Both preserve the signature, owner, `SECURITY DEFINER`, settings and grants.
