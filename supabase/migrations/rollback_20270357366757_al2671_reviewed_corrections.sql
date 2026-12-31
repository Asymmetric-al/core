-- Rollback of 20270357366757_al2671_reviewed_corrections.sql (AL-2671).
-- Drops the added functions. The commands they call never changed. Take back the
-- release that calls the reviewed commands first: without them it refuses every
-- correction and writes nothing. It can run more than once.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.apply_reviewed_gift_item(uuid, uuid, text, jsonb, integer, text, boolean, text);
DROP FUNCTION IF EXISTS public.request_reviewed_gift_change(uuid, uuid, text, jsonb, integer, text, boolean, text);
DROP FUNCTION IF EXISTS public.decide_reviewed_gift_change(uuid, text, text, boolean, text);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION IF EXISTS tenant_guard.apply_reviewed_gift_item(uuid, uuid, uuid, text, jsonb, integer, text, boolean, text);
DROP FUNCTION IF EXISTS tenant_guard.request_reviewed_gift_change(uuid, uuid, uuid, text, jsonb, integer, text, boolean, text);
DROP FUNCTION IF EXISTS tenant_guard.decide_reviewed_gift_change(uuid, uuid, text, text, boolean, text);
RESET ROLE;
DROP FUNCTION IF EXISTS private.require_reviewed_effect(uuid, uuid, integer, text, jsonb, uuid, text);
DROP FUNCTION IF EXISTS private.hold_reviewed_gift(uuid, uuid, text, jsonb);

NOTIFY pgrst, 'reload schema';
COMMIT;
