## AL-2678 WP5 claim B: the claim's link

| Function                                                                  | Security | EXECUTE grantees (exact)               |
| ------------------------------------------------------------------------- | -------- | -------------------------------------- |
| `public.issue_account_claim_link(uuid,uuid,text,bytea,bytea,bytea)`       | INVOKER  | `postgres` (owner), `service_role`     |
| `tenant_guard.issue_account_claim_link(uuid,uuid,text,bytea,bytea,bytea)` | DEFINER  | `tenant_guard` (owner), `service_role` |

Migration `20261226020000_wp5_claim_b_link.sql` adds the guard's worker entry point that issues a claim's link: it enters the organization, gives the login's newest open claim without a token its token through `tenant_guard.issue_account_claim_token`, ends the login's earlier claim link there, and stores a protected link of kind `account_claim` on Core's donor name for the login's confirmed address and epoch, expiring with the token. Its `public` wrapper takes no organization and reads it from the stored Site. The guard already held `EXECUTE` on every helper it calls, so no grant to `tenant_guard` changes. `private.account_claim_token_lifetime()` keeps its grants and now answers one hour.

The replacement for `tenant_guard.end_unsent_protected_link(uuid,text,bytea)` retains its owner (`tenant_guard`), definer security, and EXECUTE grants to `tenant_guard` and `service_role`. For an unsent claim link, it expires the matching pending claim in the same transaction.
