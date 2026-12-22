-- AL-2671 / FR-101: Contributions withholds the giver of an anonymous gift
-- from staff who may not see it, and tells those who may that the giver asked
-- for anonymity.
--
-- The Contributions list, its search, its sort, its "Anonymous only" filter
-- and the one-gift answer read gifts through one reader,
-- public.staff_contribution_list(p_fund_ids uuid[], p_missionary_ids uuid[],
-- p_receipt_statuses text[], p_donation_ids uuid[]) (new, SECURITY DEFINER,
-- owner postgres, empty search_path, EXECUTE for authenticated only). It
-- keeps every gift and its money and masks only the giver, by the CRM's rule
-- (public.staff_posted_lines_page):
--   - a gift is anonymous when its posted gift's current state says so
--     (private.posted_gift_revision_state.is_anonymous: the latest
--     anonymity_correction, else posted_gifts.is_anonymous), else when the
--     intake row says so (donations.is_anonymous), else it is not;
--   - finance staff and the organization's administrator see the giver;
--   - for anyone else an anonymous gift's donor_id and pledge_id are NULL and
--     its intake contact is not returned (giver_withheld is true).
-- It also returns is_anonymous, giver_withheld, pledge_linked, the intake
-- contact's name and email for a gift with no donor record whose giver is
-- not withheld, and the three columns the one-gift answer reads
-- (stripe_refund_ids, provider_account_ref, livemode). Its caller check is
-- the one public.staff_filtered_contributions has: an organization from the
-- request's assignment (authz.current_tenant_id()), a staff assignment
-- (authz.staff_read()) holding admin.gifts.manage. Its fund, missionary and
-- receipt status clauses are that function's, unchanged; p_donation_ids, when
-- given, keeps only those gifts.
--
-- public.staff_filtered_contributions(p_fund_ids uuid[], p_missionary_ids
-- uuid[], p_receipt_statuses text[]) is replaced in place: it now returns the
-- rows of public.staff_contribution_list for the same arguments, so its
-- donor_id and pledge_id are masked the same way. Signature, return columns,
-- owner (postgres), language (plpgsql), volatility (STABLE), security
-- (SECURITY DEFINER), search_path ('') and its caller check are restated
-- unchanged; CREATE OR REPLACE keeps its authenticated-only EXECUTE grant.
-- Nothing in the product calls it after this change; it stays until a
-- contract migration drops it.
--
-- Expand only: one new function and one in-place replacement that keeps its
-- signature, return shape, owner and grants. No table, policy, grant on a
-- table or row changes. The REVOKE is on the new function only (its default
-- EXECUTE for PUBLIC), in the transaction that creates it.
--
-- Locks: CREATE FUNCTION, CREATE OR REPLACE FUNCTION, ALTER FUNCTION OWNER,
-- REVOKE and GRANT on functions take no lock on any table. lock_timeout =
-- '5s' stops rather than queue behind traffic.
--
-- Recovery.
--   Where a second run fails: CREATE FUNCTION public.staff_contribution_list
--   (42723, function already exists with same argument types).
--   Read-only check, true only once this file has committed:
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.staff_contribution_list(uuid[],uuid[],text[],uuid[])') IS NOT NULL
--    AND pg_catalog.strpos(pg_catalog.pg_get_functiondef(
--          'public.staff_filtered_contributions(uuid[],uuid[],text[])'::regprocedure),
--          'public.staff_contribution_list') > 0
--     AS committed;
-- Check ends
--   Version: 20270277010000.
--
-- Down: rollback_20270277010000_al2671_fr101_anonymous_giver_contributions.sql
-- restores public.staff_filtered_contributions as 20270222010000 wrote it and
-- drops public.staff_contribution_list.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.staff_contribution_list(
  p_fund_ids uuid[] DEFAULT NULL,
  p_missionary_ids uuid[] DEFAULT NULL,
  p_receipt_statuses text[] DEFAULT NULL,
  p_donation_ids uuid[] DEFAULT NULL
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
  intake_format text,
  stripe_refund_ids text[],
  provider_account_ref text,
  livemode boolean,
  is_anonymous boolean,
  giver_withheld boolean,
  pledge_linked boolean,
  intake_first_name text,
  intake_last_name text,
  intake_email text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_tenant_id uuid;
  v_can_see_anonymous boolean;
  v_filter_funds boolean;
  v_filter_missionaries boolean;
  v_filter_receipts boolean;
  v_filter_ids boolean;
BEGIN
  v_tenant_id := authz.current_tenant_id();

  IF v_tenant_id IS NULL
     OR authz.staff_read() IS NOT TRUE
     OR authz.assignment_holds('admin.gifts.manage') IS NOT TRUE THEN
    RAISE EXCEPTION 'Active staff assignment is required.'
      USING ERRCODE = '42501';
  END IF;

  -- The CRM's rule (public.staff_posted_lines_page): finance staff and the
  -- organization's administrator see the giver of an anonymous gift.
  v_can_see_anonymous :=
    COALESCE(
      authz.assignment_is('staff'::authz.membership_role, ARRAY['finance']::authz.staff_role[]),
      FALSE
    )
    OR COALESCE(authz.assignment_is_tenant_admin(), FALSE);

  v_filter_funds := p_fund_ids IS NOT NULL AND pg_catalog.cardinality(p_fund_ids) > 0;
  v_filter_missionaries := p_missionary_ids IS NOT NULL AND pg_catalog.cardinality(p_missionary_ids) > 0;
  v_filter_receipts := p_receipt_statuses IS NOT NULL AND pg_catalog.cardinality(p_receipt_statuses) > 0;
  v_filter_ids := p_donation_ids IS NOT NULL;

  RETURN QUERY
  SELECT d.id,
         d.tenant_id,
         CASE WHEN giver.shown THEN d.donor_id END,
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
         CASE WHEN giver.shown THEN d.pledge_id END,
         d.processed_at,
         d.completed_at,
         d.failed_at,
         d.error_code,
         d.error_message,
         d.stripe_charge_id,
         d.refunded_at,
         d.refund_amount,
         d.source,
         d.intake_format,
         d.stripe_refund_ids,
         d.provider_account_ref,
         d.livemode,
         anonymity.is_anonymous,
         NOT giver.shown,
         d.pledge_id IS NOT NULL,
         CASE WHEN giver.shown AND d.donor_id IS NULL THEN ic.first_name END,
         CASE WHEN giver.shown AND d.donor_id IS NULL THEN ic.last_name END,
         CASE WHEN giver.shown AND d.donor_id IS NULL THEN ic.email END
    FROM public.donations AS d
    LEFT JOIN public.staged_gifts AS sg
      ON sg.tenant_id = d.tenant_id
     AND sg.donation_id = d.id
    CROSS JOIN LATERAL (
      SELECT COALESCE(
               (
                 SELECT r.is_anonymous
                   FROM public.posted_gifts AS pg
                   JOIN private.posted_gift_revision_state AS r
                     ON r.tenant_id = pg.tenant_id
                    AND r.posted_gift_id = pg.id
                  WHERE pg.tenant_id = d.tenant_id
                    AND pg.donation_id = d.id
               ),
               d.is_anonymous,
               FALSE
             ) AS is_anonymous
    ) AS anonymity
    CROSS JOIN LATERAL (
      SELECT v_can_see_anonymous OR NOT anonymity.is_anonymous AS shown
    ) AS giver
    LEFT JOIN public.donation_intake_contacts AS ic
      ON ic.tenant_id = d.tenant_id
     AND ic.donation_id = d.id
   WHERE d.tenant_id = v_tenant_id
     AND (NOT v_filter_ids OR d.id = ANY (p_donation_ids))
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

ALTER FUNCTION public.staff_contribution_list(uuid[], uuid[], text[], uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_contribution_list(uuid[], uuid[], text[], uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.staff_contribution_list(uuid[], uuid[], text[], uuid[]) TO authenticated;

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
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_tenant_id uuid;
BEGIN
  v_tenant_id := authz.current_tenant_id();

  IF v_tenant_id IS NULL
     OR authz.staff_read() IS NOT TRUE
     OR authz.assignment_holds('admin.gifts.manage') IS NOT TRUE THEN
    RAISE EXCEPTION 'Active staff assignment is required.'
      USING ERRCODE = '42501';
  END IF;

  -- The rows and the giver masking of public.staff_contribution_list.
  RETURN QUERY
  SELECT l.id,
         l.tenant_id,
         l.donor_id,
         l.missionary_id,
         l.fund_id,
         l.amount,
         l.currency,
         l.status,
         l.donation_type,
         l.payment_method,
         l.is_recurring,
         l.recurring_interval,
         l.notes,
         l.stripe_payment_intent_id,
         l.created_at,
         l.updated_at,
         l.gift_date,
         l.campaign_id,
         l.pledge_id,
         l.processed_at,
         l.completed_at,
         l.failed_at,
         l.error_code,
         l.error_message,
         l.stripe_charge_id,
         l.refunded_at,
         l.refund_amount,
         l.source,
         l.intake_format
    FROM public.staff_contribution_list(p_fund_ids, p_missionary_ids, p_receipt_statuses, NULL) AS l;
END;
$function$;

ALTER FUNCTION public.staff_filtered_contributions(uuid[], uuid[], text[]) OWNER TO postgres;

NOTIFY pgrst, 'reload schema';
COMMIT;
