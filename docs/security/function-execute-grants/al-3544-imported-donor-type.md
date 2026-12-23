## Functions patched by AL-3544 (an imported donor keeps its type)

| Function                                                                                          | Security | EXECUTE grantees (exact)            |
| ------------------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `tenant_guard.validate_import_row(uuid,uuid,bigint,jsonb)`                                        | INVOKER  | `postgres` (owner), `tenant_guard`  |
| `private.import_create_person_or_fund(uuid,uuid,bigint)`                                          | DEFINER  | `postgres` (owner), `tenant_guard`  |
| `public.crm_relationships_page(uuid, text, text[], text, boolean, integer, integer, timestamptz)` | INVOKER  | `postgres` (owner), `authenticated` |

`20270268171000_al3544_imported_donor_type.sql` patches the three functions in place, in the text in force when it runs. Signatures, owners, security, empty search paths and grants do not change. The import accepts and stores the type a donor row carries, and stores no type when the row carries none. CRM relationships lists a donor whose type is not known apart from people. The rollback file restores each patched place with the same grants.
