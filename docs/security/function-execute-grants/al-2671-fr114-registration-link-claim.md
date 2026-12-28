## AL-2671 FR114: the registration link adds the giving history

| Function                                                                              | Security | EXECUTE grantees (exact)           |
| ------------------------------------------------------------------------------------- | -------- | ---------------------------------- |
| `public.issue_account_claim_after_link(text, bytea, bigint, uuid, bytea)`             | INVOKER  | `postgres` (owner), `service_role` |
| `tenant_guard.issue_account_claim_after_link(uuid, text, bytea, bigint, uuid, bytea)` | DEFINER  | `service_role`                     |

Migration `20270357366595_al2671_registration_link_claims_record.sql` adds both. The server calls the public one with the service key after the registration landing has saved the password. The command issues a claim token only for the link that landing opened: its kind, organization, surface, host, generation, recipient, confirmed address and login epoch must all match. It answers whether a token was issued and nothing else, and the login itself redeems the token through `public.redeem_account_claim`.
