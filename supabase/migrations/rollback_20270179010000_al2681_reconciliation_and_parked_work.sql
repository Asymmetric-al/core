-- Down for 20270179010000_al2681_reconciliation_and_parked_work.sql. Roll the
-- worker back first: the previous worker never calls the reversal comparison.
-- Restores the previous bodies of private.parked_work_page,
-- private.parked_held_collection, tenant_guard.money_apply_payment_event,
-- tenant_guard.compare_provider_payments, tenant_guard.resolve_parked_provider_work
-- and tenant_guard.run_local_giving_reconciliation by reversing each edit, and
-- removes the reversal comparison, its helpers, pass state and queue index.
-- Keeps every opened case, resolution, audit row and recorded run, and the
-- expanded checks those rows satisfy. Run as the migrating postgres role.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP FUNCTION IF EXISTS public.compare_provider_reversals(uuid,jsonb);

-- private.parked_work_page
DO $patch$
DECLARE
 definition text:=pg_catalog.pg_get_functiondef('private.parked_work_page(uuid,timestamp with time zone,uuid,integer)'::regprocedure);
 edits constant text[]:=ARRAY[
  $new$   WHERE rr.tenant_id=p_tenant AND (rr.read_started_at>statement_timestamp()-interval '1 day' OR rr.state='held')$new$,
  $old$   WHERE rr.tenant_id=p_tenant AND rr.read_started_at>statement_timestamp()-interval '1 day'$old$,
  $new$
  UNION ALL
  (SELECT 'event_case',c.id,c.created_at FROM public.payment_event_cases c
   WHERE c.tenant_id=p_tenant AND c.resolved_at IS NULL
    AND c.kind IN ('effect_missing_in_core','effect_missing_at_provider','payment_contradiction','refund_missing_in_core','refund_mismatch','dispute_missing_in_core','dispute_mismatch')
    AND (c.created_at,c.id)<(coalesce(p_before,'infinity'::timestamptz),coalesce(p_id,'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid))
   ORDER BY c.created_at DESC,c.id DESC LIMIT p_limit+1)
  UNION ALL
  (SELECT 'event',e.id,e.received_at$new$,
  $old$
  UNION ALL
  (SELECT 'event',e.id,e.received_at$old$,
  $new$'requestKind',o.request_kind,'provenance',c.provenance,$new$,
  $old$'requestKind',o.request_kind,$old$];
BEGIN
 FOR i IN 1..pg_catalog.array_length(edits,1)/2 LOOP
   IF (length(definition)-length(replace(definition,edits[2*i-1],'')))<>length(edits[2*i-1]) THEN
     RAISE EXCEPTION 'Unexpected private.parked_work_page text %',i;
   END IF;
   definition:=replace(definition,edits[2*i-1],edits[2*i]);
 END LOOP;
 EXECUTE definition;
END $patch$;

-- private.parked_held_collection
DO $patch$
DECLARE
 definition text:=pg_catalog.pg_get_functiondef('private.parked_held_collection(uuid,uuid,uuid,uuid,jsonb,jsonb)'::regprocedure);
 edits constant text[]:=ARRAY[
  $new$ IF p_event IS NOT NULL THEN
   SELECT e.stripe_event_id INTO STRICT event_name FROM public.stripe_connect_events e WHERE e.tenant_id=p_tenant AND e.id=p_event;
 END IF;$new$,
  $old$ SELECT e.stripe_event_id INTO STRICT event_name FROM public.stripe_connect_events e WHERE e.tenant_id=p_tenant AND e.id=p_event;$old$];
BEGIN
 FOR i IN 1..pg_catalog.array_length(edits,1)/2 LOOP
   IF (length(definition)-length(replace(definition,edits[2*i-1],'')))<>length(edits[2*i-1]) THEN
     RAISE EXCEPTION 'Unexpected private.parked_held_collection text %',i;
   END IF;
   definition:=replace(definition,edits[2*i-1],edits[2*i]);
 END LOOP;
 EXECUTE definition;
END $patch$;

-- tenant_guard.money_apply_payment_event
DO $patch$
DECLARE
 definition text:=pg_catalog.pg_get_functiondef('tenant_guard.money_apply_payment_event(uuid)'::regprocedure);
 edits constant text[]:=ARRAY[
  $new$
    'payment_contradiction',
    'system'
  )
  RETURNING id INTO v_task_id;

  v_case_id := NULL;
  IF v_intake.id IS NOT NULL AND (v_reason IN ('cancel_after_success', 'success_after_cancel')
      OR (v_reason = 'amount_mismatch' AND v_intake.stripe_payment_intent_id = v_pi)) THEN
    INSERT INTO public.payment_event_cases (tenant_id, kind, event_id, payment_object_id, donation_id, legal_entity_id)
    VALUES (v_event.tenant_id, 'payment_contradiction', p_event_id, v_pi, v_intake.id, v_intake.legal_entity_id)
    ON CONFLICT (tenant_id, event_id, kind) DO NOTHING
    RETURNING id INTO v_case_id;
  END IF;
$new$,
  $old$
    'payment_contradiction',
    'system'
  )
  RETURNING id INTO v_task_id;
$old$,
  $new$
      'operation_id', v_operation_id,
      'payment_object_id', v_pi
    ) || CASE WHEN v_case_id IS NULL THEN '{}'::jsonb ELSE pg_catalog.jsonb_build_object('case_id', v_case_id) END
  );
$new$,
  $old$
      'operation_id', v_operation_id,
      'payment_object_id', v_pi
    )
  );
$old$];
BEGIN
 FOR i IN 1..pg_catalog.array_length(edits,1)/2 LOOP
   IF (length(definition)-length(replace(definition,edits[2*i-1],'')))<>length(edits[2*i-1]) THEN
     RAISE EXCEPTION 'Unexpected tenant_guard.money_apply_payment_event text %',i;
   END IF;
   definition:=replace(definition,edits[2*i-1],edits[2*i]);
 END LOOP;
 EXECUTE definition;
END $patch$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION IF EXISTS tenant_guard.compare_provider_reversals(uuid,uuid,jsonb);

-- tenant_guard.compare_provider_payments
DO $patch$
DECLARE
 definition text:=pg_catalog.pg_get_functiondef('tenant_guard.compare_provider_payments(uuid,uuid,jsonb)'::regprocedure);
 edits constant text[]:=ARRAY[
  $new$
  v_opened := v_opened || private.compare_payment_absences(p_tenant_id, p_account_id, v_account.provider_account_id,
    v_binding, v_account.payments_cursor IS NULL, v_window_from, v_complete, p_page);

  UPDATE public.payment_provider_accounts
     SET payments_cursor = v_cursor,$new$,
  $old$
  UPDATE public.payment_provider_accounts
     SET payments_cursor = v_cursor,$old$];
BEGIN
 FOR i IN 1..pg_catalog.array_length(edits,1)/2 LOOP
   IF (length(definition)-length(replace(definition,edits[2*i-1],'')))<>length(edits[2*i-1]) THEN
     RAISE EXCEPTION 'Unexpected tenant_guard.compare_provider_payments text %',i;
   END IF;
   definition:=replace(definition,edits[2*i-1],edits[2*i]);
 END LOOP;
 EXECUTE definition;
END $patch$;

-- tenant_guard.resolve_parked_provider_work
DO $patch$
DECLARE
 definition text:=pg_catalog.pg_get_functiondef('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure);
 edits constant text[]:=ARRAY[
  $new$ WHERE c.tenant_id=p_tenant_id AND c.id=p_id;$new$,
  $old$ WHERE c.tenant_id=p_tenant_id AND c.id=p_id AND c.kind IN ('unmatched_payment','paid_after_abandon','paid_while_parked','amount_mismatch','operation_contradiction');$old$,
  $new$
 ELSIF p_action='abandon' AND p_lines IS NULL AND (ec.provenance='reconciliation' OR ec.kind='payment_contradiction') THEN
   INSERT INTO public.parked_provider_resolutions(tenant_id,item_kind,item_id,attempt_generation,outcome,reason,actor_user_id,assignment_id,
    source_donation_id,donation_id,evidence_event_id,provider_account_ref,livemode,payment_object_id)
   VALUES(p_tenant_id,p_kind,p_id,p_generation,'abandoned',reason,ctx.actor_id,ctx.assignment_id,v_source,v_source,v_proof,v_account,v_mode,ec.payment_object_id);
   UPDATE public.payment_event_cases c SET resolution='dismissed',resolution_reason=reason,resolved_by=ctx.actor_id,
    resolved_assignment_id=ctx.assignment_id,resolved_at=clock_timestamp(),
    resolution_details=jsonb_build_object('evidence_event_id',v_proof,'donation_id',v_source)
    WHERE c.tenant_id=p_tenant_id AND c.id=p_id AND c.resolved_at IS NULL;
   INSERT INTO public.audit_logs(tenant_id,user_id,action,resource_type,resource_id,details)
   VALUES(p_tenant_id,ctx.actor_id,'parked_provider_work_resolved',p_kind,p_id::text,jsonb_build_object('outcome','abandoned','generation',p_generation,'assignment_id',ctx.assignment_id));
   RETURN jsonb_build_object('outcome','abandoned','donationId',v_source,'replayed',false);
 ELSIF p_action<>'adopt' OR ec.kind NOT IN ('unmatched_payment','paid_after_abandon','paid_while_parked','amount_mismatch','operation_contradiction','effect_missing_in_core') THEN
   RAISE EXCEPTION 'Case is unavailable for this decision' USING ERRCODE='55000';
 END IF;$new$,
  $old$
 ELSIF p_action<>'adopt' THEN
   RAISE EXCEPTION 'Case is unavailable for this decision' USING ERRCODE='55000';
 END IF;$old$,
  $new$
 IF v_proof IS NULL AND p_kind='event_case' THEN
   IF v_live_binding NOT IN ('pending','active','restricted') THEN
     RAISE EXCEPTION 'Binding unavailable' USING ERRCODE='55000';
   END IF;
   obj:=private.parked_case_snapshot(p_tenant_id,p_id,v_account,v_mode);pi:=obj->>'id';
   IF intake.stripe_payment_intent_id IS NOT NULL AND intake.stripe_payment_intent_id<>pi THEN
     RAISE EXCEPTION 'Evidence does not identify this case' USING ERRCODE='55000';
   END IF;
 END IF;
 IF v_proof IS NOT NULL THEN
   obj:=private.parked_payment_proof(p_tenant_id,v_proof,v_account,v_mode);pi:=obj->>'id';$new$,
  $old$
 IF v_proof IS NOT NULL THEN
   obj:=private.parked_payment_proof(p_tenant_id,v_proof,v_account,v_mode);pi:=obj->>'id';$old$];
BEGIN
 FOR i IN 1..pg_catalog.array_length(edits,1)/2 LOOP
   IF (length(definition)-length(replace(definition,edits[2*i-1],'')))<>length(edits[2*i-1]) THEN
     RAISE EXCEPTION 'Unexpected tenant_guard.resolve_parked_provider_work text %',i;
   END IF;
   definition:=replace(definition,edits[2*i-1],edits[2*i]);
 END LOOP;
 EXECUTE definition;
END $patch$;

-- tenant_guard.run_local_giving_reconciliation
DO $patch$
DECLARE
 definition text:=pg_catalog.pg_get_functiondef('tenant_guard.run_local_giving_reconciliation(uuid,uuid)'::regprocedure);
 edits constant text[]:=ARRAY[
  $new$
  v_result jsonb;
  v_invariants jsonb;
  v_run uuid;
  v_started timestamptz;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.gifts.manage');
  v_run := pg_catalog.gen_random_uuid();
  v_started := pg_catalog.clock_timestamp();
$new$,
  $old$
  v_result jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.gifts.manage');
$old$,
  $new$
  ) AS paid;
  v_invariants := private.reconciliation_invariants(v_ctx.tenant_id, v_keys[1:50]);
  v_result := v_result || pg_catalog.jsonb_build_object(
    'runId', v_run,
    'invariants', v_invariants,
    'status', CASE WHEN v_result->>'status' = 'failed' OR EXISTS (
        SELECT 1 FROM pg_catalog.jsonb_each(v_invariants) AS i WHERE (i.value->>'count')::integer > 0
      ) THEN 'failed' ELSE 'succeeded' END);
  INSERT INTO public.giving_reconciliation_runs (
    id, tenant_id, run_type, status, checked_counts, findings, started_at, finished_at
  ) VALUES (
    v_run, v_ctx.tenant_id, 'full', v_result->>'status', v_result->'checkedCounts',
    pg_catalog.jsonb_build_object('after', p_after, 'nextCursor', v_result->'nextCursor',
      'items', v_result->'findings', 'invariants', v_invariants,
      'requestedBy', v_ctx.actor_id, 'assignmentId', v_ctx.assignment_id),
    v_started, pg_catalog.clock_timestamp()
  );
  RETURN v_result;
END;$new$,
  $old$
  ) AS paid;
  RETURN v_result;
END;$old$];
BEGIN
 FOR i IN 1..pg_catalog.array_length(edits,1)/2 LOOP
   IF (length(definition)-length(replace(definition,edits[2*i-1],'')))<>length(edits[2*i-1]) THEN
     RAISE EXCEPTION 'Unexpected tenant_guard.run_local_giving_reconciliation text %',i;
   END IF;
   definition:=replace(definition,edits[2*i-1],edits[2*i]);
 END LOOP;
 EXECUTE definition;
END $patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION IF EXISTS private.open_comparison_case(uuid,uuid,text,text,text,uuid,uuid,jsonb,text,text);
DROP FUNCTION IF EXISTS private.compare_bound_reversal(uuid,uuid,text,uuid,text,jsonb,timestamptz);
DROP FUNCTION IF EXISTS private.compare_payment_absences(uuid,uuid,text,uuid,boolean,timestamptz,boolean,jsonb);
DROP FUNCTION IF EXISTS private.parked_case_snapshot(uuid,uuid,text,boolean);
DROP FUNCTION IF EXISTS private.reconciliation_invariants(uuid,uuid[]);
DROP TABLE IF EXISTS private.provider_comparison_seen;
DROP TABLE IF EXISTS private.provider_comparison_passes;
DROP INDEX IF EXISTS public.parked_work_comparison_case_page;
DROP POLICY IF EXISTS tenant_guard_isolation ON public.giving_reconciliation_runs;
REVOKE INSERT ON public.giving_reconciliation_runs FROM tenant_guard;

NOTIFY pgrst,'reload schema';
COMMIT;
