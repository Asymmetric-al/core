## AL-611 saved party views

| Function                                                                                                             | Security | EXECUTE grantees (exact)            |
| -------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `private.crm_table_ids()`                                                                                            | INVOKER  | `postgres` (owner)                  |
| `private.seed_crm_party_views(uuid[])`                                                                               | INVOKER  | `postgres` (owner)                  |
| `private.crm_views_after_tenant_insert()`                                                                            | DEFINER  | `postgres` (owner)                  |
| `private.crm_views_before_tenant_delete()`                                                                           | DEFINER  | `postgres` (owner)                  |
| `private.write_crm_party_view(uuid,uuid,text,text,text,jsonb,boolean)`                                               | INVOKER  | `postgres` (owner)                  |
| `private.crm_table_preference_actor(uuid,text)`                                                                      | INVOKER  | `postgres` (owner)                  |
| `public.save_crm_user_table_preference(uuid,text,text,boolean,integer,jsonb)`                                        | DEFINER  | `postgres` (owner), `authenticated` |
| `public.create_crm_table_named_view(uuid,text,text,boolean,integer,text,jsonb)`                                      | DEFINER  | `postgres` (owner), `authenticated` |
| `public.update_crm_table_named_view(uuid,text,text,text,boolean,boolean,boolean,integer,text,boolean,jsonb,boolean)` | DEFINER  | `postgres` (owner), `authenticated` |
| `public.delete_crm_table_named_view(uuid,text,text,text)`                                                            | DEFINER  | `postgres` (owner), `authenticated` |
| `public.save_crm_tenant_table_default(uuid,text,text,boolean,integer,jsonb)`                                         | DEFINER  | `postgres` (owner), `authenticated` |

`20270357366734_al611_party_views.sql` retains the command signatures and grants. All five public commands resolve the caller through `private.crm_table_preference_actor`. For party lists they require `admin.crm.manage` on the selected staff assignment. The public preference command validates and saves personal choices itself. The public default command checks the manager capability and the built-in view before the private command takes the list lock and records the audit entry. Gift-history delegation applies only to gift history. Tenant creation and the migration seed the system rows. Tenant deletion also clears list choices and their audit entries in replica mode.
