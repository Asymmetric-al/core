-- Rollback of 20270357368100_al2671_partner_gifts.sql: drops the reader it added.
--
-- Run it as the migrating postgres role after the release that calls
-- public.missionary_partner_gifts is no longer serving. That release shows an
-- error on the Giving tab without the reader; nothing else needs it.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.missionary_partner_gifts(uuid);

NOTIFY pgrst, 'reload schema';

COMMIT;
