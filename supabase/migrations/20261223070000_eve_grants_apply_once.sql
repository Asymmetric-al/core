-- AL-2674 (settings answers, round 2, R1): an emergency grant asked for once
-- is applied at most once.
--
-- The two emergency grants each made a new row on every call:
-- public.create_eve_budget_emergency_override and
-- public.create_eve_model_budget_override give each call a new identity with
-- gen_random_uuid() and add every row to the enforced limit. A request whose
-- answer was lost, followed by a second press, therefore made two grants.
--
-- 1. public.apply_eve_budget_emergency_override(identity, ...) takes the
--    arguments of create_eve_budget_emergency_override after one new first
--    argument: the grant's identity, made in the browser once per press and
--    sent again unchanged on a retry. It checks the actor, the organization,
--    the permission and the budget exactly as the old function does. The
--    first call with an identity writes the grant under that identity, its
--    policy decision and its audit record, and answers the identity. A
--    repeat for the same organization, person, budget and contents writes
--    nothing and answers the same identity. A repeat with other contents,
--    by another person or for another organization is refused with
--    eve_budget_override_identity_reused and writes nothing.
-- 2. public.apply_eve_model_budget_override(identity, ...) does the same for
--    create_eve_model_budget_override. Its grant table holds no
--    organization, so a repeat is the same organization's only when the
--    first grant's audit record names that organization (or none, as a
--    platform operator's grant has none) and that person. A
--    refused repeat raises eve_model_budget_override_identity_reused. A
--    first call that the governance state blocks writes the blocked audit
--    record and answers null, as the old function does.
-- Two calls with one identity at once: the second waits on the first's
-- insert of that primary key, then reads the committed grant as a repeat.
--
-- Both are SECURITY DEFINER, owned by postgres, with an empty search path
-- and qualified names. Only service_role executes them, as it does the two
-- functions they stand beside. Nothing is granted to anon or authenticated,
-- and no table grant changes. After COMMIT the Data API reloads its schema
-- so that it can call the two new functions at once.
--
-- The build before this one calls the two old functions, which stay and are
-- unchanged until that build is gone; this migration only adds. The build
-- after it calls the two new ones.
--
-- Locks: CREATE FUNCTION, ALTER FUNCTION and the GRANTs write catalog rows
-- only; no table is
-- locked or read. lock_timeout = '5s' stops a run rather than let it queue.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the
-- next run at its first CREATE FUNCTION (42723, function already exists),
-- rolling back and changing nothing. This file has committed when this
-- read-only check is true (false, never an error, before it has):
--   SELECT to_regprocedure('public.apply_eve_budget_emergency_override(uuid, text, text, bigint, bigint, bigint, bigint, timestamptz, text, uuid, text, uuid, text, uuid, text, text)') IS NOT NULL
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261223070000.
--
-- Down, only after the build that calls these functions is rolled back, so
-- that the build in use calls the old functions again. Grants written
-- through the new functions stay; they are ordinary rows. The full Down:
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   DROP FUNCTION public.apply_eve_budget_emergency_override(uuid, text, text, bigint, bigint, bigint, bigint, timestamptz, text, uuid, text, uuid, text, uuid, text, text);
--   DROP FUNCTION public.apply_eve_model_budget_override(uuid, uuid, text, text, bigint, bigint, bigint, bigint, timestamptz, text, uuid, text, uuid, text, uuid, text, text);
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.apply_eve_budget_emergency_override(
    p_override_id UUID,
    p_scope_type TEXT,
    p_scope_id TEXT,
    p_additional_requests BIGINT,
    p_additional_usd_micros BIGINT,
    p_additional_input_tokens BIGINT,
    p_additional_output_tokens BIGINT,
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
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    budget_row public.eve_operational_budgets%ROWTYPE;
    first_grant public.eve_budget_emergency_overrides%ROWTYPE;
BEGIN
    IF p_override_id IS NULL THEN
        RAISE EXCEPTION 'invalid_eve_budget_emergency_override';
    END IF;
    PERFORM public.assert_eve_policy_actor_tenant(p_tenant_id, p_actor_profile_id);
    IF NOT public.has_eve_policy_permission(p_tenant_id, p_actor_profile_id, p_actor_role, 'budget.emergency_override') THEN
        RAISE EXCEPTION 'eve_budget_override_permission_required';
    END IF;
    SELECT * INTO budget_row FROM public.eve_operational_budgets
    WHERE scope_type = p_scope_type AND scope_id = p_scope_id FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'missing_eve_operational_budget'; END IF;

    SELECT * INTO first_grant FROM public.eve_budget_emergency_overrides
    WHERE id = p_override_id;
    IF NOT FOUND THEN
        IF p_expires_at <= pg_catalog.now() OR p_expires_at > pg_catalog.now() + INTERVAL '24 hours'
            OR p_additional_requests NOT BETWEEN 0 AND 1000
            OR p_additional_usd_micros NOT BETWEEN 0 AND 100000000
            OR p_additional_input_tokens NOT BETWEEN 0 AND 2000000
            OR p_additional_output_tokens NOT BETWEEN 0 AND 2000000
            OR p_additional_requests + p_additional_usd_micros + p_additional_input_tokens + p_additional_output_tokens <= 0
            OR p_reason IS NULL OR pg_catalog.char_length(pg_catalog.btrim(p_reason)) NOT BETWEEN 1 AND 500
        THEN RAISE EXCEPTION 'invalid_eve_budget_emergency_override'; END IF;
        INSERT INTO public.eve_budget_emergency_overrides (
            id, tenant_id, budget_id, additional_requests, additional_usd_micros,
            additional_input_tokens, additional_output_tokens, reason, expires_at,
            created_by_profile_id
        ) VALUES (
            p_override_id, p_tenant_id, budget_row.id, p_additional_requests,
            p_additional_usd_micros, p_additional_input_tokens,
            p_additional_output_tokens, pg_catalog.btrim(p_reason), p_expires_at,
            p_actor_profile_id
        )
        ON CONFLICT (id) DO NOTHING;
        IF FOUND THEN
            INSERT INTO public.eve_policy_decisions (
                tenant_id, actor_profile_id, action_id, target_key, trust_zone,
                write_class, decision, reason, budget_id
            ) VALUES (
                p_tenant_id, p_actor_profile_id, 'budget.emergency_override',
                p_scope_type || ':' || p_scope_id, 'product_admin', 'operational',
                'override', 'permissioned_bounded_emergency_override', budget_row.id
            );
            PERFORM public.append_eve_approval_budget_audit(
                p_audit_id, p_tenant_id, p_actor_id, p_actor_profile_id, p_actor_role,
                p_initiator_type, p_initiator_id, 'budget.emergency_override',
                'budget:' || p_scope_type || ':' || p_scope_id, 'succeeded',
                'product_admin', 'operational', 'override',
                'permissioned_bounded_emergency_override'
            );
            RETURN p_override_id;
        END IF;
        SELECT * INTO STRICT first_grant FROM public.eve_budget_emergency_overrides
        WHERE id = p_override_id;
    END IF;

    IF first_grant.tenant_id IS DISTINCT FROM p_tenant_id
        OR first_grant.created_by_profile_id IS DISTINCT FROM p_actor_profile_id
        OR first_grant.budget_id IS DISTINCT FROM budget_row.id
        OR first_grant.additional_requests IS DISTINCT FROM p_additional_requests
        OR first_grant.additional_usd_micros IS DISTINCT FROM p_additional_usd_micros
        OR first_grant.additional_input_tokens IS DISTINCT FROM p_additional_input_tokens
        OR first_grant.additional_output_tokens IS DISTINCT FROM p_additional_output_tokens
        OR first_grant.expires_at IS DISTINCT FROM p_expires_at
        OR first_grant.reason IS DISTINCT FROM pg_catalog.btrim(p_reason)
    THEN
        RAISE EXCEPTION 'eve_budget_override_identity_reused';
    END IF;
    RETURN p_override_id;
END;
$$;

ALTER FUNCTION public.apply_eve_budget_emergency_override(UUID, TEXT, TEXT, BIGINT, BIGINT, BIGINT, BIGINT, TIMESTAMPTZ, TEXT, UUID, TEXT, UUID, TEXT, UUID, TEXT, TEXT) OWNER TO postgres;

CREATE FUNCTION public.apply_eve_model_budget_override(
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
        WHERE id = p_policy_id AND status = 'active'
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

ALTER FUNCTION public.apply_eve_model_budget_override(UUID, UUID, TEXT, TEXT, BIGINT, BIGINT, BIGINT, BIGINT, TIMESTAMPTZ, TEXT, UUID, TEXT, UUID, TEXT, UUID, TEXT, TEXT) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.apply_eve_budget_emergency_override(UUID, TEXT, TEXT, BIGINT, BIGINT, BIGINT, BIGINT, TIMESTAMPTZ, TEXT, UUID, TEXT, UUID, TEXT, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.apply_eve_model_budget_override(UUID, UUID, TEXT, TEXT, BIGINT, BIGINT, BIGINT, BIGINT, TIMESTAMPTZ, TEXT, UUID, TEXT, UUID, TEXT, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apply_eve_budget_emergency_override(UUID, TEXT, TEXT, BIGINT, BIGINT, BIGINT, BIGINT, TIMESTAMPTZ, TEXT, UUID, TEXT, UUID, TEXT, UUID, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.apply_eve_model_budget_override(UUID, UUID, TEXT, TEXT, BIGINT, BIGINT, BIGINT, BIGINT, TIMESTAMPTZ, TEXT, UUID, TEXT, UUID, TEXT, UUID, TEXT, TEXT) TO service_role;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
