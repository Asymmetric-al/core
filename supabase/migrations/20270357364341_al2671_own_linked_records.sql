-- AL-2671 (foundation review FR-126 and FR-127): records link only to the
-- organization's own records.
--
-- 1. public.create_crm_note accepts a linked record only when it is one of the
--    organization's own: a donor for the types donor_profile and organization, a
--    worker for missionary_profile, either one when no type is given. A repeated
--    submission of a stored note is still answered with that note.
-- 2. public.upsert_admin_location accepts a link only to the organization's own
--    worker (missionary markers) or fund (project markers). A marker keeps the
--    link it already has when that link and the marker's kind do not change, so
--    an older marker can still be edited.
-- 3. public.append_eve_audit_event_for_session accepts a run only when it is one
--    of the organization's own.
-- 4. public.record_eve_governance_decision_for_session names the organization in
--    its update branch and refuses when that branch finds no row, so it no longer
--    depends on row security alone. Which of the two refuses another
--    organization's run depends on the Postgres version: this condition on 17.11,
--    row security on 17.12. Both answer 42501 and change nothing.
--
-- An unknown id, another organization's id and an id of another kind get one and
-- the same refusal. Every spelling of an id that Postgres reads as a uuid is
-- accepted and stored as it was sent, as before. The record's status is not
-- looked at, so a note about an inactive donor is saved as before.
--
-- Stored rows are not read or changed. These read-only queries count the rows
-- whose link names no record of their own organization:
--   SELECT count(*) FROM public.crm_notes AS n
--    WHERE n.linked_record_id IS NOT NULL
--      AND NOT EXISTS (SELECT 1 FROM public.donors AS d
--                       WHERE d.tenant_id = n.tenant_id AND replace(d.id::text, '-', '') = translate(lower(n.linked_record_id), '{}-', ''))
--      AND NOT EXISTS (SELECT 1 FROM public.missionaries AS m
--                       WHERE m.tenant_id = n.tenant_id AND replace(m.id::text, '-', '') = translate(lower(n.linked_record_id), '{}-', ''));
--   SELECT l.type, count(*) FROM public.locations AS l
--    WHERE l.linked_id IS NOT NULL
--      AND NOT EXISTS (SELECT 1 FROM public.missionaries AS m
--                       WHERE l.type = 'missionary' AND m.tenant_id = l.tenant_id AND replace(m.id::text, '-', '') = translate(lower(l.linked_id), '{}-', ''))
--      AND NOT EXISTS (SELECT 1 FROM public.funds AS f
--                       WHERE l.type = 'project' AND f.tenant_id = l.tenant_id AND replace(f.id::text, '-', '') = translate(lower(l.linked_id), '{}-', ''))
--    GROUP BY l.type;
--   SELECT count(*) FROM public.eve_audit_events AS e
--     JOIN public.eve_run_summaries AS r ON r.id = e.run_id
--    WHERE r.tenant_id IS DISTINCT FROM e.tenant_id;
--
-- The replaced bodies are the ones in force with only these conditions added.
-- Signatures, owners, grants, SECURITY DEFINER and search_path stay the same.
-- The release before this one shows its general "not valid" sentences for the new
-- refusals.
--
-- Locks: metadata only on the replaced functions.
--
-- Recovery. This file runs in one transaction. A second run fails at its first
-- check ("Unexpected definition of ...") and changes nothing, because the
-- functions are no longer the texts it expects. The check is true only once this
-- file has committed. Then follow docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.strpos(p.prosrc, 'linked_record_not_found') > 0 AS committed
--   FROM pg_catalog.pg_proc AS p
--  WHERE p.oid = pg_catalog.to_regprocedure('tenant_guard.create_crm_note(uuid,uuid,text,text,text,text,text,text,uuid)');
-- Check ends
--
-- Grants: docs/security/function-execute-grants/al-2671-own-linked-records.md.
-- Down: the rollback_ file of the same name.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $check$
DECLARE
  v_expected record;
BEGIN
  FOR v_expected IN
    SELECT *
      FROM (VALUES
        ('tenant_guard.create_crm_note(uuid,uuid,text,text,text,text,text,text,uuid)', 'b1d672b84027a98fdb48827d17a059f4'),
        ('tenant_guard.upsert_admin_location(uuid,uuid,text,double precision,double precision,text,text,text,text)', '106a21e3aa50df12f7859f003da8e5c1'),
        ('tenant_guard.append_eve_audit_event_for_session(uuid,jsonb)', '3ed558136577b5b42b807aa228be1f8f'),
        ('tenant_guard.record_eve_governance_decision_for_session(uuid,jsonb)', 'db261b718d3ecc28cdcc644da2282290')
      ) AS e(signature, digest)
  LOOP
    IF (SELECT pg_catalog.md5(p.prosrc)
          FROM pg_catalog.pg_proc AS p
         WHERE p.oid = pg_catalog.to_regprocedure(v_expected.signature)) IS DISTINCT FROM v_expected.digest THEN
      RAISE EXCEPTION 'Unexpected definition of %', v_expected.signature;
    END IF;
  END LOOP;
END
$check$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.create_crm_note(p_tenant_id uuid, p_idempotency_key uuid, p_title text, p_body text, p_visibility text, p_linked_record_id text, p_linked_record_type text, p_linked_record_label text, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_tenant_status TEXT;
  v_key TEXT;
  v_title TEXT;
  v_body TEXT;
  v_linked_id TEXT;
  v_linked_uuid UUID;
  v_linked_label TEXT;
  v_profile_id UUID;
  v_note public.crm_notes%ROWTYPE;
  v_log_id UUID;
  v_live BOOLEAN;
  v_admin BOOLEAN;
  v_capable BOOLEAN;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.crm.manage');

  v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);
  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'tenant_guard: the tenant is not active'
      USING ERRCODE = '42501';
  END IF;

  SELECT m.is_tenant_admin
    INTO v_admin
    FROM authz.memberships AS m
   WHERE m.id = v_ctx.assignment_id
     AND m.user_id = v_ctx.actor_id
     AND m.tenant_id = v_ctx.tenant_id
     AND m.is_active
     AND m.revoked_at IS NULL
     FOR SHARE;
  v_live := FOUND;

  IF v_live IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment is no longer a live assignment of the caller in this tenant'
      USING ERRCODE = '42501';
  END IF;

  v_capable := 'admin.crm.manage' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

  IF v_capable IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment no longer holds admin.crm.manage'
      USING ERRCODE = '42501';
  END IF;

  IF p_visibility = 'restricted' AND v_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: a restricted CRM note needs the tenant-administrator flag'
      USING ERRCODE = '42501';
  END IF;

  v_key := p_idempotency_key::TEXT;
  v_title := pg_catalog.regexp_replace(p_title, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  v_body := pg_catalog.regexp_replace(p_body, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  v_linked_id := NULLIF(pg_catalog.regexp_replace(p_linked_record_id, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
  v_linked_label := NULLIF(pg_catalog.regexp_replace(p_linked_record_label, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');

  IF v_key IS NULL
     OR COALESCE(pg_catalog.char_length(v_title), 0) NOT BETWEEN 1 AND 160
     OR COALESCE(pg_catalog.char_length(v_body), 0) NOT BETWEEN 1 AND 10000
     OR p_visibility IS NULL
     OR p_visibility NOT IN ('standard', 'restricted')
     OR COALESCE(p_linked_record_type IN ('donor_profile', 'missionary_profile', 'organization'), p_linked_record_type IS NULL) IS NOT TRUE
     OR COALESCE(pg_catalog.char_length(v_linked_id), 0) > 160
     OR COALESCE(pg_catalog.char_length(v_linked_label), 0) > 160 THEN
    RAISE EXCEPTION 'tenant_guard: the CRM note is not valid'
      USING ERRCODE = '22023';
  END IF;

  v_profile_id := private.caller_profile_id();

  IF v_profile_id IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: the caller has no profile'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.crm_notes (
    tenant_id,
    title,
    body,
    visibility,
    linked_record_id,
    linked_record_type,
    linked_record_label,
    author_profile_id,
    idempotency_key
  )
  VALUES (
    v_ctx.tenant_id,
    v_title,
    v_body,
    p_visibility,
    v_linked_id,
    p_linked_record_type,
    v_linked_label,
    v_profile_id,
    v_key
  )
  ON CONFLICT (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
  RETURNING * INTO v_note;

  IF FOUND THEN
    v_linked_uuid := CASE WHEN pg_catalog.pg_input_is_valid(v_linked_id, 'uuid') THEN v_linked_id::UUID END;

    IF v_linked_id IS NOT NULL
       AND NOT EXISTS (
         SELECT 1
           FROM public.donors AS d
          WHERE d.tenant_id = v_ctx.tenant_id
            AND d.id = v_linked_uuid
            AND p_linked_record_type IS DISTINCT FROM 'missionary_profile'
       )
       AND NOT EXISTS (
         SELECT 1
           FROM public.missionaries AS m
          WHERE m.tenant_id = v_ctx.tenant_id
            AND m.id = v_linked_uuid
            AND COALESCE(p_linked_record_type, 'missionary_profile') = 'missionary_profile'
       ) THEN
      RAISE EXCEPTION 'tenant_guard: the linked record was not found'
        USING ERRCODE = '22023', HINT = 'linked_record_not_found';
    END IF;

    INSERT INTO public.crm_command_logs (
      tenant_id,
      actor_user_id,
      actor_profile_id,
      request_id,
      action,
      resource_type,
      resource_id,
      idempotency_key,
      status
    )
    VALUES (
      v_ctx.tenant_id,
      v_ctx.actor_id,
      v_profile_id,
      p_request_id::TEXT,
      'crm.note.create',
      'note',
      v_note.id::TEXT,
      v_key,
      'succeeded'
    )
    RETURNING id INTO v_log_id;

    RETURN pg_catalog.jsonb_build_object(
      'note', pg_catalog.to_jsonb(v_note),
      'commandLogId', v_log_id,
      'duplicate', false
    );
  END IF;

  SELECT n.*
    INTO v_note
    FROM public.crm_notes AS n
   WHERE n.tenant_id = v_ctx.tenant_id
     AND n.idempotency_key = v_key
     AND n.author_profile_id = v_profile_id
     AND n.title = v_title
     AND n.body = v_body
     AND n.visibility = p_visibility
     AND (n.visibility <> 'restricted' OR v_admin IS TRUE)
     AND n.linked_record_id IS NOT DISTINCT FROM v_linked_id
     AND n.linked_record_type IS NOT DISTINCT FROM p_linked_record_type
     AND n.linked_record_label IS NOT DISTINCT FROM v_linked_label;

  IF FOUND THEN
    SELECT l.id
      INTO v_log_id
      FROM public.crm_command_logs AS l
     WHERE l.tenant_id = v_ctx.tenant_id
       AND l.actor_user_id = v_ctx.actor_id
       AND l.idempotency_key = v_key
       AND l.action = 'crm.note.create'
       AND l.resource_id = v_note.id::TEXT;
  END IF;

  IF v_log_id IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: this submission key was used for another CRM note'
      USING ERRCODE = '23505';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'note', pg_catalog.to_jsonb(v_note),
    'commandLogId', v_log_id,
    'duplicate', true
  );
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.upsert_admin_location(p_tenant_id uuid, p_location_id uuid, p_title text, p_lat double precision, p_lng double precision, p_type text, p_linked_id text, p_summary text, p_status text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_title TEXT;
  v_summary TEXT;
  v_linked TEXT;
  v_linked_uuid UUID;
  v_row public.locations;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  v_title := pg_catalog.btrim(COALESCE(p_title, ''));
  v_summary := NULLIF(pg_catalog.btrim(COALESCE(p_summary, '')), '');
  IF v_title = ''
     OR p_lat IS NULL OR p_lng IS NULL
     OR p_lat NOT BETWEEN -90 AND 90
     OR p_lng NOT BETWEEN -180 AND 180
     OR p_type IS NULL OR p_type NOT IN ('missionary', 'project', 'custom', 'partner')
     OR p_status IS NULL OR p_status NOT IN ('draft', 'published')
     OR pg_catalog.char_length(COALESCE(v_summary, '')) > 5000 THEN
    RAISE EXCEPTION 'The location is not valid.' USING ERRCODE = '22023';
  END IF;
  v_linked := CASE
    WHEN p_type IN ('missionary', 'project')
      THEN NULLIF(pg_catalog.btrim(COALESCE(p_linked_id, '')), '')
    ELSE NULL
  END;

  IF p_location_id IS NOT NULL THEN
    SELECT l.*
      INTO v_row
      FROM public.locations AS l
     WHERE l.tenant_id = v_ctx.tenant_id
       AND l.id = p_location_id
       FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Location not found.' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  v_linked_uuid := CASE WHEN pg_catalog.pg_input_is_valid(v_linked, 'uuid') THEN v_linked::UUID END;

  IF v_linked IS NOT NULL
     AND (v_row.type IS DISTINCT FROM p_type OR v_row.linked_id IS DISTINCT FROM v_linked)
     AND NOT EXISTS (
       SELECT 1
         FROM public.missionaries AS m
        WHERE m.tenant_id = v_ctx.tenant_id
          AND m.id = v_linked_uuid
          AND p_type = 'missionary'
     )
     AND NOT EXISTS (
       SELECT 1
         FROM public.funds AS f
        WHERE f.tenant_id = v_ctx.tenant_id
          AND f.id = v_linked_uuid
          AND p_type = 'project'
     ) THEN
    RAISE EXCEPTION 'The linked record was not found.'
      USING ERRCODE = '22023', HINT = 'linked_record_not_found';
  END IF;

  IF p_location_id IS NULL THEN
    INSERT INTO public.locations AS l (
      tenant_id, title, lat, lng, type, linked_id, summary, status
    )
    VALUES (
      v_ctx.tenant_id, v_title, p_lat, p_lng, p_type, v_linked, v_summary, p_status
    )
    RETURNING l.* INTO v_row;
  ELSE
    UPDATE public.locations AS l
       SET title = v_title,
           lat = p_lat,
           lng = p_lng,
           type = p_type,
           linked_id = v_linked,
           summary = v_summary,
           status = p_status,
           updated_at = pg_catalog.now()
     WHERE l.tenant_id = v_ctx.tenant_id
       AND l.id = p_location_id
    RETURNING l.* INTO v_row;
  END IF;

  RETURN pg_catalog.to_jsonb(v_row);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.append_eve_audit_event_for_session(p_tenant_id uuid, p_event jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_id UUID;
  v_run_id UUID;
  v_governance JSONB;
  v_row public.eve_audit_events%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  v_profile := private.eve_assert_tenant_admin_under_lock(p_tenant_id, v_ctx.assignment_id, v_ctx.actor_id);

  IF p_event IS NULL OR pg_catalog.jsonb_typeof(p_event) <> 'object'
     OR COALESCE(pg_catalog.btrim(p_event ->> 'action'), '') = ''
     OR COALESCE(pg_catalog.btrim(p_event ->> 'policyId'), '') = ''
     OR COALESCE(pg_catalog.btrim(p_event ->> 'policyStatus'), '') = ''
     OR COALESCE(pg_catalog.btrim(p_event ->> 'result'), '') = ''
     OR COALESCE(pg_catalog.btrim(p_event ->> 'decisionSummary'), '') = '' THEN
    RAISE EXCEPTION 'invalid_eve_audit_event' USING ERRCODE = '22023';
  END IF;

  v_id := COALESCE(NULLIF(p_event ->> 'id', '')::UUID, pg_catalog.gen_random_uuid());
  v_run_id := NULLIF(p_event ->> 'runId', '')::UUID;

  IF v_run_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1
         FROM public.eve_run_summaries AS r
        WHERE r.tenant_id = p_tenant_id
          AND r.id = v_run_id
     ) THEN
    RAISE EXCEPTION 'missing_eve_run_summary' USING ERRCODE = 'P0002';
  END IF;

  v_governance := private.eve_governance_snapshot();

  INSERT INTO public.eve_audit_events (
    id, run_id, tenant_id, actor_id, actor_profile_id, actor_role,
    identity_mode, initiator_type, initiator_id, policy_id, policy_status,
    governance_state_version, action, target, result, tool_name,
    subagent_name, model_role, evidence_summary, change_summary,
    decision_summary, debug_metadata, redaction_version
  ) VALUES (
    v_id,
    v_run_id,
    p_tenant_id,
    v_ctx.actor_id::TEXT,
    v_profile,
    'admin',
    'admin',
    'authenticated_admin',
    v_ctx.actor_id::TEXT,
    p_event ->> 'policyId',
    p_event ->> 'policyStatus',
    COALESCE(
      NULLIF(p_event ->> 'governanceStateVersion', '')::BIGINT,
      NULLIF(v_governance ->> 'state_version', '')::BIGINT
    ),
    p_event ->> 'action',
    NULLIF(p_event ->> 'target', ''),
    p_event ->> 'result',
    NULLIF(p_event ->> 'toolName', ''),
    NULLIF(p_event ->> 'subagentName', ''),
    COALESCE(NULLIF(p_event ->> 'modelRole', ''), 'not_used'),
    COALESCE(p_event ->> 'evidenceSummary', '{}'),
    COALESCE(p_event ->> 'changeSummary', '{}'),
    p_event ->> 'decisionSummary',
    COALESCE(p_event -> 'debugMetadata', '{}'::JSONB),
    COALESCE(NULLIF(p_event ->> 'redactionVersion', ''), 'eve-audit-v1')
  )
  RETURNING * INTO v_row;

  RETURN pg_catalog.to_jsonb(v_row);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.record_eve_governance_decision_for_session(p_tenant_id uuid, p_record jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
BEGIN
  v_ctx := tenant_guard.begin_eve_operator_command(p_tenant_id);
  v_profile := private.eve_assert_tenant_admin_under_lock(p_tenant_id, v_ctx.assignment_id, v_ctx.actor_id);

  INSERT INTO public.eve_run_summaries AS r (
    id, action, target, governance_decision, decision_reason, status,
    state_version, initiated_by_profile_id, accountable_trigger, summary,
    updated_at, tenant_id
  )
  VALUES (
    (p_record ->> 'id')::UUID,
    p_record ->> 'action',
    NULLIF(p_record ->> 'target', ''),
    p_record ->> 'decision',
    p_record ->> 'reason',
    p_record ->> 'status',
    NULLIF(p_record ->> 'stateVersion', '')::BIGINT,
    v_profile,
    NULLIF(p_record ->> 'accountableTrigger', ''),
    COALESCE(p_record -> 'summary', '{}'::JSONB),
    pg_catalog.now(),
    p_tenant_id
  )
  ON CONFLICT (id) DO UPDATE SET
    action = EXCLUDED.action,
    target = EXCLUDED.target,
    governance_decision = EXCLUDED.governance_decision,
    decision_reason = EXCLUDED.decision_reason,
    status = EXCLUDED.status,
    state_version = EXCLUDED.state_version,
    accountable_trigger = EXCLUDED.accountable_trigger,
    summary = EXCLUDED.summary,
    updated_at = EXCLUDED.updated_at
  WHERE r.tenant_id = p_tenant_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'eve_run_summary_identity_reused' USING ERRCODE = '42501';
  END IF;

  RETURN TRUE;
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
