-- AL-2681 / AL-2671. One database aggregate for the staff giving reports by
-- fund, missionary and donor: rows, totals and completeness come from one
-- statement over one filtered population, so no figure is a prefix of a
-- capped read and no figure adds two currencies.
--
-- The population is every counted designation line of the period. A legacy
-- gift counts once its latest applied corrections leave it settled with a
-- positive net, split over its effective designation lines; a legacy gift
-- that a posted gift records is left out, so the posting counts once. A
-- posted gift contributes its effective designated lines and, on its lowest
-- line, its fee cover once. Fund and missionary figures are designated money;
-- donor and organization giving adds the fee cover the donor paid.
--
-- Expand-only: three new functions, no table, index, row or grant change on
-- an existing object.
--
-- Down drops the three functions.
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- SET LOCAL statement_timeout = '30s';
--
-- DROP FUNCTION public.staff_giving_report(text, date, date, jsonb, text, integer);
-- DROP FUNCTION private.giving_report_rows(uuid, text, date, date, text, boolean, boolean, boolean);
-- DROP FUNCTION private.giving_report_population(uuid, date, date);
--
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- One row per counted designation line of one organization's period, dated
-- by gift date, or by the UTC date of creation for a legacy gift without one.
-- The period is half-open; a NULL bound is open. donor_id is the stored
-- donor: callers mask it.
CREATE FUNCTION private.giving_report_population(
  p_tenant uuid,
  p_from date,
  p_to_exclusive date
)
RETURNS TABLE(
  source text,
  gift_id uuid,
  donation_id uuid,
  donor_id uuid,
  gift_anonymous boolean,
  donor_prefers_anonymous boolean,
  canonical_date date,
  last_gift_at timestamptz,
  currency text,
  fund_id uuid,
  missionary_id uuid,
  line_number integer,
  designated_cents bigint,
  fee_cover_cents bigint
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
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

ALTER FUNCTION private.giving_report_population(uuid, date, date) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.giving_report_population(uuid, date, date)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- The population of one slice, masked for the caller, grouped by target and
-- labelled. Every population row comes back: counted marks the rows the
-- slice counts, in_slice those it keeps after the organization-fund filter,
-- and matches those its search keeps, so the organization totals, the slice
-- and its completeness read one population. donor_id is the
-- donor the caller may see. Legacy and posted rows keep their own rules: a
-- posted donor is withheld unless the gift is named or the caller sees
-- anonymous donors (finance staff or a tenant administrator); on the donor
-- slice a donor is also withheld from a caller outside finance when the
-- legacy gift is anonymous or the donor prefers anonymity, or when the posted
-- gift is not named.
CREATE FUNCTION private.giving_report_rows(
  p_tenant uuid,
  p_slice text,
  p_from date,
  p_to_exclusive date,
  p_search text,
  p_organization_funds boolean,
  p_finance_audience boolean,
  p_sees_anonymous boolean
)
RETURNS TABLE(
  source text,
  gift_id uuid,
  donation_id uuid,
  donor_id uuid,
  group_id text,
  currency text,
  label text,
  status text,
  fund_kind text,
  restriction_class text,
  resolved boolean,
  counted boolean,
  in_slice boolean,
  matches boolean,
  designated_cents bigint,
  fee_cover_cents bigint,
  canonical_date date,
  last_gift_at timestamptz
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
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

ALTER FUNCTION private.giving_report_rows(uuid, text, date, date, text, boolean, boolean, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.giving_report_rows(uuid, text, date, date, text, boolean, boolean, boolean)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- The staff giving report for the caller's organization: one page of groups
-- by (group, currency), the slice and organization totals per currency, and
-- the completeness of the whole period, read in one statement.
CREATE FUNCTION public.staff_giving_report(
  p_slice text,
  p_from date,
  p_to_exclusive date,
  p_filters jsonb DEFAULT '{}'::jsonb,
  p_after_key text DEFAULT NULL::text,
  p_take integer DEFAULT 100
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
AS $function$
DECLARE
  v_tenant uuid;
  v_finance boolean;
  v_sees_anonymous boolean;
  v_filters jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_search text;
  v_organization_funds boolean := FALSE;
  v_purpose text := 'view';
  v_key jsonb;
  v_has_key boolean := FALSE;
  v_key_currency text;
  v_key_amount bigint;
  v_key_group text;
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

  IF pg_catalog.jsonb_typeof(v_filters) <> 'object'
     OR EXISTS (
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

  v_search := NULLIF(v_filters ->> 'search', '');

  IF COALESCE(pg_catalog.jsonb_typeof(v_filters -> 'fundKind'), 'null') <> 'null' THEN
    IF p_slice <> 'funds' OR v_filters -> 'fundKind' <> '"organization"'::jsonb THEN
      RAISE EXCEPTION 'fundKind accepts organization on the funds report only.'
        USING ERRCODE = '22023';
    END IF;

    v_organization_funds := TRUE;
  END IF;

  IF COALESCE(pg_catalog.jsonb_typeof(v_filters -> 'purpose'), 'null') <> 'null' THEN
    IF v_filters -> 'purpose' NOT IN ('"view"'::jsonb, '"export"'::jsonb) THEN
      RAISE EXCEPTION 'purpose accepts view or export.'
        USING ERRCODE = '22023';
    END IF;

    v_purpose := v_filters ->> 'purpose';
  END IF;

  IF v_purpose = 'export' THEN
    RAISE EXCEPTION 'The export form of this report is not available yet.'
      USING ERRCODE = '0A000';
  END IF;

  IF p_after_key IS NOT NULL THEN
    IF NOT pg_catalog.pg_input_is_valid(p_after_key, 'jsonb') THEN
      RAISE EXCEPTION 'p_after_key is not a key of this report.'
        USING ERRCODE = '22023';
    END IF;

    v_key := p_after_key::jsonb;

    IF pg_catalog.jsonb_typeof(v_key) <> 'object'
       OR (SELECT pg_catalog.array_agg(k.name ORDER BY k.name) FROM pg_catalog.jsonb_object_keys(v_key) AS k(name))
          <> ARRAY['amount', 'currency', 'group', 'slice', 'tenant', 'v']
       OR v_key -> 'v' <> '1'::jsonb
       OR v_key -> 'tenant' <> pg_catalog.to_jsonb(v_tenant::text)
       OR v_key -> 'slice' <> pg_catalog.to_jsonb(p_slice)
       OR pg_catalog.jsonb_typeof(v_key -> 'currency') NOT IN ('null', 'string')
       OR pg_catalog.jsonb_typeof(v_key -> 'amount') <> 'number'
       OR (v_key ->> 'amount') !~ '^[0-9]{1,18}$'
       OR pg_catalog.jsonb_typeof(v_key -> 'group') <> 'string'
       OR (v_key ->> 'group') = '' THEN
      RAISE EXCEPTION 'p_after_key is not a key of this report.'
        USING ERRCODE = '22023';
    END IF;

    v_has_key := TRUE;
    v_key_currency := v_key ->> 'currency';
    v_key_amount := (v_key ->> 'amount')::bigint;
    v_key_group := v_key ->> 'group';
  END IF;

  v_finance :=
    COALESCE(authz.assignment_is('staff'::authz.membership_role, ARRAY['finance']::authz.staff_role[]), FALSE)
    OR COALESCE(authz.assignment_holds('contributions.manage_settings'), FALSE);

  v_sees_anonymous :=
    COALESCE(authz.assignment_is('staff'::authz.membership_role, ARRAY['finance']::authz.staff_role[]), FALSE)
    OR COALESCE(authz.assignment_is_tenant_admin(), FALSE);

  WITH r AS MATERIALIZED (
    SELECT g.*, g.source || ':' || g.gift_id::text AS gift_key
      FROM private.giving_report_rows(
        v_tenant, p_slice, p_from, p_to_exclusive, v_search,
        v_organization_funds, v_finance, v_sees_anonymous
      ) AS g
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
  after_key AS (
    SELECT g.*
      FROM groups AS g
     WHERE NOT v_has_key
        OR (v_key_currency IS NOT NULL
            AND (g.currency IS NULL OR g.currency COLLATE "C" > v_key_currency COLLATE "C"))
        OR (g.currency IS NOT DISTINCT FROM v_key_currency
            AND (g.given_cents < v_key_amount
                 OR (g.given_cents = v_key_amount AND g.group_id COLLATE "C" > v_key_group COLLATE "C")))
  ),
  page AS (
    SELECT a.*,
           pg_catalog.row_number() OVER (
             ORDER BY a.currency COLLATE "C" ASC NULLS LAST, a.given_cents DESC, a.group_id COLLATE "C" ASC
           ) AS n
      FROM after_key AS a
     ORDER BY a.currency COLLATE "C" ASC NULLS LAST, a.given_cents DESC, a.group_id COLLATE "C" ASC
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
           'purpose', v_purpose,
           'from', p_from,
           'to_exclusive', p_to_exclusive,
           'rows', COALESCE((
             SELECT pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'group_id', p.group_id,
                        'currency', p.currency,
                        'label', p.label,
                        'status', p.status,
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
                      'group', p.group_id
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
         )
    INTO v_result;

  RETURN v_result;
END;
$function$;

ALTER FUNCTION public.staff_giving_report(text, date, date, jsonb, text, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_giving_report(text, date, date, jsonb, text, integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.staff_giving_report(text, date, date, jsonb, text, integer) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
