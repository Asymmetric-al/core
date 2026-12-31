-- Rollback of 20270357366755_al2671_fund_filter_effective_amount.sql (AL-2671).
-- Restores the two earlier bodies and then drops the two private functions only
-- they called. Names, arguments, columns, owners and grants of the two never
-- changed. It can run more than once.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.staff_contribution_list(p_fund_ids uuid[] DEFAULT NULL::uuid[], p_missionary_ids uuid[] DEFAULT NULL::uuid[], p_receipt_statuses text[] DEFAULT NULL::text[], p_donation_ids uuid[] DEFAULT NULL::uuid[], p_statuses text[] DEFAULT NULL::text[], p_donation_types text[] DEFAULT NULL::text[], p_payment_methods text[] DEFAULT NULL::text[], p_sources text[] DEFAULT NULL::text[], p_gift_date_from date DEFAULT NULL::date, p_gift_date_to date DEFAULT NULL::date, p_amount_min numeric DEFAULT NULL::numeric, p_amount_max numeric DEFAULT NULL::numeric, p_anonymous_only boolean DEFAULT false, p_search_pattern text DEFAULT NULL::text, p_search_donor_ids uuid[] DEFAULT NULL::uuid[], p_sort text DEFAULT 'gift_date'::text, p_descending boolean DEFAULT true, p_after_value text DEFAULT NULL::text, p_after_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT NULL::integer)
 RETURNS TABLE(id uuid, tenant_id uuid, donor_id uuid, missionary_id uuid, fund_id uuid, amount bigint, currency text, status text, donation_type text, payment_method text, is_recurring boolean, recurring_interval text, notes text, stripe_payment_intent_id text, created_at timestamp with time zone, updated_at timestamp with time zone, gift_date date, campaign_id uuid, pledge_id uuid, processed_at timestamp with time zone, completed_at timestamp with time zone, failed_at timestamp with time zone, error_code text, error_message text, stripe_charge_id text, refunded_at timestamp with time zone, refund_amount bigint, source text, intake_format text, stripe_refund_ids text[], provider_account_ref text, livemode boolean, is_anonymous boolean, giver_withheld boolean, pledge_linked boolean, intake_first_name text, intake_last_name text, intake_email text, has_provider_charge boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  v_tenant_id uuid;
  v_can_see_anonymous boolean;
  v_sees_provider boolean;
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

  v_can_see_anonymous := private.staff_sees_anonymous_giver();
  v_sees_provider := authz.assignment_holds('contributions.use_provider_actions');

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
       OR (
         v_sees_provider
         AND (
           d.stripe_payment_intent_id ILIKE p_search_pattern
           OR d.stripe_charge_id ILIKE p_search_pattern
         )
       )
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
         CASE WHEN v_sees_provider THEN d.stripe_payment_intent_id END,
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
         CASE WHEN v_sees_provider THEN d.stripe_charge_id END,
         d.refunded_at,
         d.refund_amount,
         d.source,
         d.intake_format,
         CASE WHEN v_sees_provider THEN d.stripe_refund_ids END,
         CASE WHEN v_sees_provider THEN d.provider_account_ref END,
         d.livemode,
         anonymity.is_anonymous,
         NOT giver.shown,
         d.pledge_id IS NOT NULL,
         CASE WHEN giver.shown AND d.donor_id IS NULL THEN ic.first_name END,
         CASE WHEN giver.shown AND d.donor_id IS NULL THEN ic.last_name END,
         CASE WHEN giver.shown AND d.donor_id IS NULL THEN ic.email END,
         private.donation_has_provider_charge(d.stripe_payment_intent_id, d.stripe_charge_id)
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

CREATE OR REPLACE FUNCTION public.staff_gift_list(p_fund_ids uuid[] DEFAULT NULL::uuid[], p_missionary_ids uuid[] DEFAULT NULL::uuid[], p_receipt_statuses text[] DEFAULT NULL::text[], p_donation_ids uuid[] DEFAULT NULL::uuid[], p_statuses text[] DEFAULT NULL::text[], p_donation_types text[] DEFAULT NULL::text[], p_payment_methods text[] DEFAULT NULL::text[], p_sources text[] DEFAULT NULL::text[], p_gift_date_from date DEFAULT NULL::date, p_gift_date_to date DEFAULT NULL::date, p_amount_min numeric DEFAULT NULL::numeric, p_amount_max numeric DEFAULT NULL::numeric, p_anonymous_only boolean DEFAULT false, p_search_pattern text DEFAULT NULL::text, p_search_donor_ids uuid[] DEFAULT NULL::uuid[], p_sort text DEFAULT 'gift_date'::text, p_descending boolean DEFAULT true, p_after_value text DEFAULT NULL::text, p_after_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT NULL::integer)
 RETURNS TABLE(id uuid, tenant_id uuid, donor_id uuid, missionary_id uuid, fund_id uuid, amount bigint, currency text, status text, donation_type text, payment_method text, is_recurring boolean, recurring_interval text, notes text, stripe_payment_intent_id text, created_at timestamp with time zone, updated_at timestamp with time zone, gift_date date, campaign_id uuid, pledge_id uuid, processed_at timestamp with time zone, completed_at timestamp with time zone, failed_at timestamp with time zone, error_code text, error_message text, stripe_charge_id text, refunded_at timestamp with time zone, refund_amount bigint, source text, intake_format text, stripe_refund_ids text[], provider_account_ref text, livemode boolean, is_anonymous boolean, giver_withheld boolean, pledge_linked boolean, intake_first_name text, intake_last_name text, intake_email text, has_provider_charge boolean, posted_only boolean, recorded_outside_asym boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  v_tenant_id uuid;
  v_can_see_anonymous boolean;
  v_filter_funds boolean := pg_catalog.cardinality(p_fund_ids) > 0;
  v_filter_missionaries boolean := pg_catalog.cardinality(p_missionary_ids) > 0;
  v_may_match boolean;
  v_after boolean := p_after_id IS NOT NULL;
  v_after_date date;
  v_after_amount bigint;
  v_after_time timestamp with time zone;
BEGIN
  v_tenant_id := authz.current_tenant_id();

  IF v_tenant_id IS NULL
     OR authz.staff_read() IS NOT TRUE
     OR authz.assignment_holds('admin.gifts.manage') IS NOT TRUE THEN
    RAISE EXCEPTION 'Active staff assignment is required.'
      USING ERRCODE = '42501';
  END IF;

  v_can_see_anonymous := private.staff_sees_anonymous_giver();

  v_may_match :=
        ('completed' = ANY (p_statuses) OR COALESCE(pg_catalog.cardinality(p_statuses), 0) = 0)
    AND ('one_time' = ANY (p_donation_types) OR COALESCE(pg_catalog.cardinality(p_donation_types), 0) = 0)
    AND ('import' = ANY (p_sources) OR COALESCE(pg_catalog.cardinality(p_sources), 0) = 0)
    AND ('not_sent' = ANY (p_receipt_statuses) OR COALESCE(pg_catalog.cardinality(p_receipt_statuses), 0) = 0)
    AND COALESCE(pg_catalog.cardinality(p_payment_methods), 0) = 0
    AND (p_search_pattern IS NULL OR pg_catalog.cardinality(p_search_donor_ids) > 0);

  IF v_after AND p_after_value IS NOT NULL THEN
    CASE p_sort
      WHEN 'gift_date' THEN v_after_date := p_after_value::date;
      WHEN 'amount' THEN v_after_amount := p_after_value::bigint;
      WHEN 'created_at' THEN v_after_time := p_after_value::timestamp with time zone;
      ELSE NULL;
    END CASE;
  END IF;

  RETURN QUERY
  WITH imported AS MATERIALIZED (
    SELECT g.id
      FROM public.posted_gifts AS g
     CROSS JOIN LATERAL (
       SELECT CASE WHEN p_sort = 'gift_date' THEN g.gift_date END AS on_date,
              CASE WHEN p_sort = 'amount' THEN g.amount END AS on_amount,
              CASE WHEN p_sort = 'created_at' THEN g.created_at END AS on_time,
              CASE p_sort WHEN 'status' THEN 'completed' WHEN 'source' THEN 'import' END AS on_text
     ) AS k
     WHERE v_may_match IS TRUE
       AND g.tenant_id = v_tenant_id
       AND g.donation_id IS NULL
       AND (p_donation_ids IS NULL OR g.id = ANY (p_donation_ids))
       AND (p_gift_date_from IS NULL OR g.gift_date >= p_gift_date_from)
       AND (p_gift_date_to IS NULL OR g.gift_date <= p_gift_date_to)
       AND (p_amount_min IS NULL OR g.amount >= p_amount_min)
       AND (p_amount_max IS NULL OR g.amount <= p_amount_max)
       AND CASE
             WHEN NOT v_after THEN TRUE
             WHEN p_sort = 'gift_date' AND p_descending THEN (g.gift_date, g.id) < (v_after_date, p_after_id)
             WHEN p_sort = 'gift_date' THEN (g.gift_date, g.id) > (v_after_date, p_after_id)
             WHEN p_sort = 'amount' AND p_descending THEN (g.amount, g.id) < (v_after_amount, p_after_id)
             WHEN p_sort = 'amount' THEN (g.amount, g.id) > (v_after_amount, p_after_id)
             WHEN p_sort = 'created_at' AND p_descending THEN (g.created_at, g.id) < (v_after_time, p_after_id)
             WHEN p_sort = 'created_at' THEN (g.created_at, g.id) > (v_after_time, p_after_id)
             WHEN p_after_value IS NOT NULL AND k.on_text IS NULL THEN TRUE
             WHEN p_after_value IS NOT NULL AND p_descending THEN (k.on_text, g.id) < (p_after_value, p_after_id)
             WHEN p_after_value IS NOT NULL THEN (k.on_text, g.id) > (p_after_value, p_after_id)
             WHEN k.on_text IS NOT NULL THEN FALSE
             WHEN p_descending THEN g.id < p_after_id
             ELSE g.id > p_after_id
           END
       AND (p_search_pattern IS NULL OR g.donor_id = ANY (p_search_donor_ids))
       AND (
         p_search_pattern IS NULL
         OR v_can_see_anonymous
         OR (
           SELECT NOT r.is_anonymous
             FROM private.posted_gift_revision_state AS r
            WHERE r.tenant_id = g.tenant_id
              AND r.posted_gift_id = g.id
         )
       )
       AND (
         p_anonymous_only IS NOT TRUE
         OR (
           SELECT r.is_anonymous
             FROM private.posted_gift_revision_state AS r
            WHERE r.tenant_id = g.tenant_id
              AND r.posted_gift_id = g.id
         )
       )
       AND (
         v_filter_funds IS NOT TRUE
         OR EXISTS (
           SELECT 1
             FROM private.posted_gift_line_targets AS t
            WHERE t.tenant_id = g.tenant_id
              AND t.posted_gift_id = g.id
              AND NOT t.is_fee_cover
              AND t.fund_id = ANY (p_fund_ids)
         )
       )
       AND (
         v_filter_missionaries IS NOT TRUE
         OR EXISTS (
           SELECT 1
             FROM private.posted_gift_line_targets AS t
            WHERE t.tenant_id = g.tenant_id
              AND t.posted_gift_id = g.id
              AND NOT t.is_fee_cover
              AND t.missionary_id = ANY (p_missionary_ids)
         )
       )
     ORDER BY CASE WHEN p_descending THEN k.on_date END DESC,
              CASE WHEN NOT p_descending THEN k.on_date END,
              CASE WHEN p_descending THEN k.on_amount END DESC,
              CASE WHEN NOT p_descending THEN k.on_amount END,
              CASE WHEN p_descending THEN k.on_time END DESC,
              CASE WHEN NOT p_descending THEN k.on_time END,
              CASE WHEN p_descending THEN g.id END DESC,
              CASE WHEN NOT p_descending THEN g.id END
     LIMIT p_limit
  ),
  listed AS (
    SELECT l.*, FALSE AS posted_only, FALSE AS recorded_outside_asym
      FROM public.staff_contribution_list(
             p_fund_ids, p_missionary_ids, p_receipt_statuses, p_donation_ids, p_statuses,
             p_donation_types, p_payment_methods, p_sources, p_gift_date_from, p_gift_date_to,
             p_amount_min, p_amount_max, p_anonymous_only, p_search_pattern, p_search_donor_ids,
             p_sort, p_descending, p_after_value, p_after_id, p_limit
           ) AS l
    UNION ALL
    SELECT g.id, g.tenant_id, CASE WHEN giver.shown THEN g.donor_id END, NULL, NULL,
           g.amount, g.currency, 'completed', 'one_time', NULL,
           FALSE, NULL, NULL, NULL, g.created_at,
           g.created_at, g.gift_date, NULL, NULL, NULL,
           NULL, NULL, NULL, NULL, NULL,
           NULL, 0, 'import', 'line_based', NULL,
           NULL, NULL, state.is_anonymous, NOT giver.shown, FALSE,
           NULL, NULL, NULL, FALSE, TRUE,
           g.recorded_outside_asym
      FROM imported AS i
      JOIN public.posted_gifts AS g
        ON g.tenant_id = v_tenant_id
       AND g.id = i.id
      JOIN private.posted_gift_revision_state AS state
        ON state.tenant_id = g.tenant_id
       AND state.posted_gift_id = g.id
     CROSS JOIN LATERAL (
       SELECT v_can_see_anonymous OR NOT state.is_anonymous AS shown
     ) AS giver
  )
  SELECT l.*
    FROM listed AS l
   CROSS JOIN LATERAL (
     SELECT CASE WHEN p_sort = 'gift_date' THEN l.gift_date END AS on_date,
            CASE WHEN p_sort = 'amount' THEN l.amount END AS on_amount,
            CASE WHEN p_sort = 'created_at' THEN l.created_at END AS on_time,
            CASE p_sort
              WHEN 'status' THEN l.status
              WHEN 'payment_method' THEN l.payment_method
              WHEN 'source' THEN l.source
            END AS on_text
   ) AS k
   ORDER BY CASE WHEN p_descending THEN k.on_date END DESC,
            CASE WHEN NOT p_descending THEN k.on_date END,
            CASE WHEN p_descending THEN k.on_amount END DESC,
            CASE WHEN NOT p_descending THEN k.on_amount END,
            CASE WHEN p_descending THEN k.on_time END DESC NULLS LAST,
            CASE WHEN NOT p_descending THEN k.on_time END NULLS LAST,
            CASE WHEN p_descending THEN k.on_text END DESC NULLS LAST,
            CASE WHEN NOT p_descending THEN k.on_text END NULLS LAST,
            CASE WHEN p_descending THEN l.id END DESC,
            CASE WHEN NOT p_descending THEN l.id END
   LIMIT p_limit;
END;
$function$;

DROP FUNCTION IF EXISTS private.older_gift_in_funds(uuid, uuid, uuid, bigint, bigint, text, uuid[]);
DROP FUNCTION IF EXISTS private.posted_line_has_amount(uuid, uuid, uuid);

COMMIT;
