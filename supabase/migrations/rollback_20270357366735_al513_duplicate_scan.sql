-- AL-513. Stop the schedule before rollback. A high pair or recorded
-- shared-mailbox separation prevents rollback rather than discarding
-- evidence or silently changing a staff decision.
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.crm_shared_mailboxes IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (
    SELECT FROM public.crm_shared_mailboxes
     WHERE pg_catalog.cardinality(separate_from) > 0
  ) THEN
    RAISE EXCEPTION 'Shared-mailbox separation decisions exist. Repair forward.' USING ERRCODE = '55000';
  END IF;
END;
$$;
ALTER TABLE public.donor_merge_candidates
  DROP CONSTRAINT donor_merge_candidates_confidence_check,
  ADD CONSTRAINT donor_merge_candidates_confidence_check CHECK (confidence IN ('possible','low'));
DROP TRIGGER import_person_decide_existing_donor_id ON public.donor_merge_candidates;
DROP TRIGGER import_person_delete_existing_donor_id ON public.donor_merge_candidates;
CREATE OR REPLACE TRIGGER import_person_touch_existing_donor_id
  AFTER INSERT OR DELETE OR UPDATE OF existing_donor_id ON public.donor_merge_candidates
  FOR EACH ROW EXECUTE FUNCTION private.import_person_touch('donor', 'existing_donor_id', 'latch');
DROP TRIGGER import_person_decide_incoming_donor_id ON public.donor_merge_candidates;
DROP TRIGGER import_person_delete_incoming_donor_id ON public.donor_merge_candidates;
CREATE OR REPLACE TRIGGER import_person_touch_incoming_donor_id
  AFTER INSERT OR DELETE OR UPDATE OF incoming_donor_id ON public.donor_merge_candidates
  FOR EACH ROW EXECUTE FUNCTION private.import_person_touch('donor', 'incoming_donor_id', 'latch');
DROP FUNCTION public.scan_crm_duplicates_now(uuid, integer);
DROP FUNCTION public.scan_crm_duplicates(uuid, integer);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.scan_crm_duplicates_now(uuid, integer);
DROP FUNCTION tenant_guard.scan_crm_duplicates(uuid, uuid, integer);
RESET ROLE;
DROP FUNCTION private.scan_crm_duplicates(uuid, integer);
DROP FUNCTION private.file_crm_duplicate_pairs(uuid, jsonb);
DROP FUNCTION private.crm_duplicate_pairs(uuid, integer);
DROP TYPE private.crm_scan_key, private.crm_scan_member;
DROP TRIGGER crm_record_separation ON public.crm_shared_mailboxes;
DROP FUNCTION private.crm_record_separation();
DELETE FROM public.field_policies WHERE record_type='crm_shared_mailboxes' AND field_key='separate_from';
DROP FUNCTION private.crm_duplicate_decisions(uuid);
DROP FUNCTION private.crm_similar_names(text, text);
DROP FUNCTION public.crm_duplicate_scans_due(integer);
DROP VIEW public.crm_duplicate_scan_anchors;
DROP TABLE private.crm_duplicate_scans;
DROP POLICY tenant_guard_isolation ON public.donor_merge_candidates;
DROP POLICY tenant_guard_isolation ON public.donor_merge_redirects;
ALTER TABLE public.crm_shared_mailboxes DROP COLUMN separate_from;
REVOKE SELECT (tenant_id, merged_donor_id, surviving_donor_id) ON public.donor_merge_redirects FROM tenant_guard;
REVOKE SELECT (tenant_id, existing_donor_id, incoming_donor_id, status, confidence),
       INSERT (tenant_id, existing_donor_id, incoming_donor_id, confidence, signals)
  ON public.donor_merge_candidates FROM tenant_guard;
COMMIT;
