-- Rollback for 20270357366801_al1668_unassigned_conversations.sql
-- Go back to a release that does not read the Unassigned view from the database first: the
-- release that does shows the view as unavailable without this function. No row changes.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.unassigned_support_conversations(uuid, text, text, text[], text, timestamptz, text, integer);
DROP INDEX public.support_conversations_unassigned_idx;

NOTIFY pgrst, 'reload schema';

COMMIT;
