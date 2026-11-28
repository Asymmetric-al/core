-- AL-2678 (WP5 rest, part C; ruling 3's second condition and ruling 4 of
-- 28 November). The commands that write a worker's rows place a caller
-- exactly as the workspace's resolver (20261127120000) does, so no writer
-- leaves a row with no key, or with another worker's key, for a caller it
-- can place, and a caller the workspace cannot place is refused with the
-- hint the routes answer 409 WORKER_RECORD_NOT_SET_UP.
--
-- 1. tenant_guard.own_ministry (20261127070000), the worker of
--    submit_ministry_update and withdraw_own_ministry_update: its text with
--    two conditions added to the link's worker row, that its login is the
--    caller's and that the login holds no other worker row in the
--    organization, and its refusal marked HINT 'worker_record_not_set_up'.
--    Before, a caller whose link named another login's worker row submitted
--    updates into that worker's book (the inventory's state 5).
-- 2. tenant_guard.add_partner (20261127060100): its text with the same two
--    conditions in place of "the worker row has a login", and its three
--    placement refusals marked with the same hint. Before, state 5 added a
--    partner into the other worker's book and state 6 (a login holding two
--    worker rows) added one with no key.
-- 3. Both take the key lock (ministry_assignment_key, organization:caller)
--    before they read the placement; own_ministry becomes VOLATILE so its
--    read comes after the lock. Every write of a worker row of that login
--    (a re-link, a second row, a delete) takes that lock for its old and new
--    login (20261127060200), so it either commits first and the placement
--    read sees it (refused, nothing written) or waits until the command
--    commits: at commit the row's key is the placed worker's and the caller
--    is still its login (fix round C1). Before, a re-link committing between
--    the placement and the insert left the row with no key or another
--    worker's and the command answered success.
--
-- Signatures, owners, grants and answers to a placed caller are unchanged
-- (own_ministry stays postgres's, add_partner tenant_guard's). Their
-- reviewed digests move (D-18).
--
-- Locks at migration time: object locks on the two functions; no table
-- lock. lock_timeout stops a run rather than queue it.
--
-- What the running build does: a placed missionary's partner, update and
-- withdrawal are answered as before; an unplaced caller is refused as
-- before (states 1, 2 and 4) or newly (states 5 and 6), with 42501 either
-- way, which the running build answers 403.
--
-- Recovery. Both statements are CREATE OR REPLACE and run again unchanged.
-- This file has committed when this read-only check returns true (false
-- before it, never an error):
-- Check begins
--   SELECT pg_catalog.strpos(pg_catalog.pg_get_functiondef('tenant_guard.own_ministry(tenant_guard.command_context)'::pg_catalog.regprocedure), 'worker_record_not_set_up') > 0 AS committed;
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261127120100.
--
-- Down (after the build that answers the hint is rolled back; one
-- transaction): both functions' texts from the files named above, and
-- own_ministry's comment removed (it had none).
-- Down begins
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   CREATE OR REPLACE FUNCTION tenant_guard.own_ministry(p_ctx tenant_guard.command_context)
--   \lines 638-661 of 20261127070000_wp7_1_review.sql
--   COMMENT ON FUNCTION tenant_guard.own_ministry(tenant_guard.command_context) IS NULL;
--   GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
--   SET LOCAL ROLE tenant_guard;
--   \lines 100-345 of 20261127060100_wp5_rest2_add_partner_digest.sql
--   RESET ROLE;
--   REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. The worker of the ministry-update commands.
CREATE OR REPLACE FUNCTION tenant_guard.own_ministry(p_ctx tenant_guard.command_context)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_ministry UUID;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('ministry_assignment_key'),
    pg_catalog.hashtext(p_ctx.tenant_id::TEXT || ':' || p_ctx.actor_id::TEXT)
  );
  SELECT worker.id
    INTO v_ministry
    FROM public.missionaries AS worker
    JOIN public.account_links AS link
      ON link.tenant_id = worker.tenant_id
     AND link.party_id = worker.party_id
   WHERE worker.tenant_id = p_ctx.tenant_id
     AND link.user_id = p_ctx.actor_id
     AND worker.profile_id = p_ctx.actor_id
     AND NOT EXISTS (
       SELECT 1
         FROM public.missionaries AS other
        WHERE other.tenant_id = worker.tenant_id
          AND other.profile_id = worker.profile_id
          AND other.id <> worker.id
     );
  IF v_ministry IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: the caller has no ministry in this tenant'
      USING ERRCODE = '42501', HINT = 'worker_record_not_set_up';
  END IF;
  RETURN v_ministry;
END;
$$;
COMMENT ON FUNCTION tenant_guard.own_ministry(tenant_guard.command_context) IS
  'The caller''s worker row for the ministry-update commands (AL-2680; AL-2678, WP5 rest part C): first takes the key lock (ministry_assignment_key, organization:caller) that every write of a worker row of that login takes, then answers the row their account link''s Party holds, only when its login is the caller''s and that login holds no other worker row in the organization; else 42501, hint worker_record_not_set_up. VOLATILE, so the placement is read after the lock and holds to commit.';

-- 2. Add Partner, replaced as its owner, which holds CREATE on its schema
-- only for this.
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE OR REPLACE FUNCTION tenant_guard.add_partner(
  p_tenant_id UUID,
  p_idempotency_key UUID,
  p_name TEXT,
  p_phone TEXT,
  p_type TEXT,
  p_frequency TEXT,
  p_location TEXT,
  p_request_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_status TEXT;
  v_live BOOLEAN;
  v_capable BOOLEAN;
  v_link_party UUID;
  v_workers INTEGER;
  v_worker_login UUID;
  v_key TEXT;
  v_name TEXT;
  v_phone TEXT;
  v_location TEXT;
  v_payload JSONB;
  v_digest JSONB;
  v_log_id UUID;
  v_log_action TEXT;
  v_log_actor UUID;
  v_log_payload JSONB;
  v_log_result JSONB;
  v_party_id UUID;
  v_donor_id UUID;
  v_constraint TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'partners.add');

  IF v_ctx.role IS DISTINCT FROM 'missionary' THEN
    RAISE EXCEPTION 'tenant_guard: only a missionary assignment adds a partner'
      USING ERRCODE = '42501';
  END IF;

  v_key := p_idempotency_key::TEXT;
  v_name := private.normalize_safety_text(p_name);
  v_phone := private.normalize_safety_text(p_phone);
  v_location := private.normalize_safety_text(p_location);

  IF v_key IS NULL
     OR COALESCE(pg_catalog.char_length(v_name), 0) NOT BETWEEN 2 AND 200
     OR COALESCE(pg_catalog.char_length(v_location), 0) NOT BETWEEN 2 AND 200
     OR COALESCE(pg_catalog.char_length(v_phone), 0) > 50
     OR p_type IS NULL
     OR p_type NOT IN ('Individual', 'Organization', 'Church')
     OR p_frequency IS NULL
     OR p_frequency NOT IN ('Monthly', 'One-Time', 'Annually', 'Irregular') THEN
    RAISE EXCEPTION 'tenant_guard: the partner is not valid'
      USING ERRCODE = '22023';
  END IF;

  v_payload := pg_catalog.jsonb_build_object(
    'name', v_name,
    'phone', v_phone,
    'type', p_type,
    'frequency', p_frequency,
    'location', v_location
  );
  v_digest := pg_catalog.jsonb_build_object(
    'sha256',
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_payload::TEXT, 'UTF8')), 'hex')
  );

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('add_partner'),
    pg_catalog.hashtext(v_ctx.tenant_id::TEXT || ':' || v_key)
  );

  v_status := private.share_lock_tenant(v_ctx.tenant_id);

  IF v_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'tenant_guard: the organization is not active'
      USING ERRCODE = '42501';
  END IF;

  SELECT true
    INTO v_live
    FROM authz.memberships AS m
   WHERE m.id = v_ctx.assignment_id
     AND m.user_id = v_ctx.actor_id
     AND m.tenant_id = v_ctx.tenant_id
     AND m.role = 'missionary'
     AND m.is_active
     AND m.revoked_at IS NULL
     FOR SHARE;

  IF v_live IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment is no longer a live missionary assignment of the caller in this tenant'
      USING ERRCODE = '42501';
  END IF;

  v_capable := 'partners.add' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

  IF v_capable IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment no longer holds partners.add'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('ministry_assignment_key'),
    pg_catalog.hashtext(v_ctx.tenant_id::TEXT || ':' || v_ctx.actor_id::TEXT)
  );

  SELECT al.party_id
    INTO v_link_party
    FROM public.account_links AS al
   WHERE al.tenant_id = v_ctx.tenant_id
     AND al.user_id = v_ctx.actor_id;

  SELECT pg_catalog.count(*)::INTEGER
    INTO v_workers
    FROM public.missionaries AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.party_id = v_link_party;

  IF v_link_party IS NULL OR v_workers <> 1 THEN
    RAISE EXCEPTION 'tenant_guard: the caller has no single worker row in this tenant through their account link'
      USING ERRCODE = '42501', HINT = 'worker_record_not_set_up';
  END IF;

  SELECT m.profile_id
    INTO v_worker_login
    FROM public.missionaries AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.party_id = v_link_party;

  -- The workspace's placement (AL-2678, WP5 rest part C, ruling 4): the
  -- worker row's login is the caller's, and that login holds no other
  -- worker row here, so the partner's key is the caller's worker.
  IF v_worker_login IS DISTINCT FROM v_ctx.actor_id
     OR (
       SELECT pg_catalog.count(*)
         FROM public.missionaries AS m
        WHERE m.tenant_id = v_ctx.tenant_id
          AND m.profile_id = v_worker_login
     ) <> 1 THEN
    RAISE EXCEPTION 'tenant_guard: the caller''s sign-in is not the login of their worker row alone'
      USING ERRCODE = '42501', HINT = 'worker_record_not_set_up';
  END IF;

  SELECT l.id, l.action, l.actor_user_id, l.command_payload, l.result_summary
    INTO v_log_id, v_log_action, v_log_actor, v_log_payload, v_log_result
    FROM public.crm_command_logs AS l
   WHERE l.tenant_id = v_ctx.tenant_id
     AND l.idempotency_key = v_key;

  IF v_log_id IS NOT NULL THEN
    IF v_log_action IS DISTINCT FROM 'missionary.partner.create'
       OR v_log_actor IS DISTINCT FROM v_ctx.actor_id
       OR v_log_payload IS DISTINCT FROM v_digest THEN
      RAISE EXCEPTION 'tenant_guard: this submission key was used for another partner'
        USING ERRCODE = '23505', HINT = 'add_partner_key';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'donorId', v_log_result ->> 'donorId',
      'partyId', v_log_result ->> 'partyId',
      'commandLogId', v_log_id,
      'duplicate', true
    );
  END IF;

  v_party_id := public.donor_party_for_insert(v_ctx.tenant_id, NULL, v_name, NULL);

  BEGIN
    INSERT INTO public.donors (
      tenant_id,
      party_id,
      missionary_id,
      name,
      phone,
      preferred_contact,
      type,
      frequency,
      location,
      status,
      total_given,
      last_gift_amount,
      score,
      giving_preferences
    )
    VALUES (
      v_ctx.tenant_id,
      v_party_id,
      v_worker_login,
      v_name,
      v_phone,
      CASE WHEN v_phone IS NOT NULL THEN 'phone' END,
      p_type,
      p_frequency,
      v_location,
      'Active',
      0,
      0,
      70,
      '{"defaultAnonymousToRecipient": false}'::jsonb
    )
    RETURNING id INTO v_donor_id;

    INSERT INTO public.crm_command_logs (
      tenant_id,
      actor_user_id,
      actor_profile_id,
      request_id,
      action,
      resource_type,
      resource_id,
      idempotency_key,
      status,
      command_payload,
      result_summary
    )
    VALUES (
      v_ctx.tenant_id,
      v_ctx.actor_id,
      private.caller_profile_id(),
      p_request_id::TEXT,
      'missionary.partner.create',
      'donor',
      v_donor_id::TEXT,
      v_key,
      'succeeded',
      v_digest,
      pg_catalog.jsonb_build_object('donorId', v_donor_id, 'partyId', v_party_id)
    )
    RETURNING id INTO v_log_id;
  EXCEPTION
    WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
      IF v_constraint = 'idx_crm_command_logs_tenant_idempotency' THEN
        RAISE EXCEPTION 'tenant_guard: this submission key was used for another partner'
          USING ERRCODE = '23505', HINT = 'add_partner_key';
      END IF;
      RAISE;
  END;

  RETURN pg_catalog.jsonb_build_object(
    'donorId', v_donor_id,
    'partyId', v_party_id,
    'commandLogId', v_log_id,
    'duplicate', false
  );
END;
$$;
COMMENT ON FUNCTION tenant_guard.add_partner(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, UUID) IS
  'Human command (AL-2678, WP5 rest; part C): a missionary adds a partner and its Party in the selected organization, owned by the worker row their account link reaches, only when that row''s login is theirs alone there (else 42501, hint worker_record_not_set_up, nothing written), read after the key lock (ministry_assignment_key, organization:caller) so the placement holds to commit; the command log keeps the payload''s SHA-256, a replay answers the stored pair and another payload under the key is 23505 (add_partner_key).';
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
