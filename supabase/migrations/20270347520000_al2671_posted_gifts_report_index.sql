-- AL-2671 (foundation review FR-41): an organization's posted gifts from the
-- newest, with everything the staff giving report
-- (public.staff_giving_report_snapshot, 20270348010000) reads from them, so
-- the report takes a period's newest gifts from one run of the index. An
-- import stores gifts in the order of its file, not of their dates, and
-- reading each from the table takes seconds when they are not cached.
-- It holds the keys of posted_gifts_tenant_gift_date_idx in the same order; a
-- later contract may drop that one.
-- Built without blocking writes; the drop first clears an invalid index that an
-- interrupted build left, so a fresh dispatch builds it again
-- (docs/ops/release-job.md, step Migrate). If the build fails, it leaves the
-- index with indisvalid = false: run this file again (its drop removes the
-- invalid index concurrently, then it builds it). Never mark this version
-- applied while the index has indisvalid = false.
-- Down: rollback_20270347520000_al2671_posted_gifts_report_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.posted_gifts_report_idx;
CREATE INDEX CONCURRENTLY posted_gifts_report_idx
  ON public.posted_gifts (tenant_id, gift_date DESC, id DESC)
  INCLUDE (donor_id, donation_id, currency, is_anonymous);
