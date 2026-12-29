-- Rollback for 20270357475170_al514_duplicate_comparison.sql.
-- Restore the original AL-620 state reader without changing its grants.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP FUNCTION public.crm_duplicate_pair(uuid, uuid);
DROP FUNCTION public.crm_duplicate_pairs(uuid, uuid, text[], text[], smallint, timestamptz, uuid, integer);
DROP INDEX public.crm_duplicate_pairs_open_order_idx;
DROP POLICY crm_duplicate_pairs_visible_only ON public.donor_merge_candidates;
DROP FUNCTION public.crm_duplicate_pair_visible(uuid);
DROP FUNCTION private.crm_visible_duplicate_pair(uuid, text, uuid, uuid);

CREATE OR REPLACE FUNCTION private.crm_person_state(p_tenant_id uuid, p_party_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_state text;
BEGIN
  IF (NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::uuid = p_tenant_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'crm_person_state: the transaction did not enter this organization'
      USING ERRCODE = '42501';
  END IF;

  SELECT CASE
           WHEN EXISTS (
             SELECT FROM public.donor_merge_redirects AS m
              WHERE m.tenant_id = p_tenant_id AND m.merged_donor_id = d.id
           ) THEN 'merged'
           WHEN p.import_archived_at IS NOT NULL OR d.status = 'archived' THEN 'archived'
           ELSE 'present'
         END
    INTO v_state
    FROM public.parties AS p
    LEFT JOIN public.donors AS d ON d.tenant_id = p.tenant_id AND d.party_id = p.id
   WHERE p.tenant_id = p_tenant_id
     AND p.id = p_party_id;

  RETURN v_state;
END;
$$;

DROP FUNCTION private.crm_person_state_for_party(uuid, uuid);

NOTIFY pgrst, 'reload schema';
COMMIT;
