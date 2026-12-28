## AL-2671 FR114: the registration link adds the giving history

| Function                                                                                      | Security | EXECUTE grantees (exact)           |
| --------------------------------------------------------------------------------------------- | -------- | ---------------------------------- |
| `public.issue_account_claim_after_link(text, bytea, bigint, uuid, bytea)`                     | INVOKER  | `postgres` (owner), `service_role` |
| `tenant_guard.issue_account_claim_after_link(uuid, text, bytea, bigint, uuid, bytea)`         | DEFINER  | `service_role`                     |
| `public.issue_registration_link(uuid, uuid, text, text, bytea, bytea, integer)`               | INVOKER  | `postgres` (owner), `service_role` |
| `tenant_guard.issue_registration_link(uuid, bigint, uuid, text, text, bytea, bytea, integer)` | DEFINER  | `service_role`                     |
| `public.link_names_giving_history(text)`                                                      | DEFINER  | `postgres` (owner), `service_role` |
| `public.clear_unconfirmed_login_names(uuid)`                                                  | DEFINER  | `postgres` (owner), `service_role` |

Migration `20270357366595_al2671_registration_link_claims_record.sql` adds all six. The server calls `public.issue_account_claim_after_link` with the service key after the registration landing has saved the password. The command issues a claim token only for the link that landing opened: its kind, organization, surface, host, generation, recipient, confirmed address and login epoch must all match, and the link must record that its mail named the giving history. It answers whether a token was issued and nothing else, and the login itself redeems the token through `public.redeem_account_claim`.

`issue_registration_link` stores a registration link the way `issue_site_protected_link` does and sets `protected_action_links.names_giving_history`; no other function sets it, and `link_names_giving_history` reads it for the page, as a definer, so the service key still reads two columns of the table. `issue_site_protected_link` keeps its signature, its answer and its grants, and a link it stores finishes an account alone. `clear_unconfirmed_login_names` empties the names and the picture in one login's profile, only while the login awaits its confirmation. It is a definer because the service key may not read whether a login is confirmed.
