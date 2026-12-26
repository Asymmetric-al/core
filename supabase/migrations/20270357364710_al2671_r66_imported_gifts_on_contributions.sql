-- LOCK-REVIEWED: issue=AL-2671 The DO block replaces a function whose text reads public.posted_gifts, public.donations and their lines. The block itself reads and locks no table.
-- AL-2671 (foundation review FR-34, R66): gifts recorded outside Asym in
-- Mission Control's Contributions.
--
-- An imported gift is a posted gift without an intake row, so
-- public.staff_contribution_list, which reads public.donations, leaves it out.
-- The totals and the person record count it.
--
-- 1. public.staff_gift_list (new) answers the gifts of
--    public.staff_contribution_list and, in the same order and pages, the
--    posted gifts that have no intake row. Such a row carries the posted gift's
--    id, "posted_only" and "recorded_outside_asym". It takes the same arguments,
--    needs the same capability, and hides the giver of an anonymous gift from
--    the same people. A search by giver does not find an anonymous gift for
--    them either. A filter on something no such gift has, like a payment
--    method, leaves all of them out. public.staff_contribution_list stays as it
--    is for the running release and does the work for the gifts with an intake
--    row.
-- 2. public.staff_giving_report_snapshot names, next to the intake rows behind
--    a fund's figures, the posted gifts without one ("posted_gift_ids" in
--    "members"). Contributions filtered by an organization fund can then list
--    the imported gifts its total counts.
-- 3. tenant_guard.request_contribution_change refuses a new request on a gift
--    with nothing left: an imported gift that was voided, or an online gift
--    refunded or reversed in full. Every correction and every refund of such a
--    gift is refused, so nobody could approve the request. The answer is the
--    one a direct correction gets ("Gift already voided.", 55000). A repeated
--    request still answers the request it made, and one that waited when the
--    gift was voided can still be refused.
--
-- The functions of 2 and 3 keep their signature, result, owner, grants,
-- security, volatility and settings. They are changed in place from the
-- definition in force, and the file stops if that is not the one expected.
--
-- Locks: catalog only. No table is read, rewritten or locked.
--
-- Recovery. This file runs in one transaction. A second run stops at its first
-- block ("Unexpected definition") and changes nothing. It has committed when
-- this read-only check is true:
-- Check begins
-- SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_proc
--                 WHERE pronamespace = 'public'::regnamespace
--                   AND proname = 'staff_gift_list') AS committed;
-- Check ends
--
-- Down: the rollback_ file of the same name.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'public.staff_giving_report_snapshot(text,date,date,jsonb,integer)'::regprocedure;
  before CONSTANT text := $old$                      'gifts_without_donation', pg_catalog.count(*) FILTER (WHERE o.donation_id IS NULL)
                    )
               FROM (SELECT DISTINCT k.gift_no,
                            CASE WHEN k.posted THEN h.donation_id ELSE k.id END AS donation_id
$old$;
  after CONSTANT text := $new$                      'gifts_without_donation', pg_catalog.count(*) FILTER (WHERE o.donation_id IS NULL),
                      'posted_gift_ids', COALESCE(
                        pg_catalog.json_agg(o.gift_id ORDER BY o.gift_id)
                          FILTER (WHERE o.donation_id IS NULL),
                        '[]'::json)
                    )
               FROM (SELECT DISTINCT k.gift_no, k.id AS gift_id,
                            CASE WHEN k.posted THEN h.donation_id ELSE k.id END AS donation_id
$new$;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before)) <> 2
     OR pg_catalog.strpos(definition, after) <> 0 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, before, after);
END
$patch$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'tenant_guard.request_contribution_change(uuid,uuid,text,jsonb,text,boolean,uuid,boolean)'::regprocedure;
  before CONSTANT text := $old$  IF p_action='refund' AND NOT EXISTS(SELECT 1 FROM private.staff_refund_activation a WHERE a.tenant_id=v_ctx.tenant_id) THEN
    RAISE EXCEPTION 'Refund unavailable' USING ERRCODE='55000';
$old$;
  after CONSTANT text := $new$  IF private.posted_gift_present_cents(v_ctx.tenant_id,p_gift_id)<=0 THEN
    RAISE EXCEPTION 'Gift already voided.' USING ERRCODE='55000';
  END IF;
  IF p_action='refund' AND NOT EXISTS(SELECT 1 FROM private.staff_refund_activation a WHERE a.tenant_id=v_ctx.tenant_id) THEN
    RAISE EXCEPTION 'Refund unavailable' USING ERRCODE='55000';
$new$;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before)) <> 2
     OR pg_catalog.strpos(definition, after) <> 0 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, before, after);
END
$patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.staff_gift_list(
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
  intake_email text,
  has_provider_charge boolean,
  posted_only boolean,
  recorded_outside_asym boolean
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

ALTER FUNCTION public.staff_gift_list(uuid[], uuid[], text[], uuid[], text[], text[], text[], text[], date, date, numeric, numeric, boolean, text, uuid[], text, boolean, text, uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_gift_list(uuid[], uuid[], text[], uuid[], text[], text[], text[], text[], date, date, numeric, numeric, boolean, text, uuid[], text, boolean, text, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.staff_gift_list(uuid[], uuid[], text[], uuid[], text[], text[], text[], text[], date, date, numeric, numeric, boolean, text, uuid[], text, boolean, text, uuid, integer) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
