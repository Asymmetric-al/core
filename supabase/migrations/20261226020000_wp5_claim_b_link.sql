-- AL-2678 (WP5 claim, pull request B: the request, the mail, the link and
-- the page). A person signed in on Core's donor name asks, for the
-- organization of the Site they came from, for a link that adds that
-- organization's giving history to their account. The link goes to the
-- login's confirmed address, works once, in the browser that presses it,
-- signed in as that login, and lives one hour.
--
-- Adds:
-- 1. tenant_guard.issue_account_claim_link(uuid, uuid, text, bytea, bytea,
--    bytea), a worker entry point owned by tenant_guard (plpgsql VOLATILE
--    PARALLEL UNSAFE SECURITY DEFINER, empty search path; EXECUTE
--    service_role). It enters the organization and issues nothing
--    ({issued: false, tenant_id}) when Core has no donor name, the login
--    has no confirmed address or is not the login at it, an argument is
--    missing, or the login has no open claim there without a token.
--    Otherwise it gives the login's newest such claim its token through
--    tenant_guard.issue_account_claim_token, which keeps every check of
--    claim A. When that step issues, it ends the login's live claim link in
--    the organization (status replaced, no sealed credential), as every
--    issuance ends the link it replaces, and stores a protected link of
--    kind account_claim on Core's donor name (generation 0) for the login,
--    its confirmed address and its epoch, expiring with the claim's token.
--    It answers {issued, tenant_id, host, expires_at, email}; the address
--    is the login's confirmed one.
-- 2. public.issue_account_claim_link(uuid, uuid, text, bytea, bytea, bytea),
--    its wrapper for service_role, owned by postgres (plpgsql VOLATILE
--    PARALLEL UNSAFE SECURITY INVOKER, empty search path). It takes no
--    organization: it reads it from the stored Site (service_role's SELECT
--    (id, tenant_id) on public.sites), as
--    public.issue_site_protected_link does, and issues nothing for an
--    unknown Site.
--
-- Replaces:
-- 1. private.account_claim_token_lifetime(), from 20261125050500 (lines
--    138-148), as postgres: one hour instead of 24, the longest a protected
--    link other than an invitation may live
--    (protected_action_links_expiry_check). Owner postgres; sql IMMUTABLE
--    PARALLEL UNSAFE SECURITY INVOKER, empty search path; EXECUTE postgres
--    and tenant_guard, unchanged.
-- 2. email_send_logs_purpose_check and email_send_logs_gateway_record_check
--    on public.email_send_logs, from 20261215010000 (lines 80-127), with
--    the purpose auth_account_claim added: a login recipient, from an auth
--    request, with no gift. Every row the older checks allow, they allow.
-- 3. The comment on tenant_guard.issue_account_claim_token(uuid, uuid,
--    bytea), as its owner: its token lives one hour.
-- 4. tenant_guard.end_unsent_protected_link(uuid, text, bytea) also expires
--    the pending claim identified by an unsent claim link's id, organization
--    and recipient. Every earlier link kind follows its existing path.
--    Owner tenant_guard; VOLATILE PARALLEL UNSAFE SECURITY DEFINER, empty
--    search path; EXECUTE tenant_guard and service_role, unchanged.
--
-- Locks: ACCESS EXCLUSIVE on public.email_send_logs from the first DROP
-- CONSTRAINT to commit, while the two checks read the table once, which
-- holds its reads and writes; object locks on the replaced functions; the
-- schema grant on tenant_guard rewrites its catalog row. lock_timeout stops
-- a run rather than queue it.
--
-- The running build between this migration and the deploy, function by
-- function: nothing in it calls either new function; nothing in it calls
-- public.issue_account_claim_token or tenant_guard.issue_account_claim_token,
-- whose token now lives one hour, and a direct call gets the same answers;
-- end_unsent_protected_link handles every older link kind as before;
-- it writes no auth_account_claim record, and every record it writes passes
-- the new checks as it passed the old; no column it reads changes. Nothing
-- is lost or newly open in that window.
--
-- Recovery. One transaction: it commits whole or not at all. It has
-- committed when this read-only check returns true (false before it, never
-- an error):
-- Check begins
--   SELECT pg_catalog.to_regprocedure('public.issue_account_claim_link(uuid,uuid,text,bytea,bytea,bytea)') IS NOT NULL AS c
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261226020000.
--
-- Down (one transaction, once the build is rolled back): the text between
-- the two markers, run as postgres after removing the comment prefixes
-- with sed -E 's/^--(   )?//'. Preserve blank lines inside function bodies. It
-- drops the two issuers, restores the unsent-link command, the token
-- step's comment and the 24-hour lifetime, and restores the older checks
-- unless an auth_account_claim record exists, when it keeps the new ones,
-- which the older build's records also pass. Claim links already issued
-- stay; the older build's doorway has no producer for their kind and
-- refuses them.
-- Down begins
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--
--   DROP FUNCTION public.issue_account_claim_link(uuid, uuid, text, bytea, bytea, bytea);
--   GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
--   SET LOCAL ROLE tenant_guard;
--   DROP FUNCTION tenant_guard.issue_account_claim_link(uuid, uuid, text, bytea, bytea, bytea);
--   COMMENT ON FUNCTION tenant_guard.issue_account_claim_token(UUID, UUID, BYTEA) IS
--     'Worker command (AL-2678; WP5 claim A): sets the digest and 24-hour expiry of an open claim''s token, storing the donor''s address and its revision, and returns the address the mail step sends it to; nothing for a requester who is an operator, deleted or no longer confirmed at the claim''s address, a donor whose address moved or is unproven, or a record another login gave to or is giving to under that address.';
--
--   CREATE OR REPLACE FUNCTION tenant_guard.end_unsent_protected_link(
--     p_tenant_id UUID,
--     p_selector TEXT,
--     p_verifier_digest BYTEA
--   )
--   RETURNS JSONB
--   LANGUAGE plpgsql
--   VOLATILE
--   PARALLEL UNSAFE
--   SECURITY DEFINER
--   SET search_path = ''
--   AS $$
--   DECLARE
--     v_link public.protected_action_links;
--   BEGIN
--     PERFORM tenant_guard.enter(p_tenant_id);
--     SELECT l.* INTO v_link
--       FROM public.protected_action_links AS l
--      WHERE l.tenant_id = p_tenant_id
--        AND l.selector = (p_selector COLLATE "C")
--        FOR UPDATE;
--     IF NOT FOUND
--        OR p_verifier_digest IS NULL
--        OR NOT private.digests_equal(v_link.verifier_digest, p_verifier_digest)
--        OR v_link.status <> 'issued' THEN
--       RETURN pg_catalog.jsonb_build_object(
--         'ended', false, 'tenant_id', tenant_guard.current_tenant_id());
--     END IF;
--
--     UPDATE public.protected_action_links AS l
--        SET status = 'replaced',
--            ended_at = pg_catalog.now(),
--            sealed_credential = NULL,
--            seal_version = NULL
--      WHERE l.tenant_id = p_tenant_id
--        AND l.id = v_link.id;
--
--     RETURN pg_catalog.jsonb_build_object(
--       'ended', true, 'tenant_id', tenant_guard.current_tenant_id());
--   END;
--   $$;
--   RESET ROLE;
--   REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
--
--   -- 20261125050500, lines 138-148, its marks read from the catalog:
--   CREATE OR REPLACE FUNCTION private.account_claim_token_lifetime()
--   RETURNS INTERVAL
--   LANGUAGE sql
--   IMMUTABLE
--   PARALLEL UNSAFE
--   SECURITY INVOKER
--   SET search_path = ''
--   AS $$
--     SELECT INTERVAL '24 hours';
--   $$;
--   COMMENT ON FUNCTION private.account_claim_token_lifetime() IS
--     'How long a claim token stays valid (W5-R5): ADR-0025 leaves expiry to the producer.';
--
--   DO $down$
--   BEGIN
--     IF EXISTS (
--       SELECT 1 FROM public.email_send_logs AS l
--        WHERE l.purpose = 'auth_account_claim'
--     ) THEN
--       RETURN;
--     END IF;
--     ALTER TABLE public.email_send_logs
--       DROP CONSTRAINT email_send_logs_purpose_check,
--       DROP CONSTRAINT email_send_logs_gateway_record_check;
--     -- 20261215010000, lines 80-127:
--     ALTER TABLE public.email_send_logs
--       ADD CONSTRAINT email_send_logs_purpose_check
--         CHECK (purpose IS NULL OR purpose IN (
--           'receipt', 'updated_receipt', 'correction_notice', 'approval_notice',
--           'test_send', 'operator_notification',
--           'auth_recovery', 'auth_registration', 'auth_invitation',
--           'auth_address_change_current', 'auth_address_change_new',
--           'auth_address_changed'
--         )),
--       ADD CONSTRAINT email_send_logs_gateway_record_check
--         CHECK (
--           purpose IS NULL
--           OR (
--             source_kind IN (
--               'staged_gift', 'receipt_snapshot', 'operation_audit_event',
--               'correction_request', 'test_request', 'operator_notification',
--               'auth_request', 'address_change'
--             )
--             AND source_id IS NOT NULL
--             AND recipient_kind IN ('donor', 'profile', 'typed', 'login')
--             AND recipient_id IS NOT NULL
--             AND (recipient_kind = 'typed') = (purpose IN (
--               'test_send', 'auth_invitation', 'auth_address_change_new'
--             ))
--             AND (recipient_kind = 'login') = (purpose IN (
--               'auth_recovery', 'auth_registration',
--               'auth_address_change_current', 'auth_address_changed'
--             ))
--             AND (purpose = 'test_send') = (source_kind = 'test_request')
--             AND (purpose = 'operator_notification') = (source_kind = 'operator_notification')
--             AND (purpose <> 'operator_notification' OR recipient_kind = 'profile')
--             AND (purpose IN (
--               'auth_recovery', 'auth_registration', 'auth_invitation',
--               'auth_address_change_current', 'auth_address_change_new'
--             )) = (source_kind = 'auth_request')
--             AND (purpose = 'auth_address_changed') = (source_kind = 'address_change')
--             AND (purpose NOT IN (
--               'auth_recovery', 'auth_registration', 'auth_invitation',
--               'auth_address_change_current', 'auth_address_change_new',
--               'auth_address_changed'
--             ) OR staged_gift_id IS NULL)
--             AND pg_catalog.jsonb_typeof(consent) = 'object'
--             AND request_digest ~ '^[0-9a-f]{64}$'
--             AND (purpose NOT IN ('receipt', 'updated_receipt') OR staged_gift_id IS NOT NULL)
--             AND pg_catalog.strpos(metadata::TEXT, '@') = 0
--             AND pg_catalog.strpos(consent::TEXT, '@') = 0
--           )
--         );
--   END
--   $down$;
--   NOTIFY pgrst, 'reload schema';
--   COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

-- Replaces 1: a claim's token lives one hour.
CREATE OR REPLACE FUNCTION private.account_claim_token_lifetime()
RETURNS INTERVAL
LANGUAGE sql
IMMUTABLE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT INTERVAL '1 hour';
$$;
COMMENT ON FUNCTION private.account_claim_token_lifetime() IS
  'How long a claim token stays valid (W5-R5; WP5 claim B): one hour, the longest its protected link may live. ADR-0025 leaves expiry to the producer.';

-- Replaces 2: the claim's mail is a login record from an auth request.
ALTER TABLE public.email_send_logs
  DROP CONSTRAINT email_send_logs_purpose_check,
  DROP CONSTRAINT email_send_logs_gateway_record_check;

ALTER TABLE public.email_send_logs
  ADD CONSTRAINT email_send_logs_purpose_check
    CHECK (purpose IS NULL OR purpose IN (
      'receipt', 'updated_receipt', 'correction_notice', 'approval_notice',
      'test_send', 'operator_notification',
      'auth_recovery', 'auth_registration', 'auth_invitation',
      'auth_address_change_current', 'auth_address_change_new',
      'auth_address_changed', 'auth_account_claim'
    )),
  ADD CONSTRAINT email_send_logs_gateway_record_check
    CHECK (
      purpose IS NULL
      OR (
        source_kind IN (
          'staged_gift', 'receipt_snapshot', 'operation_audit_event',
          'correction_request', 'test_request', 'operator_notification',
          'auth_request', 'address_change'
        )
        AND source_id IS NOT NULL
        AND recipient_kind IN ('donor', 'profile', 'typed', 'login')
        AND recipient_id IS NOT NULL
        AND (recipient_kind = 'typed') = (purpose IN (
          'test_send', 'auth_invitation', 'auth_address_change_new'
        ))
        AND (recipient_kind = 'login') = (purpose IN (
          'auth_recovery', 'auth_registration',
          'auth_address_change_current', 'auth_address_changed',
          'auth_account_claim'
        ))
        AND (purpose = 'test_send') = (source_kind = 'test_request')
        AND (purpose = 'operator_notification') = (source_kind = 'operator_notification')
        AND (purpose <> 'operator_notification' OR recipient_kind = 'profile')
        AND (purpose IN (
          'auth_recovery', 'auth_registration', 'auth_invitation',
          'auth_address_change_current', 'auth_address_change_new',
          'auth_account_claim'
        )) = (source_kind = 'auth_request')
        AND (purpose = 'auth_address_changed') = (source_kind = 'address_change')
        AND (purpose NOT IN (
          'auth_recovery', 'auth_registration', 'auth_invitation',
          'auth_address_change_current', 'auth_address_change_new',
          'auth_address_changed', 'auth_account_claim'
        ) OR staged_gift_id IS NULL)
        AND pg_catalog.jsonb_typeof(consent) = 'object'
        AND request_digest ~ '^[0-9a-f]{64}$'
        AND (purpose NOT IN ('receipt', 'updated_receipt') OR staged_gift_id IS NOT NULL)
        AND pg_catalog.strpos(metadata::TEXT, '@') = 0
        AND pg_catalog.strpos(consent::TEXT, '@') = 0
      )
    );

-- Adds 1: the guard's issuer, as its owner.
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.issue_account_claim_link(
  p_tenant_id UUID,
  p_user_id UUID,
  p_selector TEXT,
  p_verifier_digest BYTEA,
  p_sealed_credential BYTEA,
  p_token_sha256 BYTEA
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_host TEXT;
  v_email TEXT;
  v_claim UUID;
  v_issue JSONB;
  v_expires TIMESTAMPTZ;
  v_epoch BIGINT;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_host := private.protected_link_host(p_tenant_id, 0, 'donor_account');
  SELECT c.id, c.email_normalized INTO v_claim, v_email
    FROM public.account_claim_requests AS c
   WHERE c.tenant_id = p_tenant_id
     AND c.requested_by = p_user_id
     AND c.status = 'pending'
     AND c.token_sha256 IS NULL
   ORDER BY c.created_at DESC, c.id DESC
   LIMIT 1
   FOR UPDATE;

  IF v_claim IS NULL
     OR v_host IS NULL
     OR p_selector IS NULL
     OR p_verifier_digest IS NULL
     OR p_sealed_credential IS NULL
     OR p_token_sha256 IS NULL
     OR v_email IS NULL
     OR private.login_confirmed_email(p_user_id) IS DISTINCT FROM v_email
     OR private.login_by_email(v_email) IS DISTINCT FROM p_user_id THEN
    RETURN pg_catalog.jsonb_build_object(
      'issued', false, 'tenant_id', tenant_guard.current_tenant_id());
  END IF;

  v_issue := tenant_guard.issue_account_claim_token(p_tenant_id, v_claim, p_token_sha256);
  IF (v_issue ->> 'issued') IS DISTINCT FROM 'true' THEN
    RETURN pg_catalog.jsonb_build_object(
      'issued', false, 'tenant_id', tenant_guard.current_tenant_id());
  END IF;

  IF pg_catalog.lower(pg_catalog.btrim(v_issue ->> 'email')) IS DISTINCT FROM v_email THEN
    RAISE EXCEPTION 'Issued token address differs from the locked claim.' USING ERRCODE = '23514';
  END IF;

  SELECT c.token_expires_at INTO v_expires
    FROM public.account_claim_requests AS c
   WHERE c.tenant_id = p_tenant_id
     AND c.id = v_claim;
  v_epoch := private.login_link_epoch(p_user_id);

  UPDATE public.protected_action_links AS l
     SET status = 'replaced',
         ended_at = pg_catalog.now(),
         sealed_credential = NULL,
         seal_version = NULL
   WHERE l.tenant_id = p_tenant_id
     AND l.kind = 'account_claim'
     AND (l.recipient_email_normalized = v_email OR l.recipient_user_id = p_user_id)
     AND l.status IN ('issued', 'redeemed', 'opened');

  INSERT INTO public.protected_action_links (
    id, tenant_id, kind, surface, host, name_generation, recipient_user_id,
    recipient_email_normalized, recipient_epoch, selector,
    verifier_digest_version, verifier_digest, seal_version, sealed_credential,
    expires_at, status
  ) VALUES (
    v_claim, p_tenant_id, 'account_claim', 'donor_account', v_host, 0, p_user_id,
    v_email, v_epoch, p_selector,
    1, p_verifier_digest, 1, p_sealed_credential,
    v_expires, 'issued'
  );

  RETURN pg_catalog.jsonb_build_object(
    'issued', true,
    'tenant_id', tenant_guard.current_tenant_id(),
    'host', v_host,
    'expires_at', v_expires,
    'email', v_email
  );
END;
$$;

COMMENT ON FUNCTION tenant_guard.issue_account_claim_link(UUID, UUID, TEXT, BYTEA, BYTEA, BYTEA) IS
  'Worker entry point (AL-2678; WP5 claim B): gives the login''s newest open claim in the organization its token through issue_account_claim_token and stores its protected link (kind account_claim, Core''s donor name, the login''s confirmed address and epoch, expiring with the token), ending the login''s earlier claim link there. Answers {issued, tenant_id, host, expires_at, email}; nothing when Core has no donor name, the login is not confirmed at its address, or no claim is open without a token.';

REVOKE ALL ON FUNCTION tenant_guard.issue_account_claim_link(UUID, UUID, TEXT, BYTEA, BYTEA, BYTEA)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.issue_account_claim_link(UUID, UUID, TEXT, BYTEA, BYTEA, BYTEA)
  TO service_role;

CREATE OR REPLACE FUNCTION tenant_guard.end_unsent_protected_link(
  p_tenant_id UUID,
  p_selector TEXT,
  p_verifier_digest BYTEA
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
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

  IF v_link.kind = 'account_claim' THEN
    UPDATE public.account_claim_requests AS c
       SET status = 'expired',
           resolved_at = pg_catalog.now(),
           updated_at = pg_catalog.now()
     WHERE c.tenant_id = p_tenant_id
       AND c.id = v_link.id
       AND c.requested_by = v_link.recipient_user_id
       AND c.status = 'pending'
       AND c.token_redeemed_at IS NULL;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'ended', true, 'tenant_id', tenant_guard.current_tenant_id());
END;
$$;

-- Replaces 3: the token step's comment.
COMMENT ON FUNCTION tenant_guard.issue_account_claim_token(UUID, UUID, BYTEA) IS
  'Worker command (AL-2678; WP5 claim A, claim B): sets the digest and one-hour expiry of an open claim''s token, storing the donor''s address and its revision, and returns the address the mail step sends it to; nothing for a requester who is an operator, deleted or no longer confirmed at the claim''s address, a donor whose address moved or is unproven, or a record another login gave to or is giving to under that address.';

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- Adds 2: the service_role wrapper, reading the organization from the Site.
CREATE FUNCTION public.issue_account_claim_link(
  p_site_id UUID,
  p_user_id UUID,
  p_selector TEXT,
  p_verifier_digest BYTEA,
  p_sealed_credential BYTEA,
  p_token_sha256 BYTEA
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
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
  RETURN tenant_guard.issue_account_claim_link(
    v_tenant, p_user_id, p_selector, p_verifier_digest, p_sealed_credential,
    p_token_sha256
  );
END;
$$;

COMMENT ON FUNCTION public.issue_account_claim_link(UUID, UUID, TEXT, BYTEA, BYTEA, BYTEA) IS
  'Wrapper of tenant_guard.issue_account_claim_link for the service key (AL-2678; WP5 claim B): reads the organization from the stored Site and issues nothing for an unknown Site.';

ALTER FUNCTION public.issue_account_claim_link(UUID, UUID, TEXT, BYTEA, BYTEA, BYTEA) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.issue_account_claim_link(UUID, UUID, TEXT, BYTEA, BYTEA, BYTEA)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.issue_account_claim_link(UUID, UUID, TEXT, BYTEA, BYTEA, BYTEA)
  TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
