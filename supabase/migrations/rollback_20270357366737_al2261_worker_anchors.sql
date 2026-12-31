-- Rollback for 20270357366737_al2261_worker_anchors.sql (AL-2261).
--
-- Checks the exact md5(prosrc), owner, security mode, and search_path of the two replaced
-- functions and private.support_inbound_routing_reviews_anchor_tenant() before restoring the
-- prior bodies, dropping the routing-review anchor trigger and function, and restoring
-- service_role EXECUTE on the seven legacy Eve governance/model-policy functions and
-- public.donor_party_for_insert(uuid, uuid, text, text).

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $preflight$
DECLARE
  v_src_md5 TEXT;
  v_owner TEXT;
  v_secdef BOOLEAN;
  v_config TEXT[];
BEGIN
  SELECT pg_catalog.md5(p.prosrc),
         pg_catalog.pg_get_userbyid(p.proowner),
         p.prosecdef,
         p.proconfig
    INTO v_src_md5, v_owner, v_secdef, v_config
    FROM pg_catalog.pg_proc AS p
   WHERE p.oid = 'public.record_eve_governance_decision_for_worker(jsonb)'::regprocedure;

  IF v_src_md5 IS DISTINCT FROM 'df46b21e42c202f56b7fbdbbbdd21416'
     OR v_owner <> 'postgres'
     OR NOT v_secdef
     OR v_config IS DISTINCT FROM ARRAY['search_path=""'] THEN
    RAISE EXCEPTION 'al2261_unexpected_function_body: public.record_eve_governance_decision_for_worker(jsonb)'
      USING ERRCODE = '55000';
  END IF;

  SELECT pg_catalog.md5(p.prosrc),
         pg_catalog.pg_get_userbyid(p.proowner),
         p.prosecdef,
         p.proconfig
    INTO v_src_md5, v_owner, v_secdef, v_config
    FROM pg_catalog.pg_proc AS p
   WHERE p.oid = 'public.attest_eve_launch_runtime(uuid,uuid,uuid,jsonb)'::regprocedure;

  IF v_src_md5 IS DISTINCT FROM '3fbe0c89335416c562d63117d4e206a6'
     OR v_owner <> 'postgres'
     OR NOT v_secdef
     OR v_config IS DISTINCT FROM ARRAY['search_path=""'] THEN
    RAISE EXCEPTION 'al2261_unexpected_function_body: public.attest_eve_launch_runtime(uuid,uuid,uuid,jsonb)'
      USING ERRCODE = '55000';
  END IF;

  SELECT pg_catalog.md5(p.prosrc),
         pg_catalog.pg_get_userbyid(p.proowner),
         p.prosecdef,
         p.proconfig
    INTO v_src_md5, v_owner, v_secdef, v_config
    FROM pg_catalog.pg_proc AS p
   WHERE p.oid = 'private.support_inbound_routing_reviews_anchor_tenant()'::regprocedure;

  IF v_src_md5 IS DISTINCT FROM 'abce803cc60b739f67b99c57a26938ad'
     OR v_owner <> 'postgres'
     OR NOT v_secdef
     OR v_config IS DISTINCT FROM ARRAY['search_path=""'] THEN
    RAISE EXCEPTION 'al2261_unexpected_function_body: private.support_inbound_routing_reviews_anchor_tenant()'
      USING ERRCODE = '55000';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.record_eve_governance_decision_for_worker(p_record jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  INSERT INTO public.eve_run_summaries (
    id, action, target, governance_decision, decision_reason, status,
    state_version, initiated_by_profile_id, accountable_trigger, summary,
    updated_at
  )
  VALUES (
    (p_record ->> 'id')::UUID,
    p_record ->> 'action',
    NULLIF(p_record ->> 'target', ''),
    p_record ->> 'decision',
    p_record ->> 'reason',
    p_record ->> 'status',
    NULLIF(p_record ->> 'stateVersion', '')::BIGINT,
    NULLIF(p_record ->> 'initiatedByProfileId', '')::UUID,
    NULLIF(p_record ->> 'accountableTrigger', ''),
    COALESCE(p_record -> 'summary', '{}'::JSONB),
    pg_catalog.now()
  )
  ON CONFLICT (id) DO UPDATE SET
    action = EXCLUDED.action,
    target = EXCLUDED.target,
    governance_decision = EXCLUDED.governance_decision,
    decision_reason = EXCLUDED.decision_reason,
    status = EXCLUDED.status,
    state_version = EXCLUDED.state_version,
    initiated_by_profile_id = EXCLUDED.initiated_by_profile_id,
    accountable_trigger = EXCLUDED.accountable_trigger,
    summary = EXCLUDED.summary,
    updated_at = EXCLUDED.updated_at;

  RETURN TRUE;
END;
$function$;

CREATE OR REPLACE FUNCTION public.attest_eve_launch_runtime(
  p_tenant_id uuid,
  p_manifest_id uuid,
  p_operator_id uuid,
  p_target jsonb
)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_id UUID;
BEGIN
  IF p_tenant_id IS NULL OR p_manifest_id IS NULL OR p_operator_id IS NULL
     OR NOT private.eve_launch_value_ok('target', p_target) THEN
    RAISE EXCEPTION 'invalid_eve_launch_runtime_attestation' USING ERRCODE = '22023';
  END IF;
  INSERT INTO private.eve_launch_runtime_attestations (tenant_id, manifest_id, operator_id, target)
  VALUES (p_tenant_id, p_manifest_id, p_operator_id, p_target)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$function$;

DROP TRIGGER support_inbound_routing_reviews_anchor_tenant ON public.support_inbound_routing_reviews;
DROP FUNCTION private.support_inbound_routing_reviews_anchor_tenant();

GRANT EXECUTE ON FUNCTION public.set_eve_kill_switch(text, boolean, bigint, uuid, text, uuid, text, uuid, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.create_eve_model_policy_draft(jsonb, text, uuid, text, uuid, text, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.evaluate_eve_model_policy_draft(uuid, text, text, jsonb, uuid, text, uuid, text, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.activate_eve_model_policy(uuid, uuid, uuid, text, uuid, text, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.rollback_eve_model_policy(uuid, uuid, text, uuid, text, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.apply_eve_model_budget_override(uuid, uuid, text, text, bigint, bigint, bigint, bigint, timestamp with time zone, text, uuid, text, uuid, text, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.create_eve_model_budget_override(uuid, text, text, bigint, bigint, bigint, bigint, timestamp with time zone, text, uuid, text, uuid, text, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.donor_party_for_insert(uuid, uuid, text, text) TO service_role;

COMMIT;
