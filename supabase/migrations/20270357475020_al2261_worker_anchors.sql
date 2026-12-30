-- EXPAND-EXCEPTION: Revokes service_role EXECUTE on seven legacy Eve governance and model-policy functions that have zero live service-role callers (all live HTTP routes call their *_for_operator, *_for_session, or platform_* variants on caller sessions, and internal SQL callers platform.set_eve_kill_switch and private.eve_model_policy_mutate execute as postgres) and on public.donor_party_for_insert (zero direct service-role application callers; all four SQL callers execute as postgres or tenant_guard, which both retain EXECUTE). All eight functions remain defined so the running release still resolves every signature; both migration-first and code-first deployment orders keep working. issue=AL-2261
--
-- AL-2261: anchor service-role worker functions and revoke legacy service-role EXECUTE grants.
--
-- 1. public.record_eve_governance_decision_for_worker(jsonb): keep existing owner (postgres),
--    SECURITY DEFINER, empty search_path, and service_role grant; remove initiated_by_profile_id
--    from the ON CONFLICT (id) DO UPDATE SET list, guard the update with
--    WHERE public.eve_run_summaries.initiated_by_profile_id IS NOT DISTINCT FROM EXCLUDED.initiated_by_profile_id,
--    and raise 42501 when no row changes. Because the initiator never changes on update, the
--    BEFORE UPDATE trigger keeps the stored tenant_id even if the initiator's membership ends
--    mid-run, while a different person or a profileless call cannot overwrite or take over the row.
-- 2. public.attest_eve_launch_runtime(uuid, uuid, uuid, jsonb): keep existing owner (postgres),
--    SECURITY DEFINER, empty search_path, and service_role grant; share-lock the manifest by
--    (id, tenant_id) and raise missing_eve_launch_manifest (P0002) if absent.
-- 3. private.support_inbound_routing_reviews_anchor_tenant(): BEFORE INSERT OR UPDATE OF
--    tenant_id, inbound_email_id trigger on public.support_inbound_routing_reviews (owned by
--    postgres, SECURITY DEFINER, empty search_path, EXECUTE revoked from PUBLIC, anon,
--    authenticated, service_role); locks public.email_inbound_messages FOR SHARE by
--    (id, tenant_id) and raises inbound_email_anchor_not_found (42501) if absent. Leaves
--    tenant_guard.inbound_email_ensure_routing_review untouched while blocking cross-tenant
--    routing review rows from every writer. A trigger is used instead of a composite foreign
--    key because public.email_inbound_messages has no unique (tenant_id, id) key and its
--    tenant_id column is nullable for held mail. Lock order: this trigger locks
--    public.email_inbound_messages (FOR SHARE) before inserting or updating
--    public.support_inbound_routing_reviews, so any transaction touching both tables must
--    lock the message before locking or writing its routing review to avoid deadlocks.
-- 4. Revoke service_role EXECUTE on seven legacy Eve governance/model-policy functions that
--    live routes no longer reach (functions stay defined; postgres keeps EXECUTE).
-- 5. Revoke service_role EXECUTE on public.donor_party_for_insert(uuid, uuid, text, text)
--    without changing its body (postgres and tenant_guard keep EXECUTE).
--
-- Release order: migration first, then code; both orders work.
-- Rollback (rollback_20270357475020_al2261_worker_anchors.sql) checks the exact md5(prosrc) of
-- the two replaced functions and private.support_inbound_routing_reviews_anchor_tenant() before
-- restoring the prior bodies, dropping the routing-review anchor trigger and function, and
-- restoring service_role EXECUTE on the seven legacy Eve functions and public.donor_party_for_insert.
--
-- Recovery. A second run stops in the preflight DO block with 55000
-- (al2261_unexpected_function_body) once this migration has committed, because the
-- md5(prosrc) of the replaced functions no longer matches the pre-migration baseline and
-- private.support_inbound_routing_reviews_anchor_tenant() already exists.
-- Confirm it committed with this read-only check (returns true only after this file commits):
-- Check begins
-- SELECT (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid = pg_catalog.to_regprocedure('public.record_eve_governance_decision_for_worker(jsonb)')) = 'df46b21e42c202f56b7fbdbbbdd21416'
--    AND (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid = pg_catalog.to_regprocedure('public.attest_eve_launch_runtime(uuid,uuid,uuid,jsonb)')) = '3fbe0c89335416c562d63117d4e206a6'
--    AND (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid = pg_catalog.to_regprocedure('private.support_inbound_routing_reviews_anchor_tenant()')) = 'abce803cc60b739f67b99c57a26938ad'
--    AND EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'public.support_inbound_routing_reviews'::regclass AND tgname = 'support_inbound_routing_reviews_anchor_tenant' AND NOT tgisinternal)
--    AND NOT pg_catalog.has_function_privilege('service_role', 'public.donor_party_for_insert(uuid,uuid,text,text)', 'EXECUTE')
--    AND NOT pg_catalog.has_function_privilege('service_role', 'public.set_eve_kill_switch(text,boolean,bigint,uuid,text,uuid,text,uuid,text,text,text)', 'EXECUTE');
-- Check ends
-- When that SELECT returns true, record 20270357475020 in
-- supabase_migrations.schema_migrations rather than running this file again.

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

  IF v_src_md5 IS DISTINCT FROM '7bb7ba765ef4d000f21adcc33a70ebf3'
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

  IF v_src_md5 IS DISTINCT FROM '322fa95c158433391bf3ddd72c83da23'
     OR v_owner <> 'postgres'
     OR NOT v_secdef
     OR v_config IS DISTINCT FROM ARRAY['search_path=""'] THEN
    RAISE EXCEPTION 'al2261_unexpected_function_body: public.attest_eve_launch_runtime(uuid,uuid,uuid,jsonb)'
      USING ERRCODE = '55000';
  END IF;

  IF pg_catalog.to_regprocedure('private.support_inbound_routing_reviews_anchor_tenant()') IS NOT NULL
     OR EXISTS (
       SELECT 1
         FROM pg_catalog.pg_trigger
        WHERE tgrelid = 'public.support_inbound_routing_reviews'::regclass
          AND tgname = 'support_inbound_routing_reviews_anchor_tenant'
          AND NOT tgisinternal
     ) THEN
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
    accountable_trigger = EXCLUDED.accountable_trigger,
    summary = EXCLUDED.summary,
    updated_at = EXCLUDED.updated_at
  WHERE public.eve_run_summaries.initiated_by_profile_id
        IS NOT DISTINCT FROM EXCLUDED.initiated_by_profile_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'eve_run_summary_tenant_mismatch' USING ERRCODE = '42501';
  END IF;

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

  PERFORM 1
    FROM public.eve_launch_manifests AS m
   WHERE m.id = p_manifest_id
     AND m.tenant_id = p_tenant_id
     FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'missing_eve_launch_manifest' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO private.eve_launch_runtime_attestations (tenant_id, manifest_id, operator_id, target)
  VALUES (p_tenant_id, p_manifest_id, p_operator_id, p_target)
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$function$;

CREATE FUNCTION private.support_inbound_routing_reviews_anchor_tenant()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  PERFORM 1
    FROM public.email_inbound_messages AS m
   WHERE m.id = NEW.inbound_email_id
     AND m.tenant_id = NEW.tenant_id
     FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'inbound_email_anchor_not_found' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.support_inbound_routing_reviews_anchor_tenant() FROM PUBLIC, anon, authenticated, service_role;
ALTER FUNCTION private.support_inbound_routing_reviews_anchor_tenant() OWNER TO postgres;

CREATE TRIGGER support_inbound_routing_reviews_anchor_tenant
  BEFORE INSERT OR UPDATE OF tenant_id, inbound_email_id ON public.support_inbound_routing_reviews
  FOR EACH ROW EXECUTE FUNCTION private.support_inbound_routing_reviews_anchor_tenant();

REVOKE EXECUTE ON FUNCTION public.set_eve_kill_switch(text, boolean, bigint, uuid, text, uuid, text, uuid, text, text, text) FROM service_role;
REVOKE EXECUTE ON FUNCTION public.create_eve_model_policy_draft(jsonb, text, uuid, text, uuid, text, uuid, text, text) FROM service_role;
REVOKE EXECUTE ON FUNCTION public.evaluate_eve_model_policy_draft(uuid, text, text, jsonb, uuid, text, uuid, text, uuid, text, text) FROM service_role;
REVOKE EXECUTE ON FUNCTION public.activate_eve_model_policy(uuid, uuid, uuid, text, uuid, text, uuid, text, text) FROM service_role;
REVOKE EXECUTE ON FUNCTION public.rollback_eve_model_policy(uuid, uuid, text, uuid, text, uuid, text, text) FROM service_role;
REVOKE EXECUTE ON FUNCTION public.apply_eve_model_budget_override(uuid, uuid, text, text, bigint, bigint, bigint, bigint, timestamp with time zone, text, uuid, text, uuid, text, uuid, text, text) FROM service_role;
REVOKE EXECUTE ON FUNCTION public.create_eve_model_budget_override(uuid, text, text, bigint, bigint, bigint, bigint, timestamp with time zone, text, uuid, text, uuid, text, uuid, text, text) FROM service_role;
REVOKE EXECUTE ON FUNCTION public.donor_party_for_insert(uuid, uuid, text, text) FROM service_role;

COMMIT;
