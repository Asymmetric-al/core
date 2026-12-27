-- AL-3339 ISM-23. Guard new snoozes without rewriting unknown legacy
-- deadlines or blocking assignment, notes and other unrelated changes.
-- Down: restore only the inbound status assignment below from 20270135010000
-- under the same owner, drop the trigger then its function. Do not roll back
-- admitted messages, counts or subsequent staff decisions.
-- EXPAND-EXCEPTION: Remove only this transaction's temporary schema CREATE grant. issue=AL-3339
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Enforce the deadline on the actual write, including direct staff updates
-- and old macros. The macro command isolates a failed step in a subtransaction.
CREATE FUNCTION private.check_support_snooze()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF NEW.snoozed_until IS NULL OR NOT pg_catalog.isfinite(NEW.snoozed_until)
     OR NEW.snoozed_until <= pg_catalog.statement_timestamp() THEN
    RAISE EXCEPTION 'A snooze requires a future wake time.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.check_support_snooze() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER support_conversation_snooze_deadline
BEFORE INSERT OR UPDATE OF status, snoozed_until ON public.support_conversations
FOR EACH ROW WHEN (NEW.status = 'snoozed')
EXECUTE FUNCTION private.check_support_snooze();

-- Only the first insertion of a routed customer message reaches this update.
-- Keep the tenant guard, thread matching and locked duplicate return in place.
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $patch$
DECLARE
  target regprocedure := 'tenant_guard.inbound_email_route_to_support_hub(uuid,uuid,text,text,text,text[],text[],text[],text,text,text,text[],text,text,timestamptz)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  previous text := $old$last_message_direction = 'inbound',
         status = CASE WHEN c.status = 'resolved' THEN 'open' ELSE c.status END,
         resolved_at = CASE WHEN c.status = 'resolved' THEN NULL ELSE c.resolved_at END,$old$;
  replacement text := $new$last_message_direction = 'inbound',
         status = 'open',
         snoozed_until = NULL,
         resolved_at = NULL,$new$;
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(body, previous)) <> 2 THEN
    RAISE EXCEPTION 'Expected exactly one Support inbound transition';
  END IF;
  EXECUTE pg_catalog.replace(body, previous, replacement);
END;
$patch$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
COMMIT;
