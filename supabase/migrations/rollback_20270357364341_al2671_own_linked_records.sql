-- Down for 20270357364341_al2671_own_linked_records.sql.
-- Restores the four functions as they were before that file. No row was written.
-- Both releases of the application work with either text, so it can run before
-- or after an application rollback.

BEGIN;

SET LOCAL lock_timeout = '5s';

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

  IF p_location_id IS NULL THEN
    INSERT INTO public.locations AS l (
      tenant_id, title, lat, lng, type, linked_id, summary, status
    )
    VALUES (
      v_ctx.tenant_id, v_title, p_lat, p_lng, p_type, v_linked, v_summary, p_status
    )
    RETURNING l.* INTO v_row;
  ELSE
    PERFORM 1
      FROM public.locations AS l
     WHERE l.tenant_id = v_ctx.tenant_id
       AND l.id = p_location_id
       FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Location not found.' USING ERRCODE = 'P0002';
    END IF;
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
  v_governance := private.eve_governance_snapshot();

  INSERT INTO public.eve_audit_events (
    id, run_id, tenant_id, actor_id, actor_profile_id, actor_role,
    identity_mode, initiator_type, initiator_id, policy_id, policy_status,
    governance_state_version, action, target, result, tool_name,
    subagent_name, model_role, evidence_summary, change_summary,
    decision_summary, debug_metadata, redaction_version
  ) VALUES (
    v_id,
    NULLIF(p_event ->> 'runId', '')::UUID,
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

  INSERT INTO public.eve_run_summaries (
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
    updated_at = EXCLUDED.updated_at;

  RETURN TRUE;
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
