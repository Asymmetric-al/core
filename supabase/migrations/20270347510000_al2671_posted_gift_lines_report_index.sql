-- AL-2671 (foundation review FR-41): the money lines of a posted gift with
-- everything the staff giving report (public.staff_giving_report_snapshot,
-- 20270348010000) reads from them, so the report answers from the index. The
-- lines of a period's gifts are scattered over the table, and reading each
-- from it takes most of the report's time when they are not cached. A covered
-- fee is not designated giving, so its line is left out.
-- Built without blocking writes; the drop first clears an invalid index that an
-- interrupted build left, so a fresh dispatch builds it again
-- (docs/ops/release-job.md, step Migrate). If the build fails, it leaves the
-- index with indisvalid = false: run this file again (its drop removes the
-- invalid index concurrently, then it builds it). Never mark this version
-- applied while the index has indisvalid = false.
-- Down: rollback_20270347510000_al2671_posted_gift_lines_report_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.posted_gift_lines_report_idx;
CREATE INDEX CONCURRENTLY posted_gift_lines_report_idx
  ON public.posted_gift_lines (tenant_id, posted_gift_id)
  INCLUDE (line_number, amount, fund_id, missionary_id)
  WHERE NOT is_fee_cover;
