-- AL-3339 / ISM-06: a partner note that is sent again is stored once.
--
-- The Partners page lost the answer to a save, kept the words, and stored the
-- note a second time when the missionary saved again. The page now sends the ID
-- of its draft with every try. Two functions are added:
--
--   * tenant_guard.record_missionary_partner_activity(..., p_idempotency_key uuid),
--     the existing command with a submission key;
--   * public.record_missionary_partner_activity(..., p_idempotency_key uuid), its
--     SECURITY INVOKER wrapper.
--
-- The same note under a used key answers the stored row, after the same checks
-- on the partner as an insert. Another note, partner or caller under that key is
-- refused (23505, hint partner_activity_key) and writes nothing. Without a key
-- the command inserts, as the six-argument command does. That pair stays as it
-- is for the running release.
--
-- The key is kept in public.crm_command_logs under its unique index
-- (tenant_id, idempotency_key), with a SHA-256 of the key, partner, type, title
-- and note, never the note itself. That row needs no extra read rule: it holds
-- only an ID and a digest, and staff can already read public.donor_activities.
--
-- Recovery. This file runs in one transaction. A second run fails at its first
-- CREATE FUNCTION ("already exists with same argument types") and changes
-- nothing. The check is true only once this file has committed. Then follow
-- docs/ops/release-job.md, "If the migration committed but its ledger row is
-- missing".
-- Check begins
-- SELECT count(*) = 2 AS committed
--   FROM pg_catalog.pg_proc AS p
--  WHERE p.oid IN (
--    pg_catalog.to_regprocedure('tenant_guard.record_missionary_partner_activity(uuid,uuid,text,text,text,timestamptz,uuid)'),
--    pg_catalog.to_regprocedure('public.record_missionary_partner_activity(uuid,uuid,text,text,text,timestamptz,uuid)')
--  );
-- Check ends
--
-- Grants: docs/security/function-execute-grants/al-3339-partner-note-key.md.
-- Down: the rollback_ file of the same name.

BEGIN;
SET LOCAL lock_timeout = '5s';
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.record_missionary_partner_activity(
  p_tenant_id UUID,
  p_donor_id UUID,
  p_type TEXT,
  p_title TEXT,
  p_note TEXT,
  p_date TIMESTAMPTZ,
  p_idempotency_key UUID
)
RETURNS SETOF public.donor_activities
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_worker UUID;
  v_key TEXT;
  v_digest JSONB;
  v_log_id UUID;
  v_log_action TEXT;
  v_log_actor UUID;
  v_log_payload JSONB;
  v_log_activity TEXT;
  v_activity public.donor_activities;
  v_constraint TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'partners.add');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'partners.add');
  v_worker := tenant_guard.own_ministry(v_ctx);
  v_key := p_idempotency_key::TEXT;

  IF v_key IS NOT NULL THEN
    v_digest := pg_catalog.jsonb_build_object(
      'sha256',
      pg_catalog.encode(
        pg_catalog.sha256(
          pg_catalog.convert_to(
            v_key || ':' || pg_catalog.jsonb_build_object(
              'donor', p_donor_id,
              'type', p_type,
              'title', p_title,
              'note', p_note
            )::TEXT,
            'UTF8'
          )
        ),
        'hex'
      )
    );

    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('record_missionary_partner_activity'),
      pg_catalog.hashtext(v_ctx.tenant_id::TEXT || ':' || v_key)
    );

    SELECT l.id, l.action, l.actor_user_id, l.command_payload, l.resource_id
      INTO v_log_id, v_log_action, v_log_actor, v_log_payload, v_log_activity
      FROM public.crm_command_logs AS l
     WHERE l.tenant_id = v_ctx.tenant_id
       AND l.idempotency_key = v_key;

    IF v_log_id IS NOT NULL THEN
      IF v_log_action IS DISTINCT FROM 'missionary.partner.activity.create'
         OR v_log_actor IS DISTINCT FROM v_ctx.actor_id
         OR v_log_payload IS DISTINCT FROM v_digest THEN
        RAISE EXCEPTION 'tenant_guard: this submission key was used for another partner note'
          USING ERRCODE = '23505', HINT = 'partner_activity_key';
      END IF;

      RETURN QUERY
      SELECT activity.*
        FROM public.donor_activities AS activity
        JOIN public.donors AS donor
          ON donor.id = activity.donor_id
         AND donor.tenant_id = activity.tenant_id
       WHERE activity.id = v_log_activity::UUID
         AND activity.tenant_id = p_tenant_id
         AND donor.id = p_donor_id
         AND donor.ministry_assignment_id = v_worker
         AND private.donor_is_anonymous_to_recipient_by_id(p_tenant_id, donor.id) IS FALSE
         AND private.donor_is_restricted_by_id(p_tenant_id, donor.id) IS FALSE;

      RETURN;
    END IF;
  END IF;

  INSERT INTO public.donor_activities AS activity (
    tenant_id, donor_id, type, title, description, date
  )
  SELECT p_tenant_id, donor.id, p_type, p_title, p_note, p_date
    FROM public.donors AS donor
   WHERE donor.id = p_donor_id
     AND donor.tenant_id = p_tenant_id
     AND donor.ministry_assignment_id = v_worker
     AND private.donor_is_anonymous_to_recipient_by_id(p_tenant_id, donor.id) IS FALSE
     AND private.donor_is_restricted_by_id(p_tenant_id, donor.id) IS FALSE
  RETURNING activity.* INTO v_activity;

  IF v_activity.id IS NULL THEN
    RETURN;
  END IF;

  IF v_key IS NOT NULL THEN
    BEGIN
      INSERT INTO public.crm_command_logs (
        tenant_id,
        actor_user_id,
        actor_profile_id,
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
        'missionary.partner.activity.create',
        'donor_activity',
        v_activity.id::TEXT,
        v_key,
        'succeeded',
        v_digest,
        pg_catalog.jsonb_build_object('activityId', v_activity.id)
      );
    EXCEPTION
      WHEN unique_violation THEN
        GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
        IF v_constraint = 'idx_crm_command_logs_tenant_idempotency' THEN
          RAISE EXCEPTION 'tenant_guard: this submission key was used for another partner note'
            USING ERRCODE = '23505', HINT = 'partner_activity_key';
        END IF;
        RAISE;
    END;
  END IF;

  RETURN NEXT v_activity;
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.record_missionary_partner_activity(UUID, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.record_missionary_partner_activity(UUID, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ, UUID)
  TO authenticated;

COMMENT ON FUNCTION tenant_guard.record_missionary_partner_activity(UUID, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ, UUID) IS
  'Human command (ISM-06, #3339): a missionary logs a note on their own named partner. With a submission key, the command log keeps the SHA-256 of the key and payload; a replay by the same caller answers the stored row through the same partner visibility, and another payload or caller under the key is 23505 (partner_activity_key). A null key inserts as the six-argument command does.';

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.record_missionary_partner_activity(
  p_tenant_id UUID,
  p_donor_id UUID,
  p_type TEXT,
  p_title TEXT,
  p_note TEXT,
  p_date TIMESTAMPTZ,
  p_idempotency_key UUID
)
RETURNS SETOF public.donor_activities
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT * FROM tenant_guard.record_missionary_partner_activity(
    p_tenant_id, p_donor_id, p_type, p_title, p_note, p_date, p_idempotency_key
  );
$$;

REVOKE ALL ON FUNCTION public.record_missionary_partner_activity(UUID, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_missionary_partner_activity(UUID, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ, UUID)
  TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
