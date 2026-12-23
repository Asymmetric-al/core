-- AL-2671 / FR-41. The Mission Control home trend and the Contributions
-- hub's summary read the monthly totals the database already keeps in
-- private.giving_month, instead of totalling the organization's posted lines
-- on every view.
--
-- Before this file the home trend paged every posted line of thirteen months
-- through public.posted_gift_effective_lines_for_staff, 1,000 lines a call,
-- and public.staff_contributions_summary() grouped the organization's whole
-- posted history by gift on every call. private.giving_month holds the same
-- designated cents per (currency, month of the gift's own date), kept by the
-- ledger triggers since 20270211010000.
--
-- What is added:
--
-- 1. private.giving_month_coverage: one row per organization whose month
--    table has been checked complete. private.giving_month keeps a `ready`
--    flag per bucket only, and a missing bucket means either "no gift" or
--    "not backfilled yet", so no reader can tell from the table alone that an
--    organization's months are whole. A row here says either the bucket law
--    (private.check_giving_month_coverage) answered complete for that
--    organization, or the organization was created after this migration (with
--    zero posted gifts, recorded immediately by the AFTER INSERT trigger
--    tenants_giving_month_coverage calling
--    private.giving_month_coverage_after_tenants()); after that every ledger
--    write keeps its own bucket true (20270211010000's upkeep fills a missing
--    bucket from the ledger). The row names the month table it checked by
--    OID: a Down and second Up of 20270211010000 recreates
--    private.giving_month empty under a new OID, and the old row no longer
--    counts; while the table is gone no row counts and the reader answers
--    ready = false. Owner only, forced row security, no policy, no
--    request-role privilege. The tenant key stays ON DELETE RESTRICT per the
--    tenant-delete catalog rule, and a BEFORE DELETE trigger
--    (tenants_giving_month_coverage_delete calling
--    private.giving_month_coverage_before_tenant_delete()) clears the
--    organization's coverage row so empty tenant deletion works while
--    private.giving_month and posted_gifts still block deletion of any
--    organization with posted giving. The delete trigger is ENABLE ALWAYS:
--    a session in replica mode (session_replication_role = replica) checks
--    no foreign key, so an organization deleted there would leave its
--    coverage row without its parent. The insert trigger stays in origin
--    mode: a logical restore or replica that writes in replica mode copies
--    the coverage rows themselves, and a row recorded by the trigger as well
--    would collide with the copied one. An organization inserted in that mode
--    without its row reads the posted lines until the months backfill records
--    it.
-- 2. private.record_giving_month_coverage(uuid): the owner's check. It runs
--    the bucket law and writes the organization's row when it answers
--    complete, or removes it when it does not, and returns the law's counts.
--    The months backfill (scripts/db/backfill-donor-giving.mjs --months)
--    calls it in place of the bare check.
-- 3. public.staff_giving_months(date, date): the reader. For a staff caller
--    of the request's organization it answers one row per month and
--    currency, summed over the shards, between the two first days given
--    (either side open when null): designated and fee cover cents and the
--    gifts whose designated part is above zero
--    (private.giving_month.designated_gift_count, 20270270008000), the count
--    both screens show. Until the organization has a coverage row, and while
--    a bucket in the range is not ready or has no designated gift count yet,
--    it answers one row with ready = false and nothing else, and the callers
--    keep the old path. A caller who is not staff gets no row, as from
--    public.posted_gift_effective_lines_for_staff.
-- 4. public.staff_home_counts(uuid): the home's three record counts (donors,
--    workers, active non-system funds) in one invoker call, under the
--    caller's row security, as the three head requests counted them.
-- 5. public.staff_contributions_summary() is replaced in place, same
--    signature, marks, owner and grants: its posted total and count come
--    from public.staff_giving_months when the organization is covered, and
--    from the old grouping of the posted lines when it is not. The figures
--    from donations (old-format totals, pending, recurring) keep their
--    meaning and are read in three bounded parts instead of one pass over
--    every donation of the organization: old-format and processing rows
--    through donations_tenant_legacy_processing_idx (20270270005000),
--    completed gifts waiting to post through the staged gifts' status index,
--    and recurring line-based gifts through
--    donations_tenant_recurring_status_idx (20270270006000), index only.
--
-- No figure changes. Both screens count the gifts whose designated part is
-- above zero, the gifts they total, and keep doing so: a gift whose designated
-- lines a staff refund returned while its covered fee was kept counts on
-- neither, recorded or not. The readers do not read
-- private.giving_month.gift_count, which counts that gift under G1 decision A
-- (designated plus fee above zero) and stays as it is. Apply 20270270008000
-- first: these readers read its column.
--
-- Locks: creating the coverage table with its key to public.tenants takes
-- SHARE ROW EXCLUSIVE on public.tenants until this file commits, behind
-- lock_timeout, and the triggers and the ENABLE ALWAYS take the same lock;
-- replacing the summary takes its function's metadata lock.
-- No row of any existing table is read or written.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the
-- next run at its first CREATE TABLE (42P07), rolling back. This file has
-- committed when this read-only check returns true (false before it):
-- Check begins
--   SELECT pg_catalog.to_regprocedure('public.staff_giving_months(date,date)') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270270010000.
--
-- Down: rollback_20270270010000_al2671_kept_giving_readers.sql restores
-- public.staff_contributions_summary() as 20270175010000 wrote it and drops
-- the new trigger, functions and the coverage table.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE private.giving_month_coverage (
  tenant_id uuid NOT NULL
    CONSTRAINT giving_month_coverage_tenant_id_fkey REFERENCES public.tenants(id) ON DELETE RESTRICT,
  month_table oid NOT NULL,
  verified_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT giving_month_coverage_pkey PRIMARY KEY (tenant_id)
);
ALTER TABLE private.giving_month_coverage OWNER TO postgres;
ALTER TABLE private.giving_month_coverage ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.giving_month_coverage FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.giving_month_coverage
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.giving_month_coverage_after_tenants()
RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_month_table oid;
BEGIN
  v_month_table := pg_catalog.to_regclass('private.giving_month');
  IF v_month_table IS NULL THEN
    RETURN NULL;
  END IF;

  INSERT INTO private.giving_month_coverage (tenant_id, month_table, verified_at)
  SELECT n.id, v_month_table, pg_catalog.clock_timestamp()
    FROM new_rows AS n
   ORDER BY n.id
  ON CONFLICT (tenant_id) DO NOTHING;

  RETURN NULL;
END $$;
ALTER FUNCTION private.giving_month_coverage_after_tenants() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.giving_month_coverage_after_tenants()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.giving_month_coverage_before_tenant_delete()
RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM private.giving_month_coverage AS c
   WHERE c.tenant_id = OLD.id;

  RETURN OLD;
END $$;
ALTER FUNCTION private.giving_month_coverage_before_tenant_delete() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.giving_month_coverage_before_tenant_delete()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER tenants_giving_month_coverage
  AFTER INSERT ON public.tenants
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION private.giving_month_coverage_after_tenants();

CREATE TRIGGER tenants_giving_month_coverage_delete
  BEFORE DELETE ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION private.giving_month_coverage_before_tenant_delete();
ALTER TABLE public.tenants ENABLE ALWAYS TRIGGER tenants_giving_month_coverage_delete;

-- Runs the bucket law for one organization and records the answer: a row when
-- it is complete, no row when it is not. Returns the law's counts.
CREATE FUNCTION private.record_giving_month_coverage(p_tenant_id uuid)
RETURNS TABLE(
  complete boolean,
  expected_buckets bigint,
  stored_buckets bigint,
  missing_buckets bigint,
  extra_buckets bigint,
  unready_buckets bigint,
  mismatched_buckets bigint
)
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_law record;
BEGIN
  SELECT * INTO STRICT v_law FROM private.check_giving_month_coverage(p_tenant_id);

  IF v_law.complete THEN
    INSERT INTO private.giving_month_coverage (tenant_id, month_table, verified_at)
    VALUES (p_tenant_id, 'private.giving_month'::regclass, pg_catalog.clock_timestamp())
    ON CONFLICT (tenant_id) DO UPDATE
      SET month_table = EXCLUDED.month_table, verified_at = EXCLUDED.verified_at;
  ELSE
    DELETE FROM private.giving_month_coverage AS c WHERE c.tenant_id = p_tenant_id;
  END IF;

  RETURN QUERY SELECT v_law.complete, v_law.expected_buckets, v_law.stored_buckets,
    v_law.missing_buckets, v_law.extra_buckets, v_law.unready_buckets, v_law.mismatched_buckets;
END $$;
ALTER FUNCTION private.record_giving_month_coverage(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.record_giving_month_coverage(uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- The kept monthly giving of the request's organization, summed over the
-- shards: one row per month and currency, months between the two first days
-- given, either side open when null. One row with ready = false and nothing
-- else while the organization's months are not recorded complete, or a bucket
-- in the range is not ready or has no designated gift count yet.
CREATE FUNCTION public.staff_giving_months(
  p_from_month date DEFAULT NULL,
  p_to_month date DEFAULT NULL
)
RETURNS TABLE(
  ready boolean,
  month_start date,
  currency text,
  designated_cents bigint,
  fee_cover_cents bigint,
  designated_gift_count bigint
)
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_tenant_id uuid;
BEGIN
  v_tenant_id := authz.current_tenant_id();

  IF v_tenant_id IS NULL OR COALESCE(authz.staff_read(), FALSE) IS NOT TRUE THEN
    RETURN;
  END IF;

  IF (p_from_month IS NOT NULL
      AND (NOT pg_catalog.isfinite(p_from_month) OR EXTRACT(DAY FROM p_from_month) <> 1))
     OR (p_to_month IS NOT NULL
      AND (NOT pg_catalog.isfinite(p_to_month) OR EXTRACT(DAY FROM p_to_month) <> 1))
     OR p_from_month > p_to_month THEN
    RAISE EXCEPTION 'Give months as first days, the first no later than the last.'
      USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
       SELECT 1
         FROM private.giving_month_coverage AS c
        WHERE c.tenant_id = v_tenant_id
          AND c.month_table = pg_catalog.to_regclass('private.giving_month')
     ) THEN
    ready := false;
    RETURN NEXT;
    RETURN;
  END IF;

  IF EXISTS (
       SELECT 1
         FROM private.giving_month AS gm
        WHERE gm.tenant_id = v_tenant_id
          AND (p_from_month IS NULL OR gm.month_start >= p_from_month)
          AND (p_to_month IS NULL OR gm.month_start <= p_to_month)
          AND (NOT gm.ready OR gm.designated_gift_count IS NULL)
     ) THEN
    ready := false;
    RETURN NEXT;
    RETURN;
  END IF;

  RETURN QUERY
  SELECT true,
         gm.month_start,
         gm.currency,
         pg_catalog.sum(gm.designated_cents)::bigint,
         pg_catalog.sum(gm.fee_cover_cents)::bigint,
         pg_catalog.sum(gm.designated_gift_count)::bigint
    FROM private.giving_month AS gm
   WHERE gm.tenant_id = v_tenant_id
     AND (p_from_month IS NULL OR gm.month_start >= p_from_month)
     AND (p_to_month IS NULL OR gm.month_start <= p_to_month)
   GROUP BY gm.month_start, gm.currency
   ORDER BY gm.month_start, gm.currency COLLATE "C";
END $$;
ALTER FUNCTION public.staff_giving_months(date, date) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_giving_months(date, date)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.staff_giving_months(date, date) TO authenticated;

-- The home's three record counts, under the caller's row security, as the
-- three head requests counted them.
CREATE FUNCTION public.staff_home_counts(p_tenant_id uuid)
RETURNS TABLE(crm_record_count bigint, missionary_count bigint, active_fund_count bigint)
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
  SELECT (SELECT pg_catalog.count(*) FROM public.donors AS d WHERE d.tenant_id = p_tenant_id),
         (SELECT pg_catalog.count(*) FROM public.missionaries AS m WHERE m.tenant_id = p_tenant_id),
         (SELECT pg_catalog.count(*)
            FROM public.funds AS f
           WHERE f.tenant_id = p_tenant_id
             AND f.system_purpose IS NULL
             AND f.is_active = true)
$$;
ALTER FUNCTION public.staff_home_counts(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_home_counts(uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.staff_home_counts(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.staff_contributions_summary()
 RETURNS TABLE(total_received bigint, successful_count bigint, pending_amount bigint, pending_count bigint, average_gift numeric, recurring_count bigint)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant_id UUID;
  v_kept_ready BOOLEAN;
  v_posted_received BIGINT;
  v_posted_count BIGINT;
BEGIN
  v_tenant_id := authz.current_tenant_id();
  IF v_tenant_id IS NULL OR authz.staff_read() IS NOT TRUE THEN
    RAISE EXCEPTION 'staff_contributions_summary: staff authority required'
      USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(pg_catalog.bool_and(k.ready), TRUE),
         COALESCE(pg_catalog.sum(k.designated_cents), 0)::BIGINT,
         COALESCE(pg_catalog.sum(k.designated_gift_count), 0)::BIGINT
    INTO v_kept_ready, v_posted_received, v_posted_count
    FROM public.staff_giving_months(NULL, NULL) AS k;

  IF NOT v_kept_ready THEN
    SELECT COALESCE(pg_catalog.sum(p.gift_cents), 0)::BIGINT,
           pg_catalog.count(*) FILTER (WHERE p.gift_cents > 0)::BIGINT
      INTO v_posted_received, v_posted_count
      FROM (
        SELECT v.posted_gift_id,
               COALESCE(pg_catalog.sum(v.effective_amount_cents), 0)::BIGINT AS gift_cents
          FROM public.posted_gift_effective_lines_for_staff(NULL, NULL, NULL, NULL, NULL) AS v
         GROUP BY v.posted_gift_id
      ) AS p;
  END IF;

  RETURN QUERY
  WITH legacy_and_processing AS (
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
        ),
        0
      )::BIGINT AS pending_amount,
      pg_catalog.count(*) FILTER (
        WHERE (d.intake_format <> 'line_based' AND d.status IN ('pending', 'processing'))
           OR (d.intake_format = 'line_based' AND d.status = 'processing')
      )::BIGINT AS pending_count,
      pg_catalog.count(*) FILTER (
        WHERE d.intake_format <> 'line_based'
          AND (COALESCE(d.is_recurring, FALSE) OR d.donation_type = 'recurring')
      )::BIGINT AS legacy_recurring_count
    FROM public.donations AS d
    WHERE d.tenant_id = v_tenant_id
      AND (d.intake_format <> 'line_based' OR d.status = 'processing')
  ),
  awaiting_posting AS (
    SELECT COALESCE(pg_catalog.sum(d.amount), 0)::BIGINT AS pending_amount,
           pg_catalog.count(*)::BIGINT AS pending_count
      FROM public.staged_gifts AS sg
      JOIN public.donations AS d
        ON d.tenant_id = sg.tenant_id
       AND d.id = sg.donation_id
     WHERE sg.tenant_id = v_tenant_id
       AND sg.status IN ('received', 'needs_review', 'ready_to_post')
       AND d.intake_format = 'line_based'
       AND d.status = 'completed'
       AND NOT EXISTS (
         SELECT 1
           FROM public.posted_gifts AS pg
          WHERE pg.tenant_id = d.tenant_id
            AND pg.donation_id = d.id
       )
  ),
  line_based_recurring AS (
    SELECT pg_catalog.count(*)::BIGINT AS recurring_count
      FROM public.donations AS d
     WHERE d.tenant_id = v_tenant_id
       AND d.intake_format = 'line_based'
       AND (COALESCE(d.is_recurring, FALSE) OR d.donation_type = 'recurring')
       AND d.status IN ('processing', 'completed', 'failed', 'refunded')
  )
  SELECT (lp.legacy_received + v_posted_received)::BIGINT AS total_received,
         (lp.legacy_count + v_posted_count)::BIGINT AS successful_count,
         (lp.pending_amount + ap.pending_amount)::BIGINT AS pending_amount,
         (lp.pending_count + ap.pending_count)::BIGINT AS pending_count,
         CASE
           WHEN (lp.legacy_count + v_posted_count) > 0
           THEN ((lp.legacy_received + v_posted_received)::NUMERIC / (lp.legacy_count + v_posted_count)::NUMERIC)
           ELSE 0::NUMERIC
         END AS average_gift,
         (lp.legacy_recurring_count + lr.recurring_count)::BIGINT AS recurring_count
    FROM legacy_and_processing AS lp
   CROSS JOIN awaiting_posting AS ap
   CROSS JOIN line_based_recurring AS lr;
END;
$function$;

NOTIFY pgrst, 'reload schema';

COMMIT;
