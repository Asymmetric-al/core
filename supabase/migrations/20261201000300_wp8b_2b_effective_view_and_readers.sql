-- Migration: 20261201000300_wp8b_2b_effective_view_and_readers.sql
-- Issue: AL-2681 (WP8b PR 2b — effective-amount view, reviewed readers, item 17, never line 6)
-- Locks: CREATE VIEW public.posted_gift_effective_lines; CREATE FUNCTION
--   public.posted_gift_effective_lines_for_staff,
--   public.posted_gift_effective_lines_for_tenant,
--   public.crm_donors_list, and public.claim_correction_receipt_snapshot;
--   CREATE OR REPLACE FUNCTION public.line_based_gift_lines,
--   public.donor_portal_login_lifetime, public.admin_contributions_summary,
--   public.search_crm_donors, public.crm_donor_text_page, and
--   public.missionary_workspace_follower_requests.
--   Metadata-only DDL; no table rewrites; SET LOCAL lock_timeout = '5s'.
-- Recovery check (ledger version 20261201000300; returns one boolean, false
--   before commit and true after; second-run replay stops at CREATE VIEW with
--   ERROR: 42P07: relation "posted_gift_effective_lines" already exists):
--   SELECT (
--     to_regclass('public.posted_gift_effective_lines') IS NOT NULL
--     AND to_regprocedure('public.posted_gift_effective_lines_for_staff(uuid,uuid,uuid,date,date)') IS NOT NULL
--     AND to_regprocedure('public.posted_gift_effective_lines_for_tenant(uuid,uuid,uuid,uuid,date,date)') IS NOT NULL
--     AND to_regprocedure('public.crm_donors_list(uuid)') IS NOT NULL
--     AND to_regprocedure('public.claim_correction_receipt_snapshot(uuid,uuid,uuid,text,jsonb,boolean,integer)') IS NOT NULL
--   ) AS applied;
--   Then follow docs/ops/release-job.md ("If the migration committed but its
--   ledger row is missing") with version 20261201000300.
-- Guarded Down (manual rollback only; exact prior function sources below):
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   DROP FUNCTION IF EXISTS public.claim_correction_receipt_snapshot(UUID, UUID, UUID, TEXT, JSONB, BOOLEAN, INTEGER);
--   -- 1. Restore public.search_crm_donors(uuid, text) BEFORE dropping crm_donors_list
--   --    (BEGIN ATOMIC depends on public.crm_donors_list):
--   --    supabase/migrations/20261126140000_wp5_2r3_assignment_keys.sql lines 318-344
--   -- 2. Restore public.crm_donor_text_page(uuid, text, boolean, integer):
--   --    supabase/migrations/20261121020002_crm_read_indexes.sql lines 51-92
--   DROP FUNCTION IF EXISTS public.crm_donors_list(UUID);
--   -- 3. Restore public.missionary_workspace_follower_requests(uuid, uuid):
--   --    supabase/migrations/20261127120000_wp5_rest2c_workspace.sql lines 424-462
--   --    (grants lines 667, 670-672)
--   -- 4. Restore public.line_based_gift_lines(uuid, uuid[]):
--   --    supabase/migrations/20261127030400_wp8a2_rest_review_and_reads.sql lines 386-426
--   -- 5. Restore public.admin_contributions_summary(uuid):
--   --    supabase/migrations/20261127030400_wp8a2_rest_review_and_reads.sql lines 457-481
--   -- 6. Restore public.donor_portal_login_lifetime(uuid, uuid, uuid):
--   --    supabase/migrations/20261128080000_wp8a2_rest2b_item_zero.sql lines 1141-1176
--   DROP FUNCTION IF EXISTS public.posted_gift_effective_lines_for_staff(UUID, UUID, UUID, DATE, DATE);
--   DROP FUNCTION IF EXISTS public.posted_gift_effective_lines_for_tenant(UUID, UUID, UUID, UUID, DATE, DATE);
--   DROP VIEW IF EXISTS public.posted_gift_effective_lines;
--   SELECT pg_notify('pgrst', 'reload schema');
--   COMMIT;

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE VIEW public.posted_gift_effective_lines AS
WITH line_entries AS (
  SELECT e.tenant_id,
         e.posted_gift_id,
         e.posted_gift_line_id,
         COALESCE(pg_catalog.sum(e.amount_delta_cents), 0)::BIGINT AS line_delta_cents
    FROM public.posted_gift_entries AS e
   WHERE e.posted_gift_line_id IS NOT NULL
   GROUP BY e.tenant_id, e.posted_gift_id, e.posted_gift_line_id
),
gift_entries AS (
  SELECT e.tenant_id,
         e.posted_gift_id,
         COALESCE(pg_catalog.sum(e.amount_delta_cents), 0)::BIGINT AS gift_delta_cents
    FROM public.posted_gift_entries AS e
   WHERE e.posted_gift_line_id IS NULL
   GROUP BY e.tenant_id, e.posted_gift_id
),
non_fee_lines AS (
  SELECT g.tenant_id,
         g.id AS posted_gift_id,
         l.id AS posted_gift_line_id,
         l.line_number,
         l.fund_id,
         l.missionary_id,
         g.legal_entity_id,
         g.donor_id,
         g.gift_date,
         g.currency,
         g.recorded_outside_asym,
         GREATEST(0::BIGINT, l.amount + COALESCE(le.line_delta_cents, 0::BIGINT))::BIGINT AS line_after_direct_cents,
         COALESCE(ge.gift_delta_cents, 0::BIGINT) AS gift_delta_cents
    FROM public.posted_gifts AS g
    JOIN public.posted_gift_lines AS l
      ON l.tenant_id = g.tenant_id
     AND l.posted_gift_id = g.id
    LEFT JOIN line_entries AS le
      ON le.tenant_id = l.tenant_id
     AND le.posted_gift_id = l.posted_gift_id
     AND le.posted_gift_line_id = l.id
    LEFT JOIN gift_entries AS ge
      ON ge.tenant_id = g.tenant_id
     AND ge.posted_gift_id = g.id
   WHERE NOT l.is_fee_cover
),
weighted AS (
  SELECT n.*,
         pg_catalog.sum(n.line_after_direct_cents) OVER (PARTITION BY n.tenant_id, n.posted_gift_id)::BIGINT AS gift_base_cents,
         GREATEST(
           0::BIGINT,
           pg_catalog.sum(n.line_after_direct_cents) OVER (PARTITION BY n.tenant_id, n.posted_gift_id)::BIGINT + n.gift_delta_cents
         )::BIGINT AS gift_target_cents
    FROM non_fee_lines AS n
),
allocated AS (
  SELECT w.*,
         CASE
           WHEN w.gift_delta_cents = 0 THEN w.line_after_direct_cents
           WHEN w.gift_base_cents <= 0 THEN 0::BIGINT
           ELSE pg_catalog.floor(
             (w.gift_target_cents::NUMERIC * w.line_after_direct_cents::NUMERIC) / w.gift_base_cents::NUMERIC
           )::BIGINT
         END AS base_share_cents,
         CASE
           WHEN w.gift_delta_cents = 0 OR w.gift_base_cents <= 0 THEN 0::NUMERIC
           ELSE pg_catalog.mod(
             w.gift_target_cents::NUMERIC * w.line_after_direct_cents::NUMERIC,
             w.gift_base_cents::NUMERIC
           )
         END AS share_remainder
    FROM weighted AS w
),
ranked AS (
  SELECT a.*,
         (a.gift_target_cents - pg_catalog.sum(a.base_share_cents) OVER (PARTITION BY a.tenant_id, a.posted_gift_id))::BIGINT AS leftover_cents,
         pg_catalog.row_number() OVER (
           PARTITION BY a.tenant_id, a.posted_gift_id
           ORDER BY a.share_remainder DESC, a.line_after_direct_cents DESC, a.line_number ASC
         ) AS share_rank
    FROM allocated AS a
)
SELECT r.tenant_id,
       r.posted_gift_id,
       r.fund_id,
       r.missionary_id,
       r.legal_entity_id,
       r.donor_id,
       r.gift_date,
       r.currency,
       CASE
         WHEN r.gift_delta_cents = 0 THEN r.line_after_direct_cents
         WHEN r.gift_base_cents <= 0 THEN 0::BIGINT
         WHEN r.share_rank <= r.leftover_cents THEN (r.base_share_cents + 1::BIGINT)::BIGINT
         ELSE r.base_share_cents
       END AS effective_amount_cents,
       r.recorded_outside_asym
  FROM ranked AS r;

ALTER VIEW public.posted_gift_effective_lines OWNER TO postgres;
REVOKE ALL ON TABLE public.posted_gift_effective_lines
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.posted_gift_effective_lines_for_staff(
  p_donor_id UUID DEFAULT NULL,
  p_fund_id UUID DEFAULT NULL,
  p_missionary_id UUID DEFAULT NULL,
  p_date_from DATE DEFAULT NULL,
  p_date_to DATE DEFAULT NULL
)
RETURNS TABLE (
  tenant_id UUID,
  posted_gift_id UUID,
  fund_id UUID,
  missionary_id UUID,
  legal_entity_id UUID,
  donor_id UUID,
  gift_date DATE,
  currency TEXT,
  effective_amount_cents BIGINT,
  recorded_outside_asym BOOLEAN
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  SELECT v.tenant_id,
         v.posted_gift_id,
         v.fund_id,
         v.missionary_id,
         v.legal_entity_id,
         v.donor_id,
         v.gift_date,
         v.currency,
         v.effective_amount_cents,
         v.recorded_outside_asym
    FROM public.posted_gift_effective_lines AS v
   WHERE v.tenant_id = (SELECT authz.current_tenant_id())
     AND (SELECT authz.staff_read())
     AND (p_donor_id IS NULL OR v.donor_id = p_donor_id)
     AND (p_fund_id IS NULL OR v.fund_id = p_fund_id)
     AND (p_missionary_id IS NULL OR v.missionary_id = p_missionary_id)
     AND (p_date_from IS NULL OR v.gift_date >= p_date_from)
     AND (p_date_to IS NULL OR v.gift_date <= p_date_to)
   ORDER BY v.gift_date DESC, v.posted_gift_id, v.fund_id NULLS LAST, v.missionary_id NULLS LAST;
$fn$;

ALTER FUNCTION public.posted_gift_effective_lines_for_staff(UUID, UUID, UUID, DATE, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.posted_gift_effective_lines_for_staff(UUID, UUID, UUID, DATE, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.posted_gift_effective_lines_for_staff(UUID, UUID, UUID, DATE, DATE) TO authenticated;

CREATE FUNCTION public.posted_gift_effective_lines_for_tenant(
  p_tenant_id UUID,
  p_donor_id UUID DEFAULT NULL,
  p_fund_id UUID DEFAULT NULL,
  p_missionary_id UUID DEFAULT NULL,
  p_date_from DATE DEFAULT NULL,
  p_date_to DATE DEFAULT NULL
)
RETURNS TABLE (
  tenant_id UUID,
  posted_gift_id UUID,
  donation_id UUID,
  fund_id UUID,
  missionary_id UUID,
  legal_entity_id UUID,
  donor_id UUID,
  is_anonymous BOOLEAN,
  gift_date DATE,
  currency TEXT,
  effective_amount_cents BIGINT,
  fee_cover_amount_cents BIGINT,
  recorded_outside_asym BOOLEAN,
  posted_at TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  SELECT v.tenant_id,
         v.posted_gift_id,
         g.donation_id,
         v.fund_id,
         v.missionary_id,
         v.legal_entity_id,
         v.donor_id,
         g.is_anonymous,
         v.gift_date,
         v.currency,
         v.effective_amount_cents,
         g.fee_cover_amount_cents,
         v.recorded_outside_asym,
         g.posted_at
    FROM public.posted_gift_effective_lines AS v
    JOIN public.posted_gifts AS g
      ON g.tenant_id = v.tenant_id
     AND g.id = v.posted_gift_id
   WHERE v.tenant_id = p_tenant_id
     AND (p_donor_id IS NULL OR v.donor_id = p_donor_id)
     AND (p_fund_id IS NULL OR v.fund_id = p_fund_id)
     AND (p_missionary_id IS NULL OR v.missionary_id = p_missionary_id)
     AND (p_date_from IS NULL OR v.gift_date >= p_date_from)
     AND (p_date_to IS NULL OR v.gift_date <= p_date_to)
   ORDER BY v.gift_date DESC, v.posted_gift_id, v.fund_id NULLS LAST, v.missionary_id NULLS LAST;
$fn$;

ALTER FUNCTION public.posted_gift_effective_lines_for_tenant(UUID, UUID, UUID, UUID, DATE, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.posted_gift_effective_lines_for_tenant(UUID, UUID, UUID, UUID, DATE, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.posted_gift_effective_lines_for_tenant(UUID, UUID, UUID, UUID, DATE, DATE) TO service_role;

CREATE OR REPLACE FUNCTION public.line_based_gift_lines(
  p_tenant_id UUID,
  p_donation_ids UUID[]
)
RETURNS TABLE (
  donation_id UUID,
  line_number INTEGER,
  fund_id UUID,
  fund_name TEXT,
  missionary_id UUID,
  worker_public_name TEXT,
  is_fee_cover BOOLEAN,
  amount BIGINT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  WITH requested AS (
    SELECT DISTINCT id AS donation_id
      FROM pg_catalog.unnest(COALESCE(p_donation_ids, ARRAY[]::UUID[])) AS u(id)
  ),
  posted_hits AS (
    SELECT g.donation_id, g.id AS posted_gift_id
      FROM public.posted_gifts AS g
      JOIN requested AS r
        ON r.donation_id = g.donation_id
     WHERE g.tenant_id = p_tenant_id
  ),
  staged_hits AS (
    SELECT sg.donation_id, sg.id AS staged_gift_id
      FROM public.staged_gifts AS sg
      JOIN requested AS r
        ON r.donation_id = sg.donation_id
     WHERE sg.tenant_id = p_tenant_id
       AND NOT EXISTS (
         SELECT 1
           FROM posted_hits AS ph
          WHERE ph.donation_id = sg.donation_id
       )
       AND EXISTS (
         SELECT 1
           FROM public.staged_gift_allocations AS sa
          WHERE sa.tenant_id = p_tenant_id
            AND sa.staged_gift_id = sg.id
       )
  ),
  combined AS (
    SELECT ph.donation_id,
           pl.line_number,
           pl.fund_id,
           f.name AS fund_name,
           pl.missionary_id,
           CASE
             WHEN pl.missionary_id IS NOT NULL
             THEN private.worker_public_name_for(p_tenant_id, pl.missionary_id)
           END AS worker_public_name,
           pl.is_fee_cover,
           pl.amount
      FROM posted_hits AS ph
      JOIN public.posted_gift_lines AS pl
        ON pl.tenant_id = p_tenant_id
       AND pl.posted_gift_id = ph.posted_gift_id
      LEFT JOIN public.funds AS f
        ON f.tenant_id = p_tenant_id
       AND f.id = pl.fund_id

    UNION ALL

    SELECT sh.donation_id,
           COALESCE(
             sa.line_number,
             pg_catalog.row_number() OVER (
               PARTITION BY sh.donation_id
               ORDER BY sa.line_number NULLS LAST, sa.created_at, sa.id
             )::INTEGER
           ) AS line_number,
           sa.fund_id,
           f.name AS fund_name,
           sa.missionary_id,
           CASE
             WHEN sa.missionary_id IS NOT NULL
             THEN private.worker_public_name_for(p_tenant_id, sa.missionary_id)
           END AS worker_public_name,
           COALESCE(sa.is_fee_cover, f.system_purpose = 'fee_cover', FALSE) AS is_fee_cover,
           sa.amount
      FROM staged_hits AS sh
      JOIN public.staged_gift_allocations AS sa
        ON sa.tenant_id = p_tenant_id
       AND sa.staged_gift_id = sh.staged_gift_id
      LEFT JOIN public.funds AS f
        ON f.tenant_id = p_tenant_id
       AND f.id = sa.fund_id

    UNION ALL

    SELECT l.donation_id,
           l.line_number,
           l.fund_id,
           f.name AS fund_name,
           l.missionary_id,
           CASE
             WHEN l.missionary_id IS NOT NULL
             THEN private.worker_public_name_for(p_tenant_id, l.missionary_id)
           END AS worker_public_name,
           l.is_fee_cover,
           l.amount
      FROM public.donation_intake_lines AS l
      JOIN requested AS r
        ON r.donation_id = l.donation_id
      LEFT JOIN public.funds AS f
        ON f.tenant_id = l.tenant_id
       AND f.id = l.fund_id
     WHERE l.tenant_id = p_tenant_id
       AND NOT EXISTS (
         SELECT 1
           FROM posted_hits AS ph
          WHERE ph.donation_id = l.donation_id
       )
       AND NOT EXISTS (
         SELECT 1
           FROM staged_hits AS sh
          WHERE sh.donation_id = l.donation_id
       )
  )
  SELECT c.donation_id,
         c.line_number,
         c.fund_id,
         c.fund_name,
         c.missionary_id,
         c.worker_public_name,
         c.is_fee_cover,
         c.amount
    FROM combined AS c
   ORDER BY c.donation_id, c.line_number;
$fn$;

ALTER FUNCTION public.line_based_gift_lines(UUID, UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.line_based_gift_lines(UUID, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.line_based_gift_lines(UUID, UUID[]) TO service_role;

CREATE OR REPLACE FUNCTION public.donor_portal_login_lifetime(
  p_tenant_id UUID,
  p_donor_id UUID,
  p_login_id UUID
)
RETURNS TABLE (
  given_cents BIGINT,
  gift_count BIGINT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $fn$
  WITH legacy_settled AS (
    SELECT COALESCE(pg_catalog.sum(d.amount), 0)::BIGINT AS given_cents,
           pg_catalog.count(*)::BIGINT AS gift_count
      FROM public.donations AS d
     WHERE d.tenant_id = p_tenant_id
       AND d.donor_id = p_donor_id
       AND d.intake_format <> 'line_based'
       AND pg_catalog.lower(d.status) IN ('completed', 'succeeded', 'success')
  ),
  posted_per_gift AS (
    SELECT v.posted_gift_id,
           CASE
             WHEN COALESCE(pg_catalog.sum(v.effective_amount_cents), 0)::BIGINT > 0
             THEN (
               COALESCE(pg_catalog.sum(v.effective_amount_cents), 0)::BIGINT
               + COALESCE(g.fee_cover_amount_cents, 0)::BIGINT
             )::BIGINT
             ELSE 0::BIGINT
           END AS gift_cents
      FROM public.posted_gift_effective_lines AS v
      JOIN public.posted_gifts AS g
        ON g.tenant_id = v.tenant_id
       AND g.id = v.posted_gift_id
     WHERE v.tenant_id = p_tenant_id
       AND v.donor_id = p_donor_id
     GROUP BY v.posted_gift_id, g.fee_cover_amount_cents
  ),
  posted_settled AS (
    SELECT COALESCE(pg_catalog.sum(p.gift_cents), 0)::BIGINT AS given_cents,
           pg_catalog.count(*) FILTER (WHERE p.gift_cents > 0)::BIGINT AS gift_count
      FROM posted_per_gift AS p
  )
  SELECT (l.given_cents + p.given_cents)::BIGINT AS given_cents,
         (l.gift_count + p.gift_count)::BIGINT AS gift_count
    FROM legacy_settled AS l
   CROSS JOIN posted_settled AS p;
$fn$;

ALTER FUNCTION public.donor_portal_login_lifetime(UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.donor_portal_login_lifetime(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.donor_portal_login_lifetime(UUID, UUID, UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_contributions_summary(p_tenant_id UUID)
RETURNS TABLE (
  total_received BIGINT,
  successful_count BIGINT,
  pending_amount BIGINT,
  pending_count BIGINT,
  average_gift NUMERIC,
  recurring_count BIGINT
)
LANGUAGE sql
STABLE
SET search_path = ''
AS $fn$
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
        ),
        0
      )::BIGINT AS pending_amount,
      pg_catalog.count(*) FILTER (
        WHERE (d.intake_format <> 'line_based' AND d.status IN ('pending', 'processing'))
           OR (d.intake_format = 'line_based' AND d.status = 'processing')
      )::BIGINT AS pending_count,
      pg_catalog.count(*) FILTER (
        WHERE (d.intake_format <> 'line_based' OR d.status IN ('processing', 'completed', 'failed', 'refunded'))
          AND (COALESCE(d.is_recurring, FALSE) OR d.donation_type = 'recurring')
      )::BIGINT AS recurring_count
    FROM public.donations AS d
    WHERE d.tenant_id = p_tenant_id
  ),
  posted_per_gift AS (
    SELECT v.posted_gift_id,
           COALESCE(pg_catalog.sum(v.effective_amount_cents), 0)::BIGINT AS gift_cents
      FROM public.posted_gift_effective_lines_for_tenant(p_tenant_id) AS v
     GROUP BY v.posted_gift_id
  ),
  posted_stats AS (
    SELECT COALESCE(pg_catalog.sum(p.gift_cents), 0)::BIGINT AS posted_received,
           pg_catalog.count(*) FILTER (WHERE p.gift_cents > 0)::BIGINT AS posted_count
      FROM posted_per_gift AS p
  )
  SELECT (d.legacy_received + p.posted_received)::BIGINT AS total_received,
         (d.legacy_count + p.posted_count)::BIGINT AS successful_count,
         d.pending_amount,
         d.pending_count,
         CASE
           WHEN (d.legacy_count + p.posted_count) > 0
           THEN ((d.legacy_received + p.posted_received)::NUMERIC / (d.legacy_count + p.posted_count)::NUMERIC)
           ELSE 0::NUMERIC
         END AS average_gift,
         d.recurring_count
    FROM donation_stats AS d
   CROSS JOIN posted_stats AS p;
$fn$;

ALTER FUNCTION public.admin_contributions_summary(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admin_contributions_summary(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_contributions_summary(UUID) TO service_role;

CREATE FUNCTION public.crm_donors_list(p_tenant_id UUID)
RETURNS TABLE (
  tenant_id UUID,
  id UUID,
  profile_id UUID,
  missionary_id UUID,
  name TEXT,
  email TEXT,
  phone TEXT,
  avatar_url TEXT,
  location TEXT,
  type TEXT,
  status TEXT,
  total_given BIGINT,
  last_gift_date TIMESTAMPTZ,
  tags TEXT[],
  organization TEXT,
  title TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  ministry_assignment_id UUID
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $fn$
  WITH posted_totals AS (
    SELECT v.donor_id,
           COALESCE(pg_catalog.sum(GREATEST(0::BIGINT, v.effective_amount_cents)), 0)::BIGINT AS posted_cents
      FROM public.posted_gift_effective_lines_for_staff() AS v
     GROUP BY v.donor_id
  )
  SELECT d.tenant_id,
         d.id,
         d.profile_id,
         d.missionary_id,
         d.name,
         d.email,
         d.phone,
         d.avatar_url,
         d.location,
         d.type,
         d.status,
         (COALESCE(d.total_given, 0)::BIGINT + COALESCE(p.posted_cents, 0)::BIGINT)::BIGINT AS total_given,
         d.last_gift_date,
         d.tags,
         d.organization,
         d.title,
         d.notes,
         d.created_at,
         d.updated_at,
         d.ministry_assignment_id
    FROM public.donors AS d
    LEFT JOIN posted_totals AS p
      ON p.donor_id = d.id
   WHERE d.tenant_id = p_tenant_id
     AND d.tenant_id = (SELECT authz.current_tenant_id())
     AND (SELECT authz.assignment_is('staff'));
$fn$;

ALTER FUNCTION public.crm_donors_list(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.crm_donors_list(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.crm_donors_list(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.search_crm_donors(p_tenant_id UUID, p_term TEXT)
RETURNS TABLE (
  tenant_id UUID,
  id UUID,
  profile_id UUID,
  missionary_id UUID,
  name TEXT,
  email TEXT,
  phone TEXT,
  avatar_url TEXT,
  location TEXT,
  type TEXT,
  status TEXT,
  total_given BIGINT,
  last_gift_date TIMESTAMPTZ,
  tags TEXT[],
  organization TEXT,
  title TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  ministry_assignment_id UUID
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
BEGIN ATOMIC
  SELECT d.tenant_id, d.id, d.profile_id, d.missionary_id, d.name,
         d.email, d.phone, d.avatar_url, d.location, d.type,
         d.status, d.total_given, d.last_gift_date, d.tags, d.organization,
         d.title, d.notes, d.created_at, d.updated_at, d.ministry_assignment_id
    FROM public.crm_donors_list(p_tenant_id) AS d
   WHERE pg_catalog.lower(d.name) LIKE '%' || pg_catalog.lower(p_term) || '%'
      OR pg_catalog.lower(d.email) LIKE '%' || pg_catalog.lower(p_term) || '%'
      OR pg_catalog.lower(d.organization) LIKE '%' || pg_catalog.lower(p_term) || '%'
      OR pg_catalog.lower(d.phone) LIKE '%' || pg_catalog.lower(p_term) || '%';
END;

ALTER FUNCTION public.search_crm_donors(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.search_crm_donors(UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.search_crm_donors(UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.crm_donor_text_page(
  p_tenant_id UUID,
  p_column TEXT,
  p_descending BOOLEAN,
  p_limit INTEGER
)
RETURNS SETOF public.donors
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $fn$
DECLARE
  sort_direction TEXT := CASE WHEN p_descending THEN 'DESC' ELSE 'ASC' END;
BEGIN
  IF p_column IS NULL OR p_column NOT IN ('name', 'type', 'status')
     OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 101 THEN
    RAISE EXCEPTION 'Invalid CRM page order or limit' USING ERRCODE = '22023';
  END IF;
  IF p_tenant_id IS DISTINCT FROM (SELECT authz.current_tenant_id())
     OR NOT COALESCE((SELECT authz.assignment_is('staff')), false) THEN
    RETURN;
  END IF;

  RETURN QUERY EXECUTE pg_catalog.format($page$
    WITH scoped AS NOT MATERIALIZED (
      SELECT d.* FROM public.donors AS d WHERE d.tenant_id = $1
    ), oversized AS MATERIALIZED (
      SELECT * FROM scoped
       WHERE GREATEST(pg_catalog.octet_length(name), pg_catalog.octet_length(type), pg_catalog.octet_length(status), 0) > 1536
    ), top_rows AS (
      SELECT candidates.* FROM (
        (SELECT * FROM scoped
          WHERE GREATEST(pg_catalog.octet_length(name), pg_catalog.octet_length(type), pg_catalog.octet_length(status), 0) <= 1536
          ORDER BY %1$I %2$s NULLS LAST, id %2$s LIMIT $2)
        UNION ALL
        (SELECT * FROM oversized
          ORDER BY %1$I %2$s NULLS LAST, id %2$s LIMIT $2)
      ) AS candidates
      ORDER BY %1$I %2$s NULLS LAST, id %2$s LIMIT $2
    ), listed AS (
      SELECT l.id, l.total_given
        FROM public.crm_donors_list($1) AS l
       WHERE l.id IN (SELECT id FROM top_rows)
    )
    SELECT (pg_catalog.jsonb_populate_record(
             d,
             pg_catalog.jsonb_build_object(
               'total_given',
               COALESCE(l.total_given, d.total_given)
             )
           )).*
      FROM top_rows AS t
      JOIN public.donors AS d
        ON d.id = t.id
       AND d.tenant_id = $1
      LEFT JOIN listed AS l
        ON l.id = d.id
     ORDER BY d.%1$I %2$s NULLS LAST, d.id %2$s
  $page$, p_column, sort_direction) USING p_tenant_id, p_limit;
END;
$fn$;

ALTER FUNCTION public.crm_donor_text_page(UUID, TEXT, BOOLEAN, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.crm_donor_text_page(UUID, TEXT, BOOLEAN, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.crm_donor_text_page(UUID, TEXT, BOOLEAN, INTEGER) TO authenticated;

CREATE OR REPLACE FUNCTION public.missionary_workspace_follower_requests(p_tenant_id UUID, p_assignment_id UUID)
RETURNS TABLE (
  id UUID,
  donor_id UUID,
  status TEXT,
  access_level TEXT,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  donor_name TEXT,
  donor_avatar_url TEXT,
  donor_total_given BIGINT,
  donor_giving_preferences JSONB,
  donor_is_restricted_party BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_worker UUID := authz.workspace_assignment(p_tenant_id, p_assignment_id);
BEGIN
  IF v_worker IS NULL THEN
    RAISE EXCEPTION 'Your sign-in isn''t connected to a worker record in this organization yet.'
      USING ERRCODE = '55000', HINT = 'worker_record_not_set_up';
  END IF;
  RETURN QUERY
  WITH posted_named AS (
    SELECT v.donor_id,
           COALESCE(pg_catalog.sum(GREATEST(0::BIGINT, v.effective_amount_cents)), 0)::BIGINT AS posted_cents
      FROM public.posted_gift_effective_lines_for_tenant(p_tenant_id) AS v
     WHERE NOT v.is_anonymous
       AND v.donor_id IS NOT NULL
     GROUP BY v.donor_id
  )
  SELECT request.id, request.donor_id, request.status, request.access_level,
         request.created_at, request.updated_at,
         donor.name, donor.avatar_url,
         (COALESCE(donor.total_given, 0::BIGINT) + COALESCE(pt.posted_cents, 0::BIGINT))::BIGINT,
         donor.giving_preferences, public.donor_is_restricted_party(donor)
    FROM public.follower_requests AS request
    JOIN public.donors AS donor
      ON donor.id = request.donor_id
     AND donor.tenant_id = request.tenant_id
    LEFT JOIN posted_named AS pt
      ON pt.donor_id = donor.id
   WHERE request.tenant_id = p_tenant_id
     AND request.ministry_assignment_id = v_worker;
END;
$$;

ALTER FUNCTION public.missionary_workspace_follower_requests(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_workspace_follower_requests(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.missionary_workspace_follower_requests(UUID, UUID) TO service_role;

CREATE FUNCTION public.claim_correction_receipt_snapshot(
  p_tenant_id UUID,
  p_donation_id UUID,
  p_adjustment_id UUID,
  p_kind TEXT,
  p_content JSONB,
  p_allow_resend BOOLEAN DEFAULT false,
  p_in_flight_ms INTEGER DEFAULT 300000
)
RETURNS TABLE (
  outcome TEXT,
  snapshot_id UUID,
  snapshot_created_at TIMESTAMPTZ,
  snapshot_content JSONB,
  last_send_status TEXT,
  is_superseded BOOLEAN
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $fn$
DECLARE
  v_locked UUID;
  v_own_created_at TIMESTAMPTZ;
  v_has_newer BOOLEAN := false;
  v_snap RECORD;
  v_last_status TEXT := NULL;
  v_last_requested_at TIMESTAMPTZ := NULL;
  v_now TIMESTAMPTZ;
  v_in_flight BOOLEAN := false;
  v_in_flight_interval INTERVAL := pg_catalog.make_interval(
    secs => GREATEST(0, COALESCE(p_in_flight_ms, 300000)) / 1000.0
  );
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('email', 'pdf') THEN
    RAISE EXCEPTION 'Invalid receipt snapshot kind' USING ERRCODE = '22023';
  END IF;

  SELECT d.id
    INTO v_locked
    FROM public.donations AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.id = p_donation_id
   FOR UPDATE;

  IF v_locked IS NULL THEN
    RAISE EXCEPTION 'Contribution not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_adjustment_id IS NOT NULL THEN
    SELECT a.created_at
      INTO v_own_created_at
      FROM public.contribution_adjustments AS a
     WHERE a.tenant_id = p_tenant_id
       AND a.donation_id = p_donation_id
       AND a.id = p_adjustment_id
       AND a.status = 'applied';

    IF v_own_created_at IS NULL THEN
      v_has_newer := true;
    ELSE
      SELECT EXISTS (
        SELECT 1
          FROM public.contribution_adjustments AS other
         WHERE other.tenant_id = p_tenant_id
           AND other.donation_id = p_donation_id
           AND other.status = 'applied'
           AND other.id <> p_adjustment_id
           AND (
             other.created_at > v_own_created_at
             OR (other.created_at = v_own_created_at AND other.id > p_adjustment_id)
           )
      ) INTO v_has_newer;
    END IF;

    SELECT s.id, s.created_at, s.content
      INTO v_snap
      FROM public.contribution_receipt_snapshots AS s
     WHERE s.tenant_id = p_tenant_id
       AND s.adjustment_id = p_adjustment_id
       AND s.kind = p_kind
     LIMIT 1;
  END IF;

  v_now := pg_catalog.clock_timestamp();

  IF v_snap.id IS NOT NULL THEN
    IF p_kind = 'pdf' THEN
      RETURN QUERY SELECT 'existing_pdf'::TEXT, v_snap.id, v_snap.created_at, v_snap.content, NULL::TEXT, v_has_newer;
      RETURN;
    END IF;

    SELECT l.status, l.requested_at
      INTO v_last_status, v_last_requested_at
      FROM public.email_send_logs AS l
     WHERE l.tenant_id = p_tenant_id
       AND l.metadata->>'receiptSnapshotId' = v_snap.id::TEXT
     ORDER BY l.requested_at DESC
     LIMIT 1;

    IF v_last_status IN ('sent', 'suppressed', 'bounced', 'complained') THEN
      RETURN QUERY SELECT 'existing_terminal'::TEXT, v_snap.id, v_snap.created_at, v_snap.content, v_last_status, v_has_newer;
      RETURN;
    END IF;

    IF v_last_status IS NOT NULL AND v_last_status NOT IN ('pending', 'failed') THEN
      RETURN QUERY SELECT 'existing_unrecognized'::TEXT, v_snap.id, v_snap.created_at, v_snap.content, v_last_status, v_has_newer;
      RETURN;
    END IF;

    IF v_last_status IS NULL OR v_last_status = 'pending' THEN
      v_in_flight := (v_now - v_snap.created_at) < v_in_flight_interval;
    ELSE
      v_in_flight :=
        v_last_requested_at IS NOT NULL
        AND v_snap.created_at > v_last_requested_at
        AND (v_now - v_snap.created_at) < v_in_flight_interval;
    END IF;

    IF v_in_flight THEN
      RETURN QUERY SELECT 'existing_in_flight'::TEXT, v_snap.id, v_snap.created_at, v_snap.content, v_last_status, v_has_newer;
      RETURN;
    END IF;

    IF NOT COALESCE(p_allow_resend, false) THEN
      RETURN QUERY SELECT 'existing_not_sent'::TEXT, v_snap.id, v_snap.created_at, v_snap.content, v_last_status, v_has_newer;
      RETURN;
    END IF;

    IF v_has_newer THEN
      RETURN QUERY SELECT 'superseded'::TEXT, NULL::UUID, NULL::TIMESTAMPTZ, NULL::JSONB, v_last_status, true;
      RETURN;
    END IF;

    UPDATE public.contribution_receipt_snapshots AS s
       SET created_at = GREATEST(
             v_now,
             COALESCE(v_last_requested_at + interval '1 microsecond', v_now)
           )
     WHERE s.id = v_snap.id
       AND s.tenant_id = p_tenant_id
     RETURNING s.created_at INTO v_snap.created_at;

    RETURN QUERY SELECT 'proceed'::TEXT, v_snap.id, v_snap.created_at, v_snap.content, v_last_status, false;
    RETURN;
  END IF;

  IF v_has_newer THEN
    RETURN QUERY SELECT 'superseded'::TEXT, NULL::UUID, NULL::TIMESTAMPTZ, NULL::JSONB, NULL::TEXT, true;
    RETURN;
  END IF;

  INSERT INTO public.contribution_receipt_snapshots (
    tenant_id,
    donation_id,
    adjustment_id,
    kind,
    content,
    created_at
  )
  VALUES (
    p_tenant_id,
    p_donation_id,
    p_adjustment_id,
    p_kind,
    COALESCE(p_content, '{}'::JSONB),
    v_now
  )
  RETURNING id, created_at, content INTO v_snap;

  RETURN QUERY SELECT 'proceed'::TEXT, v_snap.id, v_snap.created_at, v_snap.content, NULL::TEXT, false;
END;
$fn$;

ALTER FUNCTION public.claim_correction_receipt_snapshot(UUID, UUID, UUID, TEXT, JSONB, BOOLEAN, INTEGER)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_correction_receipt_snapshot(UUID, UUID, UUID, TEXT, JSONB, BOOLEAN, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.claim_correction_receipt_snapshot(UUID, UUID, UUID, TEXT, JSONB, BOOLEAN, INTEGER)
  TO service_role;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
