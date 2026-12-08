## AL-2678 WP4b follow-up and Train 10a T6

| Function                                                   | Security | EXECUTE grantees (exact)            |
| ---------------------------------------------------------- | -------- | ----------------------------------- |
| `private.sync_care_image_uses()`                           | DEFINER  | `postgres` (owner)                  |
| `public.fail_abandoned_media_uploads(uuid, integer)`       | DEFINER  | none (dropped)                      |
| `public.fail_abandoned_media_uploads(uuid, integer, uuid)` | DEFINER  | `postgres` (owner), `service_role`  |
| `public.tenant_membership_invitations(uuid)`               | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270132010000_wp4b_followup_and_suppressed_outcome.sql` hardens `private.sync_care_image_uses()` with case-insensitive `<img>`/`<IMG>`/`<image>`/`<IMAGE>` extraction, `srcset` rejection on new care image tags, top-level `type = 'doc'` gating for JSON care payloads, first-attribute legacy `src` extraction, and quote-aware plain-text literal `<img` handling on `log_care_activity` while preserving its `postgres` ownership and closed grants. It supersedes `#3118`'s (`20270129010000_media_purge_2a_donor_avatars.sql`) two-argument `public.fail_abandoned_media_uploads(uuid, integer)` with the backward-compatible three-argument signature adding optional `p_disposable_tenant_id uuid DEFAULT NULL` (restricted to `disposable` environments and executable only by `postgres` and `service_role`), scoping abandoned upload failure, care orphan retirement, and `#3118`'s donor-avatar orphan retirement when supplied. It also updates `public.tenant_membership_invitations(uuid)` to map `status = 'bounced'` with `error_code = 'email.suppressed'` to `'suppressed'` before the generic `'bounced'` branch while preserving its `postgres` owner, `SECURITY DEFINER`, `SET search_path = ''`, and `authenticated` grant.
