## AL-2279 Partner kinds

| Function                                                            | Security | EXECUTE grantees (exact)                |
| ------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.missionary_partner_kinds(uuid[])`                           | DEFINER  | `postgres` (owner), `authenticated`     |
| `tenant_guard.add_partner(uuid,uuid,text,text,text,text,text,uuid)` | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `private.crm_match_kind(public.donors)`                             | INVOKER  | `postgres` (owner)                      |
| `private.crm_first_name_agrees(text,text,text,text)`                | INVOKER  | `postgres` (owner)                      |
| `private.crm_person_revision(public.donors)`                        | INVOKER  | `postgres` (owner)                      |
| `private.find_crm_people(uuid,jsonb)`                               | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.check_crm_people(uuid,jsonb)`                              | DEFINER  | `postgres` (owner), `tenant_guard`      |

Migration `20270357366707_al2279_partner_kinds.sql` exposes documented kinds
and legal names only for partners named to the calling missionary. It preserves
the grants of the existing command and import functions. Only the two private
import readers need the new match rule.
