-- AL-3339 ISM-02. AL-3627 gave the recurring worker two card-update events.
-- Staff could not list or retry one that was dead-lettered, because the
-- recovery decision did not name them. The worker needs only the stored
-- event, so the decision is 'stored' and no provider read is made.
-- Both functions keep their signatures, owners and grants. The previous build
-- labels the new event types "Provider event".
-- Check: SELECT pg_get_functiondef('private.provider_event_recovery(uuid,text,boolean,text,jsonb)'::regprocedure) LIKE '%payment_method.updated%';
-- Down: rollback_20270320020000_al3339_card_event_retry.sql
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $patch$
DECLARE
 definition text:=pg_catalog.pg_get_functiondef('private.provider_event_recovery(uuid,text,boolean,text,jsonb)'::regprocedure);
 old_text constant text:=$old$'invoice.voided','customer.subscription.updated','customer.subscription.deleted') THEN$old$;
BEGIN
 IF (length(definition)-length(replace(definition,old_text,'')))<>length(old_text) THEN
   RAISE EXCEPTION 'Unexpected private.provider_event_recovery text';
 END IF;
 EXECUTE replace(definition,old_text,$new$'invoice.voided','customer.subscription.updated','customer.subscription.deleted',
                                      'payment_method.updated','payment_method.automatically_updated') THEN$new$);
END $patch$;

DO $patch$
DECLARE
 definition text:=pg_catalog.pg_get_functiondef('private.parked_work_page(uuid,timestamp with time zone,uuid,integer)'::regprocedure);
 old_text constant text:=$old$'customer.subscription.updated','customer.subscription.deleted','v2.core.account.closed') THEN e.event_type$old$;
BEGIN
 IF (length(definition)-length(replace(definition,old_text,'')))<>length(old_text) THEN
   RAISE EXCEPTION 'Unexpected private.parked_work_page text';
 END IF;
 EXECUTE replace(definition,old_text,$new$'customer.subscription.updated','customer.subscription.deleted',
                           'payment_method.updated','payment_method.automatically_updated','v2.core.account.closed') THEN e.event_type$new$);
END $patch$;

COMMIT;
