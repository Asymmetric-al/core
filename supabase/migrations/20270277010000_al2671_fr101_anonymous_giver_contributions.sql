-- AL-2671 / FR-101: Contributions withholds the giver of an anonymous gift
-- from staff who may not see it, and tells those who may that the giver asked
-- for anonymity.
--
-- The Contributions list, its search, its sort, its filters (the "Anonymous
-- only" filter among them), its pages and the one-gift answer read gifts
-- through one reader, public.staff_contribution_list (new, SECURITY DEFINER,
-- owner postgres, empty search_path, EXECUTE for authenticated only). It
-- keeps every gift and its money and masks only the giver, by the CRM's rule
-- (public.staff_posted_lines_page):
--   - a gift is anonymous when its posted gift's current state says so
--     (private.posted_gift_revision_state.is_anonymous: the latest
--     anonymity_correction, else posted_gifts.is_anonymous), else when the
--     intake row says so (donations.is_anonymous), else it is not. That rule
--     is written once, in private.contribution_is_anonymous(p_tenant_id
--     uuid, p_donation_id uuid, p_intake_is_anonymous boolean) (new, SQL,
--     STABLE, SECURITY INVOKER, owner postgres, empty search_path, EXECUTE
--     for no API role; only the reader calls it);
--   - finance staff and the organization's administrator see the giver;
--   - for anyone else an anonymous gift's donor_id and pledge_id are NULL and
--     its intake contact is not returned (giver_withheld is true).
-- It also returns is_anonymous, giver_withheld, pledge_linked, the intake
-- contact's name and email for a gift with no donor record whose giver is
-- not withheld, and the three columns the one-gift answer reads
-- (stripe_refund_ids, provider_account_ref, livemode). Its caller check is
-- the one public.staff_filtered_contributions has: an organization from the
-- request's assignment (authz.current_tenant_id()), a staff assignment
-- (authz.staff_read()) holding admin.gifts.manage.
--
-- It reads one page, not the organization's history. The list's filters,
-- search, sort, cursor and page size are its arguments, so it first picks
-- the page's gifts from public.donations (by an index where the sort has
-- one) and only then reads anonymity and masks, for those gifts alone:
--   - p_fund_ids, p_missionary_ids, p_receipt_statuses: the clauses of
--     public.staff_filtered_contributions, unchanged;
--   - p_donation_ids: only these gifts;
--   - p_statuses, p_donation_types, p_payment_methods, p_sources: a gift
--     whose value is one of these (NULL or an empty array filters nothing);
--   - p_gift_date_from, p_gift_date_to, p_amount_min, p_amount_max:
--     inclusive bounds;
--   - p_anonymous_only: only anonymous gifts;
--   - p_search_pattern: an ILIKE pattern on stripe_payment_intent_id and
--     stripe_charge_id; p_search_donor_ids: the donors the search matched. A
--     gift matches by its donor only when the caller may see its giver, so a
--     search never finds the gift of a giver it withholds;
--   - p_sort (gift_date, amount, created_at, status, payment_method or
--     source; anything else is refused with 22023) and p_descending: the
--     order, empty values last, ties by id in the same direction;
--   - p_after_value, p_after_id: the sort value and id of the last row of the
--     page before (a value without an id is refused with 22023);
--   - p_limit: the most rows to return. Without it the reader returns every
--     gift that matches, as public.staff_filtered_contributions needs.
-- plan_cache_mode is force_custom_plan, as on
-- private.tenant_posted_lines_page_rows, so each call is planned with its
-- arguments and the clauses and sort keys it does not use fall away.
-- That setting also holds inside every function the reader calls, so the
-- receipt status clause reads private.staff_receipt_delivery_state through
-- private.contribution_receipt_status(p_tenant_id uuid, p_donation_id uuid)
-- (new, SQL, STABLE, SECURITY INVOKER, owner postgres, empty search_path,
-- plan_cache_mode auto, EXECUTE for no API role): the same scalar subquery,
-- run with the default plan cache, so the PL/pgSQL function keeps its cached
-- plans instead of planning its statements again for every gift it checks.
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
-- Expand only: three new functions and one in-place replacement that keeps its
-- signature, return shape, owner and grants. No table, index, policy, grant
-- on a table or row changes. The REVOKEs are on the new functions only
-- (their default EXECUTE for PUBLIC), in the transaction that creates them.
--
-- Locks: CREATE FUNCTION, CREATE OR REPLACE FUNCTION, ALTER FUNCTION OWNER,
-- REVOKE and GRANT on functions take no lock on any table. lock_timeout =
-- '5s' stops rather than queue behind traffic.
--
-- Recovery.
--   Where a second run fails: CREATE FUNCTION private.contribution_is_anonymous
--   (42723, function already exists with same argument types).
--   Read-only check, true only once this file has committed:
-- Check begins
-- SELECT pg_catalog.to_regprocedure('private.contribution_is_anonymous(uuid,uuid,boolean)') IS NOT NULL
--    AND pg_catalog.to_regprocedure('private.contribution_receipt_status(uuid,uuid)') IS NOT NULL
--    AND pg_catalog.to_regprocedure('public.staff_contribution_list(uuid[],uuid[],text[],uuid[],text[],text[],text[],text[],date,date,numeric,numeric,boolean,text,uuid[],text,boolean,text,uuid,integer)') IS NOT NULL
--    AND pg_catalog.strpos(pg_catalog.pg_get_functiondef(
--          'public.staff_filtered_contributions(uuid[],uuid[],text[])'::regprocedure),
--          'public.staff_contribution_list') > 0
--     AS committed;
-- Check ends
--   Version: 20270277010000.
--
-- Down: rollback_20270277010000_al2671_fr101_anonymous_giver_contributions.sql
-- restores public.staff_filtered_contributions as 20270222010000 wrote it and
-- drops public.staff_contribution_list, private.contribution_receipt_status
-- and private.contribution_is_anonymous.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.contribution_is_anonymous(
  p_tenant_id uuid,
  p_donation_id uuid,
  p_intake_is_anonymous boolean
)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT COALESCE(
           (
             SELECT r.is_anonymous
               FROM public.posted_gifts AS pg
               JOIN private.posted_gift_revision_state AS r
                 ON r.tenant_id = pg.tenant_id
                AND r.posted_gift_id = pg.id
              WHERE pg.tenant_id = p_tenant_id
                AND pg.donation_id = p_donation_id
           ),
           p_intake_is_anonymous,
           FALSE
         );
$function$;

ALTER FUNCTION private.contribution_is_anonymous(uuid, uuid, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.contribution_is_anonymous(uuid, uuid, boolean)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.contribution_receipt_status(
  p_tenant_id uuid,
  p_donation_id uuid
)
RETURNS text
LANGUAGE sql
STABLE
SET search_path TO ''
SET plan_cache_mode TO 'auto'
AS $function$
  SELECT (
    SELECT rs.receipt_status
      FROM private.staff_receipt_delivery_state(p_tenant_id, p_donation_id) AS rs
  );
$function$;

ALTER FUNCTION private.contribution_receipt_status(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.contribution_receipt_status(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION public.staff_contribution_list(
  p_fund_ids uuid[] DEFAULT NULL,
  p_missionary_ids uuid[] DEFAULT NULL,
  p_receipt_statuses text[] DEFAULT NULL,
  p_donation_ids uuid[] DEFAULT NULL,
  p_statuses text[] DEFAULT NULL,
  p_donation_types text[] DEFAULT NULL,
  p_payment_methods text[] DEFAULT NULL,
  p_sources text[] DEFAULT NULL,
  p_gift_date_from date DEFAULT NULL,
  p_gift_date_to date DEFAULT NULL,
  p_amount_min numeric DEFAULT NULL,
  p_amount_max numeric DEFAULT NULL,
  p_anonymous_only boolean DEFAULT FALSE,
  p_search_pattern text DEFAULT NULL,
  p_search_donor_ids uuid[] DEFAULT NULL,
  p_sort text DEFAULT 'gift_date',
  p_descending boolean DEFAULT TRUE,
  p_after_value text DEFAULT NULL,
  p_after_id uuid DEFAULT NULL,
  p_limit integer DEFAULT NULL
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
SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  v_tenant_id uuid;
  v_can_see_anonymous boolean;
  v_filter_funds boolean;
  v_filter_missionaries boolean;
  v_filter_receipts boolean;
  v_filter_ids boolean;
  v_filter_statuses boolean;
  v_filter_types boolean;
  v_filter_methods boolean;
  v_filter_sources boolean;
  v_anonymous_only boolean;
  v_search boolean;
  v_search_donors boolean;
  v_after boolean;
  v_after_date date;
  v_after_amount bigint;
  v_after_time timestamp with time zone;
  v_after_text text;
  v_page uuid[];
BEGIN
  v_tenant_id := authz.current_tenant_id();

  IF v_tenant_id IS NULL
     OR authz.staff_read() IS NOT TRUE
     OR authz.assignment_holds('admin.gifts.manage') IS NOT TRUE THEN
    RAISE EXCEPTION 'Active staff assignment is required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_sort IS NULL
     OR p_sort NOT IN ('gift_date', 'amount', 'created_at', 'status', 'payment_method', 'source')
     OR p_descending IS NULL THEN
    RAISE EXCEPTION 'Sort by gift_date, amount, created_at, status, payment_method or source, in a given direction.'
      USING ERRCODE = '22023';
  END IF;

  IF p_after_id IS NULL AND p_after_value IS NOT NULL THEN
    RAISE EXCEPTION 'A page cursor needs the id of the last gift on the page before.'
      USING ERRCODE = '22023';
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
  v_filter_statuses := p_statuses IS NOT NULL AND pg_catalog.cardinality(p_statuses) > 0;
  v_filter_types := p_donation_types IS NOT NULL AND pg_catalog.cardinality(p_donation_types) > 0;
  v_filter_methods := p_payment_methods IS NOT NULL AND pg_catalog.cardinality(p_payment_methods) > 0;
  v_filter_sources := p_sources IS NOT NULL AND pg_catalog.cardinality(p_sources) > 0;
  v_anonymous_only := COALESCE(p_anonymous_only, FALSE);
  v_search := p_search_pattern IS NOT NULL;
  v_search_donors := p_search_donor_ids IS NOT NULL AND pg_catalog.cardinality(p_search_donor_ids) > 0;
  v_after := p_after_id IS NOT NULL;

  IF v_after AND p_after_value IS NOT NULL THEN
    CASE p_sort
      WHEN 'gift_date' THEN v_after_date := p_after_value::date;
      WHEN 'amount' THEN v_after_amount := p_after_value::bigint;
      WHEN 'created_at' THEN v_after_time := p_after_value::timestamp with time zone;
      ELSE v_after_text := p_after_value;
    END CASE;
  END IF;

  -- The page first: which gifts, in which order, from public.donations
  -- alone. Each call is planned with its arguments (force_custom_plan), so
  -- the clauses and sort keys it does not use fold away and a sort with an
  -- index reads the page by that index. Anonymity is read here only where a
  -- clause needs it: "Anonymous only", and a gift matched by its donor in a
  -- search, which matches only when the caller may see that giver.
  v_page := ARRAY(
  SELECT d.id
    FROM public.donations AS d
    LEFT JOIN public.staged_gifts AS sg
      ON sg.tenant_id = d.tenant_id
     AND sg.donation_id = d.id
    CROSS JOIN LATERAL (
      SELECT CASE WHEN p_sort = 'gift_date' THEN d.gift_date END AS on_date,
             CASE WHEN p_sort = 'amount' THEN d.amount END AS on_amount,
             CASE WHEN p_sort = 'created_at' THEN d.created_at END AS on_time,
             CASE p_sort
               WHEN 'status' THEN d.status
               WHEN 'payment_method' THEN d.payment_method
               WHEN 'source' THEN d.source
             END AS on_text
    ) AS k
   WHERE d.tenant_id = v_tenant_id
     AND (NOT v_filter_ids OR d.id = ANY (p_donation_ids))
     AND (
       d.intake_format IS DISTINCT FROM 'line_based'
       OR d.status IN ('processing', 'completed', 'failed', 'refunded')
     )
     AND (NOT v_filter_statuses OR d.status = ANY (p_statuses))
     AND (NOT v_filter_types OR d.donation_type = ANY (p_donation_types))
     AND (NOT v_filter_methods OR d.payment_method = ANY (p_payment_methods))
     AND (NOT v_filter_sources OR d.source = ANY (p_sources))
     AND (p_gift_date_from IS NULL OR d.gift_date >= p_gift_date_from)
     AND (p_gift_date_to IS NULL OR d.gift_date <= p_gift_date_to)
     AND (p_amount_min IS NULL OR d.amount >= p_amount_min)
     AND (p_amount_max IS NULL OR d.amount <= p_amount_max)
     -- After the cursor in the page order: empty values last, ties by id.
     -- gift_date and amount are NOT NULL; a cursor without a value for them
     -- matches nothing.
     AND (
       NOT v_after
       OR (p_sort = 'gift_date' AND p_descending
           AND d.gift_date <= v_after_date
           AND (d.gift_date < v_after_date OR d.id < p_after_id))
       OR (p_sort = 'gift_date' AND NOT p_descending
           AND d.gift_date >= v_after_date
           AND (d.gift_date > v_after_date OR d.id > p_after_id))
       OR (p_sort = 'amount' AND p_descending
           AND d.amount <= v_after_amount
           AND (d.amount < v_after_amount OR d.id < p_after_id))
       OR (p_sort = 'amount' AND NOT p_descending
           AND d.amount >= v_after_amount
           AND (d.amount > v_after_amount OR d.id > p_after_id))
       OR (p_sort = 'created_at' AND p_after_value IS NULL
           AND d.created_at IS NULL
           AND ((p_descending AND d.id < p_after_id) OR (NOT p_descending AND d.id > p_after_id)))
       OR (p_sort = 'created_at' AND p_after_value IS NOT NULL
           AND (
             d.created_at IS NULL
             OR (p_descending AND d.created_at < v_after_time)
             OR (NOT p_descending AND d.created_at > v_after_time)
             OR (d.created_at = v_after_time
                 AND ((p_descending AND d.id < p_after_id) OR (NOT p_descending AND d.id > p_after_id)))
           ))
       OR (p_sort IN ('status', 'payment_method', 'source') AND p_after_value IS NULL
           AND k.on_text IS NULL
           AND ((p_descending AND d.id < p_after_id) OR (NOT p_descending AND d.id > p_after_id)))
       OR (p_sort IN ('status', 'payment_method', 'source') AND p_after_value IS NOT NULL
           AND (
             k.on_text IS NULL
             OR (p_descending AND k.on_text < v_after_text)
             OR (NOT p_descending AND k.on_text > v_after_text)
             OR (k.on_text = v_after_text
                 AND ((p_descending AND d.id < p_after_id) OR (NOT p_descending AND d.id > p_after_id)))
           ))
     )
     AND (
       NOT v_search
       OR d.stripe_payment_intent_id ILIKE p_search_pattern
       OR d.stripe_charge_id ILIKE p_search_pattern
       OR (
         v_search_donors
         AND COALESCE(d.donor_id = ANY (p_search_donor_ids), FALSE)
         AND (v_can_see_anonymous OR NOT private.contribution_is_anonymous(d.tenant_id, d.id, d.is_anonymous))
       )
     )
     AND (NOT v_anonymous_only OR private.contribution_is_anonymous(d.tenant_id, d.id, d.is_anonymous))
     AND (
       CASE
         WHEN NOT v_filter_receipts THEN true
         ELSE private.contribution_receipt_status(d.tenant_id, d.id) = ANY (p_receipt_statuses)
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
     )
   ORDER BY CASE WHEN p_descending THEN k.on_date END DESC,
            CASE WHEN NOT p_descending THEN k.on_date END,
            CASE WHEN p_descending THEN k.on_amount END DESC,
            CASE WHEN NOT p_descending THEN k.on_amount END,
            CASE WHEN p_descending THEN k.on_time END DESC NULLS LAST,
            CASE WHEN NOT p_descending THEN k.on_time END NULLS LAST,
            CASE WHEN p_descending THEN k.on_text END DESC NULLS LAST,
            CASE WHEN NOT p_descending THEN k.on_text END NULLS LAST,
            CASE WHEN p_descending THEN d.id END DESC,
            CASE WHEN NOT p_descending THEN d.id END
   LIMIT p_limit
  );

  -- Then the page's rows, in page order, with the giver masked. Anonymity
  -- is read once a gift (OFFSET 0 keeps it from being copied into each
  -- column that uses it).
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
    FROM pg_catalog.unnest(v_page) WITH ORDINALITY AS page(donation_id, position)
    JOIN public.donations AS d
      ON d.tenant_id = v_tenant_id
     AND d.id = page.donation_id
    CROSS JOIN LATERAL (
      SELECT private.contribution_is_anonymous(d.tenant_id, d.id, d.is_anonymous) AS is_anonymous
      OFFSET 0
    ) AS anonymity
    CROSS JOIN LATERAL (
      SELECT v_can_see_anonymous OR NOT anonymity.is_anonymous AS shown
    ) AS giver
    LEFT JOIN public.donation_intake_contacts AS ic
      ON ic.tenant_id = d.tenant_id
     AND ic.donation_id = d.id
   ORDER BY page.position;
END;
$function$;

ALTER FUNCTION public.staff_contribution_list(uuid[], uuid[], text[], uuid[], text[], text[], text[], text[], date, date, numeric, numeric, boolean, text, uuid[], text, boolean, text, uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_contribution_list(uuid[], uuid[], text[], uuid[], text[], text[], text[], text[], date, date, numeric, numeric, boolean, text, uuid[], text, boolean, text, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.staff_contribution_list(uuid[], uuid[], text[], uuid[], text[], text[], text[], text[], date, date, numeric, numeric, boolean, text, uuid[], text, boolean, text, uuid, integer) TO authenticated;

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
