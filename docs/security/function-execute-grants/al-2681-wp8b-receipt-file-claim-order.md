## AL-2681 WP8b receipt file claim order

| Function                                           | Security | EXECUTE grantees (exact)           |
| -------------------------------------------------- | -------- | ---------------------------------- |
| `public.gift_receipt_file_claim(integer, integer)` | DEFINER  | `postgres` (owner), `service_role` |

Migration `20270212010000_al2681_receipt_file_claim_order.sql` replaces `public.gift_receipt_file_claim(integer, integer)` whole to order claimable rows in two classes: files never put off together with due render retries (`attempts > 0`) by `COALESCE(next_attempt_at, created_at), created_at, id`, followed by admission-refused rows (`attempts = 0` with a retry time) least recently put off first. The function keeps owner `postgres`, `VOLATILE`, `PARALLEL UNSAFE`, `SECURITY DEFINER` and an empty `search_path`, and the migration restates `REVOKE ALL` from `PUBLIC`, `anon`, `authenticated` and `tenant_guard` and `GRANT EXECUTE` to `service_role` alone. No grant changes.

The rollback `rollback_20270212010000_al2681_receipt_file_claim_order.sql` restores the exact `20270205010000` body, owner, marks and `service_role`-only EXECUTE grant.
