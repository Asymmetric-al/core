-- AL-3339 ISM-02d. Reconcile earlier reviews against the observation just
-- accepted under the dispute lock. Equal timestamps keep the current owner.
-- Only the reducer definition changes. No backfill or additional claims.
-- EXPAND-EXCEPTION: The revoke removes only the temporary schema CREATE grant made in this transaction to replace the function as its owner. Runtime privileges stay unchanged. issue=AL-3339
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  target regprocedure := 'tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)'::regprocedure;
  body text := pg_get_functiondef(target);
  original constant text := $old$     ELSIF c.status=next_state THEN
       UPDATE public.gift_disputes d SET observed_at=e.event_created_at,last_event_id=p_event_id
        WHERE d.tenant_id=p_tenant_id AND d.id=c.id AND d.observed_at<e.event_created_at;$old$;
  revised constant text := $new$     ELSIF c.status=next_state THEN
       IF c.observed_at<e.event_created_at THEN
         UPDATE public.gift_disputes d SET observed_at=e.event_created_at,last_event_id=p_event_id
          WHERE d.tenant_id=p_tenant_id AND d.id=c.id RETURNING * INTO STRICT c;
       END IF;$new$;
BEGIN
  IF cardinality(string_to_array(body, original)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE replace(body, original, revised);
END
$patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
COMMIT;
