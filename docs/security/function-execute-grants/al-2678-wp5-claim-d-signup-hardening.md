## AL-2678 WP5 claim D

| Function                                                                                                                     | Security | EXECUTE grantees (exact)                |
| ---------------------------------------------------------------------------------------------------------------------------- | -------- | --------------------------------------- |
| `public.handle_new_user()`                                                                                                   | DEFINER  | `postgres` (owner)                      |
| `tenant_guard.start_account_claim(uuid)`                                                                                     | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.redeem_account_claim(uuid, text)`                                                                              | DEFINER  | `tenant_guard` (owner), `authenticated` |
| `tenant_guard.begin_checked_line_gift(uuid, text, text, text, jsonb, bigint, text, boolean, text, jsonb, jsonb, uuid, text)` | DEFINER  | `tenant_guard` (owner), `service_role`  |

Migration `20270108010000_wp5_claim_d_end_signup_membership.sql` removes the membership grant at registration. The claim and repeat-gift commands retain their existing callers and validate contention and expiry before publishing a result.
