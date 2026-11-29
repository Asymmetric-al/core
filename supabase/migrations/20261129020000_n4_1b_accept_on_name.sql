-- AL-2671 (N4 1b, "sign-in leftovers"; issue 2877 item 1, with issue 2835
-- items 3, 6 and 11; ADR 0015 decision 18). An invitation is accepted only on
-- its own organization's name.
--
-- 1. private.accepted_invitation_answer(selector, verifier, login): a
--    postgres-owned definer with an empty search path, EXECUTE for
--    tenant_guard only. For an invitation the same login has already
--    accepted, after the same constant-time verifier check as
--    private.resolve_invitation_for_caller, it answers that acceptance as it
--    was answered: the invitation's fields and the membership, revived flag
--    and worker its audit row recorded, while what it granted still stands:
--    that membership active and not revoked, the organization active, and
--    for a worker invitation the login still tied to that worker (its row
--    names the login and their account link exists). Anything else answers
--    NULL. It takes no lock and writes nothing.
-- 2. tenant_guard.accept_membership_invitation: its text from
--    20261127090300 with four changes.
--    a. When the request names an organization (x-asym-tenant, which the
--       accept route sends with the switch on: the name's), an invitation of
--       another organization is refused (42501, the one answer for an invalid
--       invitation) before the tenant is entered, any row locked or anything
--       written. A request naming none (the switch off) is accepted as
--       before.
--    b. A retry by the login that accepted, whose first answer was lost, is
--       answered as the first, through item 1, under the same name rule; so
--       is one that overlapped the first: after the invitation's locked
--       read, an invitation no longer issued asks item 1 before it refuses.
--    c. An invitation naming a Party reads the Party and refuses any
--       isolation level but READ COMMITTED (25001) before it locks the
--       organization's row (issue 2835 item 11: at REPEATABLE READ the lock
--       answered 40001 first).
--    d. A login already holding the active plain missionary membership a
--       worker invitation grants is tied to the worker and keeps that one
--       membership (revived false); a plain invitation still refuses it
--       (23505) before any write (issue 2835 item 6, decided: the
--       invitation's purpose is the worker's login, and
--       private.accept_worker_invitation's 55006 and 21000 still refuse a
--       worker with a login and a login tied elsewhere).
--    Owner, grants, two-argument signature and the one answer for an invalid
--    invitation unchanged; its reviewed digest in
--    scripts/verify/command-entry-boundaries.mjs moves (D-18).
--
-- tenant_guard gains EXECUTE on item 1 only (GUARD_REACH, D-18).
--
-- Locks at migration time: object locks on the replaced function only.
-- lock_timeout stops a run rather than queue it.
--
-- What the running build does: nothing sends x-asym-tenant to acceptance
-- yet, so every acceptance it makes is answered as before, except that a
-- retry it sends after a lost answer now succeeds while the acceptance still
-- stands, and a worker invitation accepted by a login that already holds the
-- active missionary membership it grants now ties that login to the worker
-- instead of answering 23505.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the
-- next run at CREATE FUNCTION private.accepted_invitation_answer (42723),
-- rolling back. This file has committed when this read-only check returns
-- true (false before it, never an error):
-- Check begins
--   SELECT pg_catalog.to_regprocedure('private.accepted_invitation_answer(text,text,uuid)') IS NOT NULL AS committed;
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261129020000.
--
-- Down (after the build that sends x-asym-tenant to acceptance is rolled
-- back; one transaction): the acceptance's text and comment from
-- 20261127090300 replaced as its owner; item 1 dropped; then restore the
-- acceptance's reviewed digest. Acceptances written stay.
-- Down begins
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
--   SET LOCAL ROLE tenant_guard;
--   CREATE OR REPLACE FUNCTION tenant_guard.accept_membership_invitation(
--   \lines 446-692 of 20261127090300_wp5_rest2b_worker_invitations.sql
--   RESET ROLE;
--   REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
--   DROP FUNCTION private.accepted_invitation_answer(TEXT, TEXT, UUID);
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.accepted_invitation_answer(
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
             AND m.revoked_at IS NULL)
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
  'while the membership it names is active and not revoked, the organization is active and, for a worker invitation, the login '
  'is still tied to that worker; NULL for anything else. No lock, no write.';

ALTER FUNCTION private.accepted_invitation_answer(TEXT, TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accepted_invitation_answer(TEXT, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accepted_invitation_answer(TEXT, TEXT, UUID) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.accept_membership_invitation(
  p_selector TEXT,
  p_verifier TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor UUID;
  v_name_tenant UUID;
  v_match RECORD;
  v_prior JSONB;
  v_tenant_status TEXT;
  v_party UUID;
  v_worker UUID;
  v_inv RECORD;
  v_existing RECORD;
  v_other_op RECORD;
  v_membership_id UUID;
  v_revived BOOLEAN;
  v_now TIMESTAMPTZ;
BEGIN
  v_actor := tenant_guard.caller_id();
  IF v_actor IS NULL OR private.is_platform_operator(v_actor) THEN
    RAISE EXCEPTION 'Invitation is invalid or no longer available'
      USING ERRCODE = '42501';
  END IF;

  BEGIN
    v_name_tenant := authz.request_tenant_id();
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'Invitation is invalid or no longer available'
      USING ERRCODE = '42501';
  END;

  SELECT r.invitation_id, r.tenant_id
    INTO v_match
    FROM private.resolve_invitation_for_caller(p_selector, p_verifier, v_actor) AS r;

  IF NOT FOUND OR v_match.invitation_id IS NULL OR v_match.tenant_id IS NULL THEN
    v_prior := private.accepted_invitation_answer(p_selector, p_verifier, v_actor);
    IF v_prior IS NULL
       OR (v_name_tenant IS NOT NULL AND (v_prior ->> 'tenant_id')::UUID <> v_name_tenant) THEN
      RAISE EXCEPTION 'Invitation is invalid or no longer available'
        USING ERRCODE = '42501';
    END IF;
    RETURN v_prior;
  END IF;

  IF v_name_tenant IS NOT NULL AND v_match.tenant_id <> v_name_tenant THEN
    RAISE EXCEPTION 'Invitation is invalid or no longer available'
      USING ERRCODE = '42501';
  END IF;

  PERFORM tenant_guard.enter(v_match.tenant_id);

  SELECT i.party_id
    INTO v_party
    FROM public.membership_invitations AS i
   WHERE i.tenant_id = v_match.tenant_id
     AND i.id = v_match.invitation_id;

  IF v_party IS NOT NULL
     AND (pg_catalog.current_setting('transaction_isolation') = 'read committed') IS NOT TRUE THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'A worker invitation is accepted only at READ COMMITTED.';
  END IF;

  v_tenant_status := private.lock_tenant(v_match.tenant_id);
  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'This organization is not currently active and cannot accept invitations'
      USING ERRCODE = '55000';
  END IF;

  IF v_party IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('donor_party_writer'),
      pg_catalog.hashtext(v_match.tenant_id::TEXT || ':' || v_actor::TEXT)
    );
  END IF;

  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.tenant_id = v_match.tenant_id
      AND m.user_id = v_actor
    ORDER BY m.id
      FOR UPDATE;

  SELECT
    i.id,
    i.role,
    i.staff_role,
    i.is_tenant_admin,
    i.purpose,
    i.delivery_mode,
    i.invited_by,
    i.status,
    i.expires_at
  INTO v_inv
  FROM public.membership_invitations AS i
  WHERE i.tenant_id = v_match.tenant_id
    AND i.id = v_match.invitation_id
    FOR UPDATE;

  IF FOUND AND v_inv.status <> 'issued' THEN
    v_prior := private.accepted_invitation_answer(p_selector, p_verifier, v_actor);
    IF v_prior IS NOT NULL AND (v_prior ->> 'tenant_id')::UUID = v_match.tenant_id THEN
      RETURN v_prior;
    END IF;
  END IF;

  IF NOT FOUND
     OR v_inv.status <> 'issued'
     OR v_inv.expires_at <= pg_catalog.now()
     OR (v_inv.invited_by IS NOT NULL AND v_inv.invited_by = v_actor)
     OR private.is_platform_operator(v_actor) THEN
    RAISE EXCEPTION 'Invitation is invalid or no longer available'
      USING ERRCODE = '42501';
  END IF;

  SELECT m.id, m.is_active, m.revoked_at
    INTO v_existing
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_match.tenant_id
     AND m.user_id = v_actor
     AND m.role = v_inv.role
     AND m.staff_role IS NOT DISTINCT FROM v_inv.staff_role;

  IF FOUND AND v_party IS NULL AND v_existing.is_active AND v_existing.revoked_at IS NULL THEN
    RAISE EXCEPTION 'You already hold this active membership in this organization'
      USING ERRCODE = '23505';
  END IF;

  IF v_party IS NOT NULL THEN
    v_worker := private.accept_worker_invitation(v_match.tenant_id, v_party, v_actor);
  END IF;

  v_now := pg_catalog.clock_timestamp();

  IF v_existing.id IS NOT NULL AND v_existing.is_active AND v_existing.revoked_at IS NULL THEN
    v_membership_id := v_existing.id;
    v_revived := false;
  ELSIF v_existing.id IS NOT NULL THEN
    UPDATE authz.memberships AS m
       SET is_active = true,
           is_tenant_admin = v_inv.is_tenant_admin,
           granted_by = v_inv.invited_by,
           updated_at = v_now
     WHERE m.tenant_id = v_match.tenant_id
       AND m.id = v_existing.id;

    v_membership_id := v_existing.id;
    v_revived := true;
  ELSE
    INSERT INTO authz.memberships (
      user_id,
      tenant_id,
      role,
      staff_role,
      is_tenant_admin,
      is_active,
      granted_by,
      updated_at
    )
    VALUES (
      v_actor,
      v_match.tenant_id,
      v_inv.role,
      v_inv.staff_role,
      v_inv.is_tenant_admin,
      true,
      v_inv.invited_by,
      v_now
    )
    RETURNING id INTO v_membership_id;

    v_revived := false;
  END IF;

  UPDATE public.membership_invitations AS i
     SET status = 'accepted',
         accepted_at = v_now,
         accepted_by = v_actor,
         updated_at = v_now
   WHERE i.tenant_id = v_match.tenant_id
     AND i.id = v_inv.id;

  IF v_inv.is_tenant_admin THEN
    FOR v_other_op IN
      SELECT i.id, i.email_normalized, i.staff_role
        FROM public.membership_invitations AS i
       WHERE i.tenant_id = v_match.tenant_id
         AND i.purpose = 'operator_admin_invite'
         AND i.status = 'issued'
         AND i.id <> v_inv.id
       ORDER BY i.id
         FOR UPDATE OF i
    LOOP
      UPDATE public.membership_invitations AS i
         SET status = 'revoked',
             revoked_at = v_now,
             revoked_by = v_actor,
             updated_at = v_now
       WHERE i.tenant_id = v_match.tenant_id
         AND i.id = v_other_op.id;

      INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
      VALUES (
        v_match.tenant_id,
        v_actor,
        'membership_invitation_revoked',
        'membership_invitation',
        v_other_op.id::TEXT,
        pg_catalog.jsonb_build_object(
          'reason', 'Superseded when tenant administrator membership was accepted',
          'invitation_id', v_other_op.id,
          'superseded_by_invitation_id', v_inv.id,
          'email', v_other_op.email_normalized,
          'role', 'staff',
          'staff_role', v_other_op.staff_role::TEXT,
          'is_tenant_admin', true,
          'purpose', 'operator_admin_invite',
          'revoked_at', v_now
        )
      );
    END LOOP;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_match.tenant_id,
    v_actor,
    'membership_invitation_accepted',
    'membership',
    v_membership_id::TEXT,
    pg_catalog.jsonb_build_object(
      'invitation_id', v_inv.id,
      'purpose', v_inv.purpose,
      'delivery_mode', v_inv.delivery_mode,
      'membership_id', v_membership_id,
      'revived', v_revived,
      'role', v_inv.role::TEXT,
      'staff_role', v_inv.staff_role::TEXT,
      'is_tenant_admin', v_inv.is_tenant_admin,
      'invited_by', v_inv.invited_by
    ) || CASE
      WHEN v_party IS NULL THEN '{}'::JSONB
      ELSE pg_catalog.jsonb_build_object('party_id', v_party, 'worker_id', v_worker)
    END
  );

  RETURN pg_catalog.jsonb_build_object(
    'invitation_id', v_inv.id,
    'tenant_id', tenant_guard.current_tenant_id(),
    'membership_id', v_membership_id,
    'user_id', v_actor,
    'role', v_inv.role::TEXT,
    'staff_role', v_inv.staff_role::TEXT,
    'is_tenant_admin', v_inv.is_tenant_admin,
    'revived', v_revived,
    'accepted_at', v_now
  ) || CASE
    WHEN v_party IS NULL THEN '{}'::JSONB
    ELSE pg_catalog.jsonb_build_object('party_id', v_party, 'assignment_id', v_worker)
  END;
END;
$$;
COMMENT ON FUNCTION tenant_guard.accept_membership_invitation(TEXT, TEXT) IS
  'Pre-membership human command (plan 5.4 line 260, AL-2676 WP3c, R1, R14, R15, F1, F2, F3; AL-2678 WP5 rest part B, invariant 11; AL-2671 N4 1b): '
  'refuses platform operators and issuer self-acceptance, verifies selector, verifier digest, '
  'live status, expiry, and caller confirmed email before entering the tenant or locking any row; '
  'when the request names an organization (x-asym-tenant: the verified name''s, with the switch on) refuses another organization''s invitation (42501) before entering it; '
  'answers a retry by the login that accepted as the first (private.accepted_invitation_answer), also one that overlapped the first; '
  'revives revoked same-role rows cleanly. An invitation that names a worker''s Party is accepted only at READ COMMITTED (25001, checked before the organization''s row is locked), '
  'under the donor writer''s lock taken after the organization''s row and before the caller''s memberships, and ties the login to that worker '
  'through private.accept_worker_invitation (login set where NULL, account link ''invitation''), refusing a worker with a login (55006) '
  'and a login tied to another Party there (21000), and keeping an active same-role membership the login already holds; its answer adds party_id and assignment_id.';

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
