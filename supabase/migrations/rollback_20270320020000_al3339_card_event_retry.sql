-- AL-3339 ISM-02. Stop listing and retrying dead-lettered card-update events.
-- Events already requeued and their recorded decisions stay as they are.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $patch$
DECLARE
 definition text:=pg_catalog.pg_get_functiondef('private.parked_work_page(uuid,timestamp with time zone,uuid,integer)'::regprocedure);
 old_text constant text:=$old$'customer.subscription.updated','customer.subscription.deleted',
                           'payment_method.updated','payment_method.automatically_updated','v2.core.account.closed') THEN e.event_type$old$;
BEGIN
 IF (length(definition)-length(replace(definition,old_text,'')))<>length(old_text) THEN
   RAISE EXCEPTION 'Unexpected private.parked_work_page text';
 END IF;
 EXECUTE replace(definition,old_text,$new$'customer.subscription.updated','customer.subscription.deleted','v2.core.account.closed') THEN e.event_type$new$);
END $patch$;

DO $patch$
DECLARE
 definition text:=pg_catalog.pg_get_functiondef('private.provider_event_recovery(uuid,text,boolean,text,jsonb)'::regprocedure);
 old_text constant text:=$old$'invoice.voided','customer.subscription.updated','customer.subscription.deleted',
                                      'payment_method.updated','payment_method.automatically_updated') THEN$old$;
BEGIN
 IF (length(definition)-length(replace(definition,old_text,'')))<>length(old_text) THEN
   RAISE EXCEPTION 'Unexpected private.provider_event_recovery text';
 END IF;
 EXECUTE replace(definition,old_text,$new$'invoice.voided','customer.subscription.updated','customer.subscription.deleted') THEN$new$);
END $patch$;

COMMIT;
