## AL-2678 WP5 claim D

| Function                                                                                                                     | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.handle_new_user()`                                                                                                   | DEFINER  | `postgres` (owner)                      |
| `tenant_guard.start_account_claim(uuid)`                                                                                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.redeem_account_claim(uuid, text)`                                                                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.signed_in_gift(uuid, jsonb, text, jsonb)`                                                                      | DEFINER  | `tenant_guard` (owner), `service_role`  |
| `tenant_guard.begin_checked_line_gift(uuid, text, text, text, jsonb, bigint, text, boolean, text, jsonb, jsonb, uuid, text)` | DEFINER  | `tenant_guard` (owner), `service_role`  |

Migration `20270108010000_wp5_claim_d_end_signup_membership.sql` removes the membership grant at registration. The claim and repeat-gift commands retain their existing callers and validate contention and expiry before publishing a result.

The two signed-in gift paths acquire the same gift-key lock before the address lock. A repeat check still locks any earlier gift rows before the address, following settlement's order. The migration changes only the installed `signed_in_gift` begin clause so held-payment handling survives both Up and Down.

### Extracting the predecessor's Down SQL

For a rollback of Claim A after later migrations have been rolled back, extract only the marked SQL. A bare comment marker in the migration encodes an empty SQL line, including inside function bodies.

```sh
awk '
  /^-- Down begins$/ { body = 1; next }
  /^-- Down ends$/   { exit }
  body && /^--$/     { print ""; next }
  body               { if (!sub(/^--   /, "")) exit 1; print }
' supabase/migrations/20261226010000_wp5_claim_a_proof.sql
```
