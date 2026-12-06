## Functions changed by AL-2678 (WP5 claim, pull request A: the claim's proof)

| Function                                                    | Security | EXECUTE grantees (exact)                |
| ----------------------------------------------------------- | -------- | --------------------------------------- |
| `private.donor_email_provenance()`                          | INVOKER  | `postgres` (owner)                      |
| `private.account_claim_other_giver(uuid, uuid, text, uuid)` | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.account_claim_donor(uuid, text)`                   | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.account_claim_donor_by_id(uuid, uuid)`             | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `private.insert_giver_donor(uuid, uuid, text, text, jsonb)` | DEFINER  | `postgres` (owner), `tenant_guard`      |
| `tenant_guard.start_account_claim(uuid)`                    | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.issue_account_claim_token(uuid, uuid, bytea)` | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.redeem_account_claim(uuid, text)`             | DEFINER  | `tenant_guard` (owner), `authenticated` |

Migration `20261226010000_wp5_claim_a_proof.sql` adds two functions. `private.donor_email_provenance()` is the trigger function of `zy_donor_email_provenance` on `public.donors`; no role but its owner may execute it, since a trigger's function is not checked for EXECUTE. It writes `email_source` and `email_revision` on every insert and on every update of `email`, `email_source` or `email_revision`, and keeps an address proven only when the writer is `postgres` and the transaction's mark names that source, the row's organization and the row's id. `private.account_claim_other_giver` answers whether a login other than the claimant gave to the claimed donor, or is giving under its address, and only the claim commands' owner may execute it.

The same migration drops and creates `private.account_claim_donor` and `private.account_claim_donor_by_id`, whose result gains `email_source` and `email_revision`, with the owner, security mode and grants they had in `20261125050500_account_claim_commands.sql`. It replaces in place `private.insert_giver_donor` (from `20261127030300_wp8a2_rest_apply_core.sql`), `tenant_guard.start_account_claim` and `tenant_guard.issue_account_claim_token` (from `20261125050500_account_claim_commands.sql`) and `tenant_guard.redeem_account_claim` (from `20261127090200_wp5_rest2b_claim_and_key_order.sql`), each keeping its signature, owner, security mode, volatility, search path and grantees. Nothing is granted to `anon`.
