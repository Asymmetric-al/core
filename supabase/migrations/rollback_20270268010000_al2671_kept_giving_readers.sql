-- Rollback of 20270268010000_al2671_kept_giving_readers.sql:
-- public.staff_contributions_summary() returns to the definition
-- 20270175010000 wrote, which groups the organization's posted lines by gift
-- on every call, with its owner and grants unchanged (CREATE OR REPLACE keeps
-- them). public.staff_giving_months, public.staff_home_counts,
-- private.record_giving_month_coverage, both tenants_giving_month_coverage*
-- triggers and their trigger functions are dropped, and with them every
-- organization's coverage row in private.giving_month_coverage, which is
-- dropped too: after a second Up the readers keep the old path until the
-- months backfill records each existing organization again. private.giving_month and
-- its upkeep are not touched. Roll this file back before the rollback of
-- 20270268008000 and any Down of 20270211010000. The application of this release reads
-- public.staff_giving_months and public.staff_home_counts: roll the
-- application back to the previous release first.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE OR REPLACE FUNCTION public.staff_contributions_summary()
 RETURNS TABLE(total_received bigint, successful_count bigint, pending_amount bigint, pending_count bigint, average_gift numeric, recurring_count bigint)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant_id UUID;
BEGIN
  v_tenant_id := authz.current_tenant_id();
  IF v_tenant_id IS NULL OR authz.staff_read() IS NOT TRUE THEN
    RAISE EXCEPTION 'staff_contributions_summary: staff authority required'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH donation_stats AS (
    SELECT
      COALESCE(
        pg_catalog.sum(d.amount) FILTER (
          WHERE d.intake_format <> 'line_based'
            AND d.status IN ('completed', 'succeeded', 'success')
        ),
        0
      )::BIGINT AS legacy_received,
      pg_catalog.count(*) FILTER (
        WHERE d.intake_format <> 'line_based'
          AND d.status IN ('completed', 'succeeded', 'success')
      )::BIGINT AS legacy_count,
      COALESCE(
        pg_catalog.sum(d.amount) FILTER (
          WHERE (d.intake_format <> 'line_based' AND d.status IN ('pending', 'processing'))
             OR (d.intake_format = 'line_based' AND d.status = 'processing')
             OR (
               d.intake_format = 'line_based'
               AND d.status = 'completed'
               AND sg.status IN ('received', 'needs_review', 'ready_to_post')
               AND NOT EXISTS (
                 SELECT 1
                   FROM public.posted_gifts AS pg
                  WHERE pg.tenant_id = d.tenant_id
                    AND pg.donation_id = d.id
               )
             )
        ),
        0
      )::BIGINT AS pending_amount,
      pg_catalog.count(*) FILTER (
        WHERE (d.intake_format <> 'line_based' AND d.status IN ('pending', 'processing'))
           OR (d.intake_format = 'line_based' AND d.status = 'processing')
           OR (
             d.intake_format = 'line_based'
             AND d.status = 'completed'
             AND sg.status IN ('received', 'needs_review', 'ready_to_post')
             AND NOT EXISTS (
               SELECT 1
                 FROM public.posted_gifts AS pg
                WHERE pg.tenant_id = d.tenant_id
                  AND pg.donation_id = d.id
             )
           )
      )::BIGINT AS pending_count,
      pg_catalog.count(*) FILTER (
        WHERE (d.intake_format <> 'line_based' OR d.status IN ('processing', 'completed', 'failed', 'refunded'))
          AND (COALESCE(d.is_recurring, FALSE) OR d.donation_type = 'recurring')
      )::BIGINT AS recurring_count
    FROM public.donations AS d
    LEFT JOIN public.staged_gifts AS sg
      ON sg.tenant_id = d.tenant_id
     AND sg.donation_id = d.id
    WHERE d.tenant_id = v_tenant_id
  ),
  posted_per_gift AS (
    SELECT v.posted_gift_id,
           COALESCE(pg_catalog.sum(v.effective_amount_cents), 0)::BIGINT AS gift_cents
      FROM public.posted_gift_effective_lines_for_staff(NULL, NULL, NULL, NULL, NULL) AS v
     GROUP BY v.posted_gift_id
  ),
  posted_stats AS (
    SELECT COALESCE(pg_catalog.sum(p.gift_cents), 0)::BIGINT AS posted_received,
           pg_catalog.count(*) FILTER (WHERE p.gift_cents > 0)::BIGINT AS posted_count
      FROM posted_per_gift AS p
  )
  SELECT (ds.legacy_received + ps.posted_received)::BIGINT AS total_received,
         (ds.legacy_count + ps.posted_count)::BIGINT AS successful_count,
         ds.pending_amount,
         ds.pending_count,
         CASE
           WHEN (ds.legacy_count + ps.posted_count) > 0
           THEN ((ds.legacy_received + ps.posted_received)::NUMERIC / (ds.legacy_count + ps.posted_count)::NUMERIC)
           ELSE 0::NUMERIC
         END AS average_gift,
         ds.recurring_count
    FROM donation_stats AS ds
   CROSS JOIN posted_stats AS ps;
END;
$function$

;

DROP FUNCTION public.staff_home_counts(uuid);
DROP FUNCTION public.staff_giving_months(date, date);
DROP FUNCTION private.record_giving_month_coverage(uuid);
DROP TRIGGER tenants_giving_month_coverage_delete ON public.tenants;
DROP TRIGGER tenants_giving_month_coverage ON public.tenants;
DROP FUNCTION private.giving_month_coverage_before_tenant_delete();
DROP FUNCTION private.giving_month_coverage_after_tenants();
DROP TABLE private.giving_month_coverage;

NOTIFY pgrst, 'reload schema';

COMMIT;
