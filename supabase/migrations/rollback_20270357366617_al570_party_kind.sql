-- AL-570. Only after the subtypes and their key have been removed.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TRIGGER IF EXISTS parties_guard_party_kind ON public.parties;
DROP FUNCTION IF EXISTS private.guard_party_kind();
GRANT DELETE ON public.parties TO service_role;
ALTER TABLE public.parties DROP COLUMN IF EXISTS party_kind, DROP COLUMN IF EXISTS party_kind_source;
DELETE FROM public.field_policies
 WHERE tenant_id IS NULL AND record_type = 'parties' AND field_key IN ('party_kind', 'party_kind_source');

COMMIT;
