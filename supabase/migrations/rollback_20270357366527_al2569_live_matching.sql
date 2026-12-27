-- Takes 20270357366527_al2569_live_matching.sql back, after the
-- rollback of 20270357366528. Only while nothing was filed: it stops otherwise, and it stops while the
-- functions of 20270357366528 are there, because they call these.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $$
BEGIN
  IF pg_catalog.to_regprocedure('public.file_crm_duplicates(uuid,uuid,uuid,jsonb)') IS NOT NULL THEN
    RAISE EXCEPTION 'AL-2569 live matching: roll 20270357366528 back first' USING ERRCODE = '55000';
  END IF;

  IF EXISTS (SELECT FROM private.crm_duplicate_filings) THEN
    RAISE EXCEPTION 'AL-2569 live matching is in use: repair forward' USING ERRCODE = '55000';
  END IF;
END;
$$;

DROP FUNCTION public.read_crm_duplicate_donors(uuid, uuid, uuid[]);
DROP FUNCTION public.read_crm_person_revisions(uuid, uuid[]);

SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.read_crm_duplicate_donors(uuid, uuid, uuid[]);
DROP FUNCTION tenant_guard.read_crm_person_revisions(uuid, uuid[]);
RESET ROLE;

DROP FUNCTION private.crm_duplicate_donors(uuid, uuid, uuid[]);
DROP FUNCTION private.file_crm_duplicate(uuid, uuid, text, uuid, uuid, text);
DROP FUNCTION private.check_crm_people(uuid, jsonb);
DROP FUNCTION private.crm_somebody_agrees_now(uuid, text, text, text, uuid[]);
DROP FUNCTION private.crm_person_revisions(uuid, uuid[]);
DROP FUNCTION private.find_crm_people(uuid, jsonb);
DROP FUNCTION private.crm_people_by_email(uuid, text);
DROP FUNCTION private.crm_surviving_donor(uuid, uuid);
DROP FUNCTION private.require_entered_crm(uuid);
DROP FUNCTION private.crm_person_revision(public.donors);
DROP FUNCTION private.crm_present_name(public.donors);
DROP FUNCTION private.crm_first_name_agrees(text, text, text, text);
DROP FUNCTION private.crm_folded_text(text);

DROP TABLE private.crm_duplicate_filings;
DROP INDEX public.donor_merge_candidates_pair_idx;
ALTER TABLE public.donor_merge_candidates DROP CONSTRAINT donor_merge_candidates_tenant_id_id_key;

NOTIFY pgrst, 'reload schema';

COMMIT;
