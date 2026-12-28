-- AL-513. Stop the schedule before rollback. A high pair prevents rollback
-- rather than discarding evidence or silently changing a staff decision.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.donor_merge_candidates
  DROP CONSTRAINT donor_merge_candidates_confidence_check,
  ADD CONSTRAINT donor_merge_candidates_confidence_check CHECK (confidence IN ('possible','low'));
DROP FUNCTION public.scan_crm_duplicates_now(uuid, integer);
DROP FUNCTION public.scan_crm_duplicates(uuid, integer);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.scan_crm_duplicates_now(uuid, integer);
DROP FUNCTION tenant_guard.scan_crm_duplicates(uuid, uuid, integer);
RESET ROLE;
DROP FUNCTION private.scan_crm_duplicates(uuid, integer);
DROP FUNCTION private.crm_duplicate_pairs(uuid, integer);
DROP TYPE private.crm_scan_key, private.crm_scan_member;
DROP FUNCTION private.crm_declared_separate(uuid, uuid, uuid);
DROP FUNCTION private.crm_duplicate_decisions(uuid);
DROP FUNCTION private.crm_similar_names(text, text);
DROP FUNCTION public.crm_duplicate_scans_due(integer);
DROP VIEW public.crm_duplicate_scan_anchors;
DROP TABLE private.crm_duplicate_scans;
DROP POLICY tenant_guard_isolation ON public.donor_merge_candidates;
DROP POLICY tenant_guard_isolation ON public.donor_merge_redirects;
REVOKE SELECT (created_at) ON public.donors FROM tenant_guard;
REVOKE SELECT (tenant_id, merged_donor_id, surviving_donor_id) ON public.donor_merge_redirects FROM tenant_guard;
REVOKE SELECT (tenant_id, existing_donor_id, incoming_donor_id, status, confidence),
       INSERT (tenant_id, existing_donor_id, incoming_donor_id, confidence, signals)
  ON public.donor_merge_candidates FROM tenant_guard;
REVOKE EXECUTE ON FUNCTION private.crm_folded_text(text), private.crm_present_name(public.donors),
  private.crm_surviving_donor(uuid, uuid) FROM tenant_guard;
COMMIT;
