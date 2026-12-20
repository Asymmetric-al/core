-- AL-3339 ISM-02. Staff retry reaches every dead-lettered inbound event that a
-- worker applies. Parked work lists, and a staff retry requeues, a test-mode
-- invoice or subscription event of the types recurring_due_work applies
-- (invoice.created, invoice.finalized, invoice.paid, invoice.payment_failed,
-- invoice.voided, customer.subscription.updated, customer.subscription.deleted)
-- and an account event the connect webhook stores for a known account
-- (v2.core.account%, never v2.core.account_%), which money_due_work applies
-- after a fresh account read. These sat in dead_letter with no decision and kept tenant
-- close blocked. The retry itself is unchanged: by generation, for one more
-- leased attempt, never for an operation contradiction. The reducers keep their
-- own guards: an invoice's status only advances, a subscription's older report
-- is stale, and a disconnected binding stays disconnected. Any other type stays
-- out of retry because no worker applies it.
-- LOCK-REVIEWED: issue=AL-3339 Both dynamic function definitions name stripe_connect_events without running their bodies. Validating the SQL page body takes AccessShareLock on it; nothing scans or rewrites it.
-- EXPAND-EXCEPTION: The final REVOKE removes only this transaction's temporary CREATE grant on tenant_guard. issue=AL-3339
-- Function DDL locks catalog objects only. No event, ledger or payment row
-- changes. The previous build lists and retries a subset and keeps working.
-- Apply after 20270264010000, whose index the new page branch reads. A second
-- run fails at its first unmatched edit and changes nothing.
-- Read-only committed check:
-- SELECT pg_get_functiondef('private.parked_work_page(uuid,timestamp with time zone,uuid,integer)'::regprocedure) LIKE '%v2.core.account%';
-- Down: run rollback_20270264020000_al3339_parked_recurring_account_event_retry.sql
-- as the migrating postgres role. An event already requeued stays requeued.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- List the recurring and account events after the payment events.
DO $patch$
DECLARE
 definition text:=pg_catalog.pg_get_functiondef('private.parked_work_page(uuid,timestamp with time zone,uuid,integer)'::regprocedure);
 edits constant text[]:=ARRAY[
  $old$   ORDER BY e.received_at DESC,e.id DESC LIMIT p_limit+1)
  ORDER BY created_at DESC,id DESC LIMIT p_limit+1$old$,
  $new$   ORDER BY e.received_at DESC,e.id DESC LIMIT p_limit+1)
  UNION ALL
  (SELECT 'event',e.id,e.received_at FROM public.stripe_connect_events e WHERE e.tenant_id=p_tenant AND e.processing_status='dead_letter' AND e.processing_outcome->>'outcome' IS DISTINCT FROM 'operation_contradiction'
    AND ((NOT e.livemode AND e.event_type IN ('invoice.created','invoice.finalized','invoice.paid','invoice.payment_failed','invoice.voided','customer.subscription.updated','customer.subscription.deleted'))
      OR (e.event_type LIKE 'v2.core.account%' AND left(e.event_type,16)<>'v2.core.account_'))
    AND (e.received_at,e.id)<(coalesce(p_before,'infinity'::timestamptz),coalesce(p_id,'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid))
   ORDER BY e.received_at DESC,e.id DESC LIMIT p_limit+1)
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

-- Retry the same families the page lists.
DO $patch$
DECLARE
 definition text:=pg_catalog.pg_get_functiondef('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure);
 edits constant text[]:=ARRAY[
  $old$OR e.event_type LIKE 'charge.refund%' OR e.event_type LIKE 'charge.dispute.%') FOR NO KEY UPDATE;$old$,
  $new$OR e.event_type LIKE 'charge.refund%' OR e.event_type LIKE 'charge.dispute.%'
     OR (NOT e.livemode AND e.event_type IN ('invoice.created','invoice.finalized','invoice.paid','invoice.payment_failed','invoice.voided','customer.subscription.updated','customer.subscription.deleted'))
     OR (e.event_type LIKE 'v2.core.account%' AND left(e.event_type,16)<>'v2.core.account_')) FOR NO KEY UPDATE;$new$,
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
