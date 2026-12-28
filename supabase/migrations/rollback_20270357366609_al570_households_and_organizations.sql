-- AL-570. Stop the fill first. A failed check leaves the tables and triggers intact.
-- Roll back all three files together. This step drops profiles created from donor
-- facts. The last step removes the kinds and sources. To restore them, apply all
-- three migrations again and run the fill. An untouched import stays "not known"
-- until it is used or undone and the fill runs again.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.parties, public.households, public.household_members,
  public.org_profiles, public.org_contacts IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT FROM public.household_members) THEN
    RAISE EXCEPTION 'Household members exist. Repair forward.' USING ERRCODE = '55000';
  END IF;
  IF EXISTS (SELECT FROM public.households) THEN
    RAISE EXCEPTION 'A household exists. Repair forward.' USING ERRCODE = '55000';
  END IF;
  IF EXISTS (SELECT FROM public.org_contacts) THEN
    RAISE EXCEPTION 'Organization contacts exist. Repair forward.' USING ERRCODE = '55000';
  END IF;
  IF EXISTS (SELECT FROM public.parties WHERE party_kind_source = 'staff') THEN
    RAISE EXCEPTION 'Staff have documented party kinds. Repair forward.' USING ERRCODE = '55000';
  END IF;
  IF EXISTS (
    SELECT FROM public.org_profiles
     WHERE ein IS NOT NULL OR is_matching_gift_company OR updated_at <> created_at
  ) THEN
    RAISE EXCEPTION 'An organization profile holds data the fill cannot restore. Repair forward.' USING ERRCODE = '55000';
  END IF;
END;
$$;

DROP TRIGGER missionaries_record_party_kind ON public.missionaries;
DROP TRIGGER donors_record_party_kind ON public.donors;
DROP FUNCTION private.fill_party_kinds(uuid, integer);
DROP FUNCTION private.record_donor_party_kind();
DROP FUNCTION private.record_worker_party_kind();
DROP FUNCTION private.record_party_kind(uuid, uuid, text, text, text, text);

DELETE FROM public.field_policies WHERE tenant_id IS NULL
  AND record_type IN ('households', 'household_members', 'org_profiles', 'org_contacts');

DROP TABLE public.org_contacts, public.household_members;
DROP TABLE public.org_profiles, public.households;
DROP FUNCTION private.household_members_no_overlap();
ALTER TABLE public.parties DROP CONSTRAINT parties_tenant_id_id_kind_key;

COMMIT;

-- Restore the standalone key for the preceding migration.
CREATE UNIQUE INDEX CONCURRENTLY parties_tenant_id_id_kind_key
  ON public.parties (tenant_id, id, party_kind);
