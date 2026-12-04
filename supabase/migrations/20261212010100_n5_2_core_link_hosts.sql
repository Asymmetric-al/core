-- N5 part 2, PR 1 (AL-2671): mailed links open only on Core's names.
--
-- 1. private.core_surface_hosts maps each protected surface to the one Core
--    name that serves it. It is independent of site_domains,
--    donor_portal_hosts and every name generation. The migration adds no
--    rows: an operator inserts each environment's three rows (the local seed
--    carries the development ones). No outstanding production link needs
--    moving.
-- 2. private.protected_link_host reads only that mapping, and only for Core's
--    link generation, 0. Every link command keeps its signature; a link
--    issued under an organization's name generation stops being live.
-- 3. Issuers are anchored to a stored row of the organization, never to a
--    name: the entry Site (registration and recovery), the one live
--    assignment of the address's person (recovery without an entry Site),
--    the stored invitation (invitations) and the signed-in assignment
--    (change of e-mail). service_role reads only the id and organization
--    columns of those rows.
-- 4. public.sole_recovery_membership answers the assignment of a recovery
--    asked for on Core without an entry Site: one only when the address's
--    login holds live assignments in exactly one organization.
-- 5. public.protected_link_origin answers a stored link's organization, Core
--    host and surface for the doorway, which refuses any other host. It
--    answers only while the link's host is the one its surface is mapped to
--    now, under Core's link generation.
-- 6. The generation-anchored wrappers are dropped.
-- 7. The eight link and landing guards of 20261130030000 (press, redeem,
--    seal, read, open, stash, confirm and the change of e-mail record)
--    are re-created with one change each: a link is live only while its
--    stored host is its surface's mapped Core name. Moving a surface's name
--    ends every link and landing issued on the old one. tenant_guard owns
--    them, so they are re-created as tenant_guard, under a schema CREATE
--    grant taken back at once, as 20261130030000 does.
--
-- The way back (no rollback file ships; run by hand before real data).
-- Replayed word for word, the earlier CREATE FUNCTION text raises a
-- duplicate-function error for the two functions this migration replaces
-- and its undo keeps, so restore them with CREATE OR REPLACE instead:
--   a. private.protected_link_host from 20261129080000, as postgres; its
--      EXECUTE grant to tenant_guard alone stays.
--   b. The eight guards of item 7 from 20261130030000 (record_address_change
--      included), as tenant_guard, under GRANT CREATE ON SCHEMA tenant_guard
--      TO tenant_guard and SET LOCAL ROLE tenant_guard, then RESET ROLE and
--      REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard; their EXECUTE
--      grants to service_role alone stay.
--   c. The six dropped public wrappers from 20261129050000, 20261129080000
--      and 20261130030000 with their original grants: REVOKE ALL FROM PUBLIC,
--      anon, authenticated, service_role, then GRANT EXECUTE TO service_role.
-- Then run:
--   DROP FUNCTION public.protected_link_origin(text);
--   DROP FUNCTION public.sole_recovery_membership(text);
--   DROP FUNCTION public.admit_site_link_recipient(uuid, text, text, text);
--   DROP FUNCTION public.admit_membership_link_recipient(uuid, text, text, text);
--   DROP FUNCTION public.admit_invitation_link_recipient(text, text, text);
--   DROP FUNCTION public.issue_site_protected_link(uuid, text, text, uuid, text, text, bytea, bytea, integer);
--   DROP FUNCTION public.issue_membership_protected_link(uuid, text, text, uuid, text, text, bytea, bytea, integer);
--   DROP FUNCTION public.issue_invitation_link(text, uuid, text, text, text, bytea, bytea, integer);
--   DROP FUNCTION public.issue_address_change(uuid, text, uuid, text, text, text, bytea, bytea, text, bytea, bytea, integer, boolean, bigint);
--   REVOKE SELECT (id, tenant_id) ON public.sites FROM service_role;
--   REVOKE SELECT (selector, tenant_id) ON public.membership_invitations FROM service_role;
--   REVOKE SELECT (id, tenant_id) ON authz.memberships FROM service_role;
--   DROP TABLE private.core_surface_hosts;
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.core_surface_hosts (
  surface TEXT NOT NULL,
  host TEXT COLLATE "C" NOT NULL,
  CONSTRAINT core_surface_hosts_pkey PRIMARY KEY (surface),
  CONSTRAINT core_surface_hosts_surface_check
    CHECK (surface IN ('donor_account', 'staff', 'missionary')),
  CONSTRAINT core_surface_hosts_host_check
    CHECK (host ~ '^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?(:[0-9]{2,5})?$')
);
ALTER TABLE private.core_surface_hosts OWNER TO postgres;
ALTER TABLE private.core_surface_hosts ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.core_surface_hosts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.core_surface_hosts FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.protected_link_host(
  p_tenant_id UUID,
  p_name_generation BIGINT,
  p_surface TEXT
)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT h.host
    FROM private.core_surface_hosts AS h
   WHERE h.surface = p_surface
     AND p_name_generation = 0
     AND p_tenant_id IS NOT NULL;
$$;
ALTER FUNCTION private.protected_link_host(UUID, BIGINT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.protected_link_host(UUID, BIGINT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.protected_link_host(UUID, BIGINT, TEXT) TO tenant_guard;

DROP FUNCTION public.issue_protected_link(BIGINT, TEXT, TEXT, UUID, TEXT, TEXT, BYTEA, BYTEA, INTEGER);
DROP FUNCTION public.admit_recovery_recipient(BIGINT, TEXT);
DROP FUNCTION public.admit_link_recipient(BIGINT, TEXT, TEXT, TEXT);
DROP FUNCTION public.name_home_generation(BIGINT, TEXT);
DROP FUNCTION public.issue_invitation_link(BIGINT, TEXT, UUID, TEXT, TEXT, TEXT, BYTEA, BYTEA, INTEGER);
DROP FUNCTION public.issue_address_change(BIGINT, TEXT, UUID, TEXT, TEXT, TEXT, BYTEA, BYTEA, TEXT, BYTEA, BYTEA, INTEGER, BOOLEAN, BIGINT);

GRANT SELECT (id, tenant_id) ON public.sites TO service_role;
GRANT SELECT (selector, tenant_id) ON public.membership_invitations TO service_role;
GRANT SELECT (id, tenant_id) ON authz.memberships TO service_role;

CREATE FUNCTION public.admit_site_link_recipient(
  p_site_id UUID,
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
  SELECT s.tenant_id INTO v_tenant FROM public.sites AS s WHERE s.id = p_site_id;
  IF v_tenant IS NULL THEN
    RETURN false;
  END IF;
  RETURN tenant_guard.admit_link_recipient(v_tenant, 0, p_surface, p_kind, p_email);
END;
$$;

CREATE FUNCTION public.admit_membership_link_recipient(
  p_membership_id UUID,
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
  SELECT m.tenant_id INTO v_tenant FROM authz.memberships AS m WHERE m.id = p_membership_id;
  IF v_tenant IS NULL THEN
    RETURN false;
  END IF;
  RETURN tenant_guard.admit_link_recipient(v_tenant, 0, p_surface, p_kind, p_email);
END;
$$;

CREATE FUNCTION public.admit_invitation_link_recipient(
  p_invitation_selector TEXT,
  p_surface TEXT,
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
  SELECT i.tenant_id INTO v_tenant FROM public.membership_invitations AS i WHERE i.selector = p_invitation_selector;
  IF v_tenant IS NULL THEN
    RETURN false;
  END IF;
  RETURN tenant_guard.admit_link_recipient(v_tenant, 0, p_surface, 'invitation', p_email);
END;
$$;

CREATE FUNCTION public.issue_site_protected_link(
  p_site_id UUID,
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
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT s.tenant_id INTO v_tenant FROM public.sites AS s WHERE s.id = p_site_id;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('issued', false);
  END IF;
  RETURN tenant_guard.issue_protected_link(
    v_tenant, 0, p_surface, p_kind, p_recipient_user_id, p_recipient_email,
    p_selector, p_verifier_digest, p_sealed_credential, p_lifetime_seconds
  );
END;
$$;

CREATE FUNCTION public.issue_membership_protected_link(
  p_membership_id UUID,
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
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT m.tenant_id INTO v_tenant FROM authz.memberships AS m WHERE m.id = p_membership_id;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('issued', false);
  END IF;
  RETURN tenant_guard.issue_protected_link(
    v_tenant, 0, p_surface, p_kind, p_recipient_user_id, p_recipient_email,
    p_selector, p_verifier_digest, p_sealed_credential, p_lifetime_seconds
  );
END;
$$;

CREATE FUNCTION public.issue_invitation_link(
  p_surface TEXT,
  p_recipient_user_id UUID,
  p_recipient_email TEXT,
  p_invitation_selector TEXT,
  p_selector TEXT,
  p_verifier_digest BYTEA,
  p_sealed_credential BYTEA,
  p_lifetime_seconds INTEGER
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
  SELECT i.tenant_id INTO v_tenant FROM public.membership_invitations AS i WHERE i.selector = p_invitation_selector;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('issued', false);
  END IF;
  RETURN tenant_guard.issue_invitation_link(
    v_tenant, 0, p_surface, p_recipient_user_id, p_recipient_email,
    p_invitation_selector, p_selector, p_verifier_digest, p_sealed_credential, p_lifetime_seconds
  );
END;
$$;

CREATE FUNCTION public.issue_address_change(
  p_membership_id UUID,
  p_surface TEXT,
  p_user_id UUID,
  p_current_email TEXT,
  p_new_email TEXT,
  p_current_selector TEXT,
  p_current_verifier_digest BYTEA,
  p_current_sealed BYTEA,
  p_new_selector TEXT,
  p_new_verifier_digest BYTEA,
  p_new_sealed BYTEA,
  p_lifetime_seconds INTEGER,
  p_deliver_new BOOLEAN,
  p_expected_epoch BIGINT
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
  SELECT m.tenant_id INTO v_tenant FROM authz.memberships AS m WHERE m.id = p_membership_id;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('issued', false);
  END IF;
  RETURN tenant_guard.issue_address_change(
    v_tenant, 0, p_surface, p_user_id, p_current_email, p_new_email,
    p_current_selector, p_current_verifier_digest, p_current_sealed,
    p_new_selector, p_new_verifier_digest, p_new_sealed, p_lifetime_seconds, p_deliver_new,
    p_expected_epoch
  );
END;
$$;

CREATE FUNCTION public.sole_recovery_membership(p_email TEXT)
RETURNS TABLE (membership_id UUID, tenant_id UUID)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH live AS (
    SELECT m.id, m.tenant_id
      FROM authz.memberships AS m
      JOIN public.tenants AS t ON t.id = m.tenant_id AND t.status = 'active'
     WHERE m.user_id = private.login_by_email(public.normalize_email(p_email))
       AND m.is_active
       AND m.revoked_at IS NULL
       AND NOT private.is_platform_operator(m.user_id)
  )
  SELECT pg_catalog.min(l.id::TEXT)::UUID, pg_catalog.min(l.tenant_id::TEXT)::UUID
    FROM live AS l
  HAVING pg_catalog.count(DISTINCT l.tenant_id) = 1;
$$;

CREATE FUNCTION public.protected_link_origin(p_selector TEXT)
RETURNS TABLE (tenant_id UUID, host TEXT, surface TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT l.tenant_id, l.host::TEXT, l.surface
    FROM public.protected_action_links AS l
    JOIN private.core_surface_hosts AS h
      ON h.surface = l.surface
     AND h.host = l.host
   WHERE l.selector = (p_selector COLLATE "C")
     AND l.name_generation = 0;
$$;

ALTER FUNCTION public.admit_site_link_recipient(UUID, TEXT, TEXT, TEXT) OWNER TO postgres;
ALTER FUNCTION public.admit_membership_link_recipient(UUID, TEXT, TEXT, TEXT) OWNER TO postgres;
ALTER FUNCTION public.admit_invitation_link_recipient(TEXT, TEXT, TEXT) OWNER TO postgres;
ALTER FUNCTION public.issue_site_protected_link(UUID, TEXT, TEXT, UUID, TEXT, TEXT, BYTEA, BYTEA, INTEGER) OWNER TO postgres;
ALTER FUNCTION public.issue_membership_protected_link(UUID, TEXT, TEXT, UUID, TEXT, TEXT, BYTEA, BYTEA, INTEGER) OWNER TO postgres;
ALTER FUNCTION public.issue_invitation_link(TEXT, UUID, TEXT, TEXT, TEXT, BYTEA, BYTEA, INTEGER) OWNER TO postgres;
ALTER FUNCTION public.issue_address_change(UUID, TEXT, UUID, TEXT, TEXT, TEXT, BYTEA, BYTEA, TEXT, BYTEA, BYTEA, INTEGER, BOOLEAN, BIGINT) OWNER TO postgres;
ALTER FUNCTION public.sole_recovery_membership(TEXT) OWNER TO postgres;
ALTER FUNCTION public.protected_link_origin(TEXT) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.admit_site_link_recipient(UUID, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.admit_membership_link_recipient(UUID, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.admit_invitation_link_recipient(TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.issue_site_protected_link(UUID, TEXT, TEXT, UUID, TEXT, TEXT, BYTEA, BYTEA, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.issue_membership_protected_link(UUID, TEXT, TEXT, UUID, TEXT, TEXT, BYTEA, BYTEA, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.issue_invitation_link(TEXT, UUID, TEXT, TEXT, TEXT, BYTEA, BYTEA, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.issue_address_change(UUID, TEXT, UUID, TEXT, TEXT, TEXT, BYTEA, BYTEA, TEXT, BYTEA, BYTEA, INTEGER, BOOLEAN, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.sole_recovery_membership(TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.protected_link_origin(TEXT)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.admit_site_link_recipient(UUID, TEXT, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.admit_membership_link_recipient(UUID, TEXT, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.admit_invitation_link_recipient(TEXT, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.issue_site_protected_link(UUID, TEXT, TEXT, UUID, TEXT, TEXT, BYTEA, BYTEA, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.issue_membership_protected_link(UUID, TEXT, TEXT, UUID, TEXT, TEXT, BYTEA, BYTEA, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.issue_invitation_link(TEXT, UUID, TEXT, TEXT, TEXT, BYTEA, BYTEA, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.issue_address_change(UUID, TEXT, UUID, TEXT, TEXT, TEXT, BYTEA, BYTEA, TEXT, BYTEA, BYTEA, INTEGER, BOOLEAN, BIGINT) TO service_role;
GRANT EXECUTE ON FUNCTION public.sole_recovery_membership(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.protected_link_origin(TEXT) TO service_role;


GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.press_protected_link(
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

  v_live := private.protected_link_host(p_tenant_id, v_link.name_generation, v_link.surface) IS NOT DISTINCT FROM v_link.host
            AND private.login_link_epoch(v_link.recipient_user_id) = v_link.recipient_epoch
            AND (v_link.kind <> 'recovery'
                 OR private.recovery_recipient_eligible(p_tenant_id, v_link.recipient_user_id))
            AND (v_link.kind NOT IN ('address_change_current', 'address_change_new')
                 OR private.address_change_admits(p_tenant_id, v_link.recipient_user_id, v_link.surface))
            AND (v_link.kind <> 'invitation'
                 OR private.bound_invitation_admits_link(p_tenant_id, v_link.invitation_id, v_link.surface,
                      v_link.recipient_email_normalized, v_link.recipient_user_id, v_link.created_at))
            AND (v_link.kind <> 'registration'
                 OR private.login_awaits_confirmation(v_link.recipient_user_id)
                 OR (v_link.status IN ('redeemed', 'opened') AND v_link.seal_version = 3));

  IF v_link.status IN ('redeemed', 'opened') THEN
    IF NOT v_live OR v_link.landing_expires_at < v_now + INTERVAL '1 second' THEN
      RETURN pg_catalog.jsonb_build_object('status', 'refused');
    END IF;
    IF private.digests_equal(v_link.landing_digest, p_existing_landing_digest) THEN
      RETURN pg_catalog.jsonb_build_object(
        'status', 'resumed',
        'kind', v_link.kind,
        'surface', v_link.surface,
        'recipient_user_id', v_link.recipient_user_id,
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
      'recipient_user_id', v_link.recipient_user_id,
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
     OR v_link.surface IS DISTINCT FROM p_surface
     OR v_link.kind IN ('address_change_current', 'address_change_new') THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;

  v_live := private.protected_link_host(p_tenant_id, v_link.name_generation, v_link.surface) IS NOT DISTINCT FROM v_link.host
            AND private.login_link_epoch(v_link.recipient_user_id) = v_link.recipient_epoch
            AND (v_link.kind <> 'recovery'
                 OR private.recovery_recipient_eligible(p_tenant_id, v_link.recipient_user_id))
            AND (v_link.kind <> 'invitation'
                 OR private.bound_invitation_admits_link(p_tenant_id, v_link.invitation_id, v_link.surface,
                      v_link.recipient_email_normalized, v_link.recipient_user_id, v_link.created_at))
            AND (v_link.kind <> 'registration'
                 OR private.login_awaits_confirmation(v_link.recipient_user_id)
                 OR (v_link.status IN ('redeemed', 'opened') AND v_link.seal_version = 3));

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
     OR private.protected_link_host(p_tenant_id, v_link.name_generation, v_link.surface) IS DISTINCT FROM v_link.host
     OR private.login_link_epoch(v_link.recipient_user_id) <> v_link.recipient_epoch
     OR (v_link.kind = 'recovery'
         AND NOT private.recovery_recipient_eligible(p_tenant_id, v_link.recipient_user_id))
     OR (v_link.kind = 'invitation'
         AND NOT private.bound_invitation_admits_link(p_tenant_id, v_link.invitation_id, v_link.surface,
               v_link.recipient_email_normalized, v_link.recipient_user_id, v_link.created_at))
     OR (v_link.kind = 'registration'
         AND NOT private.login_awaits_confirmation(v_link.recipient_user_id)) THEN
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
     OR v_link.status NOT IN ('redeemed', 'opened', 'landed')
     OR (v_link.status = 'landed'
         AND v_link.kind NOT IN ('address_change_current', 'address_change_new'))
     OR v_link.name_generation IS DISTINCT FROM p_name_generation
     OR v_link.landing_expires_at < v_now + INTERVAL '1 second'
     OR private.protected_link_host(p_tenant_id, v_link.name_generation, v_link.surface) IS DISTINCT FROM v_link.host
     OR private.login_link_epoch(v_link.recipient_user_id) <> v_link.recipient_epoch
     OR (v_link.kind = 'recovery'
         AND NOT private.recovery_recipient_eligible(p_tenant_id, v_link.recipient_user_id))
     OR (v_link.kind IN ('address_change_current', 'address_change_new')
         AND NOT private.address_change_admits(p_tenant_id, v_link.recipient_user_id, v_link.surface))
     OR (v_link.kind = 'invitation'
         AND NOT private.bound_invitation_admits_link(p_tenant_id, v_link.invitation_id, v_link.surface,
               v_link.recipient_email_normalized, v_link.recipient_user_id, v_link.created_at))
     OR (v_link.kind = 'registration'
         AND v_link.status = 'redeemed'
         AND v_link.seal_version IS DISTINCT FROM 3
         AND NOT private.login_awaits_confirmation(v_link.recipient_user_id)) THEN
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
     OR private.protected_link_host(p_tenant_id, v_link.name_generation, v_link.surface) IS DISTINCT FROM v_link.host
     OR private.login_link_epoch(v_link.recipient_user_id) <> v_link.recipient_epoch
     OR (v_link.kind = 'recovery'
         AND NOT private.recovery_recipient_eligible(p_tenant_id, v_link.recipient_user_id))
     OR (v_link.kind = 'invitation'
         AND NOT private.bound_invitation_admits_link(p_tenant_id, v_link.invitation_id, v_link.surface,
               v_link.recipient_email_normalized, v_link.recipient_user_id, v_link.created_at))
     OR (v_link.kind = 'registration'
         AND v_link.status = 'redeemed'
         AND v_link.seal_version IS DISTINCT FROM 3
         AND NOT private.login_awaits_confirmation(v_link.recipient_user_id)) THEN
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

CREATE OR REPLACE FUNCTION tenant_guard.stash_protected_landing_session(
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
     OR private.protected_link_host(p_tenant_id, v_link.name_generation, v_link.surface) IS DISTINCT FROM v_link.host
     OR private.login_link_epoch(v_link.recipient_user_id) <> v_link.recipient_epoch
     OR (v_link.kind = 'recovery'
         AND NOT private.recovery_recipient_eligible(p_tenant_id, v_link.recipient_user_id))
     OR (v_link.kind = 'invitation'
         AND NOT private.bound_invitation_admits_link(p_tenant_id, v_link.invitation_id, v_link.surface,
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
     OR v_link.seal_version IS NULL
     OR v_link.seal_version NOT IN (2, 3)
     OR v_link.recipient_user_id IS DISTINCT FROM p_recipient_user_id
     OR v_link.name_generation IS DISTINCT FROM p_name_generation
     OR v_link.landing_expires_at < v_now + INTERVAL '1 second'
     OR private.protected_link_host(p_tenant_id, v_link.name_generation, v_link.surface) IS DISTINCT FROM v_link.host
     OR private.login_link_epoch(v_link.recipient_user_id) <> v_link.recipient_epoch
     OR (v_link.kind = 'recovery'
         AND NOT private.recovery_recipient_eligible(p_tenant_id, v_link.recipient_user_id))
     OR (v_link.kind = 'invitation'
         AND NOT private.bound_invitation_admits_link(p_tenant_id, v_link.invitation_id, v_link.surface,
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

CREATE OR REPLACE FUNCTION tenant_guard.record_address_change(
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
     OR v_link.kind NOT IN ('address_change_current', 'address_change_new')
     OR v_link.recipient_user_id IS DISTINCT FROM p_recipient_user_id
     OR v_link.name_generation IS DISTINCT FROM p_name_generation
     OR v_link.landing_expires_at < v_now + INTERVAL '1 second'
     OR NOT (v_link.status = 'landed' OR (v_link.status = 'redeemed' AND v_link.seal_version = 2))
     OR private.protected_link_host(p_tenant_id, v_link.name_generation, v_link.surface) IS DISTINCT FROM v_link.host
     OR NOT private.address_change_admits(p_tenant_id, v_link.recipient_user_id, v_link.surface)
     OR private.login_link_epoch(v_link.recipient_user_id) <> v_link.recipient_epoch THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  IF v_link.status = 'redeemed' THEN
    UPDATE public.protected_action_links AS l
       SET status = 'landed',
           opened_at = v_now,
           landed_at = v_now,
           ended_at = v_now,
           sealed_credential = NULL,
           seal_version = NULL
     WHERE l.tenant_id = p_tenant_id AND l.id = v_link.id;
  END IF;
  RETURN private.record_address_change_side(
    v_link.id, v_link.kind, v_link.recipient_user_id, v_link.recipient_epoch, v_now);
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
