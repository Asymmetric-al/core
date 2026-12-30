-- AL-570. Stop the fill first. A failed check leaves the tables and triggers intact.
-- Roll back all three files together. This step drops profiles created from donor
-- facts. The last step removes the kinds and sources. Apply all three migrations
-- again and run the fill to rebuild from the remaining facts. A kind can be lost
-- if the donor type changed, the donor moved to another party, or the donor,
-- worker, creation receipt or sealed import row is gone. The legal name comes
-- from today's text in donors.organization. Profile edits that left updated_at
-- unchanged can be lost.
-- An untouched import stays "not known" until it is used or undone and the fill
-- runs again.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.parties, public.households, public.household_members,
  public.org_profiles, public.org_contacts, private.party_kind_donor_exclusions IN ACCESS EXCLUSIVE MODE;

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
  IF EXISTS (
    SELECT FROM public.crm_person_receipts c
    JOIN public.parties p ON (p.tenant_id, p.id) = (c.tenant_id, c.party_id)
    WHERE p.party_kind <> 'person'
  ) THEN
    RAISE EXCEPTION 'A creation receipt names an organization. Repair forward.' USING ERRCODE = '55000';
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
  IF EXISTS (
    SELECT FROM private.party_kind_donor_exclusions e
      JOIN public.donors d ON (d.tenant_id, d.id) = (e.tenant_id, e.donor_id)
      JOIN public.parties p ON (p.tenant_id, p.id) = (d.tenant_id, d.party_id)
     WHERE p.party_kind IS NULL
       AND d.import_batch_id IS NULL
       AND lower(btrim(d.type)) IN ('church', 'foundation', 'organization')
  ) THEN
    RAISE EXCEPTION 'A donor type or party edit prevents rebuilding unknown party kinds. Repair forward.' USING ERRCODE = '55000';
  END IF;
END;
$$;

DROP TRIGGER missionaries_record_party_kind ON public.missionaries;
DROP TRIGGER donors_record_party_kind ON public.donors;
DROP TRIGGER import_bindings_record_party_kind ON private.import_bindings;
DROP FUNCTION private.fill_party_kinds(uuid, integer);
DROP FUNCTION private.record_import_party_kind();
DROP FUNCTION private.import_donor_type(private.import_bindings);
DROP FUNCTION private.record_donor_party_kind();
DROP FUNCTION private.record_worker_party_kind();
DROP FUNCTION private.record_party_kind(uuid, uuid, text, text, text, text);

DELETE FROM public.field_policies WHERE tenant_id IS NULL
  AND record_type IN ('households', 'household_members', 'org_profiles', 'org_contacts');

DROP TABLE private.party_kind_donor_exclusions;
DROP TABLE public.org_contacts, public.household_members;
DROP TABLE public.org_profiles, public.households;
DROP FUNCTION private.household_members_no_overlap();
ALTER TABLE public.parties DROP CONSTRAINT parties_tenant_id_id_kind_key;

COMMIT;

-- Restore the standalone key for the preceding migration.
CREATE UNIQUE INDEX CONCURRENTLY parties_tenant_id_id_kind_key
  ON public.parties (tenant_id, id, party_kind);
