-- Rollback of 20270357403000_al634_match_sight.sql.
-- It refuses once a row is written: the table is the only place that says who asked for a
-- protected record. Roll the application back first.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.sensitive_read_audit IN ACCESS EXCLUSIVE MODE;
DO $unused$
BEGIN
  IF EXISTS (SELECT FROM public.sensitive_read_audit) THEN
    RAISE EXCEPTION 'A read of a protected record is on file. Keep it and repair forward.';
  END IF;
END;
$unused$;

DROP FUNCTION public.crm_staff_parties(uuid, uuid[]);
DROP FUNCTION public.crm_match_sight(uuid, uuid, uuid[]);
DROP FUNCTION public.record_restricted_matches(uuid, uuid, uuid, text[], uuid[]);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.record_restricted_matches(uuid, uuid, uuid, text[], uuid[]);
RESET ROLE;
DROP TABLE public.sensitive_read_audit;
DELETE FROM public.field_policies WHERE record_type = 'sensitive_read_audit';

NOTIFY pgrst, 'reload schema';

COMMIT;
