-- Parked payment follow-ups. Catalog and function-object locks only. No historical financial rows are rewritten.
-- Down: restore the previous application, then run rollback_20270118010000_wp8c2_parked_followups.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

-- Check the carried disputes while the original intake is locked.
DO $edit$
DECLARE body text := pg_catalog.pg_get_functiondef('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure);
 before_text constant text := $before$     v_target:=private.parked_held_collection(p_tenant_id,v_source,v_binding,v_proof,obj,p_lines);$before$;
 after_text constant text := $after$     IF EXISTS (
       SELECT 1 FROM public.gift_disputes q
        WHERE q.tenant_id=p_tenant_id AND q.donation_id=v_source AND q.provider_account_ref=v_account
          AND q.livemode=v_mode AND q.payment_intent_id=pi
        HAVING bool_or(q.currency IS DISTINCT FROM (obj->>'currency'))
            OR sum(CASE WHEN q.status='lost' THEN q.amount_cents ELSE q.reserved_cents END)>(obj->>'amount_received')::bigint
     ) THEN
       RAISE EXCEPTION 'The collection cannot cover its disputes.' USING ERRCODE='55000', HINT='PARKED_DISPUTE_EXPOSURE';
     END IF;
     v_target:=private.parked_held_collection(p_tenant_id,v_source,v_binding,v_proof,obj,p_lines);$after$;
 at_pos integer := strpos(body,before_text);
BEGIN
 IF at_pos=0 OR strpos(substr(body,at_pos+length(before_text)),before_text)>0 THEN
   RAISE EXCEPTION 'Unexpected definition of tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)';
 END IF;
 EXECUTE replace(body,before_text,after_text);
END $edit$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst,'reload schema';
COMMIT;
