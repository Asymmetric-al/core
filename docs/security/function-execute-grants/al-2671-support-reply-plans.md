## AL-2671 Support reply plans

| Function                                                                                                                                     | Security | EXECUTE grantees (exact)               |
| -------------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `private.withdraw_sealed_mail(uuid,uuid)`                                                                                                    | DEFINER  | `postgres` (owner), `tenant_guard`     |
| `tenant_guard.inbound_email_record_body(uuid,uuid,text,integer,text,text,text,text,text[],text)`                                             | DEFINER  | `tenant_guard` (owner), `service_role` |
| `tenant_guard.inbound_email_route_to_support_hub(uuid,uuid,text,text,text,text[],text[],text[],text,text,text,text[],text,text,timestamptz)` | DEFINER  | `tenant_guard` (owner), `service_role` |

Migration `20270357366583_al2671_support_reply_plans.sql` records the reply kind with the retrieved mail. Routing reads it under the mail lock. Withdrawal clears it with the mail. All three functions retain their owners, signatures and grants.
