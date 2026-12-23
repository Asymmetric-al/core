-- AL-2671: reads the staff giving report in one statement.
--
-- public.staff_giving_report_snapshot (new, SECURITY DEFINER, owner postgres,
-- empty search_path, EXECUTE for authenticated only) answers the Reports
-- screen, its CSV and the gifts behind an organization fund with one JSON
-- document. The organization and what the caller may see come from the
-- request's assignment, never from an argument.
--
-- It must stay STABLE. PostgreSQL runs every query inside a STABLE function
-- on the snapshot of the statement that called it, so every figure in the
-- document belongs to one moment of the ledger. A VOLATILE function would
-- take a new snapshot for each query inside it.
--
-- What it counts:
--   - the newest p_gift_limit gifts of the period, posted and legacy together,
--     by gift date. One gift more in the period makes the report incomplete;
--   - a posted gift nobody has corrected or refunded from its own lines, and
--     every other posted gift from private.posted_gift_current_lines, which
--     gives the same figures for the first kind and costs more to read;
--   - a legacy gift through private.staff_report_legacy_lines (new, SECURITY
--     INVOKER, owner postgres, EXECUTE for no API role), and only while no
--     posted gift carries it;
--   - money per currency. It never adds two currencies together.
--
-- For staff who are neither finance nor an administrator, an anonymous gift
-- keeps its money and its place in every count of gifts, and its giver is
-- neither named nor counted. The export withholds every gift of a donor who
-- prefers anonymity or has an anonymous legacy gift in the report.
--
-- Five rows of public.field_policies let the CSV carry the new `currency`
-- column in Mission Control and nowhere else, as for the report's other money
-- fields.
--
-- Expand only: two new functions and five new policy rows. public.staff_giving_report
-- and its family stay as they are. No table, index, policy or existing grant
-- changes.
--
-- Locks: creating a function locks no table. The INSERT writes five literal
-- rows to public.field_policies. lock_timeout = '5s' stops rather than queue
-- behind traffic.
--
-- Recovery.
--   Where a second run fails: CREATE FUNCTION private.staff_report_legacy_lines
--   (42723, function already exists with same argument types).
--   Read-only check, true only once this file has committed:
-- Check begins
-- SELECT pg_catalog.to_regprocedure('private.staff_report_legacy_lines(uuid,uuid[])') IS NOT NULL
--    AND pg_catalog.to_regprocedure('public.staff_giving_report_snapshot(text,date,date,jsonb,integer)') IS NOT NULL
--    AND (SELECT pg_catalog.count(*) = 5
--           FROM public.field_policies
--          WHERE record_type = 'crm_report_groups' AND field_key = 'currency' AND tenant_id IS NULL)
--     AS committed;
-- Check ends
--   Version: 20270348010000.
--
-- Down: rollback_20270348010000_al2671_staff_giving_report_snapshot.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- The current designation lines of these legacy gifts: the latest applied
-- correction of each field, then the refund, and only while the gift is
-- settled with money left. packages/api/src/shared/effective-legacy-gifts.ts
-- holds the same rule for one gift.
CREATE FUNCTION private.staff_report_legacy_lines(p_tenant uuid, p_ids uuid[])
RETURNS TABLE (
  donation_id uuid,
  donor_id uuid,
  is_anonymous boolean,
  currency text,
  fund_id uuid,
  missionary_id uuid,
  cents bigint
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_reference constant text := '^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$';
BEGIN
  -- An unreadable correction leaves the gift's money unknown, and the report
  -- must not show that as zero.
  IF EXISTS (
    SELECT 1
      FROM public.contribution_adjustments AS a
      CROSS JOIN LATERAL (
        SELECT CASE
                 WHEN pg_catalog.jsonb_typeof(a.effective_values -> 'designationLines') = 'array'
                   THEN a.effective_values -> 'designationLines'
                 ELSE '[]'::jsonb
               END AS lines
      ) AS d
     WHERE a.tenant_id = p_tenant
       AND a.donation_id = ANY (p_ids)
       AND a.status = 'applied'
       AND pg_catalog.jsonb_typeof(a.effective_values) = 'object'
       AND NOT (
         COALESCE(pg_catalog.jsonb_typeof(a.effective_values -> 'amountCents'), 'number') = 'number'
         AND COALESCE(pg_catalog.jsonb_typeof(a.effective_values -> 'paymentStatus'), 'string') = 'string'
         AND COALESCE(pg_catalog.jsonb_typeof(a.effective_values -> 'fundId'), 'null') IN ('null', 'string')
         AND COALESCE(a.effective_values ->> 'fundId', '') ~* v_reference
         AND COALESCE(pg_catalog.jsonb_typeof(a.effective_values -> 'missionaryId'), 'null') IN ('null', 'string')
         AND COALESCE(a.effective_values ->> 'missionaryId', '') ~* v_reference
         AND COALESCE(pg_catalog.jsonb_typeof(a.effective_values -> 'designationLines'), 'array') = 'array'
         AND NOT EXISTS (
           SELECT 1
             FROM pg_catalog.jsonb_array_elements(d.lines) AS line(value)
            WHERE pg_catalog.jsonb_typeof(line.value -> 'amountCents') IS DISTINCT FROM 'number'
               OR COALESCE(pg_catalog.jsonb_typeof(line.value -> 'fundId'), 'null') NOT IN ('null', 'string')
               OR COALESCE(line.value ->> 'fundId', '') !~* v_reference
               OR COALESCE(pg_catalog.jsonb_typeof(line.value -> 'missionaryId'), 'null') NOT IN ('null', 'string')
               OR COALESCE(line.value ->> 'missionaryId', '') !~* v_reference
         )
       )
  ) THEN
    RAISE EXCEPTION 'contribution_adjustment_invalid'
      USING ERRCODE = '55000';
  END IF;

  RETURN QUERY
  WITH latest AS (
    SELECT a.donation_id,
           (pg_catalog.array_agg(a.effective_values -> 'amountCents' ORDER BY a.created_at DESC, a.id DESC)
              FILTER (WHERE a.effective_values ? 'amountCents'))[1] AS amount_value,
           (pg_catalog.array_agg(a.effective_values -> 'fundId' ORDER BY a.created_at DESC, a.id DESC)
              FILTER (WHERE a.effective_values ? 'fundId'))[1] AS fund_value,
           (pg_catalog.array_agg(a.effective_values -> 'missionaryId' ORDER BY a.created_at DESC, a.id DESC)
              FILTER (WHERE a.effective_values ? 'missionaryId'))[1] AS missionary_value,
           (pg_catalog.array_agg(a.effective_values -> 'paymentStatus' ORDER BY a.created_at DESC, a.id DESC)
              FILTER (WHERE a.effective_values ? 'paymentStatus'))[1] AS status_value,
           (pg_catalog.array_agg(a.effective_values -> 'currency' ORDER BY a.created_at DESC, a.id DESC)
              FILTER (WHERE a.effective_values ? 'currency'))[1] AS currency_value,
           (pg_catalog.array_agg(a.effective_values -> 'designationLines' ORDER BY a.created_at DESC, a.id DESC)
              FILTER (WHERE a.effective_values ? 'designationLines'))[1] AS lines_value
      FROM public.contribution_adjustments AS a
     WHERE a.tenant_id = p_tenant
       AND a.donation_id = ANY (p_ids)
       AND a.status = 'applied'
       AND pg_catalog.jsonb_typeof(a.effective_values) = 'object'
     GROUP BY a.donation_id
  ),
  effective AS (
    SELECT d.id, d.donor_id, COALESCE(d.is_anonymous, FALSE) AS is_anonymous,
           GREATEST(
             0,
             CASE
               WHEN l.amount_value IS NULL THEN COALESCE(d.amount, 0)
               ELSE pg_catalog.round((l.amount_value #>> '{}')::numeric)
             END - GREATEST(0, COALESCE(d.refund_amount, 0))
           )::bigint AS net,
           CASE WHEN l.fund_value IS NULL THEN d.fund_id
                ELSE NULLIF(l.fund_value #>> '{}', '')::uuid END AS fund_id,
           CASE WHEN l.missionary_value IS NULL THEN d.missionary_id
                ELSE NULLIF(l.missionary_value #>> '{}', '')::uuid END AS missionary_id,
           CASE WHEN l.status_value IS NULL THEN d.status
                ELSE l.status_value #>> '{}' END AS status,
           CASE WHEN l.currency_value IS NULL THEN d.currency
                WHEN pg_catalog.jsonb_typeof(l.currency_value) = 'string' THEN l.currency_value #>> '{}'
           END AS currency,
           CASE WHEN pg_catalog.jsonb_array_length(l.lines_value) > 0 THEN l.lines_value END AS lines
      FROM public.donations AS d
      LEFT JOIN latest AS l ON l.donation_id = d.id
     WHERE d.tenant_id = p_tenant
       AND d.id = ANY (p_ids)
  ),
  settled AS MATERIALIZED (
    SELECT e.*
      FROM effective AS e
     WHERE e.net > 0
       AND pg_catalog.lower(pg_catalog.btrim(e.status)) IN ('completed', 'succeeded', 'success')
  )
  SELECT s.id, s.donor_id, s.is_anonymous, s.currency, s.fund_id, s.missionary_id, s.net
    FROM settled AS s
   WHERE s.lines IS NULL
  UNION ALL
  SELECT s.id, s.donor_id, s.is_anonymous, s.currency,
         NULLIF(line.value ->> 'fundId', '')::uuid,
         NULLIF(line.value ->> 'missionaryId', '')::uuid,
         private.legacy_split_share(
           s.net,
           weights.weights,
           ARRAY(
             SELECT n.i = line.ord
               FROM pg_catalog.generate_series(1, pg_catalog.cardinality(weights.weights)) AS n(i)
              ORDER BY n.i
           )
         )
    FROM settled AS s
    CROSS JOIN LATERAL (
      SELECT pg_catalog.array_agg(GREATEST(0, (w.value ->> 'amountCents')::numeric) ORDER BY w.ord) AS weights
        FROM pg_catalog.jsonb_array_elements(s.lines) WITH ORDINALITY AS w(value, ord)
    ) AS weights
    CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(s.lines) WITH ORDINALITY AS line(value, ord)
   WHERE s.lines IS NOT NULL;
END;
$function$;

ALTER FUNCTION private.staff_report_legacy_lines(uuid, uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.staff_report_legacy_lines(uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION public.staff_giving_report_snapshot(
  p_slice text,
  p_from date DEFAULT NULL,
  p_to_exclusive date DEFAULT NULL,
  p_filters jsonb DEFAULT '{}'::jsonb,
  p_gift_limit integer DEFAULT 50000
)
RETURNS json
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
AS $function$
DECLARE
  -- Stands for "no fund, no missionary, no donor named" so groups join by equality.
  v_none constant uuid := '00000000-0000-0000-0000-000000000000';
  -- The donors a screen lists. The export lists all of them.
  v_row_limit constant integer := 1000;
  v_tenant uuid := authz.current_tenant_id();
  v_filters jsonb := COALESCE(p_filters, '{}'::jsonb);
  v_purpose text;
  v_search text;
  v_organization_funds boolean;
  v_fund uuid;
  v_sees_givers boolean;
  v_result json;
  v_unresolved bigint;
BEGIN
  IF v_tenant IS NULL
     OR authz.staff_read() IS NOT TRUE
     OR authz.assignment_holds('admin.reports.view') IS NOT TRUE
     OR authz.assignment_holds('admin.crm.manage') IS NOT TRUE THEN
    RAISE EXCEPTION 'Staff report access is required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_slice IS NULL OR p_slice NOT IN ('funds', 'missionaries', 'donors') THEN
    RAISE EXCEPTION 'Choose the funds, missionaries or donors report.'
      USING ERRCODE = '22023';
  END IF;

  IF p_gift_limit IS NULL OR p_gift_limit NOT BETWEEN 1 AND 200000 THEN
    RAISE EXCEPTION 'p_gift_limit must be between 1 and 200000.'
      USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.jsonb_typeof(v_filters) <> 'object'
     OR EXISTS (
       SELECT 1
         FROM pg_catalog.jsonb_each(v_filters) AS f(name, value)
        WHERE f.name NOT IN ('search', 'fundKind', 'purpose', 'fundId')
           OR pg_catalog.jsonb_typeof(f.value) NOT IN ('null', 'string')
     ) THEN
    RAISE EXCEPTION 'The filters accept search, fundKind, purpose and fundId as text only.'
      USING ERRCODE = '22023';
  END IF;

  v_purpose := COALESCE(v_filters ->> 'purpose', 'view');
  v_search := pg_catalog.lower(NULLIF(v_filters ->> 'search', ''));
  v_organization_funds := v_filters ->> 'fundKind' IS NOT NULL;

  IF v_purpose NOT IN ('view', 'export', 'members')
     OR COALESCE(v_filters ->> 'fundKind', 'organization') <> 'organization'
     OR NOT pg_catalog.pg_input_is_valid(COALESCE(v_filters ->> 'fundId', v_none::text), 'uuid')
     OR (p_slice <> 'funds'
         AND (v_organization_funds OR v_purpose = 'members' OR v_filters ->> 'fundId' IS NOT NULL)) THEN
    RAISE EXCEPTION 'purpose accepts view, export or members; fundKind, fundId and members belong to the funds report.'
      USING ERRCODE = '22023';
  END IF;

  v_fund := (v_filters ->> 'fundId')::uuid;

  IF v_purpose = 'members' AND authz.assignment_holds('admin.gifts.manage') IS NOT TRUE THEN
    RAISE EXCEPTION 'Gift management access is required.'
      USING ERRCODE = '42501';
  END IF;

  v_sees_givers := authz.assignment_is('staff', ARRAY['finance']::authz.staff_role[]) IS TRUE
    OR authz.assignment_is_tenant_admin() IS TRUE;

  WITH legacy_heads AS MATERIALIZED (
    SELECT d.id, d.gift_date AS day
      FROM public.donations AS d
     WHERE d.tenant_id = v_tenant
       AND d.intake_format <> 'line_based'
       AND (p_from IS NULL OR d.gift_date >= p_from)
       AND (p_to_exclusive IS NULL OR d.gift_date < p_to_exclusive)
       AND NOT EXISTS (
         SELECT 1
           FROM public.posted_gifts AS linked
          WHERE linked.tenant_id = v_tenant
            AND linked.donation_id = d.id
       )
     ORDER BY d.gift_date DESC, d.id DESC
     LIMIT p_gift_limit + 1
  ),
  posted_heads AS MATERIALIZED (
    SELECT g.id, g.gift_date AS day, g.donor_id, g.donation_id, g.currency, g.is_anonymous
      FROM public.posted_gifts AS g
     WHERE g.tenant_id = v_tenant
       AND (p_from IS NULL OR g.gift_date >= p_from)
       AND (p_to_exclusive IS NULL OR g.gift_date < p_to_exclusive)
     ORDER BY g.gift_date DESC, g.id DESC
     LIMIT p_gift_limit + 1
  ),
  candidates AS (
    SELECT FALSE AS posted, h.id, h.day FROM legacy_heads AS h
    UNION ALL
    SELECT TRUE, h.id, h.day FROM posted_heads AS h
  ),
  picked AS MATERIALIZED (
    SELECT c.posted, c.id, c.day,
           pg_catalog.row_number() OVER (ORDER BY c.day DESC, c.posted, c.id DESC) AS gift_no
      FROM candidates AS c
     ORDER BY c.day DESC, c.posted, c.id DESC
     LIMIT p_gift_limit
  ),
  posted AS MATERIALIZED (
    SELECT k.gift_no, h.*,
           EXISTS (
             SELECT 1
               FROM public.posted_gift_entries AS e
              WHERE e.tenant_id = v_tenant
                AND e.posted_gift_id = h.id
           ) OR EXISTS (
             SELECT 1
               FROM public.posted_gift_successors AS s
              WHERE s.tenant_id = v_tenant
                AND s.posted_gift_id = h.id
           ) AS touched
      FROM picked AS k
      JOIN posted_heads AS h ON h.id = k.id
     WHERE k.posted
     -- The order of the index that holds the lines, so it is read once through.
     ORDER BY h.id
  ),
  lines AS MATERIALIZED (
    SELECT h.gift_no, TRUE AS posted, h.day, h.donor_id, h.is_anonymous, h.currency, l.fund_id,
           COALESCE(l.missionary_id, f.missionary_id) AS missionary_id, l.amount AS cents
      FROM posted AS h
      JOIN public.posted_gift_lines AS l
        ON l.tenant_id = v_tenant
       AND l.posted_gift_id = h.id
       AND NOT l.is_fee_cover
      LEFT JOIN public.funds AS f
        ON f.tenant_id = v_tenant
       AND f.id = l.fund_id
     WHERE NOT h.touched
    UNION ALL
    SELECT h.gift_no, TRUE, h.day, h.donor_id, COALESCE(v.is_anonymous, TRUE), h.currency, v.fund_id,
           v.missionary_id, v.effective_amount_cents
      FROM posted AS h
      CROSS JOIN LATERAL (
        SELECT cur.fund_id, cur.missionary_id, cur.effective_amount_cents, cur.is_anonymous
          FROM private.posted_gift_current_lines AS cur
         WHERE cur.tenant_id = v_tenant
           AND cur.posted_gift_id = h.id
        OFFSET 0
      ) AS v
     WHERE h.touched
       AND v.effective_amount_cents > 0
    UNION ALL
    SELECT k.gift_no, FALSE, k.day, g.donor_id, g.is_anonymous, g.currency, g.fund_id, g.missionary_id, g.cents
      FROM private.staff_report_legacy_lines(
             v_tenant,
             ARRAY(SELECT p.id FROM picked AS p WHERE NOT p.posted)
           ) AS g
      JOIN picked AS k ON NOT k.posted AND k.id = g.donation_id
     WHERE g.cents > 0
  ),
  -- Read for the donors report only.
  givers AS MATERIALIZED (
    SELECT x.donor_id,
           d.id IS NOT NULL AS resolved,
           COALESCE(d.name, d.organization, 'Unnamed donor') AS label,
           d.status,
           x.anonymous_gift,
           x.anonymous_legacy_gift,
           COALESCE(d.giving_preferences -> 'defaultAnonymousToPublic' = 'true'::jsonb, FALSE)
             OR COALESCE(d.giving_preferences -> 'defaultAnonymousToRecipient' = 'true'::jsonb, FALSE)
             AS prefers_anonymity
      FROM (
        SELECT l.donor_id,
               pg_catalog.bool_or(l.is_anonymous) AS anonymous_gift,
               pg_catalog.bool_or(l.is_anonymous AND NOT l.posted) AS anonymous_legacy_gift
          FROM lines AS l
         WHERE p_slice = 'donors'
           AND l.donor_id IS NOT NULL
         GROUP BY l.donor_id
      ) AS x
      LEFT JOIN public.donors AS d
        ON d.tenant_id = v_tenant
       AND d.id = x.donor_id
  ),
  targeted AS (
    SELECT l.gift_no, l.day, l.cents, m.code AS currency,
           CASE p_slice
             WHEN 'funds' THEN l.fund_id
             WHEN 'missionaries' THEN l.missionary_id
             ELSE seen.donor_id
           END AS target_id,
           seen.donor_id
      FROM lines AS l
      LEFT JOIN public.currency_metadata AS m
        ON m.code = pg_catalog.lower(pg_catalog.btrim(l.currency))
      LEFT JOIN givers AS g
        ON g.donor_id = l.donor_id
      CROSS JOIN LATERAL (
        SELECT CASE
                 WHEN v_sees_givers THEN l.donor_id
                 WHEN l.posted AND l.is_anonymous THEN NULL
                 WHEN p_slice <> 'donors' THEN l.donor_id
                 WHEN v_purpose = 'export' AND (g.prefers_anonymity OR g.anonymous_legacy_gift) THEN NULL
                 WHEN NOT l.posted AND (g.prefers_anonymity OR l.is_anonymous) THEN NULL
                 ELSE l.donor_id
               END AS donor_id
      ) AS seen
  ),
  gift_targets AS MATERIALIZED (
    SELECT COALESCE(t.target_id, v_none) AS target_id, t.gift_no, t.currency, t.donor_id, t.day,
           pg_catalog.sum(t.cents)::bigint AS cents
      FROM targeted AS t
     GROUP BY 1, 2, 3, 4, 5
  ),
  by_currency AS MATERIALIZED (
    -- A gift has one currency, so the gifts of a group's currencies add up. Its
    -- donors do not: one person may give in two.
    SELECT t.target_id, t.currency, pg_catalog.sum(t.cents)::bigint AS cents,
           pg_catalog.count(*) AS gifts, pg_catalog.count(DISTINCT t.donor_id) AS donors,
           pg_catalog.max(t.day) AS last_day
      FROM gift_targets AS t
     GROUP BY t.target_id, t.currency
  ),
  by_target AS (
    SELECT c.target_id,
           pg_catalog.sum(c.gifts)::bigint AS gifts,
           pg_catalog.max(c.last_day) AS last_day,
           -- One known currency, or NULL: nothing here may be added up.
           CASE WHEN pg_catalog.count(*) = 1 THEN pg_catalog.max(c.currency) END AS currency,
           CASE WHEN pg_catalog.count(*) = 1 THEN pg_catalog.max(c.cents) END AS cents,
           pg_catalog.json_agg(
             pg_catalog.json_build_object(
               'currency', c.currency,
               'amount_cents', c.cents,
               'gift_count', c.gifts,
               'donor_count', c.donors,
               'last_gift_date', c.last_day
             )
             ORDER BY c.currency
           ) AS amounts
      FROM by_currency AS c
     GROUP BY c.target_id
  ),
  donors_by_target AS (
    SELECT t.target_id, pg_catalog.count(DISTINCT t.donor_id) AS donors
      FROM gift_targets AS t
     GROUP BY t.target_id
  ),
  groups AS MATERIALIZED (
    SELECT b.*, c.donors,
           CASE p_slice
             WHEN 'funds' THEN
               CASE WHEN b.target_id = v_none THEN 'Unassigned fund'
                    ELSE COALESCE(f.name, 'Unnamed fund') END
             WHEN 'missionaries' THEN
               CASE WHEN b.target_id = v_none THEN 'Unassigned missionary'
                    WHEN p.id IS NULL THEN 'Unnamed missionary'
                    WHEN p.security_level IN ('standard', 'sensitive')
                      THEN COALESCE(NULLIF(pg_catalog.btrim(p.display_name), ''), 'Name not set')
                    ELSE COALESCE(private.worker_public_name_for(v_tenant, b.target_id), 'Name withheld') END
             ELSE COALESCE(g.label, 'Anonymous donor')
           END AS label,
           b.target_id = v_none OR f.id IS NOT NULL OR p.id IS NOT NULL OR COALESCE(g.resolved, FALSE) AS resolved,
           g.status,
           COALESCE(g.anonymous_gift OR g.prefers_anonymity, FALSE) AS anonymous,
           COALESCE(f.fund_kind = 'organization' AND f.system_purpose IS NULL, FALSE) AS organization_fund,
           f.restriction_class
      FROM by_target AS b
      JOIN donors_by_target AS c ON c.target_id = b.target_id
      LEFT JOIN public.funds AS f
        ON p_slice = 'funds'
       AND f.tenant_id = v_tenant
       AND f.id = b.target_id
      LEFT JOIN public.missionaries AS w
        ON p_slice = 'missionaries'
       AND w.tenant_id = v_tenant
       AND w.id = b.target_id
      LEFT JOIN public.parties AS p
        ON p.tenant_id = v_tenant
       AND p.id = w.party_id
      LEFT JOIN givers AS g
        ON g.donor_id = b.target_id
  ),
  matching AS MATERIALIZED (
    SELECT g.*,
           -- The largest of each currency come first when a list is cut.
           pg_catalog.row_number() OVER (PARTITION BY g.currency ORDER BY g.cents DESC NULLS LAST, g.target_id)
             AS place
      FROM groups AS g
     WHERE (NOT v_organization_funds OR g.organization_fund)
       AND (v_fund IS NULL OR g.target_id = v_fund)
       -- The donors export searches the names it writes, after masking them.
       AND (v_search IS NULL
            OR (p_slice = 'donors' AND v_purpose = 'export')
            OR pg_catalog.strpos(pg_catalog.lower(g.label), v_search) > 0)
  ),
  listed AS (
    SELECT m.*
      FROM matching AS m
     ORDER BY m.place, m.currency, m.target_id
     LIMIT CASE WHEN p_slice = 'donors' AND v_purpose = 'view' THEN v_row_limit END
  ),
  matching_gifts AS (
    SELECT t.gift_no, t.donor_id
      FROM gift_targets AS t
      JOIN matching AS m ON m.target_id = t.target_id
  ),
  unresolved AS MATERIALIZED (
    SELECT pg_catalog.count(*) AS references_count
      FROM groups AS g
     WHERE NOT g.resolved
  )
  SELECT pg_catalog.json_build_object(
           'slice', p_slice,
           'purpose', v_purpose,
           'completeness', pg_catalog.json_build_object(
             'gift_limit', p_gift_limit,
             'included_gift_count', (SELECT pg_catalog.count(*) FROM picked),
             'within_limit', (SELECT pg_catalog.count(*) FROM candidates) <= p_gift_limit,
             'unresolved_reference_count', (SELECT u.references_count FROM unresolved AS u)
           ),
           'totals', (
             SELECT pg_catalog.json_build_object(
                      'gift_count', pg_catalog.count(DISTINCT x.gift_no),
                      'donor_count', pg_catalog.count(DISTINCT x.donor_id),
                      'row_count', (SELECT pg_catalog.count(*) FROM matching),
                      'amounts', COALESCE(
                        (SELECT pg_catalog.json_agg(
                                  pg_catalog.json_build_object('currency', a.currency, 'amount_cents', a.cents)
                                  ORDER BY a.currency)
                           FROM (SELECT c.currency, pg_catalog.sum(c.cents)::bigint AS cents
                                   FROM by_currency AS c
                                   JOIN matching AS m ON m.target_id = c.target_id
                                  GROUP BY c.currency) AS a),
                        '[]'::json)
                    )
               FROM matching_gifts AS x
           ),
           'rows', COALESCE(
             (SELECT pg_catalog.json_agg(
                       pg_catalog.json_build_object(
                         'id', CASE WHEN r.target_id = v_none THEN 'unassigned' ELSE r.target_id::text END,
                         'label', r.label,
                         'status', r.status,
                         'amounts', r.amounts,
                         'gift_count', r.gifts,
                         'donor_count', r.donors,
                         'last_gift_date', r.last_day,
                         'anonymous', v_purpose = 'export' AND v_sees_givers AND r.anonymous,
                         'fund_kind', CASE WHEN r.organization_fund THEN 'organization' END,
                         'restriction_class', CASE WHEN r.organization_fund THEN r.restriction_class END
                       )
                       ORDER BY r.currency, r.cents DESC NULLS LAST, r.target_id)
                FROM listed AS r),
             '[]'::json),
           'members', CASE WHEN v_purpose = 'members' THEN (
             SELECT pg_catalog.json_build_object(
                      'donation_ids', COALESCE(
                        pg_catalog.json_agg(o.donation_id ORDER BY o.donation_id)
                          FILTER (WHERE o.donation_id IS NOT NULL),
                        '[]'::json),
                      'gifts_without_donation', pg_catalog.count(*) FILTER (WHERE o.donation_id IS NULL)
                    )
               FROM (SELECT DISTINCT k.gift_no,
                            CASE WHEN k.posted THEN h.donation_id ELSE k.id END AS donation_id
                       FROM matching_gifts AS x
                       JOIN picked AS k ON k.gift_no = x.gift_no
                       LEFT JOIN posted AS h ON h.gift_no = k.gift_no) AS o
           ) END
         ),
         (SELECT u.references_count FROM unresolved AS u)
    INTO v_result, v_unresolved;

  IF v_purpose = 'export' AND v_unresolved > 0 THEN
    RAISE EXCEPTION 'report_reference_unresolved'
      USING ERRCODE = '55000';
  END IF;

  RETURN v_result;
END;
$function$;

ALTER FUNCTION public.staff_giving_report_snapshot(text, date, date, jsonb, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_giving_report_snapshot(text, date, date, jsonb, integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.staff_giving_report_snapshot(text, date, date, jsonb, integer) TO authenticated;

INSERT INTO public.field_policies
  (record_type, field_key, surface, tenant_id, visible, editable, exportable, sensitivity_category)
VALUES
  ('crm_report_groups', 'currency', 'mission_control', NULL, TRUE, FALSE, TRUE, 'financial'),
  ('crm_report_groups', 'currency', 'donor', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('crm_report_groups', 'currency', 'missionary', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('crm_report_groups', 'currency', 'public', NULL, FALSE, FALSE, FALSE, 'financial'),
  ('crm_report_groups', 'currency', 'export', NULL, FALSE, FALSE, FALSE, 'financial')
ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';
COMMIT;
