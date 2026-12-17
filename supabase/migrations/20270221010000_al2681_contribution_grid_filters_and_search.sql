-- AL-2681 / AL-2671. Filter Mission Control's Contributions grid by effective
-- designations and normalized staged receipt status on the caller's session.
--
-- 1. public.staff_filtered_contributions(p_fund_ids uuid[], p_missionary_ids uuid[], p_receipt_statuses text[]):
--    a caller-checked reader returning the 29 authenticated-readable columns of
--    public.donations for counted intakes in authz.current_tenant_id(). It
--    raises 42501 unless the request's one assignment is active staff of that
--    organization holding admin.gifts.manage.
--    - fund and missionary filters evaluate each gift's effective non-fee-cover
--      designations: private.posted_gift_line_targets (incorporating posted
--      fund_correction successors) for posted line-based gifts,
--      staged_gift_allocations or donation_intake_lines for unposted line-based
--      gifts, and applied contribution_adjustments (designationLines, fundId,
--      missionaryId), staged_gift_allocations, or donation columns with
--      funds.missionary_id fallback for legacy_header gifts. When a legacy
--      gift has exactly one staged allocation, an applied fundId or
--      missionaryId that differs from the donation's own value replaces that
--      allocation's target, as the giving report and the grid row read it;
--      a split of two or more allocations stands as staged.
--    - receipt status filters normalize staged_gifts.receipt_status identically
--      to normalizeSharedReceiptStatus ('sent', 'failed', 'not_required' and
--      'suppressed' -> 'not_sent', missing or other -> 'pending').
--
-- 2. public.search_crm_donors(p_tenant_id uuid, p_term text):
--    escapes LIKE metacharacters (\, %, _) in the materialized pattern CTE and
--    matches with ESCAPE '\' so staff search text is always data. Keeps the
--    exact signature, owner (postgres), language (sql), volatility (STABLE),
--    parallelism (PARALLEL UNSAFE), security (SECURITY INVOKER), search_path
--    (''), caller checks, and authenticated-only EXECUTE grant.
--
-- Expand only: one new function and one in-place function replacement, no table
-- or index DDL, no policy or grant removal, nothing dropped or renamed.
--
-- Locks: CREATE FUNCTION, CREATE OR REPLACE FUNCTION, ALTER FUNCTION OWNER, and
-- REVOKE/GRANT take no lock on any table: pg_locks shows only AccessShareLock
-- on system catalogs and object locks on the two functions. Reads and writes of
-- donations, staged_gifts, posted_gifts, contribution_adjustments, and donors
-- are not blocked.
--
-- Read-only check:
-- Check begins
-- SELECT to_regprocedure('public.staff_filtered_contributions(uuid[],uuid[],text[])') IS NOT NULL
--    AND pg_get_functiondef('public.search_crm_donors(uuid,text)'::regprocedure) LIKE '%ESCAPE%';
-- Check ends
-- Expected: true.
--
-- Down: roll back the application first so no reader calls
-- public.staff_filtered_contributions(uuid[], uuid[], text[]) and CRM search
-- resumes prior escaping, then run as the migrating postgres role:
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- DROP FUNCTION IF EXISTS public.staff_filtered_contributions(uuid[], uuid[], text[]);
-- CREATE OR REPLACE FUNCTION public.search_crm_donors(p_tenant_id uuid, p_term text)
--  RETURNS TABLE(tenant_id uuid, id uuid, profile_id uuid, missionary_id uuid, name text, email text, phone text, avatar_url text, location text, type text, status text, total_given bigint, last_gift_date timestamp with time zone, tags text[], organization text, title text, notes text, created_at timestamp with time zone, updated_at timestamp with time zone, ministry_assignment_id uuid)
--  LANGUAGE sql
--  STABLE PARALLEL UNSAFE SECURITY INVOKER
--  SET search_path TO ''
-- AS $function$
--   WITH pattern AS MATERIALIZED (
--     SELECT '%' || pg_catalog.lower(p_term) || '%' AS p
--   ), matched AS MATERIALIZED (
--     SELECT d.tenant_id, d.id, d.party_id, d.missionary_id, d.name,
--            d.email, d.phone, d.avatar_url, d.location, d.type,
--            d.status, d.total_given, d.last_gift_date, d.tags, d.organization,
--            d.title, d.notes, d.created_at, d.updated_at, d.ministry_assignment_id
--       FROM public.donors AS d
--      CROSS JOIN pattern
--      WHERE d.tenant_id = p_tenant_id
--        AND d.tenant_id = (SELECT authz.current_tenant_id())
--        AND (SELECT authz.assignment_is('staff'))
--        AND (
--          pg_catalog.lower(d.name) LIKE pattern.p
--          OR pg_catalog.lower(d.email) LIKE pattern.p
--          OR pg_catalog.lower(d.organization) LIKE pattern.p
--          OR pg_catalog.lower(d.phone) LIKE pattern.p
--        )
--   ),
--   posted AS (
--     SELECT s.donor_id, s.posted_cents, s.last_posted_at
--       FROM public.crm_donor_posted_summaries(
--              p_tenant_id,
--              ARRAY(SELECT m.id FROM matched AS m)
--            ) AS s
--   )
--   SELECT m.tenant_id, m.id,
--          (SELECT CASE WHEN pg_catalog.count(*) = 1 THEN (pg_catalog.array_agg(al.user_id))[1] END
--             FROM public.account_links AS al
--            WHERE al.tenant_id = m.tenant_id
--              AND al.party_id = m.party_id) AS profile_id,
--          m.missionary_id, m.name,
--          m.email, m.phone, m.avatar_url, m.location, m.type,
--          m.status,
--          (COALESCE(m.total_given, 0)::BIGINT + COALESCE(p.posted_cents, 0)::BIGINT)::BIGINT AS total_given,
--          GREATEST(m.last_gift_date, p.last_posted_at) AS last_gift_date,
--          m.tags, m.organization, m.title, m.notes, m.created_at, m.updated_at,
--          m.ministry_assignment_id
--     FROM matched AS m
--     LEFT JOIN posted AS p
--       ON p.donor_id = m.id;
-- $function$;
-- ALTER FUNCTION public.search_crm_donors(uuid, text) OWNER TO postgres;
-- REVOKE ALL ON FUNCTION public.search_crm_donors(uuid, text)
--   FROM PUBLIC, anon, tenant_guard;
-- GRANT EXECUTE ON FUNCTION public.search_crm_donors(uuid, text) TO authenticated;
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.staff_filtered_contributions(
  p_fund_ids uuid[] DEFAULT NULL,
  p_missionary_ids uuid[] DEFAULT NULL,
  p_receipt_statuses text[] DEFAULT NULL
)
RETURNS TABLE(
  id uuid,
  tenant_id uuid,
  donor_id uuid,
  missionary_id uuid,
  fund_id uuid,
  amount bigint,
  currency text,
  status text,
  donation_type text,
  payment_method text,
  is_recurring boolean,
  recurring_interval text,
  notes text,
  stripe_payment_intent_id text,
  created_at timestamp with time zone,
  updated_at timestamp with time zone,
  gift_date date,
  campaign_id uuid,
  pledge_id uuid,
  processed_at timestamp with time zone,
  completed_at timestamp with time zone,
  failed_at timestamp with time zone,
  error_code text,
  error_message text,
  stripe_charge_id text,
  refunded_at timestamp with time zone,
  refund_amount bigint,
  source text,
  intake_format text
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_tenant_id uuid;
  v_filter_funds boolean;
  v_filter_missionaries boolean;
  v_filter_receipts boolean;
BEGIN
  v_tenant_id := authz.current_tenant_id();

  IF v_tenant_id IS NULL
     OR authz.staff_read() IS NOT TRUE
     OR authz.assignment_holds('admin.gifts.manage') IS NOT TRUE THEN
    RAISE EXCEPTION 'Active staff assignment is required.'
      USING ERRCODE = '42501';
  END IF;

  v_filter_funds := p_fund_ids IS NOT NULL AND pg_catalog.cardinality(p_fund_ids) > 0;
  v_filter_missionaries := p_missionary_ids IS NOT NULL AND pg_catalog.cardinality(p_missionary_ids) > 0;
  v_filter_receipts := p_receipt_statuses IS NOT NULL AND pg_catalog.cardinality(p_receipt_statuses) > 0;

  RETURN QUERY
  SELECT d.id,
         d.tenant_id,
         d.donor_id,
         d.missionary_id,
         d.fund_id,
         d.amount,
         d.currency,
         d.status,
         d.donation_type,
         d.payment_method,
         d.is_recurring,
         d.recurring_interval,
         d.notes,
         d.stripe_payment_intent_id,
         d.created_at,
         d.updated_at,
         d.gift_date,
         d.campaign_id,
         d.pledge_id,
         d.processed_at,
         d.completed_at,
         d.failed_at,
         d.error_code,
         d.error_message,
         d.stripe_charge_id,
         d.refunded_at,
         d.refund_amount,
         d.source,
         d.intake_format
    FROM public.donations AS d
    LEFT JOIN public.staged_gifts AS sg
      ON sg.tenant_id = d.tenant_id
     AND sg.donation_id = d.id
   WHERE d.tenant_id = v_tenant_id
     AND (
       d.intake_format IS DISTINCT FROM 'line_based'
       OR d.status IN ('processing', 'completed', 'failed', 'refunded')
     )
     AND (
       NOT v_filter_receipts
       OR (
         CASE sg.receipt_status
           WHEN 'sent' THEN 'sent'
           WHEN 'failed' THEN 'failed'
           WHEN 'not_required' THEN 'not_sent'
           WHEN 'suppressed' THEN 'not_sent'
           ELSE 'pending'
         END
       ) = ANY (p_receipt_statuses)
     )
     AND (
       (NOT v_filter_funds AND NOT v_filter_missionaries)
       OR (
         WITH posted_header AS (
           SELECT pg.id AS posted_gift_id
             FROM public.posted_gifts AS pg
            WHERE d.intake_format = 'line_based'
              AND pg.tenant_id = d.tenant_id
              AND pg.donation_id = d.id
            LIMIT 1
         ),
         has_staged_allocs AS (
           SELECT pg_catalog.count(*) > 0 AS present,
                  pg_catalog.count(*) = 1 AS single
             FROM public.staged_gift_allocations AS sa
            WHERE sg.id IS NOT NULL
              AND sa.tenant_id = d.tenant_id
              AND sa.staged_gift_id = sg.id
         ),
         legacy_adj_lines AS (
           SELECT ca.effective_values->'designationLines' AS lines_json
             FROM public.contribution_adjustments AS ca
            WHERE d.intake_format IS DISTINCT FROM 'line_based'
              AND ca.tenant_id = d.tenant_id
              AND ca.donation_id = d.id
              AND ca.status = 'applied'
              AND ca.effective_values ? 'designationLines'
              AND pg_catalog.jsonb_typeof(ca.effective_values->'designationLines') = 'array'
            ORDER BY ca.created_at DESC, ca.id DESC
            LIMIT 1
         ),
         legacy_adj_fund AS (
           SELECT CASE
                    WHEN pg_catalog.jsonb_typeof(ca.effective_values->'fundId') = 'string'
                     AND (ca.effective_values->>'fundId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                    THEN (ca.effective_values->>'fundId')::uuid
                  END AS fund_id
             FROM public.contribution_adjustments AS ca
            WHERE d.intake_format IS DISTINCT FROM 'line_based'
              AND ca.tenant_id = d.tenant_id
              AND ca.donation_id = d.id
              AND ca.status = 'applied'
              AND ca.effective_values ? 'fundId'
            ORDER BY ca.created_at DESC, ca.id DESC
            LIMIT 1
         ),
         legacy_adj_missionary AS (
           SELECT CASE
                    WHEN pg_catalog.jsonb_typeof(ca.effective_values->'missionaryId') = 'string'
                     AND (ca.effective_values->>'missionaryId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                    THEN (ca.effective_values->>'missionaryId')::uuid
                  END AS missionary_id
             FROM public.contribution_adjustments AS ca
            WHERE d.intake_format IS DISTINCT FROM 'line_based'
              AND ca.tenant_id = d.tenant_id
              AND ca.donation_id = d.id
              AND ca.status = 'applied'
              AND ca.effective_values ? 'missionaryId'
            ORDER BY ca.created_at DESC, ca.id DESC
            LIMIT 1
         ),
         effective_targets AS (
           SELECT t.fund_id,
                  t.missionary_id
             FROM posted_header AS ph
             JOIN private.posted_gift_line_targets AS t
               ON t.tenant_id = d.tenant_id
              AND t.posted_gift_id = ph.posted_gift_id
            WHERE NOT t.is_fee_cover

           UNION ALL

           SELECT sa.fund_id,
                  COALESCE(sa.missionary_id, f.missionary_id) AS missionary_id
             FROM public.staged_gift_allocations AS sa
             LEFT JOIN public.funds AS f
               ON f.tenant_id = d.tenant_id
              AND f.id = sa.fund_id
            WHERE d.intake_format = 'line_based'
              AND NOT EXISTS (SELECT 1 FROM posted_header)
              AND sg.id IS NOT NULL
              AND sa.tenant_id = d.tenant_id
              AND sa.staged_gift_id = sg.id
              AND NOT COALESCE(sa.is_fee_cover, f.system_purpose = 'fee_cover', FALSE)

           UNION ALL

           SELECT il.fund_id,
                  COALESCE(il.missionary_id, f.missionary_id) AS missionary_id
             FROM public.donation_intake_lines AS il
             LEFT JOIN public.funds AS f
               ON f.tenant_id = d.tenant_id
              AND f.id = il.fund_id
            WHERE d.intake_format = 'line_based'
              AND NOT EXISTS (SELECT 1 FROM posted_header)
              AND NOT (SELECT present FROM has_staged_allocs)
              AND il.tenant_id = d.tenant_id
              AND il.donation_id = d.id
              AND NOT il.is_fee_cover

           UNION ALL

           SELECT parsed.fund_id,
                  COALESCE(parsed.missionary_id, f.missionary_id) AS missionary_id
             FROM legacy_adj_lines AS al
             CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(al.lines_json) AS elem
             CROSS JOIN LATERAL (
               SELECT CASE
                        WHEN pg_catalog.jsonb_typeof(elem->'fundId') = 'string'
                         AND (elem->>'fundId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                        THEN (elem->>'fundId')::uuid
                      END AS fund_id,
                      CASE
                        WHEN pg_catalog.jsonb_typeof(elem->'missionaryId') = 'string'
                         AND (elem->>'missionaryId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                        THEN (elem->>'missionaryId')::uuid
                      END AS missionary_id
             ) AS parsed
             LEFT JOIN public.funds AS f
               ON f.tenant_id = d.tenant_id
              AND f.id = parsed.fund_id
            WHERE d.intake_format IS DISTINCT FROM 'line_based'
              AND pg_catalog.jsonb_array_length(al.lines_json) > 0

           UNION ALL

           SELECT target.fund_id,
                  COALESCE(target.missionary_id, f.missionary_id) AS missionary_id
             FROM public.staged_gift_allocations AS sa
             LEFT JOIN public.funds AS staged_fund
               ON staged_fund.tenant_id = d.tenant_id
              AND staged_fund.id = sa.fund_id
             CROSS JOIN LATERAL (
               SELECT CASE
                        WHEN (SELECT single FROM has_staged_allocs)
                         AND EXISTS (
                           SELECT 1 FROM legacy_adj_fund AS af
                            WHERE af.fund_id IS DISTINCT FROM d.fund_id
                         )
                        THEN (SELECT af.fund_id FROM legacy_adj_fund AS af)
                        ELSE sa.fund_id
                      END AS fund_id,
                      CASE
                        WHEN (SELECT single FROM has_staged_allocs)
                         AND EXISTS (
                           SELECT 1 FROM legacy_adj_missionary AS am
                            WHERE am.missionary_id IS DISTINCT FROM d.missionary_id
                         )
                        THEN (SELECT am.missionary_id FROM legacy_adj_missionary AS am)
                        ELSE sa.missionary_id
                      END AS missionary_id
             ) AS target
             LEFT JOIN public.funds AS f
               ON f.tenant_id = d.tenant_id
              AND f.id = target.fund_id
            WHERE d.intake_format IS DISTINCT FROM 'line_based'
              AND NOT EXISTS (SELECT 1 FROM legacy_adj_lines)
              AND sg.id IS NOT NULL
              AND sa.tenant_id = d.tenant_id
              AND sa.staged_gift_id = sg.id
              AND NOT COALESCE(sa.is_fee_cover, staged_fund.system_purpose = 'fee_cover', FALSE)

           UNION ALL

           SELECT scalar.fund_id,
                  COALESCE(scalar.missionary_id, f.missionary_id) AS missionary_id
             FROM (
               SELECT CASE
                        WHEN EXISTS (SELECT 1 FROM legacy_adj_fund)
                        THEN (SELECT af.fund_id FROM legacy_adj_fund AS af)
                        ELSE d.fund_id
                      END AS fund_id,
                      CASE
                        WHEN EXISTS (SELECT 1 FROM legacy_adj_missionary)
                        THEN (SELECT am.missionary_id FROM legacy_adj_missionary AS am)
                        ELSE d.missionary_id
                      END AS missionary_id
             ) AS scalar
             LEFT JOIN public.funds AS f
               ON f.tenant_id = d.tenant_id
              AND f.id = scalar.fund_id
            WHERE d.intake_format IS DISTINCT FROM 'line_based'
              AND (
                (EXISTS (SELECT 1 FROM legacy_adj_lines) AND (SELECT pg_catalog.jsonb_array_length(lines_json) FROM legacy_adj_lines) = 0)
                OR (NOT EXISTS (SELECT 1 FROM legacy_adj_lines) AND NOT (SELECT present FROM has_staged_allocs))
              )
         )
         SELECT (NOT v_filter_funds OR EXISTS (
                  SELECT 1 FROM effective_targets AS et WHERE et.fund_id = ANY (p_fund_ids)
                ))
            AND (NOT v_filter_missionaries OR EXISTS (
                  SELECT 1 FROM effective_targets AS et WHERE et.missionary_id = ANY (p_missionary_ids)
                ))
       )
     );
END;
$function$;

ALTER FUNCTION public.staff_filtered_contributions(uuid[], uuid[], text[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_filtered_contributions(uuid[], uuid[], text[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.staff_filtered_contributions(uuid[], uuid[], text[]) TO authenticated;

CREATE OR REPLACE FUNCTION public.search_crm_donors(p_tenant_id uuid, p_term text)
 RETURNS TABLE(tenant_id uuid, id uuid, profile_id uuid, missionary_id uuid, name text, email text, phone text, avatar_url text, location text, type text, status text, total_given bigint, last_gift_date timestamp with time zone, tags text[], organization text, title text, notes text, created_at timestamp with time zone, updated_at timestamp with time zone, ministry_assignment_id uuid)
 LANGUAGE sql
 STABLE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
  WITH pattern AS MATERIALIZED (
    SELECT '%'
           || pg_catalog.replace(
                pg_catalog.replace(
                  pg_catalog.replace(pg_catalog.lower(p_term), '\', '\\'),
                  '%',
                  '\%'
                ),
                '_',
                '\_'
              )
           || '%' AS p
  ), matched AS MATERIALIZED (
    SELECT d.tenant_id, d.id, d.party_id, d.missionary_id, d.name,
           d.email, d.phone, d.avatar_url, d.location, d.type,
           d.status, d.total_given, d.last_gift_date, d.tags, d.organization,
           d.title, d.notes, d.created_at, d.updated_at, d.ministry_assignment_id
      FROM public.donors AS d
     CROSS JOIN pattern
     WHERE d.tenant_id = p_tenant_id
       AND d.tenant_id = (SELECT authz.current_tenant_id())
       AND (SELECT authz.assignment_is('staff'))
       AND (
         pg_catalog.lower(d.name) LIKE pattern.p ESCAPE '\'
         OR pg_catalog.lower(d.email) LIKE pattern.p ESCAPE '\'
         OR pg_catalog.lower(d.organization) LIKE pattern.p ESCAPE '\'
         OR pg_catalog.lower(d.phone) LIKE pattern.p ESCAPE '\'
       )
  ),
  posted AS (
    SELECT s.donor_id, s.posted_cents, s.last_posted_at
      FROM public.crm_donor_posted_summaries(
             p_tenant_id,
             ARRAY(SELECT m.id FROM matched AS m)
           ) AS s
  )
  SELECT m.tenant_id, m.id,
         (SELECT CASE WHEN pg_catalog.count(*) = 1 THEN (pg_catalog.array_agg(al.user_id))[1] END
            FROM public.account_links AS al
           WHERE al.tenant_id = m.tenant_id
             AND al.party_id = m.party_id) AS profile_id,
         m.missionary_id, m.name,
         m.email, m.phone, m.avatar_url, m.location, m.type,
         m.status,
         (COALESCE(m.total_given, 0)::BIGINT + COALESCE(p.posted_cents, 0)::BIGINT)::BIGINT AS total_given,
         GREATEST(m.last_gift_date, p.last_posted_at) AS last_gift_date,
         m.tags, m.organization, m.title, m.notes, m.created_at, m.updated_at,
         m.ministry_assignment_id
    FROM matched AS m
    LEFT JOIN posted AS p
      ON p.donor_id = m.id;
$function$;

ALTER FUNCTION public.search_crm_donors(uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.search_crm_donors(uuid, text)
  FROM PUBLIC, anon, tenant_guard;
GRANT EXECUTE ON FUNCTION public.search_crm_donors(uuid, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
