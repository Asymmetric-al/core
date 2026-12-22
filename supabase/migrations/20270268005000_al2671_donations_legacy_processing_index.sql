-- AL-2671 (foundation review FR-41): the organization's old-format gifts and
-- its gifts still processing, the only donation rows the Contributions summary
-- (public.staff_contributions_summary()) totals itself once 20270268010000
-- reads the posted totals from private.giving_month, and the old-format rows
-- the Mission Control home's trend reads beside it. Without it both read every
-- donation row of the organization. Old-format rows can no longer be written
-- by a request role, and a gift leaves `processing` when its payment settles,
-- so the index holds few entries per organization.
-- Built without blocking writes; the drop first clears an invalid index that an
-- interrupted build left, so a fresh dispatch builds it again
-- (docs/ops/release-job.md, step Migrate). If the build fails, it leaves the
-- index with indisvalid = false: run this file again (its drop removes the
-- invalid index concurrently, then it builds it). Never mark this version
-- applied while the index has indisvalid = false.
-- Down: rollback_20270268005000_al2671_donations_legacy_processing_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.donations_tenant_legacy_processing_idx;
CREATE INDEX CONCURRENTLY donations_tenant_legacy_processing_idx
  ON public.donations (tenant_id) WHERE intake_format <> 'line_based' OR status = 'processing';
