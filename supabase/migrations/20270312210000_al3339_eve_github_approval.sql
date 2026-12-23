-- AL-3339, ISM-22. Keep the consult and its budget reservation in one transaction.
-- Only the GitHub operator needs to distinguish an ordinary allow from one
-- that used the approval for this change. The legacy consult records the
-- matched approval on the decision, including on pauses, but uses it only
-- on allow (20260718015747). Never echo an unverified request ID.
-- Rollback: restore the wrapper from 20260718074651 with the empty search
-- path from 20270142010000. Protected pushes then fail closed.
CREATE OR REPLACE FUNCTION public.consult_eve_approval_budget_policy(
    p_action_id TEXT,
    p_target_key TEXT,
    p_approval_id UUID,
    p_decision_id UUID,
    p_audit_id UUID,
    p_actor_id TEXT,
    p_actor_profile_id UUID,
    p_actor_role TEXT,
    p_tenant_id UUID,
    p_initiator_type TEXT,
    p_initiator_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    action_domain TEXT;
    result JSONB;
    consumed_approval_id UUID;
BEGIN
    SELECT governance_domain INTO action_domain
    FROM public.eve_action_policy_catalog
    WHERE action_id = p_action_id AND is_active;
    IF action_domain = 'dynamic_workflows' THEN
        RAISE EXCEPTION 'eve_dynamic_action_requires_runtime_session';
    END IF;
    result := public.consult_eve_approval_budget_policy_legacy(
        p_action_id,
        p_target_key,
        p_approval_id,
        p_decision_id,
        p_audit_id,
        p_actor_id,
        p_actor_profile_id,
        p_actor_role,
        p_tenant_id,
        p_initiator_type,
        p_initiator_id
    );
    IF p_action_id = 'engineering.github_operation.write'
       AND p_initiator_type = 'github_sender'
       AND p_approval_id IS NOT NULL AND result ->> 'decision' = 'allow' THEN
        SELECT d.approval_id INTO consumed_approval_id
        FROM public.eve_policy_decisions AS d
        WHERE d.id = p_decision_id AND d.tenant_id = p_tenant_id
          AND d.actor_profile_id = p_actor_profile_id
          AND d.action_id = p_action_id AND d.target_key = p_target_key
          AND d.decision = 'allow' AND d.approval_id = p_approval_id;
        IF FOUND THEN
            RETURN result || jsonb_build_object('consumedApprovalId', consumed_approval_id);
        END IF;
    END IF;
    RETURN result;
END;
$$;
