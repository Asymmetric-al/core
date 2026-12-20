-- Down for 20270264020000_al3339_parked_recurring_account_event_retry.sql.
-- Reverses its edits to private.parked_work_page and
-- tenant_guard.resolve_parked_provider_work: parked work again lists and
-- retries payment, refund and dispute events only. An invoice, subscription or
-- account event already requeued stays requeued for its worker; one still in
-- dead_letter again has no staff retry. Run as the migrating postgres role.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $patch$
DECLARE
 definition text:=pg_catalog.pg_get_functiondef('private.parked_work_page(uuid,timestamp with time zone,uuid,integer)'::regprocedure);
 edits constant text[]:=ARRAY[
  $old$   ORDER BY e.received_at DESC,e.id DESC LIMIT p_limit+1)
  UNION ALL
  (SELECT 'event',e.id,e.received_at FROM public.stripe_connect_events e WHERE e.tenant_id=p_tenant AND e.processing_status='dead_letter' AND e.processing_outcome->>'outcome' IS DISTINCT FROM 'operation_contradiction'
    AND ((NOT e.livemode AND e.event_type IN ('invoice.created','invoice.finalized','invoice.paid','invoice.payment_failed','invoice.voided','customer.subscription.updated','customer.subscription.deleted'))
      OR (e.event_type LIKE 'v2.core.account%' AND left(e.event_type,16)<>'v2.core.account_'))
    AND (e.received_at,e.id)<(coalesce(p_before,'infinity'::timestamptz),coalesce(p_id,'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid))
   ORDER BY e.received_at DESC,e.id DESC LIMIT p_limit+1)
  ORDER BY created_at DESC,id DESC LIMIT p_limit+1$old$,
  $new$   ORDER BY e.received_at DESC,e.id DESC LIMIT p_limit+1)
  ORDER BY created_at DESC,id DESC LIMIT p_limit+1$new$];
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
  $old$OR e.event_type LIKE 'charge.refund%' OR e.event_type LIKE 'charge.dispute.%'
     OR (NOT e.livemode AND e.event_type IN ('invoice.created','invoice.finalized','invoice.paid','invoice.payment_failed','invoice.voided','customer.subscription.updated','customer.subscription.deleted'))
     OR (e.event_type LIKE 'v2.core.account%' AND left(e.event_type,16)<>'v2.core.account_')) FOR NO KEY UPDATE;$old$,
  $new$OR e.event_type LIKE 'charge.refund%' OR e.event_type LIKE 'charge.dispute.%') FOR NO KEY UPDATE;$new$,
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

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
