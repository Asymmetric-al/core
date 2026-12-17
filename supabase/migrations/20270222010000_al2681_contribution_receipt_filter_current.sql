-- AL-2681 / AL-2671. The Contributions grid's receipt status filter reads the
-- same current receipt state as the list rows and the gift detail.
--
-- public.staff_filtered_contributions(p_fund_ids uuid[], p_missionary_ids uuid[], p_receipt_statuses text[])
-- is replaced whole. Only its receipt status clause changes: a gift matches
-- when the coarse status of private.staff_receipt_delivery_state(tenant,
-- gift) (20270220010000) is one of p_receipt_statuses, and that decision is
-- evaluated only when the filter is given. A posted gift whose replacement
-- receipt is owed, held or queued after money went back now matches
-- "pending" where it matched the earlier version's "sent"; a void or
-- receiptless posted gift matches "not_sent". A gift that is not posted
-- matches exactly as before. Signature, owner (postgres), language
-- (plpgsql), volatility (STABLE), parallelism (PARALLEL UNSAFE), security
-- (SECURITY DEFINER), search_path (''), the caller check, the fund and
-- missionary clauses and the authenticated-only EXECUTE grant are restated
-- unchanged.
--
-- Expand only: one in-place function replacement that keeps its grants, no
-- table, policy, grant or row change.
--
-- Locks: CREATE OR REPLACE FUNCTION, ALTER FUNCTION OWNER, REVOKE and GRANT
-- take no lock on any table: pg_locks shows only AccessShareLock on system
-- catalogs and an object lock on the function.
--
-- Read-only check:
-- Check begins
-- SELECT pg_get_functiondef('public.staff_filtered_contributions(uuid[],uuid[],text[])'::regprocedure)
--        LIKE '%private.staff_receipt_delivery_state%';
-- Check ends
-- Expected: true.
--
-- Down: restores the 20270221010000 definition, whose receipt filter reads
-- the staged gift's own status. Run as the migrating postgres role before
-- the Down of 20270220010000:
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- CREATE OR REPLACE FUNCTION public.staff_filtered_contributions(
--   p_fund_ids uuid[] DEFAULT NULL,
--   p_missionary_ids uuid[] DEFAULT NULL,
--   p_receipt_statuses text[] DEFAULT NULL
-- )
-- RETURNS TABLE(
--   id uuid,
--   tenant_id uuid,
--   donor_id uuid,
--   missionary_id uuid,
--   fund_id uuid,
--   amount bigint,
--   currency text,
--   status text,
--   donation_type text,
--   payment_method text,
--   is_recurring boolean,
--   recurring_interval text,
--   notes text,
--   stripe_payment_intent_id text,
--   created_at timestamp with time zone,
--   updated_at timestamp with time zone,
--   gift_date date,
--   campaign_id uuid,
--   pledge_id uuid,
--   processed_at timestamp with time zone,
--   completed_at timestamp with time zone,
--   failed_at timestamp with time zone,
--   error_code text,
--   error_message text,
--   stripe_charge_id text,
--   refunded_at timestamp with time zone,
--   refund_amount bigint,
--   source text,
--   intake_format text
-- )
-- LANGUAGE plpgsql
-- STABLE
-- PARALLEL UNSAFE
-- SECURITY DEFINER
-- SET search_path = ''
-- AS $function$
-- DECLARE
--   v_tenant_id uuid;
--   v_filter_funds boolean;
--   v_filter_missionaries boolean;
--   v_filter_receipts boolean;
-- BEGIN
--   v_tenant_id := authz.current_tenant_id();
--
--   IF v_tenant_id IS NULL
--      OR authz.staff_read() IS NOT TRUE
--      OR authz.assignment_holds('admin.gifts.manage') IS NOT TRUE THEN
--     RAISE EXCEPTION 'Active staff assignment is required.'
--       USING ERRCODE = '42501';
--   END IF;
--
--   v_filter_funds := p_fund_ids IS NOT NULL AND pg_catalog.cardinality(p_fund_ids) > 0;
--   v_filter_missionaries := p_missionary_ids IS NOT NULL AND pg_catalog.cardinality(p_missionary_ids) > 0;
--   v_filter_receipts := p_receipt_statuses IS NOT NULL AND pg_catalog.cardinality(p_receipt_statuses) > 0;
--
--   RETURN QUERY
--   SELECT d.id,
--          d.tenant_id,
--          d.donor_id,
--          d.missionary_id,
--          d.fund_id,
--          d.amount,
--          d.currency,
--          d.status,
--          d.donation_type,
--          d.payment_method,
--          d.is_recurring,
--          d.recurring_interval,
--          d.notes,
--          d.stripe_payment_intent_id,
--          d.created_at,
--          d.updated_at,
--          d.gift_date,
--          d.campaign_id,
--          d.pledge_id,
--          d.processed_at,
--          d.completed_at,
--          d.failed_at,
--          d.error_code,
--          d.error_message,
--          d.stripe_charge_id,
--          d.refunded_at,
--          d.refund_amount,
--          d.source,
--          d.intake_format
--     FROM public.donations AS d
--     LEFT JOIN public.staged_gifts AS sg
--       ON sg.tenant_id = d.tenant_id
--      AND sg.donation_id = d.id
--    WHERE d.tenant_id = v_tenant_id
--      AND (
--        d.intake_format IS DISTINCT FROM 'line_based'
--        OR d.status IN ('processing', 'completed', 'failed', 'refunded')
--      )
--      AND (
--        NOT v_filter_receipts
--        OR (
--          CASE sg.receipt_status
--            WHEN 'sent' THEN 'sent'
--            WHEN 'failed' THEN 'failed'
--            WHEN 'not_required' THEN 'not_sent'
--            WHEN 'suppressed' THEN 'not_sent'
--            ELSE 'pending'
--          END
--        ) = ANY (p_receipt_statuses)
--      )
--      AND (
--        (NOT v_filter_funds AND NOT v_filter_missionaries)
--        OR (
--          WITH posted_header AS (
--            SELECT pg.id AS posted_gift_id
--              FROM public.posted_gifts AS pg
--             WHERE d.intake_format = 'line_based'
--               AND pg.tenant_id = d.tenant_id
--               AND pg.donation_id = d.id
--             LIMIT 1
--          ),
--          has_staged_allocs AS (
--            SELECT pg_catalog.count(*) > 0 AS present,
--                   pg_catalog.count(*) = 1 AS single
--              FROM public.staged_gift_allocations AS sa
--             WHERE sg.id IS NOT NULL
--               AND sa.tenant_id = d.tenant_id
--               AND sa.staged_gift_id = sg.id
--          ),
--          legacy_adj_lines AS (
--            SELECT ca.effective_values->'designationLines' AS lines_json
--              FROM public.contribution_adjustments AS ca
--             WHERE d.intake_format IS DISTINCT FROM 'line_based'
--               AND ca.tenant_id = d.tenant_id
--               AND ca.donation_id = d.id
--               AND ca.status = 'applied'
--               AND ca.effective_values ? 'designationLines'
--               AND pg_catalog.jsonb_typeof(ca.effective_values->'designationLines') = 'array'
--             ORDER BY ca.created_at DESC, ca.id DESC
--             LIMIT 1
--          ),
--          legacy_adj_fund AS (
--            SELECT CASE
--                     WHEN pg_catalog.jsonb_typeof(ca.effective_values->'fundId') = 'string'
--                      AND (ca.effective_values->>'fundId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
--                     THEN (ca.effective_values->>'fundId')::uuid
--                   END AS fund_id
--              FROM public.contribution_adjustments AS ca
--             WHERE d.intake_format IS DISTINCT FROM 'line_based'
--               AND ca.tenant_id = d.tenant_id
--               AND ca.donation_id = d.id
--               AND ca.status = 'applied'
--               AND ca.effective_values ? 'fundId'
--             ORDER BY ca.created_at DESC, ca.id DESC
--             LIMIT 1
--          ),
--          legacy_adj_missionary AS (
--            SELECT CASE
--                     WHEN pg_catalog.jsonb_typeof(ca.effective_values->'missionaryId') = 'string'
--                      AND (ca.effective_values->>'missionaryId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
--                     THEN (ca.effective_values->>'missionaryId')::uuid
--                   END AS missionary_id
--              FROM public.contribution_adjustments AS ca
--             WHERE d.intake_format IS DISTINCT FROM 'line_based'
--               AND ca.tenant_id = d.tenant_id
--               AND ca.donation_id = d.id
--               AND ca.status = 'applied'
--               AND ca.effective_values ? 'missionaryId'
--             ORDER BY ca.created_at DESC, ca.id DESC
--             LIMIT 1
--          ),
--          effective_targets AS (
--            SELECT t.fund_id,
--                   t.missionary_id
--              FROM posted_header AS ph
--              JOIN private.posted_gift_line_targets AS t
--                ON t.tenant_id = d.tenant_id
--               AND t.posted_gift_id = ph.posted_gift_id
--             WHERE NOT t.is_fee_cover
--
--            UNION ALL
--
--            SELECT sa.fund_id,
--                   COALESCE(sa.missionary_id, f.missionary_id) AS missionary_id
--              FROM public.staged_gift_allocations AS sa
--              LEFT JOIN public.funds AS f
--                ON f.tenant_id = d.tenant_id
--               AND f.id = sa.fund_id
--             WHERE d.intake_format = 'line_based'
--               AND NOT EXISTS (SELECT 1 FROM posted_header)
--               AND sg.id IS NOT NULL
--               AND sa.tenant_id = d.tenant_id
--               AND sa.staged_gift_id = sg.id
--               AND NOT COALESCE(sa.is_fee_cover, f.system_purpose = 'fee_cover', FALSE)
--
--            UNION ALL
--
--            SELECT il.fund_id,
--                   COALESCE(il.missionary_id, f.missionary_id) AS missionary_id
--              FROM public.donation_intake_lines AS il
--              LEFT JOIN public.funds AS f
--                ON f.tenant_id = d.tenant_id
--               AND f.id = il.fund_id
--             WHERE d.intake_format = 'line_based'
--               AND NOT EXISTS (SELECT 1 FROM posted_header)
--               AND NOT (SELECT present FROM has_staged_allocs)
--               AND il.tenant_id = d.tenant_id
--               AND il.donation_id = d.id
--               AND NOT il.is_fee_cover
--
--            UNION ALL
--
--            SELECT parsed.fund_id,
--                   COALESCE(parsed.missionary_id, f.missionary_id) AS missionary_id
--              FROM legacy_adj_lines AS al
--              CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(al.lines_json) AS elem
--              CROSS JOIN LATERAL (
--                SELECT CASE
--                         WHEN pg_catalog.jsonb_typeof(elem->'fundId') = 'string'
--                          AND (elem->>'fundId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
--                         THEN (elem->>'fundId')::uuid
--                       END AS fund_id,
--                       CASE
--                         WHEN pg_catalog.jsonb_typeof(elem->'missionaryId') = 'string'
--                          AND (elem->>'missionaryId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
--                         THEN (elem->>'missionaryId')::uuid
--                       END AS missionary_id
--              ) AS parsed
--              LEFT JOIN public.funds AS f
--                ON f.tenant_id = d.tenant_id
--               AND f.id = parsed.fund_id
--             WHERE d.intake_format IS DISTINCT FROM 'line_based'
--               AND pg_catalog.jsonb_array_length(al.lines_json) > 0
--
--            UNION ALL
--
--            SELECT target.fund_id,
--                   COALESCE(target.missionary_id, f.missionary_id) AS missionary_id
--              FROM public.staged_gift_allocations AS sa
--              LEFT JOIN public.funds AS staged_fund
--                ON staged_fund.tenant_id = d.tenant_id
--               AND staged_fund.id = sa.fund_id
--              CROSS JOIN LATERAL (
--                SELECT CASE
--                         WHEN (SELECT single FROM has_staged_allocs)
--                          AND EXISTS (
--                            SELECT 1 FROM legacy_adj_fund AS af
--                             WHERE af.fund_id IS DISTINCT FROM d.fund_id
--                          )
--                         THEN (SELECT af.fund_id FROM legacy_adj_fund AS af)
--                         ELSE sa.fund_id
--                       END AS fund_id,
--                       CASE
--                         WHEN (SELECT single FROM has_staged_allocs)
--                          AND EXISTS (
--                            SELECT 1 FROM legacy_adj_missionary AS am
--                             WHERE am.missionary_id IS DISTINCT FROM d.missionary_id
--                          )
--                         THEN (SELECT am.missionary_id FROM legacy_adj_missionary AS am)
--                         ELSE sa.missionary_id
--                       END AS missionary_id
--              ) AS target
--              LEFT JOIN public.funds AS f
--                ON f.tenant_id = d.tenant_id
--               AND f.id = target.fund_id
--             WHERE d.intake_format IS DISTINCT FROM 'line_based'
--               AND NOT EXISTS (SELECT 1 FROM legacy_adj_lines)
--               AND sg.id IS NOT NULL
--               AND sa.tenant_id = d.tenant_id
--               AND sa.staged_gift_id = sg.id
--               AND NOT COALESCE(sa.is_fee_cover, staged_fund.system_purpose = 'fee_cover', FALSE)
--
--            UNION ALL
--
--            SELECT scalar.fund_id,
--                   COALESCE(scalar.missionary_id, f.missionary_id) AS missionary_id
--              FROM (
--                SELECT CASE
--                         WHEN EXISTS (SELECT 1 FROM legacy_adj_fund)
--                         THEN (SELECT af.fund_id FROM legacy_adj_fund AS af)
--                         ELSE d.fund_id
--                       END AS fund_id,
--                       CASE
--                         WHEN EXISTS (SELECT 1 FROM legacy_adj_missionary)
--                         THEN (SELECT am.missionary_id FROM legacy_adj_missionary AS am)
--                         ELSE d.missionary_id
--                       END AS missionary_id
--              ) AS scalar
--              LEFT JOIN public.funds AS f
--                ON f.tenant_id = d.tenant_id
--               AND f.id = scalar.fund_id
--             WHERE d.intake_format IS DISTINCT FROM 'line_based'
--               AND (
--                 (EXISTS (SELECT 1 FROM legacy_adj_lines) AND (SELECT pg_catalog.jsonb_array_length(lines_json) FROM legacy_adj_lines) = 0)
--                 OR (NOT EXISTS (SELECT 1 FROM legacy_adj_lines) AND NOT (SELECT present FROM has_staged_allocs))
--               )
--          )
--          SELECT (NOT v_filter_funds OR EXISTS (
--                   SELECT 1 FROM effective_targets AS et WHERE et.fund_id = ANY (p_fund_ids)
--                 ))
--             AND (NOT v_filter_missionaries OR EXISTS (
--                   SELECT 1 FROM effective_targets AS et WHERE et.missionary_id = ANY (p_missionary_ids)
--                 ))
--        )
--      );
-- END;
-- $function$;
--
-- ALTER FUNCTION public.staff_filtered_contributions(uuid[], uuid[], text[]) OWNER TO postgres;
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.staff_filtered_contributions(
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
       CASE
         WHEN NOT v_filter_receipts THEN true
         ELSE (
           SELECT rs.receipt_status
             FROM private.staff_receipt_delivery_state(d.tenant_id, d.id) AS rs
         ) = ANY (p_receipt_statuses)
       END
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

NOTIFY pgrst, 'reload schema';
COMMIT;
