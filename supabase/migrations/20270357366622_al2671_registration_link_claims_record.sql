-- AL-2671 FR-114 (AL-2678 WP5). One mail and one action: the link that finishes a
-- new account also adds the giving history the organization holds for its address.
--
-- A donor without a login had to open two links to reach their record, one to
-- create the account and one to claim. Both prove the same mailbox to the same
-- organization. After the registration landing has saved the password, the server
-- now opens the claim as that login (public.start_account_claim), gets its one-time
-- token from the new command below, and redeems it as that login
-- (public.redeem_account_claim). The two claim commands do not change, so every
-- rule and every refusal of a claim holds here too.
--
-- tenant_guard.issue_account_claim_after_link is a service-key entry. In place of
-- mailing a claim link it accepts a link that is already open in the caller's hand:
-- a kind from its list (registration), on the donor account, whose landing key,
-- name generation, recipient, epoch and host match and which is not used and not
-- expired. These are the checks of tenant_guard.confirm_protected_landing. A link
-- that an earlier try has opened counts too, so a retry can finish. The link's
-- address must still be the login's confirmed address and the claim's address. It
-- writes nothing on the link and reads it without a lock, because a claim's writers
-- lock the claim before a link. The token itself comes from
-- tenant_guard.issue_account_claim_token. If a writer held the record and the
-- login still qualifies, only the server learns to retry the ordinary commands.
-- It gets no token or access from that check.
--
-- public.issue_account_claim_after_link reads the organization from the stored link,
-- never from the caller.
--
-- What the mail said decides. protected_action_links.names_giving_history records
-- that a link's mail named both purposes, the account and the giving history. Only
-- the new issuing command, public.issue_registration_link, sets it; the older
-- issue_site_protected_link keeps its signature and answer and leaves it false, so a
-- link or an open page from before this change still finishes the account, and
-- nothing else. public.link_names_giving_history lets the page say what its link
-- does.
--
-- public.reset_unconfirmed_login takes away what an earlier unfinished sign-up left
-- on a login: its password, and the names and the picture in the login's own data and
-- in public.profiles. The registration form asks for an address alone, so none of it
-- came from the person who confirms the address. One transaction asks whether the
-- login still awaits its confirmation and makes the change, under the lock of the
-- login's row in auth.users, so a call that arrives after the confirmation changes
-- nothing. The password becomes the empty string, which the auth server itself stores
-- for a login made without one. No other function writes auth.users.
--
-- public.reserve_login_finish takes the link issuance lease for one login and sets it
-- to thirty seconds in the same transaction. The leases of mails stay as they are.
--
-- Before verifying a signup token, public.begin_login_confirmation records the
-- reserved login and the exact link, without a password, session or token. If the
-- session cannot be stored, public.open_login_confirmation rechecks the same
-- landing, invitation and issuer, the confirmation interval, provider sign-in and
-- absence of a password. A stored session uses the ordinary opening instead.
--
-- Expand only. A new private table, new functions, one new column with a constant
-- default and its five closed field_policies rows. The default rewrites no row.
-- Nothing is replaced. The running release calls none of the new functions.
--
-- Recovery. This file runs in one transaction. A second run fails because the
-- functions exist and changes nothing. This read-only check is true only once this
-- file has committed:
-- Check begins
-- SELECT pg_catalog.to_regprocedure('tenant_guard.issue_account_claim_after_link(uuid,text,bytea,bigint,uuid,bytea)') IS NOT NULL
--    AND pg_catalog.to_regprocedure('public.issue_account_claim_after_link(text,bytea,bigint,uuid,bytea)') IS NOT NULL
--    AND pg_catalog.to_regprocedure('public.issue_registration_link(uuid,uuid,text,text,bytea,bytea,integer)') IS NOT NULL
--    AND pg_catalog.to_regprocedure('public.reset_unconfirmed_login(uuid)') IS NOT NULL
--    AND pg_catalog.to_regprocedure('public.begin_login_confirmation(text,text,bytea,bigint,uuid,uuid)') IS NOT NULL
--    AND pg_catalog.to_regprocedure('public.open_login_confirmation(text,text,bytea,bigint)') IS NOT NULL
--    AND pg_catalog.to_regprocedure('public.reserve_login_finish(uuid)') IS NOT NULL AS committed;
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing".
--
-- Grants: docs/security/function-execute-grants/al-2671-fr114-registration-link-claim.md.
-- Down: the matching rollback_ file of the same name.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.protected_action_links
  ADD COLUMN names_giving_history BOOLEAN NOT NULL DEFAULT false;

-- The older form saved a temporary password before trying the person's
-- choice. Its retained session cannot tell us which save succeeded. Check
-- while ALTER holds the table lock. Keep old writers quiet through promotion
-- as described in docs/ops/release-job.md, "Changing the signup form".
SET LOCAL row_security = off;
DO $drain$
BEGIN
  IF EXISTS (
    SELECT FROM public.protected_action_links
     WHERE kind IN ('registration', 'invitation')
       AND status = 'redeemed' AND seal_version = 3
       AND landing_expires_at > pg_catalog.statement_timestamp()
  ) THEN
    RAISE EXCEPTION 'An earlier signup is waiting for a password. Finish it before upgrading.'
      USING ERRCODE = '23514';
  END IF;
END $drain$;
SET LOCAL row_security = on;

COMMENT ON COLUMN public.protected_action_links.names_giving_history IS
  'Whether this link''s mail said that finishing the account also adds the giving history (AL-2671 FR-114). Set only by tenant_guard.issue_registration_link; without it a registration link finishes the account alone.';

INSERT INTO public.field_policies
  (record_type, field_key, surface, tenant_id, visible, editable, exportable, sensitivity_category)
SELECT 'protected_action_links', 'names_giving_history', s.surface, NULL,
       false, false, false, 'internal'::public.field_sensitivity_category
  FROM (VALUES ('mission_control'), ('donor'), ('missionary'), ('public'), ('export')) AS s(surface);

-- One in-flight signup per login, including invitations from other organizations.
-- This survives loss of both the session write and the HTTP response. The original
-- landing is still required. No credential or new browser authority is stored here.
CREATE TABLE private.login_confirmation_attempts (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  link_id UUID NOT NULL REFERENCES public.protected_action_links(id) ON DELETE CASCADE,
  started_at TIMESTAMPTZ NOT NULL,
  confirm_before TIMESTAMPTZ NOT NULL
);
COMMENT ON TABLE private.login_confirmation_attempts IS
  'Only the last reserved attempt to confirm a passwordless login can resume on its own live landing. The normal session write supersedes it (AL-2671 FR-114).';
ALTER TABLE private.login_confirmation_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.login_confirmation_attempts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.login_confirmation_attempts FROM PUBLIC, anon, authenticated, service_role;
CREATE INDEX login_confirmation_attempts_link_idx ON private.login_confirmation_attempts (link_id);

CREATE FUNCTION private.login_confirmation_attempt(
  p_user_id UUID,
  p_link_id UUID,
  p_lease_token UUID
)
RETURNS TEXT
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_expires TIMESTAMPTZ;
  v_now TIMESTAMPTZ;
  v_status TEXT;
BEGIN
  IF p_lease_token IS NULL THEN
    SELECT CASE
             WHEN a.link_id = p_link_id AND NULLIF(u.encrypted_password, '') IS NULL THEN 'retry'
             WHEN a.link_id <> p_link_id AND EXISTS (
               SELECT 1 FROM private.link_issuance_leases AS l
                WHERE l.account_digest = pg_catalog.encode(
                        pg_catalog.sha256(pg_catalog.convert_to('login-password:' || p_user_id, 'UTF8')), 'hex')
                  AND l.expires_at > pg_catalog.clock_timestamp()
             ) THEN 'busy'
             ELSE 'refused'
           END
      INTO v_status
      FROM private.login_confirmation_attempts AS a
      JOIN auth.users AS u ON u.id = a.user_id
     WHERE a.user_id = p_user_id
       AND u.email_confirmed_at >= a.started_at
       AND u.email_confirmed_at < a.confirm_before
       AND u.last_sign_in_at >= a.started_at;
    RETURN COALESCE(v_status, 'refused');
  END IF;
  SELECT l.expires_at INTO v_expires
    FROM private.link_issuance_leases AS l
   WHERE l.account_digest = pg_catalog.encode(
           pg_catalog.sha256(pg_catalog.convert_to('login-password:' || p_user_id, 'UTF8')), 'hex')
     AND l.token = p_lease_token
     FOR SHARE;
  IF NOT FOUND THEN
    RETURN 'refused';
  END IF;
  PERFORM 1 FROM auth.users AS u
   WHERE u.id = p_user_id AND u.email_confirmed_at IS NULL
     AND NULLIF(u.encrypted_password, '') IS NULL
     FOR SHARE;
  v_now := pg_catalog.clock_timestamp();
  IF NOT FOUND OR v_expires <= v_now THEN
    RETURN 'refused';
  END IF;
  INSERT INTO private.login_confirmation_attempts (user_id, link_id, started_at, confirm_before)
  VALUES (p_user_id, p_link_id, v_now, v_expires)
  ON CONFLICT (user_id) DO UPDATE
    SET link_id = EXCLUDED.link_id, started_at = EXCLUDED.started_at, confirm_before = EXCLUDED.confirm_before;
  RETURN 'prepared';
END;
$$;

COMMENT ON FUNCTION private.login_confirmation_attempt(UUID, UUID, UUID) IS
  'Before confirming a new login, bind the reserved attempt to one link. A retry requires that link, confirmation in that reservation, a provider sign-in and no password. A different link can only be asked to wait (AL-2671 FR-114).';
REVOKE ALL ON FUNCTION private.login_confirmation_attempt(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.login_confirmation_attempt(UUID, UUID, UUID) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.issue_registration_link(
  p_tenant_id UUID,
  p_name_generation BIGINT,
  p_recipient_user_id UUID,
  p_recipient_email TEXT,
  p_selector TEXT,
  p_verifier_digest BYTEA,
  p_sealed_credential BYTEA,
  p_lifetime_seconds INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_answer JSONB;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_answer := tenant_guard.issue_protected_link(
    p_tenant_id, p_name_generation, 'donor_account', 'registration', p_recipient_user_id,
    p_recipient_email, p_selector, p_verifier_digest, p_sealed_credential, p_lifetime_seconds
  );
  IF v_answer ->> 'issued' = 'true' THEN
    UPDATE public.protected_action_links AS l
       SET names_giving_history = true
     WHERE l.tenant_id = p_tenant_id AND l.selector = p_selector;
  END IF;
  RETURN v_answer;
END;
$$;

COMMENT ON FUNCTION tenant_guard.issue_registration_link(UUID, BIGINT, UUID, TEXT, TEXT, BYTEA, BYTEA, INTEGER) IS
  'Issues a registration link through tenant_guard.issue_protected_link and records that its mail names both purposes, the account and the giving history (AL-2671 FR-114).';
REVOKE ALL ON FUNCTION tenant_guard.issue_registration_link(UUID, BIGINT, UUID, TEXT, TEXT, BYTEA, BYTEA, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.issue_registration_link(UUID, BIGINT, UUID, TEXT, TEXT, BYTEA, BYTEA, INTEGER)
  TO service_role;

CREATE FUNCTION tenant_guard.issue_account_claim_after_link(
  p_tenant_id UUID,
  p_selector TEXT,
  p_landing_digest BYTEA,
  p_name_generation BIGINT,
  p_recipient_user_id UUID,
  p_token_sha256 BYTEA
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_link public.protected_action_links;
  v_claim UUID;
  v_issued BOOLEAN;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT l.* INTO v_link
    FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_tenant_id AND l.selector = p_selector;
  IF v_link.id IS NULL
     OR p_landing_digest IS NULL
     OR p_recipient_user_id IS NULL
     OR NOT private.digests_equal(v_link.landing_digest, p_landing_digest)
     OR v_link.surface <> 'donor_account'
     OR NOT (v_link.kind = ANY (ARRAY['registration']))
     OR NOT v_link.names_giving_history
     OR (v_link.status = 'opened'
         OR (v_link.status = 'redeemed' AND v_link.seal_version IN (2, 3))) IS NOT TRUE
     OR v_link.recipient_user_id IS DISTINCT FROM p_recipient_user_id
     OR v_link.name_generation IS DISTINCT FROM p_name_generation
     OR v_link.landing_expires_at < pg_catalog.clock_timestamp() + INTERVAL '1 second'
     OR private.protected_link_host(p_tenant_id, v_link.name_generation, v_link.surface) IS DISTINCT FROM v_link.host
     OR private.login_link_epoch(v_link.recipient_user_id) IS DISTINCT FROM v_link.recipient_epoch
     OR private.login_confirmed_email(v_link.recipient_user_id) IS DISTINCT FROM v_link.recipient_email_normalized THEN
    RETURN pg_catalog.jsonb_build_object(
      'issued', false, 'tenant_id', tenant_guard.current_tenant_id());
  END IF;

  SELECT c.id INTO v_claim
    FROM public.account_claim_requests AS c
   WHERE c.tenant_id = p_tenant_id
     AND c.requested_by = v_link.recipient_user_id
     AND c.email_normalized = v_link.recipient_email_normalized
     AND c.status = 'pending'
     AND c.token_sha256 IS NULL
   ORDER BY c.created_at DESC, c.id DESC
   LIMIT 1;

  v_issued := (tenant_guard.issue_account_claim_token(p_tenant_id, v_claim, p_token_sha256) ->> 'issued')
                IS NOT DISTINCT FROM 'true';

  -- start_account_claim says "received" even when a lock kept it from opening
  -- a claim. Keep the landing for a fresh attempt only if a match still qualifies.
  IF NOT v_issued
     AND pg_catalog.octet_length(p_token_sha256) = 32
     AND private.share_lock_tenant(p_tenant_id) = 'active'
     AND NOT private.is_platform_operator(v_link.recipient_user_id)
     AND NOT EXISTS (
       SELECT 1 FROM public.account_links AS al
        WHERE al.tenant_id = p_tenant_id AND al.user_id = v_link.recipient_user_id
     )
     AND EXISTS (
       SELECT 1 FROM private.account_claim_donor(
         p_tenant_id, v_link.recipient_email_normalized, v_link.recipient_user_id
       ) AS d
        WHERE NOT d.linked
          AND d.email_source IN ('giver', 'staff')
          AND NOT private.account_claim_other_giver(
            p_tenant_id, d.donor_id, d.email_normalized, v_link.recipient_user_id
          )
     ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'issued', false, 'retry', true, 'tenant_id', tenant_guard.current_tenant_id());
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'issued', v_issued, 'tenant_id', tenant_guard.current_tenant_id());
END;
$$;

COMMENT ON FUNCTION tenant_guard.issue_account_claim_after_link(UUID, TEXT, BYTEA, BIGINT, UUID, BYTEA) IS
  'Gives the pending claim of a login its one-time token in place of a mailed claim link, when the same login holds an open protected link of an allowed kind to the same address (AL-2671 FR-114).';
REVOKE ALL ON FUNCTION tenant_guard.issue_account_claim_after_link(UUID, TEXT, BYTEA, BIGINT, UUID, BYTEA)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.issue_account_claim_after_link(UUID, TEXT, BYTEA, BIGINT, UUID, BYTEA)
  TO service_role;

CREATE FUNCTION tenant_guard.login_confirmation(
  p_tenant_id UUID,
  p_selector TEXT,
  p_surface TEXT,
  p_landing_digest BYTEA,
  p_name_generation BIGINT,
  p_recipient_user_id UUID,
  p_lease_token UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_link public.protected_action_links;
  v_attempt TEXT;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT l.* INTO v_link
    FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_tenant_id AND l.selector = p_selector
     FOR SHARE;
  IF v_link.id IS NULL
     OR v_link.kind NOT IN ('registration', 'invitation')
     OR v_link.surface IS DISTINCT FROM p_surface
     OR v_link.status <> 'redeemed'
     OR v_link.seal_version IS DISTINCT FROM 2
     OR NOT private.digests_equal(v_link.landing_digest, p_landing_digest)
     OR v_link.name_generation IS DISTINCT FROM p_name_generation
     OR v_link.landing_expires_at < pg_catalog.clock_timestamp() + INTERVAL '1 second'
     OR private.protected_link_host(p_tenant_id, v_link.name_generation, v_link.surface) IS DISTINCT FROM v_link.host
     OR private.login_link_epoch(v_link.recipient_user_id) IS DISTINCT FROM v_link.recipient_epoch
     OR (v_link.kind = 'invitation'
         AND NOT private.bound_invitation_admits_link(p_tenant_id, v_link.invitation_id, v_link.surface,
               v_link.recipient_email_normalized, v_link.recipient_user_id, v_link.created_at)) THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  IF p_lease_token IS NOT NULL THEN
    IF v_link.recipient_user_id IS DISTINCT FROM p_recipient_user_id
       OR private.login_confirmation_attempt(v_link.recipient_user_id, v_link.id, p_lease_token) IS DISTINCT FROM 'prepared' THEN
      RETURN pg_catalog.jsonb_build_object('status', 'refused');
    END IF;
    RETURN pg_catalog.jsonb_build_object('status', 'prepared');
  END IF;
  IF p_recipient_user_id IS NOT NULL
     OR private.login_confirmed_email(v_link.recipient_user_id) IS DISTINCT FROM v_link.recipient_email_normalized THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  v_attempt := private.login_confirmation_attempt(v_link.recipient_user_id, v_link.id, NULL);
  IF v_attempt = 'busy' THEN
    RETURN pg_catalog.jsonb_build_object('status', 'busy', 'kind', v_link.kind, 'surface', v_link.surface);
  END IF;
  IF v_attempt IS DISTINCT FROM 'retry' THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'status', 'retry', 'kind', v_link.kind, 'surface', v_link.surface,
    'recipient_user_id', v_link.recipient_user_id,
    'sealed_credential', pg_catalog.encode(v_link.sealed_credential, 'base64'));
END;
$$;

COMMENT ON FUNCTION tenant_guard.login_confirmation(UUID, TEXT, TEXT, BYTEA, BIGINT, UUID, UUID) IS
  'Binds a reserved signup to its exact live landing and rechecks it if the provider confirmed the login before the session could be kept (AL-2671 FR-114).';
REVOKE ALL ON FUNCTION tenant_guard.login_confirmation(UUID, TEXT, TEXT, BYTEA, BIGINT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.login_confirmation(UUID, TEXT, TEXT, BYTEA, BIGINT, UUID, UUID)
  TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.begin_login_confirmation(
  p_selector TEXT,
  p_surface TEXT,
  p_landing_digest BYTEA,
  p_name_generation BIGINT,
  p_recipient_user_id UUID,
  p_lease_token UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT l.tenant_id INTO v_tenant
    FROM public.protected_action_links AS l
   WHERE l.selector = p_selector;
  IF v_tenant IS NULL OR p_recipient_user_id IS NULL OR p_lease_token IS NULL THEN
    RETURN false;
  END IF;
  RETURN tenant_guard.login_confirmation(
    v_tenant, p_selector, p_surface, p_landing_digest, p_name_generation, p_recipient_user_id, p_lease_token
  ) ->> 'status' = 'prepared';
END;
$$;

COMMENT ON FUNCTION public.begin_login_confirmation(TEXT, TEXT, BYTEA, BIGINT, UUID, UUID) IS
  'Before verifying the signup token, record this landing under the reservation for the new login (AL-2671 FR-114).';
REVOKE ALL ON FUNCTION public.begin_login_confirmation(TEXT, TEXT, BYTEA, BIGINT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.begin_login_confirmation(TEXT, TEXT, BYTEA, BIGINT, UUID, UUID)
  TO service_role;

CREATE FUNCTION public.open_login_confirmation(
  p_selector TEXT,
  p_surface TEXT,
  p_landing_digest BYTEA,
  p_name_generation BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT l.tenant_id INTO v_tenant
    FROM public.protected_action_links AS l
   WHERE l.selector = p_selector;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  RETURN tenant_guard.login_confirmation(
    v_tenant, p_selector, p_surface, p_landing_digest, p_name_generation, NULL, NULL
  );
END;
$$;

COMMENT ON FUNCTION public.open_login_confirmation(TEXT, TEXT, BYTEA, BIGINT) IS
  'Read the original sealed signup only for the live landing whose reserved attempt confirmed the login without a password or stored session (AL-2671 FR-114).';
REVOKE ALL ON FUNCTION public.open_login_confirmation(TEXT, TEXT, BYTEA, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.open_login_confirmation(TEXT, TEXT, BYTEA, BIGINT)
  TO service_role;

CREATE FUNCTION public.issue_account_claim_after_link(
  p_selector TEXT,
  p_landing_digest BYTEA,
  p_name_generation BIGINT,
  p_recipient_user_id UUID,
  p_token_sha256 BYTEA
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT l.tenant_id INTO v_tenant
    FROM public.protected_action_links AS l
   WHERE l.selector = p_selector;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('issued', false);
  END IF;
  RETURN tenant_guard.issue_account_claim_after_link(
    v_tenant, p_selector, p_landing_digest, p_name_generation, p_recipient_user_id, p_token_sha256
  );
END;
$$;

COMMENT ON FUNCTION public.issue_account_claim_after_link(TEXT, BYTEA, BIGINT, UUID, BYTEA) IS
  'Wrapper of tenant_guard.issue_account_claim_after_link for the service key (AL-2671 FR-114): reads the organization from the stored link.';
REVOKE ALL ON FUNCTION public.issue_account_claim_after_link(TEXT, BYTEA, BIGINT, UUID, BYTEA)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.issue_account_claim_after_link(TEXT, BYTEA, BIGINT, UUID, BYTEA)
  TO service_role;

CREATE FUNCTION public.issue_registration_link(
  p_site_id UUID,
  p_recipient_user_id UUID,
  p_recipient_email TEXT,
  p_selector TEXT,
  p_verifier_digest BYTEA,
  p_sealed_credential BYTEA,
  p_lifetime_seconds INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT s.tenant_id INTO v_tenant FROM public.sites AS s WHERE s.id = p_site_id;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('issued', false);
  END IF;
  RETURN tenant_guard.issue_registration_link(
    v_tenant, 0, p_recipient_user_id, p_recipient_email,
    p_selector, p_verifier_digest, p_sealed_credential, p_lifetime_seconds
  );
END;
$$;

COMMENT ON FUNCTION public.issue_registration_link(UUID, UUID, TEXT, TEXT, BYTEA, BYTEA, INTEGER) IS
  'Wrapper of tenant_guard.issue_registration_link for the service key (AL-2671 FR-114): reads the organization from the site.';
REVOKE ALL ON FUNCTION public.issue_registration_link(UUID, UUID, TEXT, TEXT, BYTEA, BYTEA, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.issue_registration_link(UUID, UUID, TEXT, TEXT, BYTEA, BYTEA, INTEGER)
  TO service_role;

CREATE FUNCTION public.link_names_giving_history(p_selector TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE((
    SELECT l.names_giving_history
      FROM public.protected_action_links AS l
     WHERE l.selector = p_selector
  ), false);
$$;

COMMENT ON FUNCTION public.link_names_giving_history(TEXT) IS
  'Whether the mail of a protected link named the giving history as well as the account (AL-2671 FR-114). False for an unknown link.';
REVOKE ALL ON FUNCTION public.link_names_giving_history(TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.link_names_giving_history(TEXT) TO service_role;

CREATE FUNCTION public.reset_unconfirmed_login(p_user_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_email TEXT;
BEGIN
  SELECT u.email INTO v_email
    FROM auth.users AS u
   WHERE u.id = p_user_id AND u.email_confirmed_at IS NULL
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('state', CASE
      WHEN EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = p_user_id) THEN 'confirmed'
      ELSE 'unknown'
    END);
  END IF;

  UPDATE auth.users AS u
     SET encrypted_password = '',
         raw_user_meta_data = u.raw_user_meta_data - ARRAY[
           'first_name', 'last_name', 'full_name', 'display_name', 'name', 'avatar_url'],
         updated_at = pg_catalog.now()
   WHERE u.id = p_user_id;
  UPDATE public.profiles AS p
     SET first_name = NULL,
         last_name = NULL,
         full_name = NULL,
         display_name = NULL,
         avatar_url = NULL,
         updated_at = pg_catalog.now()
   WHERE p.user_id = p_user_id;
  RETURN pg_catalog.jsonb_build_object('state', 'waiting', 'email', v_email);
END;
$$;

COMMENT ON FUNCTION public.reset_unconfirmed_login(UUID) IS
  'Under the lock of the login''s row: takes the password, the names and the picture from a login that still awaits its confirmation, and answers its address; changes nothing for a confirmed or an unknown login (AL-2671 FR-114). The only function that writes auth.users.';
REVOKE ALL ON FUNCTION public.reset_unconfirmed_login(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reset_unconfirmed_login(UUID) TO service_role;

CREATE FUNCTION public.reserve_login_finish(p_user_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_account CONSTANT TEXT := 'login-password:' || p_user_id;
  v_token UUID;
  v_password_chosen BOOLEAN;
BEGIN
  v_token := public.take_link_issuance_lease(v_account);
  IF v_token IS NULL THEN
    RETURN NULL;
  END IF;
  -- Reset empties the password before confirmation. On a retained session,
  -- wait for any earlier save and check only whether Auth now holds a password.
  SELECT NULLIF(u.encrypted_password, '') IS NOT NULL INTO v_password_chosen
    FROM auth.users AS u
   WHERE u.id = p_user_id AND u.email_confirmed_at IS NOT NULL
     FOR SHARE;
  IF NOT public.extend_link_issuance_lease(v_account, v_token, 30) THEN
    RETURN NULL;
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'account', v_account, 'token', v_token, 'passwordChosen', v_password_chosen);
END;
$$;

COMMENT ON FUNCTION public.reserve_login_finish(UUID) IS
  'Reserves a login for the one request that finishes it, for thirty seconds from the start, on the link issuance lease; answers the account, token and whether the confirmed login has a password (null before confirmation), or nothing while another request holds it (AL-2671 FR-114).';
REVOKE ALL ON FUNCTION public.reserve_login_finish(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reserve_login_finish(UUID) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
