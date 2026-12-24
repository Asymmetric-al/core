-- AL-2671 (foundation review FR-52 and FR-135): find one person's monthly
-- commitments without reading every commitment of the organization.
-- public.staff_crm_person_record (20270357337000) counts them each time staff
-- open a person's record, and no other index of the table starts with the
-- donor. A commitment whose giver is not yet known has no donor and is not
-- indexed. Built without blocking new commitments; the drop first clears an
-- invalid index that an interrupted build left, so a fresh dispatch builds it
-- again (docs/ops/release-job.md, step Migrate). Never mark this version
-- applied while the index has indisvalid = false.
-- Down: rollback_20270357336000_al2671_recurring_groups_donor_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.recurring_groups_tenant_donor_idx;
CREATE INDEX CONCURRENTLY recurring_groups_tenant_donor_idx
  ON public.recurring_groups (tenant_id, donor_id)
  WHERE donor_id IS NOT NULL;
