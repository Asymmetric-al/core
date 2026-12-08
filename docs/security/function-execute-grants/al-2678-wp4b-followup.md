## AL-2678 WP4b follow-up and Train 10a T6

| Function                                                   | Security | EXECUTE grantees (exact)            |
| ---------------------------------------------------------- | -------- | ----------------------------------- |
| `private.sync_care_image_uses()`                           | DEFINER  | `postgres` (owner)                  |
| `public.fail_abandoned_media_uploads(uuid, integer)`       | DEFINER  | none (dropped)                      |
| `public.fail_abandoned_media_uploads(uuid, integer, uuid)` | DEFINER  | `postgres` (owner), `service_role`  |
| `public.tenant_membership_invitations(uuid)`               | DEFINER  | `postgres` (owner), `authenticated` |

Migration `20270132010000_wp4b_followup_and_suppressed_outcome.sql` hardens `private.sync_care_image_uses()` with case-insensitive `<img>`/`<IMG>` extraction, top-level `type = 'doc'` gating for JSON care payloads, first-attribute legacy `src` extraction, and plain-text literal `<img` handling on `log_care_activity` while preserving its `postgres` ownership and closed grants. It replaces the two-argument `public.fail_abandoned_media_uploads(uuid, integer)` with the backward-compatible three-argument signature adding optional `p_disposable_tenant_id uuid DEFAULT NULL` (restricted to `disposable` environments and executable only by `postgres` and `service_role`). It also updates `public.tenant_membership_invitations(uuid)` to map `status = 'bounced'` with `error_code = 'email.suppressed'` to `'suppressed'` before the generic `'bounced'` branch while preserving its `postgres` owner, `SECURITY DEFINER`, `SET search_path = ''`, and `authenticated` grant.
