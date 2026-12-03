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
--    host and surface for the doorway, which refuses any other host.
-- 6. The generation-anchored wrappers are dropped.
--
-- The way back (no rollback file ships; run by hand before real data, then
-- re-apply 20261129050000, 20261129080000 and 20261130030000's wrapper and
-- protected_link_host definitions):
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
   WHERE l.selector = (p_selector COLLATE "C");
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

COMMIT;
