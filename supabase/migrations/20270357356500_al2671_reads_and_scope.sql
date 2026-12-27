-- AL-2671 (foundation review FR-171, FR-142 and FR-128): one faster read and
-- two narrower ones.
--
-- 1. public.line_based_gift_lines gets two planner settings. It joins more
--    relations than the default join_collapse_limit of 8 lets the planner
--    reorder, so it read every gift line of the organization to answer for one
--    gift. jit is off because compiling took longer than it saved. The staff
--    Contributions list and the gift detail both read through it.
-- 2. public.staff_staged_gift_holds answers a payment dispute hold only to a
--    caller whose assignment holds contributions.apply_corrections. Every
--    other hold is answered as before.
-- 3. Evaluating a model policy, activating it and giving it a budget override
--    act on platform policies only, as the draft, rollback and read functions
--    already do. Any other id is refused as a missing policy.
--
-- The replaced bodies are the ones in force with only these conditions added.
-- Signatures, owners, grants, SECURITY DEFINER and search_path stay the same,
-- and no table changes.
--
-- Locks: functions take catalog locks only.
--
-- Recovery. This file runs in one transaction and runs again unchanged. It has
-- committed when this read-only check is true:
-- Check begins
-- SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_proc
--                 WHERE oid = pg_catalog.to_regprocedure('public.line_based_gift_lines(uuid,uuid[])')
--                   AND 'join_collapse_limit=12' = ANY (proconfig))
--     AS committed;
-- Check ends
--
-- Down: the rollback_ file of the same name.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER FUNCTION public.line_based_gift_lines(uuid, uuid[])
  SET join_collapse_limit = 12
  SET jit = off;

CREATE OR REPLACE FUNCTION public.staff_staged_gift_holds(p_staged_gift_id uuid)
RETURNS TABLE(
  id uuid,
  reason text,
  created_at timestamptz,
  resolved_at timestamptz,
  resolution_reason text
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_tenant_id uuid;
  v_sees_disputes boolean;
BEGIN
  v_tenant_id := authz.current_tenant_id();

  IF v_tenant_id IS NULL
     OR authz.staff_read() IS NOT TRUE
     OR authz.assignment_holds('admin.gifts.manage') IS NOT TRUE THEN
    RAISE EXCEPTION 'Active staff assignment is required.'
      USING ERRCODE = '42501';
  END IF;

  v_sees_disputes := authz.assignment_holds('contributions.apply_corrections') IS TRUE;

  RETURN QUERY
  SELECT h.id,
         h.reason,
         h.created_at,
         h.resolved_at,
         h.resolution_reason
    FROM public.staged_gift_holds AS h
   WHERE h.tenant_id = v_tenant_id
     AND h.staged_gift_id = p_staged_gift_id
     AND (h.reason <> 'dispute_review' OR v_sees_disputes)
   ORDER BY h.created_at ASC, h.id ASC;
END;
$function$;

CREATE OR REPLACE FUNCTION public.evaluate_eve_model_policy_draft(
    p_policy_id UUID,
    p_policy_hash TEXT,
    p_eval_status TEXT,
    p_eval_summary JSONB,
    p_audit_id UUID,
    p_actor_id TEXT,
    p_actor_profile_id UUID,
    p_actor_role TEXT,
    p_tenant_id UUID,
    p_initiator_type TEXT,
    p_initiator_id TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    governance public.eve_governance_state%ROWTYPE;
    candidate public.eve_model_policies%ROWTYPE;
BEGIN
    governance := public.assert_eve_model_policy_change_allowed();

    IF governance.emergency_off
        OR (governance.kill_switch_state ->> 'all_automation')::BOOLEAN
        OR (governance.kill_switch_state ->> 'model_policy_changes')::BOOLEAN
    THEN
        PERFORM public.append_eve_model_policy_audit(
            p_audit_id, p_tenant_id, p_actor_id, p_actor_profile_id, p_actor_role,
            p_initiator_type, p_initiator_id, governance.policy_status, governance.state_version,
            'model_policy.evaluate', 'model_policy:' || p_policy_id, 'blocked',
            jsonb_build_object(
                'governanceStateVersion', governance.state_version,
                'emergencyOff', governance.emergency_off,
                'killSwitchState', governance.kill_switch_state,
                'stateUnchanged', TRUE
            ),
            jsonb_build_object(
                'policyMutationApplied', FALSE,
                'overrideMutationApplied', FALSE,
                'governanceMutationApplied', FALSE
            ),
            'Persisted Eve governance state blocked model-policy evaluation before any state mutation'
        );
        RETURN FALSE;
    END IF;

    IF p_eval_status NOT IN ('passed', 'failed') OR jsonb_typeof(p_eval_summary) <> 'object' THEN
        RAISE EXCEPTION 'invalid_eve_model_policy_evaluation';
    END IF;

    SELECT * INTO candidate
    FROM public.eve_model_policies
    WHERE id = p_policy_id AND scope_type = 'platform' AND tenant_id IS NULL
    FOR UPDATE;

    IF NOT FOUND THEN RAISE EXCEPTION 'missing_eve_model_policy'; END IF;
    IF candidate.status NOT IN ('draft', 'evaluated') OR candidate.policy_hash <> p_policy_hash THEN
        RAISE EXCEPTION 'stale_eve_model_policy_evaluation';
    END IF;

    UPDATE public.eve_model_policies
    SET
        status = 'evaluated',
        eval_status = p_eval_status,
        eval_summary = p_eval_summary,
        evaluated_at = NOW(),
        updated_at = NOW()
    WHERE id = p_policy_id;

    PERFORM public.append_eve_model_policy_audit(
        p_audit_id, p_tenant_id, p_actor_id, p_actor_profile_id, p_actor_role,
        p_initiator_type, p_initiator_id, p_eval_status, governance.state_version,
        'model_policy.evaluate', 'model_policy:' || p_policy_id,
        CASE WHEN p_eval_status = 'passed' THEN 'succeeded' ELSE 'blocked' END,
        jsonb_build_object('policyHash', p_policy_hash, 'evaluation', p_eval_summary),
        jsonb_build_object('evalStatus', p_eval_status),
        'The server-side model-policy evaluator recorded every required gate check'
    );

    RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.activate_eve_model_policy(
    p_policy_id UUID,
    p_expected_active_policy_id UUID,
    p_audit_id UUID,
    p_actor_id TEXT,
    p_actor_profile_id UUID,
    p_actor_role TEXT,
    p_tenant_id UUID,
    p_initiator_type TEXT,
    p_initiator_id TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    governance public.eve_governance_state%ROWTYPE;
    candidate public.eve_model_policies%ROWTYPE;
    current_active_id UUID;
BEGIN
    governance := public.assert_eve_model_policy_change_allowed();

    IF governance.emergency_off
        OR (governance.kill_switch_state ->> 'all_automation')::BOOLEAN
        OR (governance.kill_switch_state ->> 'model_policy_changes')::BOOLEAN
    THEN
        PERFORM public.append_eve_model_policy_audit(
            p_audit_id, p_tenant_id, p_actor_id, p_actor_profile_id, p_actor_role,
            p_initiator_type, p_initiator_id, governance.policy_status, governance.state_version,
            'model_policy.activate', 'model_policy:' || p_policy_id, 'blocked',
            jsonb_build_object(
                'governanceStateVersion', governance.state_version,
                'emergencyOff', governance.emergency_off,
                'killSwitchState', governance.kill_switch_state,
                'stateUnchanged', TRUE
            ),
            jsonb_build_object(
                'policyMutationApplied', FALSE,
                'overrideMutationApplied', FALSE,
                'governanceMutationApplied', FALSE
            ),
            'Persisted Eve governance state blocked model-policy activation before any state mutation'
        );
        RETURN FALSE;
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('eve_model_policy:platform'));

    SELECT id INTO current_active_id
    FROM public.eve_model_policies
    WHERE scope_type = 'platform' AND tenant_id IS NULL AND status = 'active'
    FOR UPDATE;

    IF current_active_id IS DISTINCT FROM p_expected_active_policy_id THEN
        RAISE EXCEPTION 'stale_eve_active_model_policy';
    END IF;

    SELECT * INTO candidate
    FROM public.eve_model_policies
    WHERE id = p_policy_id AND scope_type = 'platform' AND tenant_id IS NULL
    FOR UPDATE;

    IF NOT FOUND THEN RAISE EXCEPTION 'missing_eve_model_policy'; END IF;
    IF candidate.status <> 'evaluated' OR candidate.eval_status <> 'passed' THEN
        RAISE EXCEPTION 'eve_model_policy_eval_required';
    END IF;

    UPDATE public.eve_model_policies
    SET status = 'retired', updated_at = NOW()
    WHERE id = current_active_id;

    UPDATE public.eve_model_policies
    SET
        status = 'active',
        previous_policy_id = current_active_id,
        activated_at = NOW(),
        updated_at = NOW()
    WHERE id = p_policy_id;

    UPDATE public.eve_governance_state
    SET
        policy_status = 'ready',
        policy_summary = format('Active model policy v%s passed its eval gate.', candidate.version),
        state_version = state_version + 1,
        updated_by_profile_id = p_actor_profile_id,
        updated_at = NOW()
    WHERE id = 'global'
    RETURNING * INTO governance;

    PERFORM public.append_eve_model_policy_audit(
        p_audit_id, p_tenant_id, p_actor_id, p_actor_profile_id, p_actor_role,
        p_initiator_type, p_initiator_id, 'active', governance.state_version,
        'model_policy.activate', 'model_policy:' || p_policy_id, 'succeeded',
        jsonb_build_object('version', candidate.version, 'policyHash', candidate.policy_hash, 'evalStatus', candidate.eval_status),
        jsonb_build_object('activePolicyId', p_policy_id, 'previousPolicyId', current_active_id),
        'An authorized AI-settings manager activated a policy only after its immutable hash passed evaluation'
    );

    RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_eve_model_budget_override(
    p_policy_id UUID,
    p_scope_type TEXT,
    p_scope_id TEXT,
    p_additional_usd_micros BIGINT,
    p_additional_input_tokens BIGINT,
    p_additional_output_tokens BIGINT,
    p_additional_requests BIGINT,
    p_expires_at TIMESTAMPTZ,
    p_reason TEXT,
    p_audit_id UUID,
    p_actor_id TEXT,
    p_actor_profile_id UUID,
    p_actor_role TEXT,
    p_tenant_id UUID,
    p_initiator_type TEXT,
    p_initiator_id TEXT
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    governance public.eve_governance_state%ROWTYPE;
    active_policy public.eve_model_policies%ROWTYPE;
    override_id UUID := gen_random_uuid();
BEGIN
    governance := public.assert_eve_model_policy_change_allowed();

    IF governance.emergency_off
        OR (governance.kill_switch_state ->> 'all_automation')::BOOLEAN
        OR (governance.kill_switch_state ->> 'model_policy_changes')::BOOLEAN
    THEN
        PERFORM public.append_eve_model_policy_audit(
            p_audit_id, p_tenant_id, p_actor_id, p_actor_profile_id, p_actor_role,
            p_initiator_type, p_initiator_id, governance.policy_status, governance.state_version,
            'model_policy.budget_override', p_scope_type || ':' || p_scope_id, 'blocked',
            jsonb_build_object(
                'governanceStateVersion', governance.state_version,
                'emergencyOff', governance.emergency_off,
                'killSwitchState', governance.kill_switch_state,
                'stateUnchanged', TRUE
            ),
            jsonb_build_object(
                'policyMutationApplied', FALSE,
                'overrideMutationApplied', FALSE,
                'governanceMutationApplied', FALSE
            ),
            'Persisted Eve governance state blocked the budget override before any state mutation'
        );
        RETURN NULL;
    END IF;

    SELECT * INTO active_policy
    FROM public.eve_model_policies
    WHERE id = p_policy_id AND scope_type = 'platform' AND tenant_id IS NULL
      AND status = 'active'
    FOR SHARE;

    IF NOT FOUND THEN RAISE EXCEPTION 'missing_eve_model_policy'; END IF;
    IF p_scope_type NOT IN ('role', 'subagent') OR btrim(p_scope_id) = '' THEN
        RAISE EXCEPTION 'invalid_eve_model_budget_override_scope';
    END IF;
    IF p_expires_at <= NOW() OR char_length(p_reason) NOT BETWEEN 1 AND 2000 THEN
        RAISE EXCEPTION 'invalid_eve_model_budget_override';
    END IF;
    IF p_expires_at > NOW() + INTERVAL '24 hours'
        OR p_additional_usd_micros > 100000000
        OR p_additional_input_tokens > 2000000
        OR p_additional_output_tokens > 2000000
        OR p_additional_requests > 1000
    THEN
        RAISE EXCEPTION 'eve_model_budget_override_limit_exceeded';
    END IF;
    IF LEAST(p_additional_usd_micros, p_additional_input_tokens, p_additional_output_tokens, p_additional_requests) < 0
        OR p_additional_usd_micros + p_additional_input_tokens + p_additional_output_tokens + p_additional_requests <= 0
    THEN
        RAISE EXCEPTION 'invalid_eve_model_budget_override';
    END IF;
    IF p_scope_type = 'role' AND NOT (active_policy.policy -> 'roles' ? p_scope_id) THEN
        RAISE EXCEPTION 'invalid_eve_model_budget_override_scope';
    END IF;
    IF p_scope_type = 'subagent' AND NOT (active_policy.policy -> 'subagentOverrides' ? p_scope_id) THEN
        RAISE EXCEPTION 'invalid_eve_model_budget_override_scope';
    END IF;

    INSERT INTO public.eve_model_budget_overrides (
        id, policy_id, scope_type, scope_id, additional_usd_micros,
        additional_input_tokens, additional_output_tokens, additional_requests,
        reason, expires_at, created_by_profile_id
    ) VALUES (
        override_id, p_policy_id, p_scope_type, p_scope_id, p_additional_usd_micros,
        p_additional_input_tokens, p_additional_output_tokens, p_additional_requests,
        p_reason, p_expires_at, p_actor_profile_id
    );

    PERFORM public.append_eve_model_policy_audit(
        p_audit_id, p_tenant_id, p_actor_id, p_actor_profile_id, p_actor_role,
        p_initiator_type, p_initiator_id, 'active', governance.state_version,
        'model_policy.budget_override', p_scope_type || ':' || p_scope_id, 'succeeded',
        jsonb_build_object('reason', p_reason, 'expiresAt', p_expires_at),
        jsonb_build_object(
            'overrideId', override_id,
            'additionalUsdMicros', p_additional_usd_micros,
            'additionalInputTokens', p_additional_input_tokens,
            'additionalOutputTokens', p_additional_output_tokens,
            'additionalRequests', p_additional_requests
        ),
        'An authorized AI-settings manager granted a bounded, expiring emergency budget override'
    );

    RETURN override_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.apply_eve_model_budget_override(
    p_override_id UUID,
    p_policy_id UUID,
    p_scope_type TEXT,
    p_scope_id TEXT,
    p_additional_usd_micros BIGINT,
    p_additional_input_tokens BIGINT,
    p_additional_output_tokens BIGINT,
    p_additional_requests BIGINT,
    p_expires_at TIMESTAMPTZ,
    p_reason TEXT,
    p_audit_id UUID,
    p_actor_id TEXT,
    p_actor_profile_id UUID,
    p_actor_role TEXT,
    p_tenant_id UUID,
    p_initiator_type TEXT,
    p_initiator_id TEXT
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    governance public.eve_governance_state%ROWTYPE;
    active_policy public.eve_model_policies%ROWTYPE;
    first_grant public.eve_model_budget_overrides%ROWTYPE;
BEGIN
    IF p_override_id IS NULL THEN
        RAISE EXCEPTION 'invalid_eve_model_budget_override';
    END IF;
    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('eve_model_budget_override:' || p_override_id::TEXT, 0)
    );

    SELECT * INTO first_grant FROM public.eve_model_budget_overrides
    WHERE id = p_override_id;
    IF NOT FOUND THEN
        governance := public.assert_eve_model_policy_change_allowed();

        IF governance.emergency_off
            OR (governance.kill_switch_state ->> 'all_automation')::BOOLEAN
            OR (governance.kill_switch_state ->> 'model_policy_changes')::BOOLEAN
        THEN
            PERFORM public.append_eve_model_policy_audit(
                p_audit_id, p_tenant_id, p_actor_id, p_actor_profile_id, p_actor_role,
                p_initiator_type, p_initiator_id, governance.policy_status, governance.state_version,
                'model_policy.budget_override', p_scope_type || ':' || p_scope_id, 'blocked',
                pg_catalog.jsonb_build_object(
                    'governanceStateVersion', governance.state_version,
                    'emergencyOff', governance.emergency_off,
                    'killSwitchState', governance.kill_switch_state,
                    'stateUnchanged', TRUE
                ),
                pg_catalog.jsonb_build_object(
                    'policyMutationApplied', FALSE,
                    'overrideMutationApplied', FALSE,
                    'governanceMutationApplied', FALSE
                ),
                'Persisted Eve governance state blocked the budget override before any state mutation'
            );
            RETURN NULL;
        END IF;

        SELECT * INTO active_policy
        FROM public.eve_model_policies
        WHERE id = p_policy_id AND scope_type = 'platform' AND tenant_id IS NULL
          AND status = 'active'
        FOR SHARE;

        IF NOT FOUND THEN RAISE EXCEPTION 'missing_eve_model_policy'; END IF;
        IF p_scope_type NOT IN ('role', 'subagent') OR pg_catalog.btrim(p_scope_id) = '' THEN
            RAISE EXCEPTION 'invalid_eve_model_budget_override_scope';
        END IF;
        IF p_expires_at <= pg_catalog.now() OR pg_catalog.char_length(p_reason) NOT BETWEEN 1 AND 2000 THEN
            RAISE EXCEPTION 'invalid_eve_model_budget_override';
        END IF;
        IF p_expires_at > pg_catalog.now() + INTERVAL '24 hours'
            OR p_additional_usd_micros > 100000000
            OR p_additional_input_tokens > 2000000
            OR p_additional_output_tokens > 2000000
            OR p_additional_requests > 1000
        THEN
            RAISE EXCEPTION 'eve_model_budget_override_limit_exceeded';
        END IF;
        IF LEAST(p_additional_usd_micros, p_additional_input_tokens, p_additional_output_tokens, p_additional_requests) < 0
            OR p_additional_usd_micros + p_additional_input_tokens + p_additional_output_tokens + p_additional_requests <= 0
        THEN
            RAISE EXCEPTION 'invalid_eve_model_budget_override';
        END IF;
        IF p_scope_type = 'role' AND NOT (active_policy.policy -> 'roles' ? p_scope_id) THEN
            RAISE EXCEPTION 'invalid_eve_model_budget_override_scope';
        END IF;
        IF p_scope_type = 'subagent' AND NOT (active_policy.policy -> 'subagentOverrides' ? p_scope_id) THEN
            RAISE EXCEPTION 'invalid_eve_model_budget_override_scope';
        END IF;

        INSERT INTO public.eve_model_budget_overrides (
            id, policy_id, scope_type, scope_id, additional_usd_micros,
            additional_input_tokens, additional_output_tokens, additional_requests,
            reason, expires_at, created_by_profile_id
        ) VALUES (
            p_override_id, p_policy_id, p_scope_type, p_scope_id, p_additional_usd_micros,
            p_additional_input_tokens, p_additional_output_tokens, p_additional_requests,
            p_reason, p_expires_at, p_actor_profile_id
        )
        ON CONFLICT (id) DO NOTHING;

        IF FOUND THEN
            PERFORM public.append_eve_model_policy_audit(
                p_audit_id, p_tenant_id, p_actor_id, p_actor_profile_id, p_actor_role,
                p_initiator_type, p_initiator_id, 'active', governance.state_version,
                'model_policy.budget_override', p_scope_type || ':' || p_scope_id, 'succeeded',
                pg_catalog.jsonb_build_object('reason', p_reason, 'expiresAt', p_expires_at),
                pg_catalog.jsonb_build_object(
                    'overrideId', p_override_id,
                    'additionalUsdMicros', p_additional_usd_micros,
                    'additionalInputTokens', p_additional_input_tokens,
                    'additionalOutputTokens', p_additional_output_tokens,
                    'additionalRequests', p_additional_requests
                ),
                'An authorized AI-settings manager granted a bounded, expiring emergency budget override'
            );
            RETURN p_override_id;
        END IF;

        SELECT * INTO STRICT first_grant FROM public.eve_model_budget_overrides
        WHERE id = p_override_id;
    END IF;

    IF first_grant.created_by_profile_id IS DISTINCT FROM p_actor_profile_id
        OR first_grant.policy_id IS DISTINCT FROM p_policy_id
        OR first_grant.scope_type IS DISTINCT FROM p_scope_type
        OR first_grant.scope_id IS DISTINCT FROM p_scope_id
        OR first_grant.additional_usd_micros IS DISTINCT FROM p_additional_usd_micros
        OR first_grant.additional_input_tokens IS DISTINCT FROM p_additional_input_tokens
        OR first_grant.additional_output_tokens IS DISTINCT FROM p_additional_output_tokens
        OR first_grant.additional_requests IS DISTINCT FROM p_additional_requests
        OR first_grant.expires_at IS DISTINCT FROM p_expires_at
        OR first_grant.reason IS DISTINCT FROM p_reason
        OR NOT EXISTS (
            SELECT 1 FROM public.eve_audit_events AS audit
            WHERE audit.action = 'model_policy.budget_override'
              AND audit.result = 'succeeded'
              AND audit.tenant_id IS NOT DISTINCT FROM p_tenant_id
              AND audit.actor_profile_id = p_actor_profile_id
              AND audit.target = p_scope_type || ':' || p_scope_id
              AND CASE
                    WHEN audit.policy_id = 'eve-model-policy'
                    THEN (audit.change_summary::JSONB ->> 'overrideId') = p_override_id::TEXT
                    ELSE FALSE
                  END
        )
    THEN
        RAISE EXCEPTION 'eve_model_budget_override_identity_reused';
    END IF;
    RETURN p_override_id;
END;
$$;

CREATE OR REPLACE FUNCTION private.eve_model_policy_mutate(
  p_operation TEXT,
  p_tenant_id UUID,
  p_actor_profile_id UUID,
  p_actor_role TEXT,
  p_payload JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor_id TEXT := p_actor_profile_id::TEXT;
  v_audit_id UUID := (p_payload ->> 'audit_id')::UUID;
  v_uuid UUID;
  v_bool BOOLEAN;
  v_policy_doc JSONB;
  v_eval JSONB;
BEGIN
  IF p_operation = 'draft' THEN
    v_eval := private.eve_evaluate_model_policy_document(p_payload -> 'policy');
    IF v_eval -> 'checks' -> 0 ->> 'id' = 'schema' THEN
      RAISE EXCEPTION 'invalid_eve_model_policy_document' USING ERRCODE = '22023';
    END IF;
    v_uuid := public.create_eve_model_policy_draft(
      p_payload -> 'policy',
      p_payload ->> 'policy_hash',
      v_audit_id,
      v_actor_id,
      p_actor_profile_id,
      p_actor_role,
      p_tenant_id,
      'authenticated_admin',
      v_actor_id
    );
    RETURN pg_catalog.jsonb_build_object('id', v_uuid);
  ELSIF p_operation = 'evaluate' THEN
    SELECT m.policy
      INTO v_policy_doc
      FROM public.eve_model_policies AS m
     WHERE m.id = (p_payload ->> 'policy_id')::UUID
       AND m.scope_type = 'platform'
       AND m.tenant_id IS NULL;
    IF FOUND THEN
      v_eval := private.eve_evaluate_model_policy_document(v_policy_doc);
    ELSE
      v_eval := pg_catalog.jsonb_build_object(
        'status', 'failed',
        'checks', '[]'::JSONB
      );
    END IF;
    v_bool := public.evaluate_eve_model_policy_draft(
      (p_payload ->> 'policy_id')::UUID,
      p_payload ->> 'policy_hash',
      v_eval ->> 'status',
      v_eval,
      v_audit_id,
      v_actor_id,
      p_actor_profile_id,
      p_actor_role,
      p_tenant_id,
      'authenticated_admin',
      v_actor_id
    );
    RETURN pg_catalog.jsonb_build_object('ok', v_bool);
  ELSIF p_operation = 'activate' THEN
    v_bool := public.activate_eve_model_policy(
      (p_payload ->> 'policy_id')::UUID,
      NULLIF(p_payload ->> 'expected_active_policy_id', '')::UUID,
      v_audit_id,
      v_actor_id,
      p_actor_profile_id,
      p_actor_role,
      p_tenant_id,
      'authenticated_admin',
      v_actor_id
    );
    RETURN pg_catalog.jsonb_build_object('ok', v_bool);
  ELSIF p_operation = 'rollback' THEN
    v_bool := public.rollback_eve_model_policy(
      (p_payload ->> 'expected_active_policy_id')::UUID,
      v_audit_id,
      v_actor_id,
      p_actor_profile_id,
      p_actor_role,
      p_tenant_id,
      'authenticated_admin',
      v_actor_id
    );
    RETURN pg_catalog.jsonb_build_object('ok', v_bool);
  ELSIF p_operation = 'budget_override' THEN
    v_uuid := public.apply_eve_model_budget_override(
      (p_payload ->> 'override_id')::UUID,
      (p_payload ->> 'policy_id')::UUID,
      p_payload ->> 'scope_type',
      p_payload ->> 'scope_id',
      (p_payload ->> 'additional_usd_micros')::BIGINT,
      (p_payload ->> 'additional_input_tokens')::BIGINT,
      (p_payload ->> 'additional_output_tokens')::BIGINT,
      (p_payload ->> 'additional_requests')::BIGINT,
      (p_payload ->> 'expires_at')::TIMESTAMPTZ,
      p_payload ->> 'reason',
      v_audit_id,
      v_actor_id,
      p_actor_profile_id,
      p_actor_role,
      p_tenant_id,
      'authenticated_admin',
      v_actor_id
    );
    RETURN pg_catalog.jsonb_build_object('id', v_uuid);
  END IF;

  RAISE EXCEPTION 'invalid_eve_model_policy_operation' USING ERRCODE = '22023';
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
