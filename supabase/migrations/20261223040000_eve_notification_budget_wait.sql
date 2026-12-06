-- AL-2681 R2: an operator notification over its organization's hourly limit
-- waits for the next window instead of ending suppressed, and a more severe
-- alert goes first when the window opens. Two merged functions are replaced;
-- no table, status or grant changes.
--
-- 1. public.consult_eve_runtime_budget_policy answers, beside its decision,
--    retryAfterSeconds when it pauses for budget_exhausted: the whole seconds
--    (at least 1) from the database's clock_timestamp() to the end of the
--    budget window it counted in (the window's start plus window_seconds).
--    Every other answer is as before, field for field, and the call consumes
--    the budget, records its decision and writes its audit row exactly as
--    20260802160104 does. Its body is that file's, with an empty search path
--    (every table name in it was already qualified) in place of
--    public, pg_temp. Same signature, owner postgres, SECURITY DEFINER,
--    EXECUTE for service_role alone.
-- 2. public.due_eve_notification_records orders each organization's due
--    records by severity first (critical, high, medium, low, then anything
--    else), then by next attempt, creation and id; organizations still take
--    turns (each one's first record, then each one's second). The records
--    it lists, its limit and its answer are as before. Same signature,
--    owner postgres, SECURITY INVOKER, EXECUTE for service_role alone.
--
-- The worker reads no clock for this. On a pause for budget_exhausted with
-- retryAfterSeconds, packages/api/src/eve/notifications/delivery.ts defers
-- the record by that many seconds (1 to 86400) through
-- public.defer_eve_notification_attempt, which counts no attempt and adds the
-- delay to the database's clock; the record is listed again when the window
-- has opened, if its delivery_expires_at is still ahead. A record whose
-- delivery time ends first is never claimed (20261223030000) and so is never
-- sent; it stays pending until its retention ends.
--
-- Between this migration and the build that reads retryAfterSeconds, the
-- older build ignores the field and ends an over-limit record suppressed, as
-- it did before.
--
-- Locks: none on a table; CREATE OR REPLACE FUNCTION takes the function
-- only. lock_timeout = '5s'.
--
-- Recovery. A run lost between its COMMIT and its ledger row runs again and
-- replaces the same functions with the same bodies; it changes nothing.
--
-- Down, only after the build that reads retryAfterSeconds is rolled back:
-- re-run, verbatim, the CREATE OR REPLACE FUNCTION of
-- public.consult_eve_runtime_budget_policy from 20260802160104 and the
-- CREATE FUNCTION of public.due_eve_notification_records from
-- 20261218020150 as CREATE OR REPLACE FUNCTION, each followed by the REVOKE
-- and GRANT below, in one transaction.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.consult_eve_runtime_budget_policy(
    p_action_id TEXT,
    p_target_key TEXT,
    p_decision_id UUID,
    p_audit_id UUID,
    p_session_id TEXT,
    p_actor_id TEXT,
    p_tenant_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    ownership public.eve_session_ownership%ROWTYPE;
    action_row public.eve_action_policy_catalog%ROWTYPE;
    policy_row public.eve_approval_policies%ROWTYPE;
    governance public.eve_governance_state%ROWTYPE;
    budget_row public.eve_operational_budgets%ROWTYPE;
    usage_row public.eve_budget_usage_windows%ROWTYPE;
    additional_requests BIGINT := 0;
    additional_usd_micros BIGINT := 0;
    additional_input_tokens BIGINT := 0;
    additional_output_tokens BIGINT := 0;
    window_start TIMESTAMPTZ;
    decision TEXT;
    reason TEXT;
    resolved_trust_zone TEXT;
    resolved_write_class TEXT;
    retry_after_seconds INTEGER;
BEGIN
    IF p_action_id !~ '^[a-zA-Z0-9._-]{1,120}$' THEN
        RAISE EXCEPTION 'invalid_eve_policy_action_id';
    END IF;
    IF p_target_key !~ '^[a-zA-Z0-9:_-]{1,120}$' THEN
        RAISE EXCEPTION 'invalid_eve_policy_target_key';
    END IF;

    SELECT * INTO ownership
    FROM public.eve_session_ownership
    WHERE session_id = p_session_id
      AND tenant_id = p_tenant_id
      AND owner_actor_id = p_actor_id
    FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'eve_runtime_session_identity_mismatch';
    END IF;

    SELECT * INTO action_row
    FROM public.eve_action_policy_catalog
    WHERE action_id = p_action_id AND is_active
    FOR SHARE;
    IF NOT FOUND THEN
        decision := 'deny';
        reason := 'unknown_action';
    ELSE
        resolved_trust_zone := action_row.trust_zone;
        resolved_write_class := action_row.write_class;
    END IF;

    SELECT * INTO governance
    FROM public.eve_governance_state
    WHERE id = 'global'
    FOR SHARE;
    IF decision IS NULL AND (
        NOT FOUND
        OR NOT governance.release_enabled
        OR governance.emergency_off
        OR governance.policy_status <> 'ready'
        OR COALESCE(
            (governance.kill_switch_state ->> 'all_automation')::BOOLEAN,
            TRUE
        )
        OR COALESCE(
            (governance.kill_switch_state ->> 'active_runs')::BOOLEAN,
            TRUE
        )
        OR COALESCE(
            (governance.kill_switch_state ->> action_row.governance_domain)::BOOLEAN,
            TRUE
        )
    ) THEN
        decision := 'deny';
        reason := 'governance_blocked';
    END IF;

    SELECT * INTO policy_row
    FROM public.eve_approval_policies
    WHERE eve_approval_policies.trust_zone = resolved_trust_zone
    FOR SHARE;
    IF decision IS NULL AND NOT FOUND THEN
        decision := 'deny';
        reason := 'policy_denied';
    END IF;
    IF decision IS NULL AND (
        action_row.write_class <> 'operational'
        OR policy_row.operational_mode = 'deny'
    ) THEN
        decision := 'deny';
        reason := 'policy_denied';
    END IF;
    IF decision IS NULL AND (
        policy_row.operational_mode = 'require_approval'
        OR COALESCE(
            (governance.kill_switch_state ->> 'force_approval')::BOOLEAN,
            TRUE
        )
    ) THEN
        decision := 'deny';
        reason := 'approval_required';
    END IF;

    IF decision IS NULL THEN
        SELECT * INTO budget_row
        FROM public.eve_operational_budgets
        WHERE scope_type = action_row.budget_scope_type
          AND scope_id = action_row.budget_scope_id
        FOR SHARE;
        IF NOT FOUND THEN
            decision := 'pause';
            reason := 'budget_not_configured';
        END IF;
    END IF;

    IF budget_row.id IS NOT NULL THEN
        window_start := to_timestamp(
            floor(extract(epoch FROM NOW()) / budget_row.window_seconds)
            * budget_row.window_seconds
        );
        INSERT INTO public.eve_budget_usage_windows (
            tenant_id, budget_id, window_started_at
        ) VALUES (
            p_tenant_id, budget_row.id, window_start
        ) ON CONFLICT (tenant_id, budget_id, window_started_at) DO NOTHING;
        SELECT * INTO usage_row
        FROM public.eve_budget_usage_windows
        WHERE tenant_id = p_tenant_id
          AND budget_id = budget_row.id
          AND window_started_at = window_start
        FOR UPDATE;

        SELECT
            COALESCE(SUM(active_override.additional_requests), 0),
            COALESCE(SUM(active_override.additional_usd_micros), 0),
            COALESCE(SUM(active_override.additional_input_tokens), 0),
            COALESCE(SUM(active_override.additional_output_tokens), 0)
        INTO
            additional_requests,
            additional_usd_micros,
            additional_input_tokens,
            additional_output_tokens
        FROM public.eve_budget_emergency_overrides active_override
        WHERE active_override.budget_id = budget_row.id
          AND active_override.tenant_id = p_tenant_id
          AND active_override.expires_at > NOW();
    END IF;

    IF decision IS NULL AND (
        usage_row.used_requests + action_row.request_cost
            > budget_row.max_requests + additional_requests
        OR usage_row.used_usd_micros + action_row.usd_micros_cost
            > budget_row.max_usd_micros + additional_usd_micros
        OR usage_row.used_input_tokens + action_row.input_token_cost
            > budget_row.max_input_tokens + additional_input_tokens
        OR usage_row.used_output_tokens + action_row.output_token_cost
            > budget_row.max_output_tokens + additional_output_tokens
    ) THEN
        decision := 'pause';
        reason := 'budget_exhausted';
        retry_after_seconds := GREATEST(
            1,
            CEIL(EXTRACT(EPOCH FROM (
                window_start
                + pg_catalog.make_interval(secs => budget_row.window_seconds)
                - pg_catalog.clock_timestamp()
            )))
        )::INTEGER;
    END IF;

    IF decision IS NULL THEN
        decision := 'allow';
        reason := 'operational_policy_allowed';
        UPDATE public.eve_budget_usage_windows
        SET used_requests = used_requests + action_row.request_cost,
            used_usd_micros = used_usd_micros + action_row.usd_micros_cost,
            used_input_tokens = used_input_tokens + action_row.input_token_cost,
            used_output_tokens = used_output_tokens + action_row.output_token_cost,
            updated_at = NOW()
        WHERE tenant_id = p_tenant_id
          AND id = usage_row.id;
    END IF;

    INSERT INTO public.eve_policy_decisions (
        id, tenant_id, actor_profile_id, actor_id, identity_mode, session_id,
        action_id, target_key, trust_zone, write_class, decision, reason,
        budget_id
    ) VALUES (
        p_decision_id,
        p_tenant_id,
        ownership.owner_profile_id,
        ownership.owner_actor_id,
        ownership.identity_mode,
        ownership.session_id,
        p_action_id,
        p_target_key,
        COALESCE(resolved_trust_zone, 'unclassified'),
        COALESCE(resolved_write_class, 'unclassified'),
        decision,
        reason,
        budget_row.id
    );

    INSERT INTO public.eve_audit_events (
        id, tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
        initiator_type, initiator_id, policy_id, policy_status,
        governance_state_version, action, target, result, model_role,
        evidence_summary, change_summary, decision_summary, debug_metadata,
        redaction_version
    ) VALUES (
        p_audit_id,
        p_tenant_id,
        ownership.owner_actor_id,
        ownership.owner_profile_id,
        ownership.actor_role,
        ownership.identity_mode,
        ownership.initiator_type,
        ownership.initiator_id,
        'eve-dynamic-workflow-v1',
        decision,
        governance.state_version,
        'dynamic_workflow.policy_consult',
        'policy_action:' || p_action_id,
        CASE WHEN decision = 'allow' THEN 'succeeded' ELSE 'blocked' END,
        'not_used',
        jsonb_build_object(
            'trustZone', COALESCE(resolved_trust_zone, 'unclassified'),
            'writeClass', COALESCE(resolved_write_class, 'unclassified'),
            'reason', reason
        )::TEXT,
        jsonb_build_object('decision', decision)::TEXT,
        format(
            'Dynamic workflow policy consultation returned %s (%s).',
            decision,
            reason
        ),
        jsonb_build_object(
            'source', 'eve_runtime_budget_rpc',
            'sessionId', ownership.session_id,
            'governanceDomain', action_row.governance_domain
        ),
        'eve-audit-v1'
    );

    RETURN jsonb_build_object(
        'actionId', p_action_id,
        'trustZone', COALESCE(resolved_trust_zone, 'unclassified'),
        'writeClass', COALESCE(resolved_write_class, 'unclassified'),
        'decision', decision,
        'reason', reason
    ) || CASE
        WHEN retry_after_seconds IS NULL THEN '{}'::JSONB
        ELSE jsonb_build_object('retryAfterSeconds', retry_after_seconds)
    END;
END;
$$;

CREATE OR REPLACE FUNCTION public.due_eve_notification_records(p_limit INTEGER)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $fn$
  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object('id', d.id, 'tenant_id', d.tenant_id)
             ORDER BY d.turn, d.severity_rank, d.next_attempt_at, d.created_at, d.id
           ),
           '[]'::JSONB
         )
    FROM (
      SELECT s.id, s.tenant_id, s.next_attempt_at, s.created_at, s.severity_rank,
             pg_catalog.row_number() OVER (
               PARTITION BY s.tenant_id
               ORDER BY s.severity_rank, s.next_attempt_at, s.created_at, s.id
             ) AS turn
        FROM (
          SELECT r.id, r.tenant_id, r.next_attempt_at, r.created_at,
                 CASE r.safe_envelope ->> 'severity'
                   WHEN 'critical' THEN 0
                   WHEN 'high' THEN 1
                   WHEN 'medium' THEN 2
                   WHEN 'low' THEN 3
                   ELSE 4
                 END AS severity_rank
            FROM public.eve_notification_records AS r
            JOIN public.eve_notification_channel_configs AS c
              ON c.tenant_id = r.tenant_id AND c.channel = r.channel
           WHERE c.enabled
             AND NOT c.paused
             AND r.next_attempt_at <= pg_catalog.clock_timestamp()
             AND r.delivery_expires_at > pg_catalog.clock_timestamp()
             AND (
               r.status IN ('pending', 'retryable_failed')
               OR (r.status = 'sending' AND r.lease_expires_at <= pg_catalog.clock_timestamp())
             )
        ) AS s
       ORDER BY turn, s.severity_rank, s.next_attempt_at, s.created_at, s.id
       LIMIT LEAST(GREATEST(COALESCE(p_limit, 1), 1), 100)
    ) AS d
$fn$;

REVOKE ALL ON FUNCTION public.consult_eve_runtime_budget_policy(
    TEXT, TEXT, UUID, UUID, TEXT, TEXT, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.consult_eve_runtime_budget_policy(
    TEXT, TEXT, UUID, UUID, TEXT, TEXT, UUID
) TO service_role;

REVOKE ALL ON FUNCTION public.due_eve_notification_records(INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.due_eve_notification_records(INTEGER) TO service_role;

SELECT pg_notify('pgrst', 'reload schema');

COMMIT;
