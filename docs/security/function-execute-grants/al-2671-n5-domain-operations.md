## AL-2671 N5 domain operations

| Function                                                                                                                          | Security | EXECUTE grantees (exact)               |
| --------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `platform.operator_handoff_target(uuid,uuid,text,text)`                                                                           | DEFINER  | `postgres` (owner), `authenticated`    |
| `public.operator_handoff_target(uuid,uuid,text,text)`                                                                             | INVOKER  | `postgres` (owner), `authenticated`    |
| `platform.issue_operator_handoff(uuid,uuid,text,text,uuid,text,bytea,bytea,bytea)`                                                | DEFINER  | `postgres` (owner), `authenticated`    |
| `public.issue_operator_handoff(uuid,uuid,text,text,uuid,text,bytea,bytea,bytea)`                                                  | INVOKER  | `postgres` (owner), `authenticated`    |
| `private.bound_invitation_admits_link(uuid,uuid,text,text,uuid,timestamp with time zone)`                                         | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `public.website_recheck_page(bigint)`                                                                                             | DEFINER  | `postgres` (owner), `service_role`     |
| `private.save_website_recheck(uuid,bigint,timestamp with time zone,boolean,boolean,boolean,text,timestamp with time zone)`        | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.record_website_recheck(uuid,bigint,timestamp with time zone,boolean,boolean,boolean,text,timestamp with time zone)` | DEFINER  | `tenant_guard` (owner), `service_role` |
| `public.record_website_recheck(bigint,timestamp with time zone,boolean,boolean,boolean,text,timestamp with time zone)`            | INVOKER  | `postgres` (owner), `service_role`     |

Migration `20270138500000_n5_pr3_domains_ops.sql` binds operator handoffs to the provisioned invitation or a live membership. The six-hour worker reads a bounded page of attached website generations. Its writer derives the tenant from the stored generation and records observations only inside that tenant.
