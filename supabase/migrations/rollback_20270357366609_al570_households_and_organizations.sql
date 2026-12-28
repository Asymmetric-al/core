-- AL-570. Stop the fill first. A failed check leaves the tables and triggers intact.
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
