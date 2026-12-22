-- AL-3339 ISM-02. Retry dead-lettered recurring and account events only
-- where the worker has the evidence or can obtain it in test mode. Check
-- the original account and mode again when granting a lease. A disconnected
-- account cannot be reactivated, so an obsolete update needs no snapshot.
-- A paid renewal still needs payment evidence. Never fabricate a snapshot.
-- LOCK-REVIEWED: issue=AL-3339 The function definitions name stripe_connect_events but run no worker or data updates. Validating the page takes AccessShareLock only.
-- EXPAND-EXCEPTION: The final REVOKE removes only this transaction's temporary CREATE grant on tenant_guard. issue=AL-3339
-- Apply after 20270311050000 and before deploying the readers. All additions
-- to JSON are optional for the previous build. No existing grants change.
-- Check: SELECT to_regprocedure('private.provider_event_recovery(uuid,text,boolean,text,jsonb)') IS NOT NULL;
-- Down: rollback_20270311060000_al3339_parked_recurring_account_event_retry.sql
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- One decision for the page, the command and the worker's lease. NULL means
-- no supported recovery. Stored facts do not require provider access. A paid
-- subscription invoice with a nonzero balance needs a fresh payments read.
CREATE FUNCTION private.provider_event_recovery(
 p_tenant_id uuid, p_account text, p_live boolean, p_type text, p_payload jsonb
) RETURNS text LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
 is_account boolean := p_type LIKE 'v2.core.account%' AND left(p_type,16)<>'v2.core.account_';
 disconnected boolean;
BEGIN
 IF NOT is_account AND p_type NOT IN ('invoice.created','invoice.finalized','invoice.paid','invoice.payment_failed',
                                      'invoice.voided','customer.subscription.updated','customer.subscription.deleted') THEN
   RETURN NULL;
 END IF;
 IF p_live AND p_type<>'v2.core.account.closed' THEN RETURN NULL; END IF;

 SELECT bool_and(b.status='disconnected') INTO disconnected
 FROM public.payment_account_bindings b
 WHERE b.tenant_id=p_tenant_id AND b.provider_account_ref=p_account AND b.livemode=p_live
 HAVING bool_and(b.status='disconnected') OR bool_and(b.status<>'disconnected');
 IF disconnected IS NULL THEN RETURN NULL; END IF;

 IF p_type='v2.core.account.closed' THEN RETURN 'stored'; END IF;
 IF is_account THEN RETURN CASE WHEN disconnected THEN 'unchanged' ELSE 'read' END; END IF;
 IF p_type='invoice.paid'
    AND jsonb_typeof(p_payload#>'{data,object,parent,subscription_details,subscription}')='string'
    AND p_payload#>'{data,object,amount_due}' IS DISTINCT FROM '0'::jsonb THEN
   RETURN CASE WHEN NOT disconnected THEN 'read' END;
 END IF;
 RETURN 'stored';
END $function$;
REVOKE ALL ON FUNCTION private.provider_event_recovery(uuid,text,boolean,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.provider_event_recovery(uuid,text,boolean,text,jsonb) TO tenant_guard;

DO $patch$
DECLARE
 definition text:=pg_catalog.pg_get_functiondef('private.parked_work_page(uuid,timestamp with time zone,uuid,integer)'::regprocedure);
 edits constant text[]:=ARRAY[
  $old$   ORDER BY e.received_at DESC,e.id DESC LIMIT p_limit+1)
  ORDER BY created_at DESC,id DESC LIMIT p_limit+1$old$,
  $new$   ORDER BY e.received_at DESC,e.id DESC LIMIT p_limit+1)
  UNION ALL
  (SELECT 'event',e.id,e.received_at FROM public.stripe_connect_events e WHERE e.tenant_id=p_tenant AND e.processing_status='dead_letter' AND e.processing_outcome->>'outcome' IS DISTINCT FROM 'operation_contradiction'
    AND private.provider_event_recovery(e.tenant_id,e.provider_account_id,e.livemode,e.event_type,e.raw_payload) IS NOT NULL
    AND (e.received_at,e.id)<(coalesce(p_before,'infinity'::timestamptz),coalesce(p_id,'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid))
   ORDER BY e.received_at DESC,e.id DESC LIMIT p_limit+1)
  ORDER BY created_at DESC,id DESC LIMIT p_limit+1$new$,
  $old$'kind',p.kind,'createdAt',p.created_at,$old$,
  $new$'kind',p.kind,'createdAt',p.created_at,
   'eventType',CASE WHEN p.kind='event' THEN CASE
     WHEN e.event_type IN ('invoice.created','invoice.finalized','invoice.paid','invoice.payment_failed','invoice.voided',
                           'customer.subscription.updated','customer.subscription.deleted','v2.core.account.closed') THEN e.event_type
     WHEN e.event_type LIKE 'v2.core.account%' THEN 'account'
     WHEN e.event_type LIKE 'charge.dispute.%' THEN 'dispute'
     WHEN e.event_type LIKE 'refund.%' OR e.event_type LIKE 'charge.refund%' THEN 'refund'
     ELSE 'payment' END END,$new$];
BEGIN
 FOR i IN 1..pg_catalog.array_length(edits,1)/2 LOOP
   IF (length(definition)-length(replace(definition,edits[2*i-1],'')))<>length(edits[2*i-1]) THEN
     RAISE EXCEPTION 'Unexpected private.parked_work_page text %',i;
   END IF;
   definition:=replace(definition,edits[2*i-1],edits[2*i]);
 END LOOP;
 EXECUTE definition;
END $patch$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
 definition text:=pg_catalog.pg_get_functiondef('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure);
 edits constant text[]:=ARRAY[
  $old$OR e.event_type LIKE 'charge.refund%' OR e.event_type LIKE 'charge.dispute.%') FOR NO KEY UPDATE;$old$,
  $new$OR e.event_type LIKE 'charge.refund%' OR e.event_type LIKE 'charge.dispute.%'
     OR private.provider_event_recovery(e.tenant_id,e.provider_account_id,e.livemode,e.event_type,e.raw_payload) IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.parked_provider_resolutions r WHERE r.tenant_id=p_tenant_id
       AND r.item_kind='event' AND r.item_id=e.id AND r.attempt_generation=p_generation AND r.outcome='retried')) FOR NO KEY UPDATE;$new$,
  $old$ LANGUAGE plpgsql
$old$,
  $new$ LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE
$new$];
BEGIN
 FOR i IN 1..pg_catalog.array_length(edits,1)/2 LOOP
   IF (length(definition)-length(replace(definition,edits[2*i-1],'')))<>length(edits[2*i-1]) THEN
     RAISE EXCEPTION 'Unexpected tenant_guard.resolve_parked_provider_work text %',i;
   END IF;
   definition:=replace(definition,edits[2*i-1],edits[2*i]);
 END LOOP;
 EXECUTE definition;
END $patch$;

DO $patch$
DECLARE
 definition text:=pg_catalog.pg_get_functiondef('tenant_guard.claim_provider_event(uuid,uuid,integer)'::regprocedure);
 edits constant text[]:=ARRAY[
  $old$    'outcome', 'claimed',$old$,
  $new$    'provider_read_account', CASE WHEN private.provider_event_recovery(
       p_tenant_id,v_event.provider_account_id,v_event.livemode,v_event.event_type,v_event.raw_payload)='read'
       THEN v_event.provider_account_id END,
    'outcome', 'claimed',$new$,
  $old$ LANGUAGE plpgsql
$old$,
  $new$ LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE
$new$];
BEGIN
 FOR i IN 1..pg_catalog.array_length(edits,1)/2 LOOP
   IF (length(definition)-length(replace(definition,edits[2*i-1],'')))<>length(edits[2*i-1]) THEN
     RAISE EXCEPTION 'Unexpected tenant_guard.claim_provider_event text %',i;
   END IF;
   definition:=replace(definition,edits[2*i-1],edits[2*i]);
 END LOOP;
 EXECUTE definition;
END $patch$;

DO $patch$
DECLARE
 definition text:=pg_catalog.pg_get_functiondef('tenant_guard.apply_account_event(uuid,uuid,integer,jsonb)'::regprocedure);
 edits constant text[]:=ARRAY[
  $old$  IF v_event.event_type <> 'v2.core.account.closed'
     AND (
       p_snapshot IS NULL
       OR pg_catalog.jsonb_typeof(p_snapshot) <> 'object'
     ) THEN
    RAISE EXCEPTION 'An account snapshot fetched from the provider is required' USING ERRCODE = '22023';
  END IF;

  IF p_snapshot IS NOT NULL$old$,
  $new$  IF p_snapshot IS NOT NULL AND pg_catalog.jsonb_typeof(p_snapshot) <> 'object' THEN
    RAISE EXCEPTION 'Invalid account snapshot' USING ERRCODE = '22023';
  END IF;

  IF p_snapshot IS NOT NULL$new$,
  $old$  IF v_binding.status = 'disconnected' THEN$old$,
  $new$  IF p_snapshot IS NULL AND v_event.event_type <> 'v2.core.account.closed'
     AND NOT (v_binding.status='disconnected' AND v_event.event_type LIKE 'v2.core.account%'
              AND left(v_event.event_type,16)<>'v2.core.account_') THEN
    RAISE EXCEPTION 'An account snapshot fetched from the provider is required' USING ERRCODE = '22023';
  END IF;

  IF v_binding.status = 'disconnected' THEN$new$,
  $old$         state_synced_at = v_now,$old$,
  $new$         state_synced_at = CASE WHEN p_snapshot IS NULL AND NOT v_closed THEN state_synced_at ELSE v_now END,$new$,
  $old$ LANGUAGE plpgsql
$old$,
  $new$ LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE
$new$];
BEGIN
 FOR i IN 1..pg_catalog.array_length(edits,1)/2 LOOP
   IF (length(definition)-length(replace(definition,edits[2*i-1],'')))<>length(edits[2*i-1]) THEN
     RAISE EXCEPTION 'Unexpected tenant_guard.apply_account_event text %',i;
   END IF;
   definition:=replace(definition,edits[2*i-1],edits[2*i]);
 END LOOP;
 EXECUTE definition;
END $patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
