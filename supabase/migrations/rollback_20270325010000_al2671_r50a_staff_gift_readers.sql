-- Rollback of 20270325010000_al2671_r50a_staff_gift_readers.sql:
-- public.staff_contribution_list returns to the definition 20270277010000
-- wrote, and public.crm_donor_text_page and
-- public.staff_receipt_file_projection to the definitions read from the
-- catalog with pg_get_functiondef before 20270325010000 ran, each with its
-- owner and grant unchanged. The six new readers and two private helpers are
-- dropped. Run it only after the application code that calls the new readers
-- has been rolled back, since that code answers 500 without them, and never
-- while a migration that closes the tables' columns is applied. No table,
-- policy or row changes in either direction.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.staff_contribution_list(uuid[], uuid[], text[], uuid[], text[], text[], text[], text[], date, date, numeric, numeric, boolean, text, uuid[], text, boolean, text, uuid, integer);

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

CREATE OR REPLACE FUNCTION public.crm_donor_text_page(p_tenant_id uuid, p_column text, p_descending boolean, p_limit integer)
 RETURNS SETOF donors
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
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
    ), top_rows AS MATERIALIZED (
      SELECT candidates.* FROM (
        (SELECT * FROM scoped
          WHERE GREATEST(pg_catalog.octet_length(name), pg_catalog.octet_length(type), pg_catalog.octet_length(status), 0) <= 1536
          ORDER BY %1$I %2$s NULLS LAST, id %2$s LIMIT $2)
        UNION ALL
        (SELECT * FROM oversized
          ORDER BY %1$I %2$s NULLS LAST, id %2$s LIMIT $2)
      ) AS candidates
      ORDER BY %1$I %2$s NULLS LAST, id %2$s LIMIT $2
    ), posted AS (
      SELECT s.donor_id, s.posted_cents, s.last_posted_at
        FROM public.crm_donor_posted_summaries($1, ARRAY(SELECT id FROM top_rows)) AS s
    )
    SELECT (pg_catalog.jsonb_populate_record(
             d,
             pg_catalog.jsonb_build_object(
               'total_given',
               (COALESCE(d.total_given, 0)::BIGINT + COALESCE(p.posted_cents, 0)::BIGINT)::BIGINT,
               'last_gift_date',
               GREATEST(d.last_gift_date, p.last_posted_at)
             )
           )).*
      FROM top_rows AS t
      JOIN public.donors AS d
        ON d.id = t.id
       AND d.tenant_id = $1
      LEFT JOIN posted AS p
        ON p.donor_id = d.id
     ORDER BY d.%1$I %2$s NULLS LAST, d.id %2$s
  $page$, p_column, sort_direction) USING p_tenant_id, p_limit;
END;
$function$;

ALTER FUNCTION public.crm_donor_text_page(uuid, text, boolean, integer) OWNER TO postgres;

CREATE OR REPLACE FUNCTION public.staff_receipt_file_projection(p_contribution_id uuid)
 RETURNS TABLE(file_state text, pending_reason text, facts_id uuid, facts_version integer, receipt_number bigint, file_status text, storage_key text, sha256 text, byte_size bigint, requires_projection_check boolean, expected_projection_digests text[])
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant_id uuid;
  v_posted_gift_id uuid;
  v_proj record;
  v_pdf_capability text;
BEGIN
  v_tenant_id := authz.current_tenant_id();

  IF v_tenant_id IS NULL
     OR authz.staff_read() IS NOT TRUE
     OR authz.assignment_holds('admin.gifts.manage') IS NOT TRUE THEN
    RAISE EXCEPTION 'Active staff assignment is required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_contribution_id IS NULL THEN
    RETURN;
  END IF;

  SELECT g.id
    INTO v_posted_gift_id
    FROM public.posted_gifts AS g
   WHERE g.tenant_id = v_tenant_id
     AND g.donation_id = p_contribution_id;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT p.*
    INTO v_proj
    FROM private.current_receipt_file_projection(v_tenant_id, v_posted_gift_id) AS p;

  IF NOT FOUND OR v_proj.file_state = 'not_due' THEN
    RETURN;
  END IF;

  SELECT COALESCE(pol.pdf_capability, 'contributions.manage_receipts')
    INTO v_pdf_capability
    FROM public.contribution_receipt_delivery_policies AS pol
   WHERE pol.tenant_id = v_tenant_id;

  v_pdf_capability := COALESCE(v_pdf_capability, 'contributions.manage_receipts');

  IF authz.assignment_holds(v_pdf_capability) IS NOT TRUE THEN
    RAISE EXCEPTION 'Forbidden: requires %', v_pdf_capability
      USING ERRCODE = '42501',
            HINT = 'missing_pdf_capability';
  END IF;

  file_state := v_proj.file_state;
  pending_reason := v_proj.pending_reason;
  facts_id := v_proj.facts_id;
  facts_version := v_proj.facts_version;
  receipt_number := v_proj.receipt_number;
  file_status := v_proj.file_status;
  storage_key := CASE WHEN v_proj.file_state = 'ready' THEN v_proj.storage_key ELSE NULL END;
  sha256 := CASE WHEN v_proj.file_state = 'ready' THEN v_proj.sha256 ELSE NULL END;
  byte_size := CASE WHEN v_proj.file_state = 'ready' THEN v_proj.byte_size ELSE NULL END;
  requires_projection_check := CASE WHEN v_proj.file_state = 'ready' THEN v_proj.requires_projection_check ELSE true END;
  expected_projection_digests := CASE WHEN v_proj.file_state = 'ready' THEN v_proj.expected_projection_digests ELSE ARRAY[]::text[] END;
  RETURN NEXT;
END;
$function$;

ALTER FUNCTION public.staff_receipt_file_projection(uuid) OWNER TO postgres;

DROP FUNCTION public.staff_gift_command_history(uuid, text[], integer);
DROP FUNCTION public.staff_gift_receipt_attempt(uuid, uuid, uuid);
DROP FUNCTION public.staff_contribution_agreement(uuid);
DROP FUNCTION public.staff_worker_legacy_gifts(uuid, timestamp with time zone, uuid[], timestamp with time zone, uuid, integer);
DROP FUNCTION public.staff_donor_legacy_gifts(uuid, uuid, integer);
DROP FUNCTION public.staff_donor_intake_gifts(uuid, uuid[], integer);
DROP FUNCTION private.donation_has_provider_charge(text, text);
DROP FUNCTION private.staff_sees_anonymous_giver();

NOTIFY pgrst, 'reload schema';
COMMIT;
