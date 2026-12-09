-- AL-2671 (N4 protected links; review of pull request 2993): a link record
-- whose secret reaches nobody does not stay live.
--
-- An issuer stores a link record (tenant_guard.issue_protected_link for
-- recovery and registration, tenant_guard.issue_invitation_link for an
-- invitation, tenant_guard.issue_address_change for a change of sign-in
-- e-mail) and only then asks the mail gateway to send the link. When the
-- gateway answers that the mail was certainly not sent (the address became
-- suppressed after the issuer's own check, no sender, a definite refusal), or
-- the issuer never asks it (its lease was lost before the send), nobody holds
-- the link's verifier, yet the record stayed live until it expired: up to an
-- hour for a recovery, registration or change-of-address link, up to seven
-- days for an invitation's. While live it kept its sealed credential, and a
-- change-of-address link for a new address held that address, so another
-- login's request for it was issued ended and never mailed.
--
-- 1. tenant_guard.end_unsent_protected_link(tenant, selector, verifier digest)
--    is a worker entry point owned by tenant_guard. It enters the link's
--    organization, locks the link's row, and ends it only while it is still
--    waiting to be pressed (status 'issued') and only for the caller that
--    holds its verifier (the digest compared in constant time, as the press
--    does): status 'replaced', ended_at, and no sealed credential, as every
--    issuance ends the link it replaces. It answers {ended, tenant_id}. A
--    pressed link, an unknown selector or a wrong verifier ends nothing. The
--    link guards write no audit row, issuance and replacement included; the
--    ended row itself records the ending, as it does a replacement.
-- 2. public.end_unsent_protected_link(selector, verifier digest) is its
--    SECURITY INVOKER wrapper for service_role, owned by postgres. It takes no
--    organization: it reads the link's organization from the link's own row
--    by its selector (service_role's SELECT (selector, tenant_id) on
--    public.protected_action_links), as the other link wrappers do.
--
-- Nothing calls either before this build. The build before this file never
-- ends a record, as before; the live index, the issuers and every other
-- guard are unchanged, and an ended record is no longer live for any of
-- them.
--
-- Locks: CREATE FUNCTION takes no lock on an existing table; the schema grant
-- on tenant_guard rewrites its catalog row. lock_timeout = '5s' stops a run
-- rather than let it queue.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the
-- next run at its first CREATE FUNCTION (42723), rolling back. This file has
-- committed when this read-only check is true: SELECT
-- to_regprocedure('public.end_unsent_protected_link(text,bytea)') IS NOT
-- NULL. Then follow docs/ops/release-job.md, "If the migration committed but
-- its ledger row is missing", with this check and this file's version,
-- 20261218020100.
--
-- Down (only after the build that calls them is rolled back; in one
-- transaction): DROP FUNCTION public.end_unsent_protected_link(text, bytea);
-- SET LOCAL ROLE tenant_guard;
-- DROP FUNCTION tenant_guard.end_unsent_protected_link(uuid, text, bytea);
-- RESET ROLE; then NOTIFY
-- pgrst, 'reload schema'. Records already ended stay ended.

BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.end_unsent_protected_link(
  p_tenant_id UUID,
  p_selector TEXT,
  p_verifier_digest BYTEA
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_link public.protected_action_links;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  SELECT l.* INTO v_link
    FROM public.protected_action_links AS l
   WHERE l.tenant_id = p_tenant_id
     AND l.selector = (p_selector COLLATE "C")
     FOR UPDATE;
  IF NOT FOUND
     OR p_verifier_digest IS NULL
     OR NOT private.digests_equal(v_link.verifier_digest, p_verifier_digest)
     OR v_link.status <> 'issued' THEN
    RETURN pg_catalog.jsonb_build_object(
      'ended', false, 'tenant_id', tenant_guard.current_tenant_id());
  END IF;

  UPDATE public.protected_action_links AS l
     SET status = 'replaced',
         ended_at = pg_catalog.now(),
         sealed_credential = NULL,
         seal_version = NULL
   WHERE l.tenant_id = p_tenant_id
     AND l.id = v_link.id;

  RETURN pg_catalog.jsonb_build_object(
    'ended', true, 'tenant_id', tenant_guard.current_tenant_id());
END;
$$;

COMMENT ON FUNCTION tenant_guard.end_unsent_protected_link(UUID, TEXT, BYTEA) IS
  'Core''s protected links (AL-2671 N4; review of pull request 2993): ends a '
  'link whose mail certainly did not go, for the caller that holds its '
  'verifier and only while it waits to be pressed, as an issuance ends the '
  'link it replaces. Answers {ended, tenant_id}.';

REVOKE ALL ON FUNCTION tenant_guard.end_unsent_protected_link(UUID, TEXT, BYTEA)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.end_unsent_protected_link(UUID, TEXT, BYTEA)
  TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.end_unsent_protected_link(
  p_selector TEXT,
  p_verifier_digest BYTEA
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
   WHERE l.selector = (p_selector COLLATE "C");
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ended', false);
  END IF;
  RETURN tenant_guard.end_unsent_protected_link(v_tenant, p_selector, p_verifier_digest);
END;
$$;

COMMENT ON FUNCTION public.end_unsent_protected_link(TEXT, BYTEA) IS
  'Core''s protected links (AL-2671 N4; review of pull request 2993): the '
  'service_role wrapper of tenant_guard.end_unsent_protected_link, reading the '
  'link''s organization from its own row by its selector.';

ALTER FUNCTION public.end_unsent_protected_link(TEXT, BYTEA) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.end_unsent_protected_link(TEXT, BYTEA)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.end_unsent_protected_link(TEXT, BYTEA) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
