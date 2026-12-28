## AL-620 name joiners in stored person names and search

| Function                                                                                    | Security | EXECUTE grantees (exact)                                            |
| ------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------- |
| `public.donor_party_for_insert(uuid, uuid, text, text)`                                     | DEFINER  | `postgres` (owner), `service_role`, `tenant_guard`                  |
| `private.import_create_person_or_fund(uuid, uuid, bigint)`                                  | DEFINER  | `postgres` (owner), `tenant_guard`                                  |
| `tenant_guard.validate_import_row(uuid, uuid, bigint, jsonb)`                               | INVOKER  | `postgres` (owner), `tenant_guard`                                  |
| `authz.search_term(text)`                                                                   | INVOKER  | `postgres` (owner), `authenticated`, `service_role`, `tenant_guard` |
| `tenant_guard.add_partner(uuid, uuid, text, text, text, text, text, uuid)`                  | DEFINER  | `tenant_guard` (owner), `authenticated`                             |
| `tenant_guard.create_worker(uuid, text, text, text, text, text, text, uuid, text, boolean)` | DEFINER  | `tenant_guard` (owner), `authenticated`                             |
| `tenant_guard.invite_worker(uuid, text, uuid, text, text, text, text, uuid, text)`          | DEFINER  | `tenant_guard` (owner), `authenticated`                             |

Migration `20270357366597_al620_name_joiners.sql` replaces these seven functions in place to keep U+200C and U+200D joiners in stored person names via `private.crm_name_text` and to keep search matching invariant to joiners in `authz.search_term`. Signatures, owners, security modes, search paths, and grants do not change. The rollback file `rollback_20270357366597_al620_name_joiners.sql` restores all seven bodies in place with the same owners and grants.
