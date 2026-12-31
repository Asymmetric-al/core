-- AL-2671: the fund filter of the gift list matches by the effective amount.
--
-- The contribution contract asks for one answer: a posted gift matches a fund
-- when its effective amount in that fund is not zero after every correction,
-- over the same allocation Reports reads, without fee cover and without
-- donations.fund_id. The filter matched the target of a line, whatever its
-- amount, and fell back to donations.fund_id for a gift in the older format.
--
-- 1. public.staff_contribution_list, fund filter only:
--    - posted: a line counts in its current fund when
--      private.posted_gift_current_lines gives it an amount above zero;
--    - line-based and not posted yet: the planned allocation, as before. The
--      planned amounts are above zero by their own checks;
--    - older format: the money that is left after corrections and refunds is
--      shared as private.staff_report_legacy_lines shares it, with
--      private.legacy_split_share, over the corrected lines, the corrected fund
--      or the recorded allocations. A share of zero and the reserved fee fund
--      match nothing. A corrected payment status counts as Reports counts it;
--      without one, a payment that waits or failed stays in its planned fund.
--      Without a correction or an allocation, no fund is recorded outside
--      donations.fund_id, and the gift matches none.
--      private.older_gift_in_funds holds this rule.
--    The missionary filter keeps its text and moves into a clause of its own, so
--    a list with one of the two filters plans only that one.
-- 2. public.staff_gift_list does the same for imported gifts.
--
-- The missionary filter and every other filter, the order, the pages and the
-- columns do not change. The running release keeps working: names, arguments,
-- columns and grants are the same, and no page of it sends the fund filter.
--
-- Two private functions are added. No table, column, index, trigger, policy or row
-- changes.
--
-- Recovery. This file can run twice. All changes commit together. If it
-- committed but its ledger row is missing, run it again. It has committed when
-- this read-only check is true: SELECT pg_catalog.bool_and(p.prosrc ~
-- 'posted_gift_current_lines|posted_line_has_amount') FROM pg_catalog.pg_proc
-- AS p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN
-- ('staff_contribution_list', 'staff_gift_list').
--
-- Down: rollback_20270357366755_al2671_fund_filter_effective_amount.sql

BEGIN;
SET LOCAL lock_timeout = '5s';

-- Kept as a function of its own: the list asks it only for a line that is in the
-- fund. Written into the list, its cost would be estimated for every gift, and
-- the list would read all gifts to give one page.
CREATE OR REPLACE FUNCTION private.posted_line_has_amount(p_tenant_id uuid, p_posted_gift_id uuid, p_line_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM private.posted_gift_current_lines AS cur
     WHERE cur.tenant_id = p_tenant_id
       AND cur.posted_gift_id = p_posted_gift_id
       AND cur.posted_gift_line_id = p_line_id
       AND cur.effective_amount_cents > 0
  )
$function$;
REVOKE ALL ON FUNCTION private.posted_line_has_amount(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Whether some money of a gift in the older format that is not posted is left in
-- one of the funds. The list passes what it has already read, and asks only for a
-- gift whose corrections or recorded allocations name one of them.
CREATE OR REPLACE FUNCTION private.older_gift_in_funds(p_tenant_id uuid, p_donation_id uuid, p_staged_gift_id uuid, p_amount bigint, p_refund_amount bigint, p_status text, p_fund_ids uuid[])
 RETURNS boolean
 LANGUAGE sql
 STABLE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
  WITH latest AS (
    -- The latest applied value of each field, as private.staff_report_legacy_lines
    -- reads it.
    SELECT (pg_catalog.array_agg(ca.effective_values -> 'amountCents' ORDER BY ca.created_at DESC, ca.id DESC)
              FILTER (WHERE ca.effective_values ? 'amountCents'))[1] AS amount_value,
           (pg_catalog.array_agg(ca.effective_values -> 'fundId' ORDER BY ca.created_at DESC, ca.id DESC)
              FILTER (WHERE ca.effective_values ? 'fundId'))[1] AS fund_value,
           (pg_catalog.array_agg(ca.effective_values -> 'paymentStatus' ORDER BY ca.created_at DESC, ca.id DESC)
              FILTER (WHERE ca.effective_values ? 'paymentStatus'))[1] AS status_value,
           (pg_catalog.array_agg(ca.effective_values -> 'designationLines' ORDER BY ca.created_at DESC, ca.id DESC)
              FILTER (WHERE ca.effective_values ? 'designationLines'))[1] AS lines_value
      FROM public.contribution_adjustments AS ca
     WHERE ca.tenant_id = p_tenant_id
       AND ca.donation_id = p_donation_id
       AND ca.status = 'applied'
       AND pg_catalog.jsonb_typeof(ca.effective_values) = 'object'
  ),
  effective AS (
    SELECT GREATEST(0, CASE
             WHEN l.amount_value IS NULL THEN COALESCE(p_amount, 0)
             WHEN pg_catalog.jsonb_typeof(l.amount_value) = 'number'
               THEN pg_catalog.round((l.amount_value #>> '{}')::numeric)::bigint
             ELSE 0
           END - GREATEST(0, COALESCE(p_refund_amount, 0)))::bigint AS net,
           -- A corrected status counts as Reports counts it. Without a
           -- correction, a payment that waits or failed stays in its planned
           -- fund.
           CASE
             WHEN l.status_value IS NULL
               THEN pg_catalog.lower(pg_catalog.btrim(COALESCE(p_status, ''))) <> 'refunded'
             ELSE pg_catalog.lower(pg_catalog.btrim(COALESCE(l.status_value #>> '{}', '')))
                    IN ('completed', 'succeeded', 'success')
           END AS counts,
           l.fund_value,
           CASE
             WHEN pg_catalog.jsonb_typeof(l.lines_value) = 'array'
                  AND pg_catalog.jsonb_array_length(l.lines_value) > 0 THEN l.lines_value
           END AS lines
      FROM latest AS l
  ),
  line AS (
    SELECT x.ord,
           CASE
             WHEN pg_catalog.jsonb_typeof(x.value -> 'amountCents') = 'number'
               THEN GREATEST(0, (x.value ->> 'amountCents')::numeric)
             ELSE 0
           END AS weight,
           COALESCE(pg_catalog.lower(x.value ->> 'fundId') = ANY (p_fund_ids::text[]), FALSE) AS mine
      FROM effective AS e
      CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(e.lines) WITH ORDINALITY AS x(value, ord)
     WHERE e.lines IS NOT NULL
    UNION ALL
    SELECT pg_catalog.row_number() OVER (ORDER BY sa.line_number, sa.id),
           GREATEST(0, sa.amount)::numeric,
           COALESCE(sa.fund_id = ANY (p_fund_ids) AND NOT COALESCE(sa.is_fee_cover, FALSE), FALSE)
      FROM public.staged_gift_allocations AS sa
     WHERE sa.tenant_id = p_tenant_id
       AND sa.staged_gift_id = p_staged_gift_id
       AND (SELECT e.lines IS NULL FROM effective AS e)
  )
  SELECT COALESCE(CASE
           WHEN e.net = 0 OR NOT e.counts THEN FALSE
           WHEN e.lines IS NULL AND e.fund_value IS NOT NULL
             THEN pg_catalog.lower(e.fund_value #>> '{}') = ANY (p_fund_ids::text[])
           ELSE (
             SELECT pg_catalog.bool_or(l.mine)
                AND (
                  pg_catalog.count(*) = 1
                  OR private.legacy_split_share(
                       e.net,
                       pg_catalog.array_agg(l.weight ORDER BY l.ord),
                       pg_catalog.array_agg(l.mine ORDER BY l.ord)
                     ) > 0
                )
               FROM line AS l
           )
         END, FALSE)
    FROM effective AS e
$function$;
REVOKE ALL ON FUNCTION private.older_gift_in_funds(uuid, uuid, uuid, bigint, bigint, text, uuid[]) FROM PUBLIC, anon, authenticated, service_role;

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
  v_older_funds uuid[];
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
  IF v_filter_funds THEN
    -- The reserved fee fund never matches an older gift.
    v_older_funds := ARRAY(
      SELECT f.id
        FROM public.funds AS f
       WHERE f.tenant_id = v_tenant_id
         AND f.id = ANY (p_fund_ids)
         AND NOT f.is_reserved_fee_cover
         AND f.system_purpose IS DISTINCT FROM 'fee_cover'
    );
  END IF;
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
       NOT v_filter_funds
       OR CASE
         -- A posted gift counts by the amount Reports reads.
         WHEN EXISTS (
           SELECT 1
             FROM public.posted_gifts AS pg
            WHERE pg.tenant_id = d.tenant_id
              AND pg.donation_id = d.id
         ) THEN EXISTS (
           SELECT 1
             FROM public.posted_gifts AS pg
             JOIN private.posted_gift_line_targets AS t
               ON t.tenant_id = pg.tenant_id
              AND t.posted_gift_id = pg.id
            WHERE pg.tenant_id = d.tenant_id
              AND pg.donation_id = d.id
              AND NOT t.is_fee_cover
              AND t.fund_id = ANY (p_fund_ids)
              AND CASE
                -- Only an entry changes what a line holds. A void writes one too.
                WHEN EXISTS (
                  SELECT 1
                    FROM public.posted_gift_entries AS e
                   WHERE e.tenant_id = pg.tenant_id
                     AND e.posted_gift_id = pg.id
                ) THEN private.posted_line_has_amount(d.tenant_id, pg.id, t.id)
                ELSE t.amount > 0
              END
         )
         -- A gift that is not posted has its planned allocation.
         -- donations.fund_id never answers.
         WHEN d.intake_format = 'line_based' THEN EXISTS (
           SELECT 1
             FROM public.staged_gift_allocations AS sa
             LEFT JOIN public.funds AS f
               ON f.tenant_id = d.tenant_id
              AND f.id = sa.fund_id
            WHERE sg.id IS NOT NULL
              AND sa.tenant_id = d.tenant_id
              AND sa.staged_gift_id = sg.id
              AND sa.fund_id = ANY (p_fund_ids)
              AND NOT COALESCE(sa.is_fee_cover, f.system_purpose = 'fee_cover', FALSE)
         ) OR (
           EXISTS (
             SELECT 1
               FROM public.donation_intake_lines AS il
              WHERE il.tenant_id = d.tenant_id
                AND il.donation_id = d.id
                AND il.fund_id = ANY (p_fund_ids)
                AND NOT il.is_fee_cover
           )
           AND NOT EXISTS (
             SELECT 1
               FROM public.staged_gift_allocations AS sa
              WHERE sg.id IS NOT NULL
                AND sa.tenant_id = d.tenant_id
                AND sa.staged_gift_id = sg.id
           )
         )
         ELSE (
           EXISTS (
             SELECT 1
               FROM public.contribution_adjustments AS ca
              WHERE ca.tenant_id = d.tenant_id
                AND ca.donation_id = d.id
                AND ca.status = 'applied'
                AND CASE
                  WHEN pg_catalog.lower(ca.effective_values ->> 'fundId') = ANY (v_older_funds::text[]) THEN TRUE
                  WHEN pg_catalog.jsonb_typeof(ca.effective_values -> 'designationLines') = 'array' THEN EXISTS (
                    SELECT 1
                      FROM pg_catalog.jsonb_array_elements(ca.effective_values -> 'designationLines') AS x(value)
                     WHERE pg_catalog.lower(x.value ->> 'fundId') = ANY (v_older_funds::text[])
                  )
                  ELSE FALSE
                END
           )
           OR EXISTS (
             SELECT 1
               FROM public.staged_gift_allocations AS sa
              WHERE sg.id IS NOT NULL
                AND sa.tenant_id = d.tenant_id
                AND sa.staged_gift_id = sg.id
                AND sa.fund_id = ANY (v_older_funds)
           )
         ) AND private.older_gift_in_funds(d.tenant_id, d.id, sg.id, d.amount, d.refund_amount, d.status, v_older_funds)
       END
     )
     AND (
       NOT v_filter_missionaries
       OR EXISTS (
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
         SELECT 1 FROM effective_targets AS et WHERE et.missionary_id = ANY (p_missionary_ids)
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
              AND CASE
                    WHEN t.fund_id = ANY (p_fund_ids) THEN EXISTS (
                      SELECT 1
                        FROM private.posted_gift_current_lines AS cur
                       WHERE cur.tenant_id = g.tenant_id
                         AND cur.posted_gift_id = g.id
                         AND cur.posted_gift_line_id = t.id
                         AND cur.effective_amount_cents > 0
                    )
                  END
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

COMMIT;
