-- AL-570. A fact and its source are optional together. Existing rows stay untouched.
-- EXPAND-EXCEPTION: No application writer deletes parties. Removing the old service_role DELETE prevents erasing a documented kind. issue=AL-570
-- Locks. ACCESS EXCLUSIVE on parties for metadata only. Validate after the index build.
-- Recovery. A second run stops at ADD COLUMN (42701). This file committed if true:
--   SELECT EXISTS (SELECT FROM pg_catalog.pg_trigger WHERE tgrelid = 'public.parties'::regclass
--     AND tgname = 'parties_guard_party_kind');
-- Down: rollback_20270357366607_al570_party_kind.sql after the subtypes and index.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.parties
  ADD COLUMN party_kind text,
  ADD COLUMN party_kind_source text,
  ADD CONSTRAINT parties_party_kind_check
    CHECK (party_kind IN ('person', 'household', 'org')) NOT VALID,
  ADD CONSTRAINT parties_party_kind_source_check
    CHECK (party_kind_source IN ('staff', 'import', 'ministry', 'donor_type')) NOT VALID,
  ADD CONSTRAINT parties_party_kind_documented_check
    CHECK ((party_kind IS NULL) = (party_kind_source IS NULL)) NOT VALID;

REVOKE DELETE ON public.parties FROM service_role;

CREATE FUNCTION private.guard_party_kind()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF OLD.party_kind IS NOT NULL AND
     (NEW.party_kind, NEW.party_kind_source) IS DISTINCT FROM (OLD.party_kind, OLD.party_kind_source) THEN
    RAISE EXCEPTION 'A recorded kind and its source are permanent.' USING ERRCODE = '23514';
  END IF;

  IF OLD.party_kind IS NULL AND NEW.party_kind = 'household' THEN
    RAISE EXCEPTION 'A household needs a new party.' USING ERRCODE = '23514';
  END IF;

  IF NEW.party_kind = 'org' AND EXISTS (
    SELECT FROM public.missionaries m WHERE (m.tenant_id, m.party_id) = (NEW.tenant_id, NEW.id)
  ) THEN
    RAISE EXCEPTION 'A worker must be a person.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.guard_party_kind() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER parties_guard_party_kind
  BEFORE UPDATE OF party_kind, party_kind_source ON public.parties
  FOR EACH ROW EXECUTE FUNCTION private.guard_party_kind();

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'parties', k, s, false, false, false, 'internal'
  FROM unnest(ARRAY['party_kind', 'party_kind_source']) k
 CROSS JOIN unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) s
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

COMMIT;
