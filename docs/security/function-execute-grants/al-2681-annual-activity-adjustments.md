## Functions changed by AL-2681 / AL-2671 (annual activity adjustments and legacy fund names)

| Function                                | Security | EXECUTE grantees (exact)            |
| --------------------------------------- | -------- | ----------------------------------- |
| `public.donor_annual_activity(integer)` | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270171010000_al2681_annual_activity_adjustments.sql` skips the legacy gift's worker lookup when the gift already carries a fund, and reads `correction_delta`, `dispute_reversal`, and `dispute_reinstatement` alongside `refund_reversal` and `refund_reinstatement` from `public.posted_gift_entries` so annual giving activity matches `public.donor_portal_login_lifetime` and `public.posted_gift_effective_lines`. The signature, result columns, owner, grants, `STABLE`, `PARALLEL UNSAFE`, `SECURITY DEFINER`, and empty search path are unchanged.
