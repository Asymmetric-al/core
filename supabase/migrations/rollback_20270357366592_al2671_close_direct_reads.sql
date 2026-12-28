-- Rollback of 20270357366592_al2671_close_direct_reads.sql: "donors owner
-- or staff select" returns to the text 20261127040000 wrote and "donor pledges
-- owner or staff select" to the one 20270323010000 wrote, the column grants
-- return to the earlier ones, and the seven functions return with their earlier
-- text, owner and grants. No row changes in either direction. The apps can stay
-- as they are. Do not run over later changes to the pledge reader, its
-- settings, EXECUTE grants or either policy, or over narrower grants on
-- donors or donor_activities. Reconcile first and verify on a copy.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $check$
DECLARE
  v_signature constant text := 'public.missionary_own_pledge_rows(uuid[],boolean,uuid,integer)';
  v_path constant text := pg_catalog.current_setting('search_path');
  v_definition text;
  v_policy record;
  v_table text;
  v_closed text;
BEGIN
  PERFORM pg_catalog.set_config('search_path', '', true);

  SELECT pg_catalog.md5(pg_catalog.pg_get_functiondef(p.oid)) INTO v_definition
    FROM pg_catalog.pg_proc AS p
   WHERE p.oid = pg_catalog.to_regprocedure(v_signature)
     AND p.proowner = 'postgres'::regrole
     AND ARRAY(SELECT acl::text FROM pg_catalog.unnest(p.proacl) AS acl ORDER BY acl::text COLLATE "C")
         = ARRAY['authenticated=X/postgres', 'postgres=X/postgres'];

  IF v_definition IS DISTINCT FROM 'a7ab967a4c598a1c64f8a4d77376333d' THEN
    RAISE EXCEPTION 'Unexpected definition of %', v_signature;
  END IF;

  FOR v_policy IN
    SELECT * FROM (VALUES
      ('donors', 'donors owner or staff select'),
      ('donor_pledges', 'donor pledges owner or staff select')
    ) AS expected(relation, policy)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_policies AS p
       WHERE p.schemaname = 'public' AND p.tablename = v_policy.relation
         AND p.policyname = v_policy.policy
         AND p.roles = ARRAY['authenticated']::name[]
         AND p.cmd = 'SELECT' AND p.permissive = 'PERMISSIVE'
         AND pg_catalog.md5(p.qual) = '11b94666d7492cd1af0c27e1a80dc18b'
    ) THEN
      RAISE EXCEPTION 'Unexpected policy % on public.%', v_policy.policy, v_policy.relation;
    END IF;
  END LOOP;

  PERFORM pg_catalog.set_config('search_path', v_path, true);

  FOR v_table, v_closed IN
    VALUES ('public.donors', 'stripe_customer_id'), ('public.donor_activities', 'donor_id')
  LOOP
    IF EXISTS (
      SELECT 1 FROM pg_catalog.pg_attribute AS a
       WHERE a.attrelid = v_table::regclass
         AND a.attnum > 0 AND NOT a.attisdropped
         AND pg_catalog.has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT')
             IS DISTINCT FROM (a.attname <> v_closed)
    ) THEN
      RAISE EXCEPTION 'Unexpected SELECT grants on %', v_table;
    END IF;
  END LOOP;
END
$check$;

ALTER POLICY "donors owner or staff select" ON public.donors
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (
      (SELECT authz.staff_read())
      OR (
        (SELECT authz.assignment_is('donor'::authz.membership_role))
        AND party_id IN (
          SELECT al.party_id
            FROM public.account_links al
           WHERE al.tenant_id = (SELECT authz.current_tenant_id())
             AND al.user_id = (SELECT authz.current_user_id())
        )
      )
    )
  );

ALTER POLICY "donor pledges owner or staff select" ON public.donor_pledges
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (
      (SELECT authz.staff_read())
      OR (
        (SELECT authz.assignment_is('missionary'::authz.membership_role))
        AND missionary_id IN (SELECT authz.caller_missionary_ids())
      )
    )
  );

REVOKE SELECT ON public.donors FROM authenticated;
GRANT SELECT ON public.donors TO authenticated;

GRANT SELECT (
  donor_id, pledge_id, provider_account_ref, stripe_charge_id,
  stripe_payment_intent_id, stripe_refund_ids
) ON public.donations TO authenticated;

REVOKE SELECT ON public.donor_activities FROM authenticated;
GRANT SELECT ON public.donor_activities TO authenticated;

GRANT SELECT (
  donor_id, payment_method, stripe_subscription_id
) ON public.donor_pledges TO authenticated;

GRANT SELECT (entry_kind, source_key) ON public.posted_gift_entries TO authenticated;

GRANT SELECT (fact_reason) ON public.gift_receipt_facts TO authenticated;

GRANT SELECT (recipient_id, recipient_kind) ON public.email_send_logs TO authenticated;

DROP FUNCTION public.missionary_own_pledge_rows(uuid[],boolean,uuid,integer);

CREATE FUNCTION public.missionary_own_pledge_rows(p_donor_ids uuid[] DEFAULT NULL::uuid[], p_active_only boolean DEFAULT false, p_after_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 1000)
 RETURNS TABLE(id uuid, donor_id uuid, missionary_id uuid, amount bigint, currency text, frequency text, status text, start_date date, created_at timestamp with time zone, end_date date, next_payment_date date, total_paid bigint, total_expected bigint, payments_completed integer, payments_remaining integer, payment_method text, is_current_commitment boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant_id uuid;
  v_worker_id uuid;
  v_donor_ids uuid[];
BEGIN
  SELECT s.out_tenant_id, s.out_worker_id
    INTO v_tenant_id, v_worker_id
    FROM private.require_caller_missionary_worker() AS s;

  IF p_donor_ids IS NOT NULL THEN
    SELECT COALESCE(pg_catalog.array_agg(donor.id), '{}'::uuid[])
      INTO v_donor_ids
      FROM public.donors AS donor
     WHERE donor.tenant_id = v_tenant_id
       AND donor.id = ANY (p_donor_ids)
       AND private.donor_named_to_worker(donor, v_worker_id);
  END IF;

  RETURN QUERY
  WITH page AS MATERIALIZED (
    SELECT pledge.*
      FROM public.donor_pledges AS pledge
     WHERE pledge.tenant_id = v_tenant_id
       AND pledge.missionary_id = v_worker_id
       AND (p_donor_ids IS NULL OR pledge.donor_id = ANY (v_donor_ids))
       AND (p_active_only IS NOT TRUE OR pledge.status = 'active')
       AND (p_after_id IS NULL OR pledge.id > p_after_id)
     ORDER BY pledge.id
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 1000), 1), 1000)
  ),
  commitments AS MATERIALIZED (
    SELECT DISTINCT ON (pledge.donor_id) pledge.id
      FROM public.donor_pledges AS pledge
     WHERE pledge.tenant_id = v_tenant_id
       AND pledge.missionary_id = v_worker_id
       AND pledge.status = 'active'
       AND pg_catalog.lower(pledge.frequency) IN (
         'weekly', 'biweekly', 'monthly', 'quarterly', 'annually', 'annual', 'yearly'
       )
     ORDER BY pledge.donor_id,
              pg_catalog.date_trunc('milliseconds', pledge.created_at) DESC NULLS FIRST,
              pledge.id DESC
  )
  SELECT page.id,
         CASE
           WHEN private.donor_named_to_worker(donor, v_worker_id) THEN page.donor_id
         END,
         page.missionary_id,
         page.amount,
         page.currency,
         page.frequency,
         page.status,
         page.start_date,
         page.created_at,
         page.end_date,
         page.next_payment_date,
         page.total_paid,
         page.total_expected,
         page.payments_completed,
         page.payments_remaining,
         NULL::text,
         page.id IN (SELECT commitment.id FROM commitments AS commitment)
    FROM page
    LEFT JOIN public.donors AS donor
      ON donor.tenant_id = v_tenant_id
     AND donor.id = page.donor_id
   ORDER BY page.id;
END;
$function$;

COMMENT ON FUNCTION public.missionary_own_pledge_rows(uuid[],boolean,uuid,integer) IS
  'The pledges to the signed-in worker''s own ministry, paged by id, naming a giver only where the giver is named to that worker (AL-2671).';
ALTER FUNCTION public.missionary_own_pledge_rows(uuid[],boolean,uuid,integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_own_pledge_rows(uuid[],boolean,uuid,integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_own_pledge_rows(uuid[],boolean,uuid,integer) TO authenticated;

CREATE FUNCTION public.crm_missionary_labels(p_tenant_id uuid, p_ids uuid[])
 RETURNS TABLE(id uuid, profile_id uuid, member_profile_id uuid, display_name text, email text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
BEGIN
  IF COALESCE(pg_catalog.cardinality(p_ids), 0) > 150 THEN
    RAISE EXCEPTION 'Missionary labels accept at most 150 IDs.' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  WITH workers AS MATERIALIZED (
    SELECT m.id,
           (SELECT CASE WHEN pg_catalog.count(*) = 1 THEN (pg_catalog.array_agg(al.user_id))[1] END
              FROM public.account_links al
             WHERE al.tenant_id = m.tenant_id AND al.party_id = m.party_id) AS profile_id
      FROM public.missionaries m
     WHERE m.tenant_id = p_tenant_id AND m.id = ANY (p_ids)
       AND (SELECT authz.assignment_is('staff'))
  ), names AS (
    SELECT * FROM public.tenant_member_directory(p_tenant_id, ARRAY(SELECT w.profile_id FROM workers w))
  )
  SELECT w.id, w.profile_id, n.profile_id, n.display_name, n.email
    FROM workers w LEFT JOIN names n ON n.profile_id = w.profile_id;
END;
$function$;

ALTER FUNCTION public.crm_missionary_labels(uuid,uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.crm_missionary_labels(uuid,uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.crm_missionary_labels(uuid,uuid[]) TO authenticated;

CREATE FUNCTION private.giving_report_population(p_tenant uuid, p_from date, p_to_exclusive date)
 RETURNS TABLE(source text, gift_id uuid, donation_id uuid, donor_id uuid, gift_anonymous boolean, donor_prefers_anonymous boolean, canonical_date date, last_gift_at timestamp with time zone, currency text, fund_id uuid, missionary_id uuid, line_number integer, designated_cents bigint, fee_cover_cents bigint)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
BEGIN
  IF p_tenant IS NULL THEN
    RAISE EXCEPTION 'Name the organization whose gifts to read.'
      USING ERRCODE = '22023';
  END IF;

  IF p_from IS NOT NULL AND p_to_exclusive IS NOT NULL AND p_from >= p_to_exclusive THEN
    RAISE EXCEPTION 'The period must start before it ends.'
      USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH legacy_rows AS MATERIALIZED (
    SELECT d.id, d.donor_id, d.amount, d.refund_amount, d.fund_id, d.missionary_id, d.status,
           d.currency, d.is_anonymous, d.gift_date AS canonical_date,
           d.gift_date::timestamp AT TIME ZONE 'UTC' AS last_gift_at
      FROM public.donations AS d
     WHERE d.tenant_id = p_tenant
       AND d.intake_format <> 'line_based'
       AND d.gift_date IS NOT NULL
       AND (p_from IS NULL OR d.gift_date >= p_from)
       AND (p_to_exclusive IS NULL OR d.gift_date < p_to_exclusive)
    UNION ALL
    SELECT d.id, d.donor_id, d.amount, d.refund_amount, d.fund_id, d.missionary_id, d.status,
           d.currency, d.is_anonymous, (d.created_at AT TIME ZONE 'UTC')::date,
           d.created_at
      FROM public.donations AS d
     WHERE d.tenant_id = p_tenant
       AND d.intake_format <> 'line_based'
       AND d.gift_date IS NULL
       AND (p_from IS NULL OR d.created_at >= p_from::timestamp AT TIME ZONE 'UTC')
       AND (p_to_exclusive IS NULL OR d.created_at < p_to_exclusive::timestamp AT TIME ZONE 'UTC')
  ),
  legacy AS MATERIALIZED (
    SELECT r.*
      FROM legacy_rows AS r
     WHERE NOT COALESCE((
       SELECT TRUE
         FROM public.posted_gifts AS linked
        WHERE linked.tenant_id = p_tenant
          AND linked.donation_id = r.id
        LIMIT 1
     ), FALSE)
  ),
  applied AS (
    SELECT a.donation_id, a.created_at, a.id,
           CASE
             WHEN pg_catalog.jsonb_typeof(a.effective_values) = 'object' THEN a.effective_values
             ELSE '{}'::jsonb
           END AS ev
      FROM legacy AS r
      JOIN public.contribution_adjustments AS a
        ON a.tenant_id = p_tenant
       AND a.donation_id = r.id
     WHERE a.status = 'applied'
  ),
  latest AS (
    -- The latest applied value of each field, as private.legacy_gift_worker_view
    -- reads it for one gift.
    SELECT a.donation_id,
           (pg_catalog.array_agg(a.ev -> 'amountCents' ORDER BY a.created_at DESC, a.id DESC)
              FILTER (WHERE a.ev ? 'amountCents'))[1] AS amount_value,
           (pg_catalog.array_agg(a.ev -> 'fundId' ORDER BY a.created_at DESC, a.id DESC)
              FILTER (WHERE a.ev ? 'fundId'))[1] AS fund_value,
           (pg_catalog.array_agg(a.ev -> 'missionaryId' ORDER BY a.created_at DESC, a.id DESC)
              FILTER (WHERE a.ev ? 'missionaryId'))[1] AS worker_value,
           (pg_catalog.array_agg(a.ev -> 'paymentStatus' ORDER BY a.created_at DESC, a.id DESC)
              FILTER (WHERE a.ev ? 'paymentStatus'))[1] AS status_value,
           (pg_catalog.array_agg(a.ev -> 'currency' ORDER BY a.created_at DESC, a.id DESC)
              FILTER (WHERE a.ev ? 'currency'))[1] AS currency_value,
           (pg_catalog.array_agg(a.ev -> 'designationLines' ORDER BY a.created_at DESC, a.id DESC)
              FILTER (WHERE a.ev ? 'designationLines'))[1] AS lines_value
      FROM applied AS a
     GROUP BY a.donation_id
  ),
  effective AS (
    SELECT r.id, r.donor_id, r.is_anonymous, r.canonical_date, r.last_gift_at,
           COALESCE(r.refund_amount, 0) AS refund,
           CASE
             WHEN l.amount_value IS NULL THEN COALESCE(r.amount, 0)
             WHEN pg_catalog.jsonb_typeof(l.amount_value) = 'number'
               THEN pg_catalog.round((l.amount_value #>> '{}')::numeric)::bigint
             ELSE 0
           END AS amount,
           CASE
             WHEN l.fund_value IS NULL THEN r.fund_id::text
             WHEN pg_catalog.jsonb_typeof(l.fund_value) = 'string' THEN l.fund_value #>> '{}'
           END AS fund,
           CASE
             WHEN l.worker_value IS NULL THEN r.missionary_id::text
             WHEN pg_catalog.jsonb_typeof(l.worker_value) = 'string' THEN l.worker_value #>> '{}'
           END AS worker,
           CASE
             WHEN l.status_value IS NULL THEN r.status
             WHEN pg_catalog.jsonb_typeof(l.status_value) = 'string' THEN l.status_value #>> '{}'
           END AS status,
           CASE
             WHEN l.currency_value IS NULL THEN r.currency
             WHEN pg_catalog.jsonb_typeof(l.currency_value) = 'string' THEN l.currency_value #>> '{}'
           END AS currency,
           CASE
             WHEN pg_catalog.jsonb_typeof(l.lines_value) = 'array'
                  AND pg_catalog.jsonb_array_length(l.lines_value) > 0 THEN l.lines_value
           END AS lines
      FROM legacy AS r
      LEFT JOIN latest AS l
        ON l.donation_id = r.id
  ),
  money AS (
    SELECT e.*,
           GREATEST(0, e.amount - GREATEST(0, e.refund))::bigint AS net,
           (
             SELECT m.code
               FROM public.currency_metadata AS m
              WHERE m.code = pg_catalog.lower(pg_catalog.btrim(e.currency))
           ) AS supported_currency
      FROM effective AS e
     WHERE pg_catalog.lower(pg_catalog.btrim(COALESCE(e.status, ''))) IN ('completed', 'succeeded', 'success')
  ),
  designation AS (
    SELECT m.id, d.ord, d.weight, d.worker, d.fund
      FROM money AS m
      CROSS JOIN LATERAL (
        SELECT line.ord,
               CASE
                 WHEN pg_catalog.jsonb_typeof(line.value -> 'amountCents') = 'number'
                   THEN GREATEST(0, (line.value ->> 'amountCents')::numeric)
                 ELSE 0
               END AS weight,
               CASE
                 WHEN pg_catalog.jsonb_typeof(line.value -> 'missionaryId') = 'string'
                   THEN line.value ->> 'missionaryId'
               END AS worker,
               CASE
                 WHEN pg_catalog.jsonb_typeof(line.value -> 'fundId') = 'string'
                   THEN line.value ->> 'fundId'
               END AS fund
          FROM pg_catalog.jsonb_array_elements(m.lines) WITH ORDINALITY AS line(value, ord)
         WHERE m.lines IS NOT NULL
        UNION ALL
        SELECT 1::bigint, GREATEST(0, m.amount)::numeric, m.worker, m.fund
         WHERE m.lines IS NULL
      ) AS d
     WHERE m.net > 0
  ),
  weights AS (
    SELECT d.id,
           pg_catalog.array_agg(d.weight ORDER BY d.ord) AS weights,
           pg_catalog.count(*) AS line_count
      FROM designation AS d
     GROUP BY d.id
  ),
  legacy_lines AS MATERIALIZED (
    SELECT m.id, m.donor_id, m.is_anonymous, m.canonical_date, m.last_gift_at, m.supported_currency,
           d.ord, d.fund, d.worker,
           private.legacy_split_share(
             m.net,
             w.weights,
             ARRAY(
               SELECT s.i = d.ord
                 FROM pg_catalog.generate_series(1::bigint, w.line_count) AS s(i)
                ORDER BY s.i
             )
           ) AS share
      FROM designation AS d
      JOIN money AS m ON m.id = d.id
      JOIN weights AS w ON w.id = d.id
  ),
  posted_heads AS MATERIALIZED (
    SELECT g.id, g.donation_id, g.donor_id, g.gift_date, g.currency
      FROM public.posted_gifts AS g
     WHERE g.tenant_id = p_tenant
       AND (p_from IS NULL OR g.gift_date >= p_from)
       AND (p_to_exclusive IS NULL OR g.gift_date < p_to_exclusive)
  ),
  posted_lines AS MATERIALIZED (
    SELECT h.id, h.donation_id, h.donor_id, h.gift_date, h.currency,
           v.line_number, v.fund_id, v.missionary_id,
           GREATEST(0, v.effective_amount_cents)::bigint AS designated,
           v.is_anonymous, v.is_void
      FROM posted_heads AS h
      JOIN public.posted_gift_lines AS l
        ON l.tenant_id = p_tenant
       AND l.posted_gift_id = h.id
       AND NOT l.is_fee_cover
      CROSS JOIN LATERAL (
        SELECT cur.line_number, cur.fund_id, cur.missionary_id, cur.effective_amount_cents,
               cur.is_anonymous, cur.is_void
          FROM private.posted_gift_current_lines AS cur
         WHERE cur.tenant_id = p_tenant
           AND cur.posted_gift_id = h.id
           AND cur.posted_gift_line_id = l.id
        OFFSET 0
      ) AS v
  ),
  posted_fee AS (
    -- The gift's fee cover, once, on its lowest designation line.
    SELECT DISTINCT ON (pl.id) pl.id, pl.line_number,
           CASE
             WHEN pl.is_void THEN 0::bigint
             ELSE GREATEST(0::bigint, private.refund_fee_balance(p_tenant, pl.id))
           END AS fee
      FROM posted_lines AS pl
     ORDER BY pl.id, pl.line_number
  )
  SELECT 'legacy'::text,
         l.id,
         l.id,
         l.donor_id,
         COALESCE(l.is_anonymous, FALSE),
         COALESCE(donor.giving_preferences -> 'defaultAnonymousToPublic' = 'true'::jsonb, FALSE)
           OR COALESCE(donor.giving_preferences -> 'defaultAnonymousToRecipient' = 'true'::jsonb, FALSE),
         l.canonical_date,
         l.last_gift_at,
         l.supported_currency,
         CASE
           WHEN l.fund ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN l.fund::uuid
         END,
         CASE
           WHEN l.worker ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN l.worker::uuid
         END,
         l.ord::integer,
         l.share,
         0::bigint
    FROM legacy_lines AS l
    LEFT JOIN public.donors AS donor
      ON donor.tenant_id = p_tenant
     AND donor.id = l.donor_id
   WHERE l.share > 0
  UNION ALL
  SELECT 'posted'::text,
         pl.id,
         pl.donation_id,
         pl.donor_id,
         COALESCE(pl.is_anonymous, TRUE),
         FALSE,
         pl.gift_date,
         pl.gift_date::timestamp AT TIME ZONE 'UTC',
         (
           SELECT m.code
             FROM public.currency_metadata AS m
            WHERE m.code = pg_catalog.lower(pg_catalog.btrim(pl.currency))
         ),
         pl.fund_id,
         pl.missionary_id,
         pl.line_number,
         pl.designated,
         CASE WHEN f.line_number = pl.line_number THEN f.fee ELSE 0::bigint END
    FROM posted_lines AS pl
    JOIN posted_fee AS f ON f.id = pl.id
   WHERE pl.designated > 0
      OR (f.line_number = pl.line_number AND f.fee > 0);
END;
$function$;

ALTER FUNCTION private.giving_report_population(uuid,date,date) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.giving_report_population(uuid,date,date)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.giving_report_request(p_slice text, p_from date, p_to_exclusive date, p_filters jsonb, p_take integer)
 RETURNS TABLE(search text, organization_funds boolean, purpose text, finance_audience boolean, sees_anonymous boolean)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  v_filters jsonb := COALESCE(p_filters, '{}'::jsonb);
BEGIN
  IF p_slice IS NULL OR p_slice NOT IN ('funds', 'missionaries', 'donors') THEN
    RAISE EXCEPTION 'Choose the funds, missionaries or donors report.'
      USING ERRCODE = '22023';
  END IF;

  IF p_from IS NOT NULL AND p_to_exclusive IS NOT NULL AND p_from >= p_to_exclusive THEN
    RAISE EXCEPTION 'The period must start before it ends.'
      USING ERRCODE = '22023';
  END IF;

  IF p_take IS NULL OR p_take < 1 OR p_take > 1000 THEN
    RAISE EXCEPTION 'p_take must be between 1 and 1000.'
      USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.jsonb_typeof(v_filters) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'The filters accept search, fundKind and purpose only.'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_object_keys(v_filters) AS k(name)
     WHERE k.name NOT IN ('search', 'fundKind', 'purpose')
  ) THEN
    RAISE EXCEPTION 'The filters accept search, fundKind and purpose only.'
      USING ERRCODE = '22023';
  END IF;

  IF COALESCE(pg_catalog.jsonb_typeof(v_filters -> 'search'), 'null') NOT IN ('null', 'string') THEN
    RAISE EXCEPTION 'search must be text.'
      USING ERRCODE = '22023';
  END IF;

  search := NULLIF(v_filters ->> 'search', '');
  organization_funds := FALSE;
  purpose := 'view';

  IF COALESCE(pg_catalog.jsonb_typeof(v_filters -> 'fundKind'), 'null') <> 'null' THEN
    IF p_slice <> 'funds' OR v_filters -> 'fundKind' <> '"organization"'::jsonb THEN
      RAISE EXCEPTION 'fundKind accepts organization on the funds report only.'
        USING ERRCODE = '22023';
    END IF;

    organization_funds := TRUE;
  END IF;

  IF COALESCE(pg_catalog.jsonb_typeof(v_filters -> 'purpose'), 'null') <> 'null' THEN
    IF v_filters -> 'purpose' NOT IN ('"view"'::jsonb, '"export"'::jsonb) THEN
      RAISE EXCEPTION 'purpose accepts view or export.'
        USING ERRCODE = '22023';
    END IF;

    purpose := v_filters ->> 'purpose';
  END IF;

  -- Finance staff and holders of contributions.manage_settings see a legacy
  -- donor who chose anonymity; finance staff and tenant administrators see a
  -- posted gift's anonymous donor, as the posted line reader does.
  finance_audience :=
    COALESCE(authz.assignment_is('staff'::authz.membership_role, ARRAY['finance']::authz.staff_role[]), FALSE)
    OR COALESCE(authz.assignment_holds('contributions.manage_settings'), FALSE);

  sees_anonymous :=
    COALESCE(authz.assignment_is('staff'::authz.membership_role, ARRAY['finance']::authz.staff_role[]), FALSE)
    OR COALESCE(authz.assignment_is_tenant_admin(), FALSE);

  RETURN NEXT;
END;
$function$;

ALTER FUNCTION private.giving_report_request(text,date,date,jsonb,integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.giving_report_request(text,date,date,jsonb,integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.giving_report_rows(p_tenant uuid, p_slice text, p_from date, p_to_exclusive date, p_search text, p_organization_funds boolean, p_finance_audience boolean, p_sees_anonymous boolean)
 RETURNS TABLE(source text, gift_id uuid, donation_id uuid, donor_id uuid, group_id text, currency text, label text, status text, fund_kind text, restriction_class text, resolved boolean, counted boolean, in_slice boolean, matches boolean, designated_cents bigint, fee_cover_cents bigint, canonical_date date, last_gift_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
BEGIN
  IF p_slice IS NULL OR p_slice NOT IN ('funds', 'missionaries', 'donors') THEN
    RAISE EXCEPTION 'Choose the funds, missionaries or donors report.'
      USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH pop AS MATERIALIZED (
    SELECT p.*,
           CASE
             WHEN p.source = 'posted' AND p.gift_anonymous AND NOT COALESCE(p_sees_anonymous, FALSE) THEN NULL
             WHEN p_slice <> 'donors' OR COALESCE(p_finance_audience, FALSE) THEN p.donor_id
             WHEN p.gift_anonymous OR p.donor_prefers_anonymous THEN NULL
             ELSE p.donor_id
           END AS visible_donor_id
      FROM private.giving_report_population(p_tenant, p_from, p_to_exclusive) AS p
  ),
  targeted AS MATERIALIZED (
    SELECT p.*,
           CASE p_slice
             WHEN 'funds' THEN p.fund_id
             WHEN 'missionaries' THEN p.missionary_id
             ELSE p.visible_donor_id
           END AS target_id,
           p_slice = 'donors' OR p.designated_cents > 0 AS counted
      FROM pop AS p
  ),
  fund_refs AS (
    SELECT f.id, f.name, f.fund_kind, f.restriction_class, f.system_purpose
      FROM public.funds AS f
     WHERE p_slice = 'funds'
       AND f.tenant_id = p_tenant
       AND f.id IN (SELECT t.target_id FROM targeted AS t WHERE t.counted)
  ),
  worker_chunks AS (
    -- public.crm_missionary_labels reads at most 150 workers per call.
    SELECT pg_catalog.array_agg(w.id) AS ids
      FROM (
        SELECT k.id, (pg_catalog.row_number() OVER (ORDER BY k.id) - 1) / 150 AS chunk
          FROM (
            SELECT DISTINCT t.target_id AS id
              FROM targeted AS t
             WHERE p_slice = 'missionaries'
               AND t.counted
               AND t.target_id IS NOT NULL
          ) AS k
      ) AS w
     GROUP BY w.chunk
  ),
  worker_refs AS (
    SELECT l.id,
           CASE
             WHEN l.profile_id IS NULL THEN 'Unassigned'
             WHEN l.member_profile_id IS NULL THEN 'Former member'
             ELSE COALESCE(NULLIF(l.display_name, ''), NULLIF(l.email, ''), 'Member')
           END AS label
      FROM worker_chunks AS c
      CROSS JOIN LATERAL public.crm_missionary_labels(p_tenant, c.ids) AS l
  ),
  donor_refs AS (
    SELECT d.id, d.name, d.organization, d.status
      FROM public.donors AS d
     WHERE p_slice = 'donors'
       AND d.tenant_id = p_tenant
       AND d.id IN (SELECT t.target_id FROM targeted AS t)
  ),
  labelled AS (
    SELECT t.source, t.gift_id, t.donation_id, t.visible_donor_id, t.currency,
           t.designated_cents, t.fee_cover_cents, t.canonical_date, t.last_gift_at, t.counted,
           COALESCE(t.target_id::text, 'unassigned') AS group_id,
           CASE p_slice
             WHEN 'funds' THEN
               CASE WHEN t.target_id IS NULL THEN 'Unassigned fund' ELSE COALESCE(f.name, 'Unnamed fund') END
             WHEN 'missionaries' THEN
               CASE WHEN t.target_id IS NULL THEN 'Unassigned missionary' ELSE COALESCE(w.label, 'Unassigned') END
             ELSE
               CASE
                 WHEN t.target_id IS NULL THEN 'Anonymous donor'
                 ELSE COALESCE(d.name, d.organization, 'Unnamed donor')
               END
           END AS label,
           d.status,
           f.id IS NOT NULL AND f.fund_kind = 'organization' AND f.system_purpose IS NULL AS organization_fund,
           f.restriction_class,
           t.target_id IS NULL
             OR f.id IS NOT NULL
             OR w.id IS NOT NULL
             OR d.id IS NOT NULL AS resolved
      FROM targeted AS t
      LEFT JOIN fund_refs AS f ON p_slice = 'funds' AND f.id = t.target_id
      LEFT JOIN worker_refs AS w ON p_slice = 'missionaries' AND w.id = t.target_id
      LEFT JOIN donor_refs AS d ON p_slice = 'donors' AND d.id = t.target_id
  )
  SELECT l.source,
         l.gift_id,
         l.donation_id,
         l.visible_donor_id,
         l.group_id,
         l.currency,
         l.label,
         l.status,
         CASE WHEN l.organization_fund THEN 'organization' END,
         CASE WHEN l.organization_fund THEN l.restriction_class END,
         l.resolved,
         l.counted,
         l.counted AND (NOT COALESCE(p_organization_funds, FALSE) OR l.organization_fund),
         p_search IS NULL
           OR pg_catalog.strpos(pg_catalog.lower(l.label), pg_catalog.lower(p_search)) > 0,
         l.designated_cents,
         l.fee_cover_cents,
         l.canonical_date,
         l.last_gift_at
    FROM labelled AS l;
END;
$function$;

ALTER FUNCTION private.giving_report_rows(uuid,text,date,date,text,boolean,boolean,boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.giving_report_rows(uuid,text,date,date,text,boolean,boolean,boolean)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION public.staff_giving_report(p_slice text, p_from date, p_to_exclusive date, p_filters jsonb DEFAULT '{}'::jsonb, p_after_key text DEFAULT NULL::text, p_take integer DEFAULT 100)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  v_tenant uuid;
  v_request record;
  v_export boolean;
  v_key jsonb;
  v_has_key boolean := FALSE;
  v_key_currency text;
  v_key_amount bigint;
  v_key_group text;
  v_unresolved_anonymity bigint;
  v_result jsonb;
BEGIN
  v_tenant := authz.current_tenant_id();

  IF v_tenant IS NULL
     OR NOT COALESCE(authz.staff_read(), FALSE)
     OR NOT COALESCE(authz.assignment_holds('admin.reports.view'), FALSE)
     OR NOT COALESCE(authz.assignment_holds('admin.crm.manage'), FALSE) THEN
    RAISE EXCEPTION 'Staff report access is required.'
      USING ERRCODE = '42501';
  END IF;

  SELECT q.* INTO v_request
    FROM private.giving_report_request(p_slice, p_from, p_to_exclusive, p_filters, p_take) AS q;

  v_export := v_request.purpose = 'export';

  IF p_after_key IS NOT NULL THEN
    IF NOT pg_catalog.pg_input_is_valid(p_after_key, 'jsonb') THEN
      RAISE EXCEPTION 'p_after_key is not a key of this report.'
        USING ERRCODE = '22023';
    END IF;

    v_key := p_after_key::jsonb;

    IF pg_catalog.jsonb_typeof(v_key) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'p_after_key is not a key of this report.'
        USING ERRCODE = '22023';
    END IF;

    IF (SELECT pg_catalog.array_agg(k.name ORDER BY k.name) FROM pg_catalog.jsonb_object_keys(v_key) AS k(name))
          IS DISTINCT FROM ARRAY['amount', 'currency', 'group', 'slice', 'tenant', 'v']
       OR v_key -> 'v' IS DISTINCT FROM '1'::jsonb
       OR v_key -> 'tenant' IS DISTINCT FROM pg_catalog.to_jsonb(v_tenant::text)
       OR v_key -> 'slice' IS DISTINCT FROM pg_catalog.to_jsonb(p_slice)
       OR pg_catalog.jsonb_typeof(v_key -> 'currency') IS DISTINCT FROM 'null'
          AND pg_catalog.jsonb_typeof(v_key -> 'currency') IS DISTINCT FROM 'string'
       OR pg_catalog.jsonb_typeof(v_key -> 'amount') IS DISTINCT FROM 'number'
       OR (v_key ->> 'amount') !~ '^[0-9]{1,18}$'
       OR pg_catalog.jsonb_typeof(v_key -> 'group') IS DISTINCT FROM 'string'
       OR (v_key ->> 'group') = '' THEN
      RAISE EXCEPTION 'p_after_key is not a key of this report.'
        USING ERRCODE = '22023';
    END IF;

    v_has_key := TRUE;
    v_key_currency := v_key ->> 'currency';
    v_key_amount := (v_key ->> 'amount')::bigint;
    v_key_group := v_key ->> 'group';
  END IF;

  WITH r AS MATERIALIZED (
    SELECT g.*, g.source || ':' || g.gift_id::text AS gift_key
      FROM private.giving_report_rows(
        v_tenant, p_slice, p_from, p_to_exclusive,
        CASE WHEN v_export AND p_slice = 'donors' THEN NULL ELSE v_request.search END,
        v_request.organization_funds,
        v_request.finance_audience OR v_export,
        v_request.sees_anonymous
      ) AS g
  ),
  export_gifts AS MATERIALIZED (
    SELECT DISTINCT r.source, r.gift_id, r.donor_id
      FROM r
     WHERE v_export
       AND p_slice = 'donors'
  ),
  export_anonymity AS MATERIALIZED (
    -- A legacy gift by its own flag; a posted gift by its current anonymity
    -- record, anonymous unless exactly false and unresolved when missing.
    SELECT e.donor_id,
           CASE e.source
             WHEN 'legacy' THEN COALESCE(d.is_anonymous, FALSE)
             ELSE s.is_anonymous IS DISTINCT FROM FALSE
           END AS anonymous,
           e.source = 'legacy' OR s.is_anonymous IS NOT NULL AS resolved
      FROM export_gifts AS e
      LEFT JOIN public.donations AS d
        ON e.source = 'legacy'
       AND d.tenant_id = v_tenant
       AND d.id = e.gift_id
      LEFT JOIN LATERAL (
        SELECT rs.is_anonymous
          FROM private.posted_gift_revision_state AS rs
         WHERE e.source = 'posted'
           AND rs.tenant_id = v_tenant
           AND rs.posted_gift_id = e.gift_id
         LIMIT 1
      ) AS s ON TRUE
  ),
  withheld AS (
    SELECT a.donor_id,
           pg_catalog.bool_or(a.anonymous)
             OR COALESCE(pg_catalog.bool_or(dn.giving_preferences -> 'defaultAnonymousToPublic' = 'true'::jsonb), FALSE)
             OR COALESCE(pg_catalog.bool_or(dn.giving_preferences -> 'defaultAnonymousToRecipient' = 'true'::jsonb), FALSE)
             AS identity_withheld
      FROM export_anonymity AS a
      LEFT JOIN public.donors AS dn
        ON dn.tenant_id = v_tenant
       AND dn.id = a.donor_id
     WHERE a.donor_id IS NOT NULL
     GROUP BY a.donor_id
  ),
  slice_rows AS (
    SELECT r.*,
           r.designated_cents + CASE WHEN p_slice = 'donors' THEN r.fee_cover_cents ELSE 0 END AS given_cents
      FROM r
     WHERE r.in_slice
  ),
  shown AS (
    SELECT s.* FROM slice_rows AS s WHERE s.matches
  ),
  groups AS (
    SELECT s.group_id,
           s.currency,
           pg_catalog.min(s.label) AS label,
           pg_catalog.min(s.status) AS status,
           pg_catalog.min(s.fund_kind) AS fund_kind,
           pg_catalog.min(s.restriction_class) AS restriction_class,
           pg_catalog.bool_and(s.resolved) AS resolved,
           pg_catalog.sum(s.designated_cents)::bigint AS designated_cents,
           pg_catalog.sum(s.given_cents - s.designated_cents)::bigint AS fee_cover_cents,
           pg_catalog.sum(s.given_cents)::bigint AS given_cents,
           pg_catalog.count(DISTINCT s.gift_key) AS gift_count,
           pg_catalog.count(DISTINCT s.donor_id) AS donor_count,
           pg_catalog.max(s.last_gift_at) AS last_gift_at
      FROM shown AS s
     GROUP BY s.group_id, s.currency
  ),
  marked AS (
    SELECT g.*,
           COALESCE(w.identity_withheld, FALSE) AS identity_withheld,
           COALESCE(w.identity_withheld, FALSE) AND NOT v_request.finance_audience AS masked
      FROM groups AS g
      LEFT JOIN withheld AS w
        ON w.donor_id::text = g.group_id
  ),
  keyed AS (
    SELECT m.*,
           CASE
             WHEN m.masked THEN '~withheld:' || pg_catalog.lpad(
               (pg_catalog.row_number() OVER (
                 PARTITION BY m.masked, m.currency, m.given_cents
                 ORDER BY m.group_id COLLATE "C"
               ))::text, 10, '0')
             ELSE m.group_id
           END AS sort_group
      FROM marked AS m
  ),
  after_key AS (
    SELECT k.*
      FROM keyed AS k
     WHERE NOT v_has_key
        OR (v_key_currency IS NOT NULL
            AND (k.currency IS NULL OR k.currency COLLATE "C" > v_key_currency COLLATE "C"))
        OR (k.currency IS NOT DISTINCT FROM v_key_currency
            AND (k.given_cents < v_key_amount
                 OR (k.given_cents = v_key_amount AND k.sort_group COLLATE "C" > v_key_group COLLATE "C")))
  ),
  page AS (
    SELECT a.*,
           pg_catalog.row_number() OVER (
             ORDER BY a.currency COLLATE "C" ASC NULLS LAST, a.given_cents DESC, a.sort_group COLLATE "C" ASC
           ) AS n
      FROM after_key AS a
     ORDER BY a.currency COLLATE "C" ASC NULLS LAST, a.given_cents DESC, a.sort_group COLLATE "C" ASC
     LIMIT p_take + 1
  ),
  slice_totals AS (
    SELECT s.currency,
           pg_catalog.sum(s.given_cents)::bigint AS amount_cents,
           pg_catalog.count(DISTINCT s.gift_key) AS distinct_gift_count,
           pg_catalog.count(DISTINCT s.donor_id) AS distinct_donor_count
      FROM shown AS s
     GROUP BY s.currency
  ),
  organization AS (
    SELECT r.currency,
           pg_catalog.sum(r.designated_cents)::bigint AS designated_cents,
           pg_catalog.sum(r.fee_cover_cents)::bigint AS fee_cover_cents,
           pg_catalog.count(DISTINCT r.gift_key) AS gift_count
      FROM r
     GROUP BY r.currency
  ),
  unresolved AS (
    SELECT pg_catalog.count(DISTINCT u.group_id) AS references
      FROM r AS u
     WHERE u.counted
       AND NOT u.resolved
  )
  SELECT pg_catalog.jsonb_build_object(
           'slice', p_slice,
           'purpose', v_request.purpose,
           'from', p_from,
           'to_exclusive', p_to_exclusive,
           'rows', COALESCE((
             SELECT pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'group_id', CASE WHEN p.masked THEN NULL ELSE p.group_id END,
                        'currency', p.currency,
                        'label', CASE WHEN p.masked THEN NULL ELSE p.label END,
                        'status', CASE WHEN p.masked THEN NULL ELSE p.status END,
                        'fund_kind', p.fund_kind,
                        'restriction_class', p.restriction_class,
                        'resolved', p.resolved,
                        'amount_cents', p.given_cents,
                        'designated_cents', p.designated_cents,
                        'fee_cover_cents', p.fee_cover_cents,
                        'given_cents', p.given_cents,
                        'gift_count', p.gift_count,
                        'donor_count', p.donor_count,
                        'last_gift_at', pg_catalog.to_char(
                          p.last_gift_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
                        )
                      )
                      || CASE
                           WHEN v_export THEN pg_catalog.jsonb_build_object('identity_withheld', p.identity_withheld)
                           ELSE '{}'::jsonb
                         END
                      ORDER BY p.n
                    )
               FROM page AS p
              WHERE p.n <= p_take
           ), '[]'::jsonb),
           'next_key', (
             SELECT pg_catalog.jsonb_build_object(
                      'v', 1,
                      'tenant', v_tenant,
                      'slice', p_slice,
                      'currency', p.currency,
                      'amount', p.given_cents,
                      'group', p.sort_group
                    )::text
               FROM page AS p
              WHERE p.n = p_take
                AND EXISTS (SELECT 1 FROM page AS more WHERE more.n > p_take)
           ),
           'totals', pg_catalog.jsonb_build_object(
             'slice', COALESCE((
               SELECT pg_catalog.jsonb_agg(
                        pg_catalog.jsonb_build_object(
                          'currency', t.currency,
                          'amount_cents', t.amount_cents,
                          'distinct_gift_count', t.distinct_gift_count,
                          'distinct_donor_count', t.distinct_donor_count
                        )
                        ORDER BY t.currency COLLATE "C" ASC NULLS LAST
                      )
                 FROM slice_totals AS t
             ), '[]'::jsonb),
             'organization', COALESCE((
               SELECT pg_catalog.jsonb_agg(
                        pg_catalog.jsonb_build_object(
                          'currency', o.currency,
                          'designated_cents', o.designated_cents,
                          'fee_cover_cents', o.fee_cover_cents,
                          'given_cents', o.designated_cents + o.fee_cover_cents,
                          'gift_count', o.gift_count
                        )
                        ORDER BY o.currency COLLATE "C" ASC NULLS LAST
                      )
                 FROM organization AS o
             ), '[]'::jsonb)
           ),
           'completeness', (
             SELECT pg_catalog.jsonb_build_object(
                      'complete', u.references = 0,
                      'population_gift_count', (SELECT pg_catalog.count(DISTINCT r.gift_key) FROM r),
                      'unresolved_reference_count', u.references
                    )
               FROM unresolved AS u
           )
         ),
         (SELECT pg_catalog.count(*) FROM export_anonymity AS a WHERE NOT a.resolved)
    INTO v_result, v_unresolved_anonymity;

  IF v_export
     AND ((v_result #>> '{completeness,unresolved_reference_count}')::bigint > 0
          OR v_unresolved_anonymity > 0) THEN
    RAISE EXCEPTION 'report_reference_unresolved'
      USING ERRCODE = '55000';
  END IF;

  RETURN v_result;
END;
$function$;

ALTER FUNCTION public.staff_giving_report(text,date,date,jsonb,text,integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_giving_report(text,date,date,jsonb,text,integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.staff_giving_report(text,date,date,jsonb,text,integer) TO authenticated;

CREATE FUNCTION public.staff_giving_report_members(p_slice text, p_group_id text, p_currency text, p_from date, p_to_exclusive date, p_filters jsonb DEFAULT '{}'::jsonb, p_after_source text DEFAULT NULL::text, p_after_gift_id uuid DEFAULT NULL::uuid, p_take integer DEFAULT 1000)
 RETURNS TABLE(source text, gift_id uuid, donation_id uuid, canonical_date date, currency text, amount_cents bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
DECLARE
  v_tenant uuid;
  v_request record;
BEGIN
  v_tenant := authz.current_tenant_id();

  IF v_tenant IS NULL
     OR NOT COALESCE(authz.staff_read(), FALSE)
     OR NOT COALESCE(authz.assignment_holds('admin.reports.view'), FALSE)
     OR NOT COALESCE(authz.assignment_holds('admin.crm.manage'), FALSE)
     OR NOT COALESCE(authz.assignment_holds('admin.gifts.manage'), FALSE) THEN
    RAISE EXCEPTION 'Staff report and gift access is required.'
      USING ERRCODE = '42501';
  END IF;

  SELECT q.* INTO v_request
    FROM private.giving_report_request(p_slice, p_from, p_to_exclusive, p_filters, p_take) AS q;

  IF v_request.purpose = 'export' THEN
    RAISE EXCEPTION 'The members of a report row follow its view form.'
      USING ERRCODE = '22023';
  END IF;

  IF p_group_id IS NULL OR p_group_id = '' THEN
    RAISE EXCEPTION 'Name the report row whose gifts to read.'
      USING ERRCODE = '22023';
  END IF;

  IF (p_after_source IS NULL) <> (p_after_gift_id IS NULL)
     OR p_after_source NOT IN ('legacy', 'posted') THEN
    RAISE EXCEPTION 'Give both parts of the cursor, or neither.'
      USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT g.source,
         g.gift_id,
         g.donation_id,
         g.canonical_date,
         g.currency,
         pg_catalog.sum(
           g.designated_cents + CASE WHEN p_slice = 'donors' THEN g.fee_cover_cents ELSE 0 END
         )::bigint
    FROM private.giving_report_rows(
      v_tenant, p_slice, p_from, p_to_exclusive, v_request.search,
      v_request.organization_funds, v_request.finance_audience, v_request.sees_anonymous
    ) AS g
   WHERE g.in_slice
     AND g.matches
     AND g.group_id = p_group_id
     AND g.currency IS NOT DISTINCT FROM p_currency
     AND (p_after_source IS NULL
          OR (g.source COLLATE "C", g.gift_id) > (p_after_source COLLATE "C", p_after_gift_id))
   GROUP BY g.source, g.gift_id, g.donation_id, g.canonical_date, g.currency
   ORDER BY g.source COLLATE "C", g.gift_id
   LIMIT p_take;
END;
$function$;

ALTER FUNCTION public.staff_giving_report_members(text,text,text,date,date,jsonb,text,uuid,integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_giving_report_members(text,text,text,date,date,jsonb,text,uuid,integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.staff_giving_report_members(text,text,text,date,date,jsonb,text,uuid,integer) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
