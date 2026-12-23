-- AL-2671 (foundation review FR-41): the organization's recurring line-based
-- gifts by status, which the Contributions summary
-- (public.staff_contributions_summary()) counts for its "Recurring" figure
-- once 20270270010000 reads the posted totals from private.giving_month. The
-- count reads this index only, one entry per recurring gift. Without it the
-- count reads every donation row of the organization.
-- Built without blocking writes; the drop first clears an invalid index that an
-- interrupted build left, so a fresh dispatch builds it again
-- (docs/ops/release-job.md, step Migrate). If the build fails, it leaves the
-- index with indisvalid = false: run this file again (its drop removes the
-- invalid index concurrently, then it builds it). Never mark this version
-- applied while the index has indisvalid = false.
-- Down: rollback_20270270006000_al2671_donations_recurring_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.donations_tenant_recurring_status_idx;
CREATE INDEX CONCURRENTLY donations_tenant_recurring_status_idx
  ON public.donations (tenant_id, status)
  WHERE intake_format = 'line_based' AND (COALESCE(is_recurring, false) OR donation_type = 'recurring');
