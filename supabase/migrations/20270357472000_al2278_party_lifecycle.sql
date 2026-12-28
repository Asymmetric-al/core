-- AL-2278. Parties start active with an empty text array of tags and no survivor.
-- Before the release. Check existing redirects. Expect zero in both columns.
-- SELECT count(*) FILTER (WHERE a.party_kind IS NULL OR b.party_kind IS NULL
--                          OR a.party_kind <> b.party_kind) AS invalid_kinds,
--        count(next.merged_donor_id) AS redirected_survivors
--   FROM public.donor_merge_redirects r
--   JOIN public.donors src ON (src.tenant_id, src.id) = (r.tenant_id, r.merged_donor_id)
--   JOIN public.donors dst ON (dst.tenant_id, dst.id) = (r.tenant_id, r.surviving_donor_id)
--   JOIN public.parties a ON (a.tenant_id, a.id) = (src.tenant_id, src.party_id)
--   JOIN public.parties b ON (b.tenant_id, b.id) = (dst.tenant_id, dst.party_id)
--   LEFT JOIN public.donor_merge_redirects next
--     ON (next.tenant_id, next.merged_donor_id) = (r.tenant_id, r.surviving_donor_id);
--
-- Locks. ACCESS EXCLUSIVE on parties for metadata only. Validate in a later file.
-- Installing triggers takes SHARE ROW EXCLUSIVE on donors and donor_merge_redirects.
-- Recovery. A second run succeeds and changes nothing. This file has committed
-- if this returns true:
--   SELECT EXISTS (SELECT FROM pg_catalog.pg_trigger WHERE tgrelid = 'public.donors'::regclass
--     AND tgname = 'donors_guard_redirected_move');
-- Down: rollback_20270357472000_al2278_party_lifecycle.sql after the index.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.parties
  ADD COLUMN IF NOT EXISTS lifecycle_status text NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS merged_into_party_id uuid;

COMMENT ON COLUMN public.parties.lifecycle_status IS
  'Active by default. A merge is recorded only by the survivor pointer.';
COMMENT ON COLUMN public.parties.tags IS
  'Flat labels on this party. Defaults to an empty text array.';
COMMENT ON COLUMN public.parties.merged_into_party_id IS
  'NULL by default. A merge names a survivor of the same tenant and known kind.';

DO $$
DECLARE
  existing text[];
BEGIN
  SELECT ARRAY(SELECT conname::text FROM pg_catalog.pg_constraint
                WHERE conrelid = 'public.parties'::regclass) INTO existing;

  IF NOT 'parties_lifecycle_status_check' = ANY(existing) THEN
    ALTER TABLE public.parties ADD CONSTRAINT parties_lifecycle_status_check
      CHECK (lifecycle_status IN ('active', 'inactive', 'archived', 'deceased')) NOT VALID;
  END IF;
  IF NOT 'parties_merged_into_not_self_check' = ANY(existing) THEN
    ALTER TABLE public.parties ADD CONSTRAINT parties_merged_into_not_self_check
      CHECK (merged_into_party_id IS NULL OR merged_into_party_id <> id) NOT VALID;
  END IF;
  -- MATCH SIMPLE skips the entire foreign key when the source kind is NULL.
  IF NOT 'parties_merged_into_kind_check' = ANY(existing) THEN
    ALTER TABLE public.parties ADD CONSTRAINT parties_merged_into_kind_check
      CHECK (merged_into_party_id IS NULL OR party_kind IS NOT NULL) NOT VALID;
  END IF;
  IF NOT 'parties_merged_into_fk' = ANY(existing) THEN
    ALTER TABLE public.parties ADD CONSTRAINT parties_merged_into_fk
      FOREIGN KEY (tenant_id, merged_into_party_id, party_kind)
      REFERENCES public.parties (tenant_id, id, party_kind) NOT VALID;
  END IF;
END;
$$;

-- A reference counts as use even if it is later removed. New references
-- cannot name a party withdrawn by import reversal.
CREATE OR REPLACE TRIGGER import_person_touch_merged_into_party_id
  AFTER INSERT OR DELETE OR UPDATE OF merged_into_party_id ON public.parties
  FOR EACH ROW EXECUTE FUNCTION private.import_person_touch('party', 'merged_into_party_id', 'refuse');

-- The target may itself be merged later. Lock it now, including when it
-- is still a survivor, so another merge cannot race the check or an edit.
CREATE OR REPLACE FUNCTION private.guard_party_merge_survivor()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  next_party uuid;
BEGIN
  SELECT p.merged_into_party_id INTO next_party FROM public.parties p
   WHERE (p.tenant_id, p.id) = (NEW.tenant_id, NEW.merged_into_party_id)
   FOR NO KEY UPDATE;

  IF next_party IS NOT NULL THEN
    RAISE EXCEPTION 'The surviving party has already been merged.'
      USING ERRCODE = '23514', CONSTRAINT = 'parties_merge_survivor_check';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.guard_party_merge_survivor()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE OR REPLACE TRIGGER parties_guard_merge_survivor
  BEFORE INSERT OR UPDATE OF merged_into_party_id ON public.parties
  FOR EACH ROW WHEN (NEW.merged_into_party_id IS NOT NULL)
  EXECUTE FUNCTION private.guard_party_merge_survivor();

-- Row locks keep party assignments stable until the redirect commits. Take
-- them in donor ID order, then read the assignments again after any wait.
-- A documented party kind is permanent. Neither caller needs table access.
CREATE OR REPLACE FUNCTION private.guard_donor_redirect_kind()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  kinds text[];
BEGIN
  -- A fixed snapshot could miss a redirect committed while waiting.
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Writing a donor redirect requires READ COMMITTED.'
      USING ERRCODE = '25001';
  END IF;

  -- Let donor_merge_redirects_distinct_check report a self-redirect.
  IF NEW.merged_donor_id = NEW.surviving_donor_id THEN
    RETURN NEW;
  END IF;

  PERFORM d.id FROM public.donors d
   WHERE d.tenant_id = NEW.tenant_id AND d.id IN (NEW.merged_donor_id, NEW.surviving_donor_id)
   ORDER BY d.id FOR NO KEY UPDATE;

  IF EXISTS (
    SELECT FROM public.donor_merge_redirects r
     WHERE (r.tenant_id, r.merged_donor_id) = (NEW.tenant_id, NEW.surviving_donor_id)
  ) THEN
    RAISE EXCEPTION 'The surviving donor has already been merged.'
      USING ERRCODE = '23514', CONSTRAINT = 'donor_merge_redirects_survivor_check';
  END IF;

  SELECT pg_catalog.array_agg(p.party_kind) INTO kinds
    FROM public.donors d
    JOIN public.parties p ON (p.tenant_id, p.id) = (d.tenant_id, d.party_id)
   WHERE d.tenant_id = NEW.tenant_id AND d.id IN (NEW.merged_donor_id, NEW.surviving_donor_id);

  IF kinds[1] IS NULL OR kinds[2] IS NULL OR kinds[1] <> kinds[2] THEN
    RAISE EXCEPTION 'A redirect requires two parties of the same known kind.'
      USING ERRCODE = '23514', CONSTRAINT = 'donor_merge_redirects_kind_check';
  END IF;
  RETURN NEW;
END;
$$;

-- The UPDATE already holds the donor lock. A fresh query sees redirects
-- committed while it waited. Check incoming as well as outgoing redirects.
CREATE OR REPLACE FUNCTION private.guard_redirected_donor_move()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  new_kind text;
BEGIN
  SELECT p.party_kind INTO new_kind FROM public.parties p
   WHERE (p.tenant_id, p.id) = (NEW.tenant_id, NEW.party_id);
  IF EXISTS (
    SELECT FROM public.donor_merge_redirects r
      JOIN public.donors d ON d.tenant_id = r.tenant_id AND d.id =
        CASE WHEN r.merged_donor_id = NEW.id THEN r.surviving_donor_id ELSE r.merged_donor_id END
      JOIN public.parties p ON (p.tenant_id, p.id) = (d.tenant_id, d.party_id)
     WHERE r.tenant_id = NEW.tenant_id AND (r.merged_donor_id = NEW.id OR r.surviving_donor_id = NEW.id)
       AND (new_kind IS NULL OR p.party_kind IS DISTINCT FROM new_kind)
  ) THEN
    RAISE EXCEPTION 'Moving this donor would invalidate a redirect.'
      USING ERRCODE = '23514', CONSTRAINT = 'donor_merge_redirects_kind_check';
  END IF;

  -- A fixed snapshot can predate a redirect even after the donor lock is
  -- granted. Only an unchanged, documented kind is safe in that snapshot.
  IF pg_catalog.current_setting('transaction_isolation') IN ('repeatable read', 'serializable')
     AND NOT EXISTS (
       SELECT FROM public.parties p
        WHERE (p.tenant_id, p.id) = (OLD.tenant_id, OLD.party_id) AND p.party_kind = new_kind
     ) THEN
    RAISE EXCEPTION 'Moving a donor between different or unknown kinds requires READ COMMITTED.'
      USING ERRCODE = '25001';
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.guard_donor_redirect_kind(), private.guard_redirected_donor_move()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE OR REPLACE TRIGGER donor_merge_redirects_guard_kind
  BEFORE INSERT OR UPDATE ON public.donor_merge_redirects
  FOR EACH ROW EXECUTE FUNCTION private.guard_donor_redirect_kind();

CREATE OR REPLACE TRIGGER donors_guard_redirected_move
  AFTER UPDATE OF party_id ON public.donors
  FOR EACH ROW WHEN (OLD.party_id IS DISTINCT FROM NEW.party_id)
  EXECUTE FUNCTION private.guard_redirected_donor_move();

-- The trim set is ECMAScript WhiteSpace and LineTerminator, as in staffWorkerName.
-- A single expression without function-local settings can be inlined.
CREATE OR REPLACE FUNCTION authz.staff_party_name(
  p_display_name text, p_public_alias text, p_security_level text
) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SECURITY INVOKER
RETURN CASE WHEN p_security_level IN ('standard', 'sensitive') THEN
  COALESCE(NULLIF(pg_catalog.btrim(p_display_name,
    U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'), ''), 'Name not set')
ELSE
  COALESCE(NULLIF(pg_catalog.btrim(p_public_alias,
    U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'), ''), 'Name withheld')
END;

REVOKE ALL ON FUNCTION authz.staff_party_name(text, text, text) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION authz.staff_party_name(text, text, text) TO authenticated, tenant_guard;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'parties', field_key, surface, false, false, false, category::public.field_sensitivity_category
  FROM (VALUES ('lifecycle_status', 'internal'), ('tags', 'security'), ('merged_into_party_id', 'internal')) fields(field_key, category)
 CROSS JOIN unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) surface
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

COMMIT;
