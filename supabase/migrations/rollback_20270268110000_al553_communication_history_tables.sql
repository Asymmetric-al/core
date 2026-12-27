-- Down for 20270268110000_al553_communication_history_tables.sql. Only while
-- both tables are empty, and after reverting any later writer or reader.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.communication_events, public.communication_event_relations IN ACCESS EXCLUSIVE MODE;
DO $empty$
BEGIN
  IF EXISTS (SELECT FROM public.communication_events)
    OR EXISTS (SELECT FROM public.communication_event_relations) THEN
    RAISE EXCEPTION 'Communication history exists. Keep the tables and repair forward.';
  END IF;
END;
$empty$;

DELETE FROM public.field_policies
 WHERE tenant_id IS NULL
   AND record_type IN ('communication_events', 'communication_event_relations');
DROP TABLE public.communication_event_relations;
DROP TABLE public.communication_events;
DROP FUNCTION private.require_communication_recipient_member();
NOTIFY pgrst, 'reload schema';
COMMIT;
