-- AL-2671 (N4 2a; issue 2877 item 13): a retry of an acceptance is answered as
-- the first only while the grant it reports is unchanged.
--
-- private.accepted_invitation_answer (20261129020000, N4 1b) answers a retry by
-- the login that accepted with that acceptance's answer while what it granted
-- still stands. This file replaces its text with one change: the membership it
-- names must also still hold the role, staff sub-role and administrator flag
-- the invitation granted, which are what the answer reports; where any of them
-- differs it answers NULL, so both of the acceptance's retry paths answer the
-- one refusal (42501). Owner, search path, volatility, signature, grants
-- (EXECUTE for tenant_guard only) and every other condition are unchanged.
-- tenant_guard.accept_membership_invitation is not replaced: its reviewed
-- digest does not move.
--
-- Locks: CREATE OR REPLACE takes the replaced function's object lock; no lock
-- on an application table. lock_timeout stops a run rather than queue it.
--
-- What the running build does: nothing changes for a first acceptance; a retry
-- after a staff member changed the accepted membership's role, sub-role or
-- administrator flag is refused instead of answered with the old grant.
--
-- Recovery. Re-running this file replaces the function again and is harmless.
-- It has committed when this read-only check returns true:
-- Check begins
--   SELECT pg_catalog.strpos(p.prosrc, 'm.is_tenant_admin = v_inv.is_tenant_admin') > 0 AS committed
--     FROM pg_catalog.pg_proc AS p
--    WHERE p.oid = pg_catalog.to_regprocedure('private.accepted_invitation_answer(text,text,uuid)');
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261129050100.
--
-- Down (one transaction): CREATE OR REPLACE the function, its COMMENT and owner, with
-- lines 87-224 of 20261129020000_n4_1b_accept_on_name.sql, the word OR added
-- after CREATE; then NOTIFY pgrst, 'reload schema'.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.accepted_invitation_answer(
  p_selector TEXT,
  p_verifier TEXT,
  p_caller_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_inv RECORD;
  v_found BOOLEAN;
  v_expected BYTEA;
  v_stored BYTEA;
  v_diff INTEGER;
  v_idx INTEGER;
  v_details JSONB;
BEGIN
  IF p_selector IS NULL
     OR p_verifier IS NULL
     OR p_caller_id IS NULL
     OR pg_catalog.btrim(p_selector) = ''
     OR pg_catalog.btrim(p_verifier) = '' THEN
    RETURN NULL;
  END IF;

  SELECT
    i.id,
    i.tenant_id,
    i.role,
    i.staff_role,
    i.is_tenant_admin,
    i.party_id,
    i.verifier_digest_version,
    i.verifier_digest,
    i.status,
    i.accepted_at,
    i.accepted_by
  INTO v_inv
  FROM public.membership_invitations AS i
  WHERE i.selector = p_selector;

  v_found := FOUND;

  v_expected := pg_catalog.sha256(
    pg_catalog.convert_to(
      'asym-membership-invitation:v1:' || p_selector || ':' || p_verifier,
      'UTF8'
    )
  );

  IF v_found AND pg_catalog.octet_length(v_inv.verifier_digest) = 32 THEN
    v_stored := v_inv.verifier_digest;
  ELSE
    v_stored := pg_catalog.decode(pg_catalog.repeat('00', 32), 'hex');
  END IF;

  v_diff := 0;
  FOR v_idx IN 0..31 LOOP
    v_diff := v_diff | (
      pg_catalog.get_byte(v_stored, v_idx)
      # pg_catalog.get_byte(v_expected, v_idx)
    );
  END LOOP;

  IF NOT v_found
     OR v_inv.verifier_digest_version <> 1
     OR v_diff <> 0
     OR v_inv.status <> 'accepted'
     OR v_inv.accepted_by IS DISTINCT FROM p_caller_id THEN
    RETURN NULL;
  END IF;

  SELECT a.details
    INTO v_details
    FROM public.audit_logs AS a
   WHERE a.tenant_id = v_inv.tenant_id
     AND a.action = 'membership_invitation_accepted'
     AND a.user_id = p_caller_id
     AND a.details ->> 'invitation_id' = v_inv.id::TEXT
   ORDER BY a.created_at DESC, a.id DESC
   LIMIT 1;

  IF v_details IS NULL
     OR NOT EXISTS (
          SELECT 1 FROM public.tenants AS t
           WHERE t.id = v_inv.tenant_id AND t.status = 'active')
     OR NOT EXISTS (
          SELECT 1 FROM authz.memberships AS m
           WHERE m.tenant_id = v_inv.tenant_id
             AND m.id = (v_details ->> 'membership_id')::UUID
             AND m.user_id = p_caller_id
             AND m.is_active
             AND m.revoked_at IS NULL
             AND m.role = v_inv.role
             AND m.staff_role IS NOT DISTINCT FROM v_inv.staff_role
             AND m.is_tenant_admin = v_inv.is_tenant_admin)
     OR (v_inv.party_id IS NOT NULL AND NOT (
          EXISTS (
            SELECT 1 FROM public.missionaries AS w
             WHERE w.tenant_id = v_inv.tenant_id
               AND w.id = (v_details ->> 'worker_id')::UUID
               AND w.party_id = v_inv.party_id
               AND w.profile_id = p_caller_id)
          AND EXISTS (
            SELECT 1 FROM public.account_links AS al
             WHERE al.tenant_id = v_inv.tenant_id
               AND al.party_id = v_inv.party_id
               AND al.user_id = p_caller_id))) THEN
    RETURN NULL;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'invitation_id', v_inv.id,
    'tenant_id', v_inv.tenant_id,
    'membership_id', v_details -> 'membership_id',
    'user_id', p_caller_id,
    'role', v_inv.role::TEXT,
    'staff_role', v_inv.staff_role::TEXT,
    'is_tenant_admin', v_inv.is_tenant_admin,
    'revived', v_details -> 'revived',
    'accepted_at', v_inv.accepted_at
  ) || CASE
    WHEN v_inv.party_id IS NULL THEN '{}'::JSONB
    ELSE pg_catalog.jsonb_build_object(
      'party_id', v_inv.party_id,
      'assignment_id', v_details -> 'worker_id'
    )
  END;
END;
$$;

COMMENT ON FUNCTION private.accepted_invitation_answer(TEXT, TEXT, UUID) IS
  'Retry reader for accept_membership_invitation (AL-2671 N4 1b; issue 2835 item 3). For an invitation the same login accepted, '
  'after the constant-time verifier check, answers that acceptance as it was answered, from the invitation and its audit row, '
  'while the membership it names is active and not revoked and still holds the role, staff sub-role and administrator flag the '
  'invitation granted (AL-2671 N4 2a, issue 2877 item 13), the organization is active and, for a worker invitation, the login '
  'is still tied to that worker; NULL for anything else. No lock, no write.';

ALTER FUNCTION private.accepted_invitation_answer(TEXT, TEXT, UUID) OWNER TO postgres;

COMMIT;

NOTIFY pgrst, 'reload schema';
