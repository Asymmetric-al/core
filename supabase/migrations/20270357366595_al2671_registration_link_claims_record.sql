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
-- tenant_guard.issue_account_claim_token.
--
-- public.issue_account_claim_after_link reads the organization from the stored link,
-- never from the caller.
--
-- Expand only: two new functions, nothing replaced, no table touched. The running
-- release does not call them.
--
-- Recovery. This file runs in one transaction. A second run fails because the
-- functions exist and changes nothing. This read-only check is true only once this
-- file has committed:
-- Check begins
-- SELECT pg_catalog.to_regprocedure('tenant_guard.issue_account_claim_after_link(uuid,text,bytea,bigint,uuid,bytea)') IS NOT NULL
--    AND pg_catalog.to_regprocedure('public.issue_account_claim_after_link(text,bytea,bigint,uuid,bytea)') IS NOT NULL AS committed;
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing".
--
-- Grants: docs/security/function-execute-grants/al-2671-fr114-registration-link-claim.md.
-- Down: the matching rollback_ file of the same name.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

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

  RETURN pg_catalog.jsonb_build_object(
    'issued',
    (tenant_guard.issue_account_claim_token(p_tenant_id, v_claim, p_token_sha256) ->> 'issued')
      IS NOT DISTINCT FROM 'true',
    'tenant_id', tenant_guard.current_tenant_id()
  );
END;
$$;

COMMENT ON FUNCTION tenant_guard.issue_account_claim_after_link(UUID, TEXT, BYTEA, BIGINT, UUID, BYTEA) IS
  'Gives the pending claim of a login its one-time token in place of a mailed claim link, when the same login holds an open protected link of an allowed kind to the same address (AL-2671 FR-114).';
REVOKE ALL ON FUNCTION tenant_guard.issue_account_claim_after_link(UUID, TEXT, BYTEA, BIGINT, UUID, BYTEA)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.issue_account_claim_after_link(UUID, TEXT, BYTEA, BIGINT, UUID, BYTEA)
  TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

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

NOTIFY pgrst, 'reload schema';

COMMIT;
