-- AL-2671 (N4, pull request 2b; issue 2877 items 15, 17, 18, 19, 21 and 22;
-- ruling D4; brief stage5/n4.md PR 2 invariants 5, 7 and 12): the protected
-- links' calls all apply the verified-name admission, the recovery recipient
-- rule holds until the landing is used, a press redeems and seals in one
-- statement, a verified session survives a failed session write, and the
-- registration and invitation producers may issue links.
--
-- Every call admits a name as the verified-name lookup does: the surface is
-- among the name's surfaces, the name is its organization's home
-- (public.donor_portal_hosts), and its state is active, or ready for staff
-- (private.protected_link_host). A recovery link answers only while its
-- recipient is an active, unrevoked member of the organization and not a
-- platform operator (private.recovery_recipient_eligible), at redemption,
-- read, opening and confirmation as at issuance. Verifier digests are compared
-- in constant time (private.digests_equal). Expiry is judged on the clock read
-- after the row's lock is held. A landing's use takes a transaction lock on
-- its login before it reads the login's epoch, and so does every advance of
-- the epoch, so two uses never pass on one epoch.
--
-- public.press_protected_link is the doorway's one redemption: without a
-- landing seal it reads an issued link's sealed credential and changes
-- nothing; with one it redeems the link and stores the landing seal in the
-- same statement, so a failure between the two never spends a link.
-- public.stash_protected_landing_session keeps a verified session sealed under
-- the landing (seal version 3) until the landing is confirmed, so a failed
-- session write can be tried again without the spent token.
-- public.admit_link_recipient answers, before any provider call, whether a
-- link of a kind may go to an address on a name and surface: recovery to an
-- eligible member, registration on the donor account surface to an address
-- with no confirmed login. public.extend_link_issuance_lease stretches a held
-- issuance lease to at most five minutes, so a send that retries still ends
-- inside it (issue 2877 item 23). Issuance checks again: a registration link only for
-- a login still awaiting confirmation, an invitation link only on the staff or
-- missionary surface, and every recipient login only for its own address.
--
-- An invitation link goes only to an address with a live issued membership
-- invitation of the surface's role in the organization
-- (private.live_invitation_expiry), on the organization's home name for that
-- surface (public.name_home_generation, read from the stored home of the
-- verified name's organization by the name's generation, never from a caller's
-- argument), to the login its address already has. It lives up to seven days
-- and ends with its invitation (an asked lifetime past it is cut to it); every
-- other link keeps the one-hour bound. Its press, read, opening, stash and
-- confirmation refuse it once its invitation is no longer live, unless its
-- recipient accepted it after the link was issued
-- (private.invitation_admits_link), so a revoked invitation stops before any
-- provider call. Opening a landing also answers whether its login still awaits
-- confirmation, so the invitation's landing step asks a new person for a
-- password and an existing login to accept while signed in.
--
-- Fix round 1: sealing a landing and stashing a session refuse a recovery link
-- whose recipient is no longer eligible (item 17); every landing digest is
-- compared in constant time, as the verifier's is (private.digests_equal); and
-- the older recovery admission, tenant_guard.admit_recovery_recipient, keeps its
-- three arguments for the build running during the release and admits only the
-- organization's home name, ready or active (item 15).
--
-- 20261129050000's calls keep their signatures for the build that runs during
-- the release; the ones replaced here gain checks and lose none.
--
-- Locks: the check constraint swap takes ACCESS EXCLUSIVE on
-- public.protected_action_links; the private helpers read auth.users,
-- public.site_domains, public.donor_portal_hosts and authz.memberships;
-- CREATE OR REPLACE takes each replaced function's object lock; the schema
-- grant on tenant_guard rewrites its catalog row. lock_timeout = '5s' stops a
-- run rather than let it queue behind them.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the next
-- run at its first CREATE FUNCTION (private.protected_link_host, 42723),
-- rolling back. This file has committed when this read-only check is true:
-- SELECT to_regprocedure('public.press_protected_link(text,text,bytea,bigint,bytea,bytea,bytea)')
-- IS NOT NULL. Then follow docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing", with this check and this file's
-- version, 20261129080000.
--
-- Down (only after the build that calls them is rolled back; in one
-- transaction): DELETE the invitation links (kind 'invitation'); DROP
-- FUNCTION public.name_home_generation(bigint, text),
-- public.extend_link_issuance_lease(text, uuid,
-- integer), public.stash_protected_landing_session(text,
-- text, bytea, bigint, text, uuid, bytea),
-- public.press_protected_link(text, text, bytea,
-- bigint, bytea, bytea, bytea),
-- public.admit_link_recipient(bigint, text, text, text);
-- SET LOCAL ROLE tenant_guard;
-- DROP FUNCTION tenant_guard.home_name_generation(uuid, text),
-- tenant_guard.stash_protected_landing_session(uuid, text, text, bytea,
-- bigint, text, uuid, bytea), tenant_guard.press_protected_link(uuid, text,
-- text, bytea, bigint, bytea, bytea, bytea),
-- tenant_guard.admit_link_recipient(uuid, bigint, text, text, text);
-- RESET ROLE; then
-- CREATE OR REPLACE tenant_guard.issue_protected_link,
-- tenant_guard.redeem_protected_link, tenant_guard.seal_protected_landing,
-- tenant_guard.read_protected_landing, tenant_guard.open_protected_landing,
-- tenant_guard.confirm_protected_landing,
-- tenant_guard.consume_protected_landing, tenant_guard.admit_recovery_recipient
-- and private.advance_login_link_epoch
-- with their text in 20261129050000_n4_2a_protected_action_links.sql (as
-- tenant_guard for the guard's, under SET LOCAL ROLE tenant_guard with GRANT
-- CREATE ON SCHEMA tenant_guard TO tenant_guard before and REVOKE after); DROP
-- FUNCTION private.invitation_admits_link(uuid, text, text, uuid, timestamptz),
-- private.live_invitation_expiry(uuid, text, text),
-- private.login_awaits_confirmation(uuid),
-- private.recovery_recipient_eligible(uuid, uuid),
-- private.digests_equal(bytea, bytea), private.protected_link_host(uuid,
-- bigint, text); restore protected_action_links_seal_check to seal versions 1
-- and 2 (after setting both sealed_credential and seal_version to NULL on every
-- version 3 row) and
-- protected_action_links_expiry_check to one hour for every kind; then NOTIFY pgrst,
-- 'reload schema'.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.protected_action_links
  DROP CONSTRAINT protected_action_links_seal_check,
  ADD CONSTRAINT protected_action_links_seal_check
    CHECK ((sealed_credential IS NULL) = (seal_version IS NULL)
           AND (seal_version IS NULL OR seal_version IN (1, 2, 3))),
  DROP CONSTRAINT protected_action_links_expiry_check,
  ADD CONSTRAINT protected_action_links_expiry_check
    CHECK (expires_at > created_at
           AND expires_at <= created_at + CASE WHEN kind = 'invitation'
                                               THEN INTERVAL '7 days'
                                               ELSE INTERVAL '1 hour' END);

CREATE FUNCTION private.protected_link_host(
  p_tenant_id UUID,
  p_name_generation BIGINT,
  p_surface TEXT
)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT d.host
    FROM public.site_domains AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.generation = p_name_generation
     AND p_surface = ANY (d.surfaces)
     AND (d.state = 'active' OR (p_surface = 'staff' AND d.state = 'ready'))
     AND EXISTS (
           SELECT 1 FROM public.donor_portal_hosts AS h
            WHERE h.tenant_id = d.tenant_id AND h.primary_domain = d.host);
$$;

ALTER FUNCTION private.protected_link_host(UUID, BIGINT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.protected_link_host(UUID, BIGINT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.protected_link_host(UUID, BIGINT, TEXT) TO tenant_guard;

CREATE FUNCTION private.digests_equal(p_left BYTEA, p_right BYTEA)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_diff INTEGER := 0;
BEGIN
  IF p_left IS NULL OR p_right IS NULL
     OR pg_catalog.octet_length(p_left) <> 32
     OR pg_catalog.octet_length(p_right) <> 32 THEN
    RETURN false;
  END IF;
  FOR v_i IN 0..31 LOOP
    v_diff := v_diff | (pg_catalog.get_byte(p_left, v_i) # pg_catalog.get_byte(p_right, v_i));
  END LOOP;
  RETURN v_diff = 0;
END;
$$;

ALTER FUNCTION private.digests_equal(BYTEA, BYTEA) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.digests_equal(BYTEA, BYTEA)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.digests_equal(BYTEA, BYTEA) TO tenant_guard;

CREATE FUNCTION private.recovery_recipient_eligible(p_tenant_id UUID, p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT p_user_id IS NOT NULL
     AND NOT private.is_platform_operator(p_user_id)
     AND EXISTS (
           SELECT 1 FROM authz.memberships AS m
            WHERE m.tenant_id = p_tenant_id
              AND m.user_id = p_user_id
              AND m.is_active
              AND m.revoked_at IS NULL);
$$;

ALTER FUNCTION private.recovery_recipient_eligible(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.recovery_recipient_eligible(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.recovery_recipient_eligible(UUID, UUID) TO tenant_guard;

CREATE FUNCTION private.login_awaits_confirmation(p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM auth.users AS u
     WHERE u.id = p_user_id AND u.email_confirmed_at IS NULL
  );
$$;

ALTER FUNCTION private.login_awaits_confirmation(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.login_awaits_confirmation(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.login_awaits_confirmation(UUID) TO tenant_guard;

CREATE FUNCTION private.live_invitation_expiry(
  p_tenant_id UUID,
  p_surface TEXT,
  p_email TEXT
)
RETURNS TIMESTAMPTZ
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT pg_catalog.max(i.expires_at)
    FROM public.membership_invitations AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.email_normalized = public.normalize_email(p_email)
     AND i.status = 'issued'
     AND i.delivery_mode = 'email'
     AND i.expires_at > pg_catalog.now()
     AND i.role::TEXT = CASE p_surface
                          WHEN 'staff' THEN 'staff'
                          WHEN 'missionary' THEN 'missionary'
                        END;
$$;

ALTER FUNCTION private.live_invitation_expiry(UUID, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.live_invitation_expiry(UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.live_invitation_expiry(UUID, TEXT, TEXT) TO tenant_guard;

CREATE FUNCTION private.invitation_admits_link(
  p_tenant_id UUID,
  p_surface TEXT,
  p_email TEXT,
  p_user_id UUID,
  p_since TIMESTAMPTZ
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT private.live_invitation_expiry(p_tenant_id, p_surface, p_email) IS NOT NULL
      OR EXISTS (
           SELECT 1
             FROM public.membership_invitations AS i
            WHERE i.tenant_id = p_tenant_id
              AND i.email_normalized = public.normalize_email(p_email)
              AND i.status = 'accepted'
              AND i.delivery_mode = 'email'
              AND i.accepted_by = p_user_id
              AND i.accepted_at >= p_since
              AND i.role::TEXT = CASE p_surface
                                   WHEN 'staff' THEN 'staff'
                                   WHEN 'missionary' THEN 'missionary'
                                 END);
$$;

ALTER FUNCTION private.invitation_admits_link(UUID, TEXT, TEXT, UUID, TIMESTAMPTZ) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.invitation_admits_link(UUID, TEXT, TEXT, UUID, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.invitation_admits_link(UUID, TEXT, TEXT, UUID, TIMESTAMPTZ) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.advance_login_link_epoch(p_user_id UUID)
RETURNS BIGINT
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_epoch BIGINT;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('asym-login-link-epoch:' || p_user_id::TEXT, 0));
  INSERT INTO private.login_link_epochs AS e (user_id, epoch, advanced_at)
  VALUES (p_user_id, 1, pg_catalog.clock_timestamp())
  ON CONFLICT (user_id) DO UPDATE
    SET epoch = e.epoch + 1, advanced_at = pg_catalog.clock_timestamp()
  RETURNING e.epoch INTO v_epoch;
  RETURN v_epoch;
END;
$$;

CREATE FUNCTION public.extend_link_issuance_lease(p_account TEXT, p_token UUID, p_seconds INTEGER)
RETURNS BOOLEAN
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH extended AS (
    UPDATE private.link_issuance_leases AS l
       SET expires_at = pg_catalog.now() + pg_catalog.make_interval(secs => p_seconds)
     WHERE l.account_digest = pg_catalog.encode(
             pg_catalog.sha256(pg_catalog.convert_to(public.normalize_email(p_account), 'UTF8')), 'hex')
       AND l.token = p_token
       AND l.expires_at > pg_catalog.now()
       AND p_seconds BETWEEN 1 AND 300
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM extended);
$$;

ALTER FUNCTION public.extend_link_issuance_lease(TEXT, UUID, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.extend_link_issuance_lease(TEXT, UUID, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.extend_link_issuance_lease(TEXT, UUID, INTEGER) TO service_role;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.admit_link_recipient(
  p_tenant_id UUID,
  p_name_generation BIGINT,
  p_surface TEXT,
  p_kind TEXT,
  p_email TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user UUID;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  IF private.protected_link_host(p_tenant_id, p_name_generation, p_surface) IS NULL THEN
    RETURN false;
  END IF;
  v_user := private.login_by_email(p_email);
  IF p_kind = 'recovery' THEN
    RETURN private.recovery_recipient_eligible(p_tenant_id, v_user);
  END IF;
  IF p_kind = 'registration' THEN
    RETURN p_surface = 'donor_account'
       AND public.normalize_email(p_email) IS NOT NULL
       AND (v_user IS NULL OR private.login_awaits_confirmation(v_user));
  END IF;
  IF p_kind = 'invitation' THEN
    RETURN p_surface IN ('staff', 'missionary')
       AND private.live_invitation_expiry(p_tenant_id, p_surface, p_email) IS NOT NULL;
  END IF;
  RETURN false;
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.issue_protected_link(
  p_tenant_id UUID,
  p_name_generation BIGINT,
  p_surface TEXT,
  p_kind TEXT,
  p_recipient_user_id UUID,
  p_recipient_email TEXT,
  p_selector TEXT,
  p_verifier_digest BYTEA,
  p_sealed_credential BYTEA,
  p_lifetime_seconds INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_host TEXT;
  v_email TEXT;
  v_recipient UUID;
  v_epoch BIGINT;
  v_expires TIMESTAMPTZ;
  v_invitation_expires TIMESTAMPTZ;
  v_allowed BOOLEAN;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_host := private.protected_link_host(p_tenant_id, p_name_generation, p_surface);
  v_email := public.normalize_email(p_recipient_email);
  v_recipient := p_recipient_user_id;
  IF p_kind = 'invitation' AND v_recipient IS NULL AND v_email IS NOT NULL THEN
    v_recipient := private.login_by_email(v_email);
  END IF;
  IF v_host IS NULL
     OR v_email IS NULL
     OR v_recipient IS NULL
     OR p_sealed_credential IS NULL
     OR p_lifetime_seconds IS NULL
     OR p_lifetime_seconds NOT BETWEEN 60
          AND (CASE WHEN p_kind = 'invitation' THEN 604800 ELSE 3600 END)
     OR private.login_by_email(v_email) IS DISTINCT FROM v_recipient THEN
    RETURN pg_catalog.jsonb_build_object('issued', false);
  END IF;
  v_expires := pg_catalog.now() + pg_catalog.make_interval(secs => p_lifetime_seconds);
  IF p_kind = 'invitation' THEN
    v_invitation_expires := private.live_invitation_expiry(p_tenant_id, p_surface, v_email);
    v_expires := LEAST(v_expires, v_invitation_expires);
  END IF;
  v_allowed := CASE p_kind
    WHEN 'recovery' THEN private.recovery_recipient_eligible(p_tenant_id, v_recipient)
    WHEN 'registration' THEN p_surface = 'donor_account'
                             AND private.login_awaits_confirmation(v_recipient)
    WHEN 'invitation' THEN p_surface IN ('staff', 'missionary')
                           AND v_invitation_expires IS NOT NULL
                           AND v_expires >= pg_catalog.now() + INTERVAL '60 seconds'
    ELSE false
  END;
  IF v_allowed IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('issued', false);
  END IF;

  v_epoch := private.login_link_epoch(v_recipient);

  UPDATE public.protected_action_links AS l
     SET status = 'replaced',
         ended_at = pg_catalog.now(),
         sealed_credential = NULL,
         seal_version = NULL
   WHERE l.tenant_id = p_tenant_id
     AND l.kind = p_kind
     AND l.recipient_email_normalized = v_email
     AND l.status IN ('issued', 'redeemed', 'opened');

  INSERT INTO public.protected_action_links (
    tenant_id, kind, surface, host, name_generation, recipient_user_id,
    recipient_email_normalized, recipient_epoch, selector,
    verifier_digest_version, verifier_digest, seal_version, sealed_credential,
    expires_at, status
  ) VALUES (
    p_tenant_id, p_kind, p_surface, v_host, p_name_generation, v_recipient,
    v_email, v_epoch, p_selector,
    1, p_verifier_digest, 1, p_sealed_credential,
    v_expires, 'issued'
  );

  RETURN pg_catalog.jsonb_build_object('issued', true, 'host', v_host, 'expires_at', v_expires);
END;
$$;

CREATE FUNCTION tenant_guard.press_protected_link(
  p_tenant_id UUID,
  p_selector TEXT,
  p_surface TEXT,
  p_verifier_digest BYTEA,
  p_name_generation BIGINT,
  p_existing_landing_digest BYTEA,
  p_new_landing_digest BYTEA,
  p_landing_sealed BYTEA
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_link public.protected_action_links;
  v_live BOOLEAN;
  v_now TIMESTAMPTZ;
  v_landing_expires TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT l.* INTO v_link
    FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_tenant_id AND l.selector = p_selector
   FOR UPDATE;
  v_now := pg_catalog.clock_timestamp();
  IF v_link.id IS NULL
     OR NOT private.digests_equal(v_link.verifier_digest, p_verifier_digest)
     OR v_link.name_generation IS DISTINCT FROM p_name_generation
     OR v_link.surface IS DISTINCT FROM p_surface THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;

  v_live := private.protected_link_host(p_tenant_id, v_link.name_generation, v_link.surface) IS NOT NULL
            AND private.login_link_epoch(v_link.recipient_user_id) = v_link.recipient_epoch
            AND (v_link.kind <> 'recovery'
                 OR private.recovery_recipient_eligible(p_tenant_id, v_link.recipient_user_id))
            AND (v_link.kind <> 'invitation'
                 OR private.invitation_admits_link(p_tenant_id, v_link.surface,
                      v_link.recipient_email_normalized, v_link.recipient_user_id, v_link.created_at));

  IF v_link.status IN ('redeemed', 'opened') THEN
    IF NOT v_live OR v_link.landing_expires_at < v_now + INTERVAL '1 second' THEN
      RETURN pg_catalog.jsonb_build_object('status', 'refused');
    END IF;
    IF private.digests_equal(v_link.landing_digest, p_existing_landing_digest) THEN
      RETURN pg_catalog.jsonb_build_object(
        'status', 'resumed',
        'kind', v_link.kind,
        'surface', v_link.surface,
        'landing_seconds', pg_catalog.floor(pg_catalog.date_part('epoch', v_link.landing_expires_at - v_now))::INTEGER
      );
    END IF;
    RETURN pg_catalog.jsonb_build_object('status', 'replayed');
  END IF;
  IF v_link.status = 'landed' THEN
    RETURN pg_catalog.jsonb_build_object('status', 'replayed');
  END IF;

  IF v_link.status <> 'issued'
     OR NOT v_live
     OR v_link.expires_at < v_now + INTERVAL '1 second'
     OR v_link.seal_version IS DISTINCT FROM 1
     OR p_new_landing_digest IS NULL
     OR pg_catalog.octet_length(p_new_landing_digest) <> 32
     OR p_new_landing_digest IS NOT DISTINCT FROM p_existing_landing_digest THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;

  IF p_landing_sealed IS NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'sealable',
      'kind', v_link.kind,
      'surface', v_link.surface,
      'sealed_credential', pg_catalog.encode(v_link.sealed_credential, 'base64')
    );
  END IF;

  v_landing_expires := LEAST(v_link.expires_at, v_now + INTERVAL '15 minutes');
  UPDATE public.protected_action_links AS l
     SET status = 'redeemed',
         redeemed_at = v_now,
         seal_version = 2,
         sealed_credential = p_landing_sealed,
         landing_digest = p_new_landing_digest,
         landing_expires_at = v_landing_expires
   WHERE l.tenant_id = p_tenant_id AND l.id = v_link.id;

  RETURN pg_catalog.jsonb_build_object(
    'status', 'redeemed',
    'kind', v_link.kind,
    'surface', v_link.surface,
    'landing_seconds', pg_catalog.floor(pg_catalog.date_part('epoch', v_landing_expires - v_now))::INTEGER
  );
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.redeem_protected_link(
  p_tenant_id UUID,
  p_selector TEXT,
  p_surface TEXT,
  p_verifier_digest BYTEA,
  p_name_generation BIGINT,
  p_existing_landing_digest BYTEA,
  p_new_landing_digest BYTEA
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_link public.protected_action_links;
  v_live BOOLEAN;
  v_now TIMESTAMPTZ;
  v_landing_expires TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT l.* INTO v_link
    FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_tenant_id AND l.selector = p_selector
   FOR UPDATE;
  v_now := pg_catalog.clock_timestamp();
  IF v_link.id IS NULL
     OR NOT private.digests_equal(v_link.verifier_digest, p_verifier_digest)
     OR v_link.name_generation IS DISTINCT FROM p_name_generation
     OR v_link.surface IS DISTINCT FROM p_surface THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;

  v_live := private.protected_link_host(p_tenant_id, v_link.name_generation, v_link.surface) IS NOT NULL
            AND private.login_link_epoch(v_link.recipient_user_id) = v_link.recipient_epoch
            AND (v_link.kind <> 'recovery'
                 OR private.recovery_recipient_eligible(p_tenant_id, v_link.recipient_user_id))
            AND (v_link.kind <> 'invitation'
                 OR private.invitation_admits_link(p_tenant_id, v_link.surface,
                      v_link.recipient_email_normalized, v_link.recipient_user_id, v_link.created_at));

  IF v_link.status IN ('redeemed', 'opened') THEN
    IF NOT v_live OR v_link.landing_expires_at < v_now + INTERVAL '1 second' THEN
      RETURN pg_catalog.jsonb_build_object('status', 'refused');
    END IF;
    IF private.digests_equal(v_link.landing_digest, p_existing_landing_digest) THEN
      RETURN pg_catalog.jsonb_build_object(
        'status', 'resumed',
        'kind', v_link.kind,
        'surface', v_link.surface,
        'landing_seconds', pg_catalog.floor(pg_catalog.date_part('epoch', v_link.landing_expires_at - v_now))::INTEGER
      );
    END IF;
    RETURN pg_catalog.jsonb_build_object('status', 'replayed');
  END IF;
  IF v_link.status = 'landed' THEN
    RETURN pg_catalog.jsonb_build_object('status', 'replayed');
  END IF;

  IF v_link.status <> 'issued'
     OR NOT v_live
     OR v_link.expires_at < v_now + INTERVAL '1 second'
     OR p_new_landing_digest IS NULL
     OR pg_catalog.octet_length(p_new_landing_digest) <> 32
     OR p_new_landing_digest IS NOT DISTINCT FROM p_existing_landing_digest THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;

  v_landing_expires := LEAST(v_link.expires_at, v_now + INTERVAL '15 minutes');
  UPDATE public.protected_action_links AS l
     SET status = 'redeemed',
         redeemed_at = v_now,
         sealed_credential = NULL,
         seal_version = NULL,
         landing_digest = p_new_landing_digest,
         landing_expires_at = v_landing_expires
   WHERE l.tenant_id = p_tenant_id AND l.id = v_link.id;

  RETURN pg_catalog.jsonb_build_object(
    'status', 'redeemed',
    'kind', v_link.kind,
    'surface', v_link.surface,
    'sealed_credential', pg_catalog.encode(v_link.sealed_credential, 'base64'),
    'landing_seconds', pg_catalog.floor(pg_catalog.date_part('epoch', v_landing_expires - v_now))::INTEGER
  );
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.seal_protected_landing(
  p_tenant_id UUID,
  p_selector TEXT,
  p_surface TEXT,
  p_landing_digest BYTEA,
  p_name_generation BIGINT,
  p_sealed_credential BYTEA
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_link public.protected_action_links;
  v_now TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT l.* INTO v_link
    FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_tenant_id AND l.selector = p_selector
   FOR UPDATE;
  v_now := pg_catalog.clock_timestamp();
  IF v_link.id IS NULL
     OR p_landing_digest IS NULL
     OR NOT private.digests_equal(v_link.landing_digest, p_landing_digest)
     OR v_link.surface IS DISTINCT FROM p_surface
     OR v_link.status <> 'redeemed'
     OR v_link.sealed_credential IS NOT NULL
     OR p_sealed_credential IS NULL
     OR v_link.name_generation IS DISTINCT FROM p_name_generation
     OR v_link.landing_expires_at < v_now + INTERVAL '1 second'
     OR private.protected_link_host(p_tenant_id, v_link.name_generation, v_link.surface) IS NULL
     OR private.login_link_epoch(v_link.recipient_user_id) <> v_link.recipient_epoch
     OR (v_link.kind = 'recovery'
         AND NOT private.recovery_recipient_eligible(p_tenant_id, v_link.recipient_user_id))
     OR (v_link.kind = 'invitation'
         AND NOT private.invitation_admits_link(p_tenant_id, v_link.surface,
               v_link.recipient_email_normalized, v_link.recipient_user_id, v_link.created_at)) THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  UPDATE public.protected_action_links AS l
     SET seal_version = 2, sealed_credential = p_sealed_credential
   WHERE l.tenant_id = p_tenant_id AND l.id = v_link.id;
  RETURN pg_catalog.jsonb_build_object('status', 'sealed');
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.read_protected_landing(
  p_tenant_id UUID,
  p_selector TEXT,
  p_surface TEXT,
  p_landing_digest BYTEA,
  p_name_generation BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_link public.protected_action_links;
  v_now TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT l.* INTO v_link
    FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_tenant_id AND l.selector = p_selector;
  v_now := pg_catalog.clock_timestamp();
  IF v_link.id IS NULL
     OR p_landing_digest IS NULL
     OR NOT private.digests_equal(v_link.landing_digest, p_landing_digest)
     OR v_link.surface IS DISTINCT FROM p_surface
     OR v_link.status NOT IN ('redeemed', 'opened')
     OR v_link.name_generation IS DISTINCT FROM p_name_generation
     OR v_link.landing_expires_at < v_now + INTERVAL '1 second'
     OR private.protected_link_host(p_tenant_id, v_link.name_generation, v_link.surface) IS NULL
     OR private.login_link_epoch(v_link.recipient_user_id) <> v_link.recipient_epoch
     OR (v_link.kind = 'recovery'
         AND NOT private.recovery_recipient_eligible(p_tenant_id, v_link.recipient_user_id))
     OR (v_link.kind = 'invitation'
         AND NOT private.invitation_admits_link(p_tenant_id, v_link.surface,
               v_link.recipient_email_normalized, v_link.recipient_user_id, v_link.created_at)) THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'status', 'live', 'state', v_link.status, 'kind', v_link.kind, 'surface', v_link.surface
  );
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.open_protected_landing(
  p_tenant_id UUID,
  p_selector TEXT,
  p_surface TEXT,
  p_landing_digest BYTEA,
  p_name_generation BIGINT,
  p_kind TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_link public.protected_action_links;
  v_now TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT l.* INTO v_link
    FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_tenant_id AND l.selector = p_selector;
  v_now := pg_catalog.clock_timestamp();
  IF v_link.id IS NULL
     OR p_landing_digest IS NULL
     OR NOT private.digests_equal(v_link.landing_digest, p_landing_digest)
     OR v_link.surface IS DISTINCT FROM p_surface
     OR v_link.kind IS DISTINCT FROM p_kind
     OR v_link.status NOT IN ('redeemed', 'opened')
     OR v_link.name_generation IS DISTINCT FROM p_name_generation
     OR v_link.landing_expires_at < v_now + INTERVAL '1 second'
     OR private.protected_link_host(p_tenant_id, v_link.name_generation, v_link.surface) IS NULL
     OR private.login_link_epoch(v_link.recipient_user_id) <> v_link.recipient_epoch
     OR (v_link.kind = 'recovery'
         AND NOT private.recovery_recipient_eligible(p_tenant_id, v_link.recipient_user_id))
     OR (v_link.kind = 'invitation'
         AND NOT private.invitation_admits_link(p_tenant_id, v_link.surface,
               v_link.recipient_email_normalized, v_link.recipient_user_id, v_link.created_at)) THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  IF v_link.status = 'opened' THEN
    RETURN pg_catalog.jsonb_build_object('status', 'open', 'recipient_user_id', v_link.recipient_user_id);
  END IF;
  IF v_link.seal_version = 3 THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'session',
      'recipient_user_id', v_link.recipient_user_id,
      'sealed_credential', pg_catalog.encode(v_link.sealed_credential, 'base64')
    );
  END IF;
  IF v_link.seal_version IS DISTINCT FROM 2 THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'status', 'sealed',
    'recipient_user_id', v_link.recipient_user_id,
    'awaits_confirmation', private.login_awaits_confirmation(v_link.recipient_user_id),
    'sealed_credential', pg_catalog.encode(v_link.sealed_credential, 'base64')
  );
END;
$$;

CREATE FUNCTION tenant_guard.stash_protected_landing_session(
  p_tenant_id UUID,
  p_selector TEXT,
  p_surface TEXT,
  p_landing_digest BYTEA,
  p_name_generation BIGINT,
  p_kind TEXT,
  p_recipient_user_id UUID,
  p_sealed_session BYTEA
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_link public.protected_action_links;
  v_now TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT l.* INTO v_link
    FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_tenant_id AND l.selector = p_selector
   FOR UPDATE;
  v_now := pg_catalog.clock_timestamp();
  IF v_link.id IS NULL
     OR p_landing_digest IS NULL
     OR NOT private.digests_equal(v_link.landing_digest, p_landing_digest)
     OR v_link.surface IS DISTINCT FROM p_surface
     OR v_link.kind IS DISTINCT FROM p_kind
     OR v_link.status <> 'redeemed'
     OR v_link.seal_version IS DISTINCT FROM 2
     OR p_sealed_session IS NULL
     OR v_link.recipient_user_id IS DISTINCT FROM p_recipient_user_id
     OR v_link.name_generation IS DISTINCT FROM p_name_generation
     OR v_link.landing_expires_at < v_now + INTERVAL '1 second'
     OR private.protected_link_host(p_tenant_id, v_link.name_generation, v_link.surface) IS NULL
     OR private.login_link_epoch(v_link.recipient_user_id) <> v_link.recipient_epoch
     OR (v_link.kind = 'recovery'
         AND NOT private.recovery_recipient_eligible(p_tenant_id, v_link.recipient_user_id))
     OR (v_link.kind = 'invitation'
         AND NOT private.invitation_admits_link(p_tenant_id, v_link.surface,
               v_link.recipient_email_normalized, v_link.recipient_user_id, v_link.created_at)) THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  UPDATE public.protected_action_links AS l
     SET seal_version = 3, sealed_credential = p_sealed_session
   WHERE l.tenant_id = p_tenant_id AND l.id = v_link.id;
  RETURN pg_catalog.jsonb_build_object('status', 'stashed');
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.confirm_protected_landing(
  p_tenant_id UUID,
  p_selector TEXT,
  p_surface TEXT,
  p_landing_digest BYTEA,
  p_name_generation BIGINT,
  p_kind TEXT,
  p_recipient_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_link public.protected_action_links;
  v_now TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT l.* INTO v_link
    FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_tenant_id AND l.selector = p_selector
   FOR UPDATE;
  v_now := pg_catalog.clock_timestamp();
  IF v_link.id IS NULL
     OR p_landing_digest IS NULL
     OR NOT private.digests_equal(v_link.landing_digest, p_landing_digest)
     OR v_link.surface IS DISTINCT FROM p_surface
     OR v_link.kind IS DISTINCT FROM p_kind
     OR v_link.status <> 'redeemed'
     OR v_link.seal_version NOT IN (2, 3)
     OR v_link.recipient_user_id IS DISTINCT FROM p_recipient_user_id
     OR v_link.name_generation IS DISTINCT FROM p_name_generation
     OR v_link.landing_expires_at < v_now + INTERVAL '1 second'
     OR private.protected_link_host(p_tenant_id, v_link.name_generation, v_link.surface) IS NULL
     OR private.login_link_epoch(v_link.recipient_user_id) <> v_link.recipient_epoch
     OR (v_link.kind = 'recovery'
         AND NOT private.recovery_recipient_eligible(p_tenant_id, v_link.recipient_user_id))
     OR (v_link.kind = 'invitation'
         AND NOT private.invitation_admits_link(p_tenant_id, v_link.surface,
               v_link.recipient_email_normalized, v_link.recipient_user_id, v_link.created_at)) THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  UPDATE public.protected_action_links AS l
     SET status = 'opened',
         opened_at = v_now,
         sealed_credential = NULL,
         seal_version = NULL
   WHERE l.tenant_id = p_tenant_id AND l.id = v_link.id;
  RETURN pg_catalog.jsonb_build_object('status', 'opened');
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.consume_protected_landing(
  p_tenant_id UUID,
  p_selector TEXT,
  p_surface TEXT,
  p_landing_digest BYTEA,
  p_name_generation BIGINT,
  p_kind TEXT,
  p_recipient_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_link public.protected_action_links;
  v_now TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT l.* INTO v_link
    FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_tenant_id AND l.selector = p_selector
   FOR UPDATE;
  IF v_link.id IS NOT NULL AND v_link.recipient_user_id IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('asym-login-link-epoch:' || v_link.recipient_user_id::TEXT, 0));
  END IF;
  v_now := pg_catalog.clock_timestamp();
  IF v_link.id IS NULL
     OR p_landing_digest IS NULL
     OR NOT private.digests_equal(v_link.landing_digest, p_landing_digest)
     OR v_link.surface IS DISTINCT FROM p_surface
     OR v_link.kind IS DISTINCT FROM p_kind
     OR v_link.status <> 'opened'
     OR v_link.recipient_user_id IS DISTINCT FROM p_recipient_user_id
     OR v_link.name_generation IS DISTINCT FROM p_name_generation
     OR v_link.landing_expires_at < v_now + INTERVAL '1 second'
     OR private.protected_link_host(p_tenant_id, v_link.name_generation, v_link.surface) IS NULL
     OR private.login_link_epoch(v_link.recipient_user_id) <> v_link.recipient_epoch THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  UPDATE public.protected_action_links AS l
     SET status = 'landed', landed_at = v_now, ended_at = v_now
   WHERE l.tenant_id = p_tenant_id AND l.id = v_link.id;
  PERFORM private.advance_login_link_epoch(v_link.recipient_user_id);
  RETURN pg_catalog.jsonb_build_object('status', 'landed');
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.admit_link_recipient(UUID, BIGINT, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.admit_link_recipient(UUID, BIGINT, TEXT, TEXT, TEXT) TO service_role;
REVOKE ALL ON FUNCTION tenant_guard.press_protected_link(UUID, TEXT, TEXT, BYTEA, BIGINT, BYTEA, BYTEA, BYTEA)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.press_protected_link(UUID, TEXT, TEXT, BYTEA, BIGINT, BYTEA, BYTEA, BYTEA)
  TO service_role;
REVOKE ALL ON FUNCTION tenant_guard.stash_protected_landing_session(UUID, TEXT, TEXT, BYTEA, BIGINT, TEXT, UUID, BYTEA)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.stash_protected_landing_session(UUID, TEXT, TEXT, BYTEA, BIGINT, TEXT, UUID, BYTEA)
  TO service_role;

CREATE OR REPLACE FUNCTION tenant_guard.admit_recovery_recipient(
  p_tenant_id UUID,
  p_name_generation BIGINT,
  p_email TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user UUID;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  IF NOT EXISTS (
       SELECT 1 FROM public.site_domains AS d
        WHERE d.tenant_id = p_tenant_id
          AND d.generation = p_name_generation
          AND d.state IN ('ready', 'active')
          AND EXISTS (
                SELECT 1 FROM public.donor_portal_hosts AS h
                 WHERE h.tenant_id = d.tenant_id AND h.primary_domain = d.host)) THEN
    RETURN false;
  END IF;
  v_user := private.login_by_email(p_email);
  RETURN v_user IS NOT NULL
     AND NOT private.is_platform_operator(v_user)
     AND EXISTS (
       SELECT 1 FROM authz.memberships AS m
        WHERE m.tenant_id = p_tenant_id
          AND m.user_id = v_user
          AND m.is_active
          AND m.revoked_at IS NULL);
END;
$$;

CREATE FUNCTION tenant_guard.home_name_generation(p_tenant_id UUID, p_surface TEXT)
RETURNS BIGINT
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_generation BIGINT;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT d.generation INTO v_generation
    FROM public.donor_portal_hosts AS h
    JOIN public.site_domains AS d
      ON d.tenant_id = h.tenant_id AND d.host = h.primary_domain
   WHERE h.tenant_id = p_tenant_id
     AND private.protected_link_host(p_tenant_id, d.generation, p_surface) IS NOT NULL;
  RETURN v_generation;
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.home_name_generation(UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.home_name_generation(UUID, TEXT) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.name_home_generation(
  p_name_generation BIGINT,
  p_surface TEXT
)
RETURNS BIGINT
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT d.tenant_id INTO v_tenant FROM public.site_domains AS d WHERE d.generation = p_name_generation;
  IF v_tenant IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN tenant_guard.home_name_generation(v_tenant, p_surface);
END;
$$;

ALTER FUNCTION public.name_home_generation(BIGINT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.name_home_generation(BIGINT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.name_home_generation(BIGINT, TEXT) TO service_role;

CREATE FUNCTION public.admit_link_recipient(
  p_name_generation BIGINT,
  p_surface TEXT,
  p_kind TEXT,
  p_email TEXT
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
  SELECT d.tenant_id INTO v_tenant FROM public.site_domains AS d WHERE d.generation = p_name_generation;
  IF v_tenant IS NULL THEN
    RETURN false;
  END IF;
  RETURN tenant_guard.admit_link_recipient(v_tenant, p_name_generation, p_surface, p_kind, p_email);
END;
$$;

CREATE FUNCTION public.press_protected_link(
  p_selector TEXT,
  p_surface TEXT,
  p_verifier_digest BYTEA,
  p_name_generation BIGINT,
  p_existing_landing_digest BYTEA,
  p_new_landing_digest BYTEA,
  p_landing_sealed BYTEA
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
  SELECT l.tenant_id INTO v_tenant FROM public.protected_action_links AS l WHERE l.selector = p_selector;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  RETURN tenant_guard.press_protected_link(
    v_tenant, p_selector, p_surface, p_verifier_digest, p_name_generation,
    p_existing_landing_digest, p_new_landing_digest, p_landing_sealed
  );
END;
$$;

CREATE FUNCTION public.stash_protected_landing_session(
  p_selector TEXT,
  p_surface TEXT,
  p_landing_digest BYTEA,
  p_name_generation BIGINT,
  p_kind TEXT,
  p_recipient_user_id UUID,
  p_sealed_session BYTEA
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
  SELECT l.tenant_id INTO v_tenant FROM public.protected_action_links AS l WHERE l.selector = p_selector;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  RETURN tenant_guard.stash_protected_landing_session(
    v_tenant, p_selector, p_surface, p_landing_digest, p_name_generation, p_kind,
    p_recipient_user_id, p_sealed_session
  );
END;
$$;

ALTER FUNCTION public.admit_link_recipient(BIGINT, TEXT, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admit_link_recipient(BIGINT, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admit_link_recipient(BIGINT, TEXT, TEXT, TEXT) TO service_role;
ALTER FUNCTION public.press_protected_link(TEXT, TEXT, BYTEA, BIGINT, BYTEA, BYTEA, BYTEA) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.press_protected_link(TEXT, TEXT, BYTEA, BIGINT, BYTEA, BYTEA, BYTEA)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.press_protected_link(TEXT, TEXT, BYTEA, BIGINT, BYTEA, BYTEA, BYTEA) TO service_role;
ALTER FUNCTION public.stash_protected_landing_session(TEXT, TEXT, BYTEA, BIGINT, TEXT, UUID, BYTEA) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.stash_protected_landing_session(TEXT, TEXT, BYTEA, BIGINT, TEXT, UUID, BYTEA)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.stash_protected_landing_session(TEXT, TEXT, BYTEA, BIGINT, TEXT, UUID, BYTEA)
  TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
