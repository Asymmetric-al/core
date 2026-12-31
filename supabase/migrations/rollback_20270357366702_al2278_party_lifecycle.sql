-- AL-2278. Recovery. Repair forward if staff have recorded any of these facts.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- Close the gap between the refusal check and the column drops.
LOCK TABLE public.parties IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_attribute
              WHERE attrelid = 'public.parties'::regclass AND attname = 'lifecycle_status' AND NOT attisdropped) THEN
    IF EXISTS (SELECT FROM public.parties WHERE merged_into_party_id IS NOT NULL
                OR lifecycle_status <> 'active' OR pg_catalog.cardinality(tags) > 0) THEN
      RAISE EXCEPTION 'Party merges, lifecycle states or tags exist. Repair forward.' USING ERRCODE = '55000';
    END IF;
  END IF;
END;
$$;

DROP TRIGGER IF EXISTS import_person_touch_merged_into_party_id ON public.parties;
DROP TRIGGER IF EXISTS parties_guard_merge_survivor ON public.parties;
DROP FUNCTION IF EXISTS private.guard_party_merge_survivor();
DROP TRIGGER IF EXISTS donors_guard_redirected_move ON public.donors;
DROP TRIGGER IF EXISTS donor_merge_redirects_guard_kind ON public.donor_merge_redirects;
DROP FUNCTION IF EXISTS private.guard_redirected_donor_move();
DROP FUNCTION IF EXISTS private.guard_donor_redirect_kind();
DROP FUNCTION IF EXISTS authz.staff_party_name(text, text, text);

DELETE FROM public.field_policies WHERE tenant_id IS NULL AND record_type = 'parties'
  AND field_key IN ('lifecycle_status', 'tags', 'merged_into_party_id');

ALTER TABLE public.parties
  DROP CONSTRAINT IF EXISTS parties_merged_into_fk,
  DROP CONSTRAINT IF EXISTS parties_merged_into_not_self_check,
  DROP CONSTRAINT IF EXISTS parties_merged_into_kind_check,
  DROP CONSTRAINT IF EXISTS parties_lifecycle_status_check,
  DROP COLUMN IF EXISTS merged_into_party_id,
  DROP COLUMN IF EXISTS tags,
  DROP COLUMN IF EXISTS lifecycle_status;

COMMIT;
