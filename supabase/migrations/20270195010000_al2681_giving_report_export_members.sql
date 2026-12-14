-- EXPAND-EXCEPTION: the REVOKE on public.staff_giving_report restates 20270189010000, which never granted EXECUTE to service_role, so it removes nothing issue=AL-2681
-- AL-2681 / AL-2671. The export form of the staff giving report, and the
-- gifts behind one report row.
--
-- public.staff_giving_report keeps its signature and its view answers. Its
-- export form keeps each donor its own row, marks a donor row whose identity
-- is withheld, ignores the donor search and fails on any unresolved
-- reference; for a caller outside finance a withheld row carries no donor id,
-- label or status. A page key that is an object with other keys, an empty
-- object included, is now refused. public.staff_giving_report_members returns
-- the gifts one row counts, from the same population and filter step, for a
-- staff member who manages gifts. Both read their filters and donor audiences
-- from private.giving_report_request, so a row and its members agree.
--
-- Expand-only: one function replaced with the same signature, marks, owner
-- and grant; two new functions; no table, index, row or other grant change.
--
-- Down drops the two new functions and restores public.staff_giving_report
-- as 20270189010000 created it.
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- SET LOCAL statement_timeout = '30s';
--
-- DROP FUNCTION public.staff_giving_report_members(text, text, text, date, date, jsonb, text, uuid, integer);
--
-- CREATE OR REPLACE FUNCTION public.staff_giving_report(
--   p_slice text,
--   p_from date,
--   p_to_exclusive date,
--   p_filters jsonb DEFAULT '{}'::jsonb,
--   p_after_key text DEFAULT NULL::text,
--   p_take integer DEFAULT 100
-- )
-- RETURNS jsonb
-- LANGUAGE plpgsql
-- STABLE
-- PARALLEL UNSAFE
-- SECURITY DEFINER
-- SET search_path = ''
-- SET plan_cache_mode = force_custom_plan
-- AS $function$
-- DECLARE
--   v_tenant uuid;
--   v_finance boolean;
--   v_sees_anonymous boolean;
--   v_filters jsonb := COALESCE(p_filters, '{}'::jsonb);
--   v_search text;
--   v_organization_funds boolean := FALSE;
--   v_purpose text := 'view';
--   v_key jsonb;
--   v_has_key boolean := FALSE;
--   v_key_currency text;
--   v_key_amount bigint;
--   v_key_group text;
--   v_result jsonb;
-- BEGIN
--   v_tenant := authz.current_tenant_id();
--
--   IF v_tenant IS NULL
--      OR NOT COALESCE(authz.staff_read(), FALSE)
--      OR NOT COALESCE(authz.assignment_holds('admin.reports.view'), FALSE)
--      OR NOT COALESCE(authz.assignment_holds('admin.crm.manage'), FALSE) THEN
--     RAISE EXCEPTION 'Staff report access is required.'
--       USING ERRCODE = '42501';
--   END IF;
--
--   IF p_slice IS NULL OR p_slice NOT IN ('funds', 'missionaries', 'donors') THEN
--     RAISE EXCEPTION 'Choose the funds, missionaries or donors report.'
--       USING ERRCODE = '22023';
--   END IF;
--
--   IF p_from IS NOT NULL AND p_to_exclusive IS NOT NULL AND p_from >= p_to_exclusive THEN
--     RAISE EXCEPTION 'The period must start before it ends.'
--       USING ERRCODE = '22023';
--   END IF;
--
--   IF p_take IS NULL OR p_take < 1 OR p_take > 1000 THEN
--     RAISE EXCEPTION 'p_take must be between 1 and 1000.'
--       USING ERRCODE = '22023';
--   END IF;
--
--   IF pg_catalog.jsonb_typeof(v_filters) <> 'object'
--      OR EXISTS (
--        SELECT 1
--          FROM pg_catalog.jsonb_object_keys(v_filters) AS k(name)
--         WHERE k.name NOT IN ('search', 'fundKind', 'purpose')
--      ) THEN
--     RAISE EXCEPTION 'The filters accept search, fundKind and purpose only.'
--       USING ERRCODE = '22023';
--   END IF;
--
--   IF COALESCE(pg_catalog.jsonb_typeof(v_filters -> 'search'), 'null') NOT IN ('null', 'string') THEN
--     RAISE EXCEPTION 'search must be text.'
--       USING ERRCODE = '22023';
--   END IF;
--
--   v_search := NULLIF(v_filters ->> 'search', '');
--
--   IF COALESCE(pg_catalog.jsonb_typeof(v_filters -> 'fundKind'), 'null') <> 'null' THEN
--     IF p_slice <> 'funds' OR v_filters -> 'fundKind' <> '"organization"'::jsonb THEN
--       RAISE EXCEPTION 'fundKind accepts organization on the funds report only.'
--         USING ERRCODE = '22023';
--     END IF;
--
--     v_organization_funds := TRUE;
--   END IF;
--
--   IF COALESCE(pg_catalog.jsonb_typeof(v_filters -> 'purpose'), 'null') <> 'null' THEN
--     IF v_filters -> 'purpose' NOT IN ('"view"'::jsonb, '"export"'::jsonb) THEN
--       RAISE EXCEPTION 'purpose accepts view or export.'
--         USING ERRCODE = '22023';
--     END IF;
--
--     v_purpose := v_filters ->> 'purpose';
--   END IF;
--
--   IF v_purpose = 'export' THEN
--     RAISE EXCEPTION 'The export form of this report is not available yet.'
--       USING ERRCODE = '0A000';
--   END IF;
--
--   IF p_after_key IS NOT NULL THEN
--     IF NOT pg_catalog.pg_input_is_valid(p_after_key, 'jsonb') THEN
--       RAISE EXCEPTION 'p_after_key is not a key of this report.'
--         USING ERRCODE = '22023';
--     END IF;
--
--     v_key := p_after_key::jsonb;
--
--     IF pg_catalog.jsonb_typeof(v_key) <> 'object'
--        OR (SELECT pg_catalog.array_agg(k.name ORDER BY k.name) FROM pg_catalog.jsonb_object_keys(v_key) AS k(name))
--           <> ARRAY['amount', 'currency', 'group', 'slice', 'tenant', 'v']
--        OR v_key -> 'v' <> '1'::jsonb
--        OR v_key -> 'tenant' <> pg_catalog.to_jsonb(v_tenant::text)
--        OR v_key -> 'slice' <> pg_catalog.to_jsonb(p_slice)
--        OR pg_catalog.jsonb_typeof(v_key -> 'currency') NOT IN ('null', 'string')
--        OR pg_catalog.jsonb_typeof(v_key -> 'amount') <> 'number'
--        OR (v_key ->> 'amount') !~ '^[0-9]{1,18}$'
--        OR pg_catalog.jsonb_typeof(v_key -> 'group') <> 'string'
--        OR (v_key ->> 'group') = '' THEN
--       RAISE EXCEPTION 'p_after_key is not a key of this report.'
--         USING ERRCODE = '22023';
--     END IF;
--
--     v_has_key := TRUE;
--     v_key_currency := v_key ->> 'currency';
--     v_key_amount := (v_key ->> 'amount')::bigint;
--     v_key_group := v_key ->> 'group';
--   END IF;
--
--   v_finance :=
--     COALESCE(authz.assignment_is('staff'::authz.membership_role, ARRAY['finance']::authz.staff_role[]), FALSE)
--     OR COALESCE(authz.assignment_holds('contributions.manage_settings'), FALSE);
--
--   v_sees_anonymous :=
--     COALESCE(authz.assignment_is('staff'::authz.membership_role, ARRAY['finance']::authz.staff_role[]), FALSE)
--     OR COALESCE(authz.assignment_is_tenant_admin(), FALSE);
--
--   WITH r AS MATERIALIZED (
--     SELECT g.*, g.source || ':' || g.gift_id::text AS gift_key
--       FROM private.giving_report_rows(
--         v_tenant, p_slice, p_from, p_to_exclusive, v_search,
--         v_organization_funds, v_finance, v_sees_anonymous
--       ) AS g
--   ),
--   slice_rows AS (
--     SELECT r.*,
--            r.designated_cents + CASE WHEN p_slice = 'donors' THEN r.fee_cover_cents ELSE 0 END AS given_cents
--       FROM r
--      WHERE r.in_slice
--   ),
--   shown AS (
--     SELECT s.* FROM slice_rows AS s WHERE s.matches
--   ),
--   groups AS (
--     SELECT s.group_id,
--            s.currency,
--            pg_catalog.min(s.label) AS label,
--            pg_catalog.min(s.status) AS status,
--            pg_catalog.min(s.fund_kind) AS fund_kind,
--            pg_catalog.min(s.restriction_class) AS restriction_class,
--            pg_catalog.bool_and(s.resolved) AS resolved,
--            pg_catalog.sum(s.designated_cents)::bigint AS designated_cents,
--            pg_catalog.sum(s.given_cents - s.designated_cents)::bigint AS fee_cover_cents,
--            pg_catalog.sum(s.given_cents)::bigint AS given_cents,
--            pg_catalog.count(DISTINCT s.gift_key) AS gift_count,
--            pg_catalog.count(DISTINCT s.donor_id) AS donor_count,
--            pg_catalog.max(s.last_gift_at) AS last_gift_at
--       FROM shown AS s
--      GROUP BY s.group_id, s.currency
--   ),
--   after_key AS (
--     SELECT g.*
--       FROM groups AS g
--      WHERE NOT v_has_key
--         OR (v_key_currency IS NOT NULL
--             AND (g.currency IS NULL OR g.currency COLLATE "C" > v_key_currency COLLATE "C"))
--         OR (g.currency IS NOT DISTINCT FROM v_key_currency
--             AND (g.given_cents < v_key_amount
--                  OR (g.given_cents = v_key_amount AND g.group_id COLLATE "C" > v_key_group COLLATE "C")))
--   ),
--   page AS (
--     SELECT a.*,
--            pg_catalog.row_number() OVER (
--              ORDER BY a.currency COLLATE "C" ASC NULLS LAST, a.given_cents DESC, a.group_id COLLATE "C" ASC
--            ) AS n
--       FROM after_key AS a
--      ORDER BY a.currency COLLATE "C" ASC NULLS LAST, a.given_cents DESC, a.group_id COLLATE "C" ASC
--      LIMIT p_take + 1
--   ),
--   slice_totals AS (
--     SELECT s.currency,
--            pg_catalog.sum(s.given_cents)::bigint AS amount_cents,
--            pg_catalog.count(DISTINCT s.gift_key) AS distinct_gift_count,
--            pg_catalog.count(DISTINCT s.donor_id) AS distinct_donor_count
--       FROM shown AS s
--      GROUP BY s.currency
--   ),
--   organization AS (
--     SELECT r.currency,
--            pg_catalog.sum(r.designated_cents)::bigint AS designated_cents,
--            pg_catalog.sum(r.fee_cover_cents)::bigint AS fee_cover_cents,
--            pg_catalog.count(DISTINCT r.gift_key) AS gift_count
--       FROM r
--      GROUP BY r.currency
--   ),
--   unresolved AS (
--     SELECT pg_catalog.count(DISTINCT u.group_id) AS references
--       FROM r AS u
--      WHERE u.counted
--        AND NOT u.resolved
--   )
--   SELECT pg_catalog.jsonb_build_object(
--            'slice', p_slice,
--            'purpose', v_purpose,
--            'from', p_from,
--            'to_exclusive', p_to_exclusive,
--            'rows', COALESCE((
--              SELECT pg_catalog.jsonb_agg(
--                       pg_catalog.jsonb_build_object(
--                         'group_id', p.group_id,
--                         'currency', p.currency,
--                         'label', p.label,
--                         'status', p.status,
--                         'fund_kind', p.fund_kind,
--                         'restriction_class', p.restriction_class,
--                         'resolved', p.resolved,
--                         'amount_cents', p.given_cents,
--                         'designated_cents', p.designated_cents,
--                         'fee_cover_cents', p.fee_cover_cents,
--                         'given_cents', p.given_cents,
--                         'gift_count', p.gift_count,
--                         'donor_count', p.donor_count,
--                         'last_gift_at', pg_catalog.to_char(
--                           p.last_gift_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
--                         )
--                       )
--                       ORDER BY p.n
--                     )
--                FROM page AS p
--               WHERE p.n <= p_take
--            ), '[]'::jsonb),
--            'next_key', (
--              SELECT pg_catalog.jsonb_build_object(
--                       'v', 1,
--                       'tenant', v_tenant,
--                       'slice', p_slice,
--                       'currency', p.currency,
--                       'amount', p.given_cents,
--                       'group', p.group_id
--                     )::text
--                FROM page AS p
--               WHERE p.n = p_take
--                 AND EXISTS (SELECT 1 FROM page AS more WHERE more.n > p_take)
--            ),
--            'totals', pg_catalog.jsonb_build_object(
--              'slice', COALESCE((
--                SELECT pg_catalog.jsonb_agg(
--                         pg_catalog.jsonb_build_object(
--                           'currency', t.currency,
--                           'amount_cents', t.amount_cents,
--                           'distinct_gift_count', t.distinct_gift_count,
--                           'distinct_donor_count', t.distinct_donor_count
--                         )
--                         ORDER BY t.currency COLLATE "C" ASC NULLS LAST
--                       )
--                  FROM slice_totals AS t
--              ), '[]'::jsonb),
--              'organization', COALESCE((
--                SELECT pg_catalog.jsonb_agg(
--                         pg_catalog.jsonb_build_object(
--                           'currency', o.currency,
--                           'designated_cents', o.designated_cents,
--                           'fee_cover_cents', o.fee_cover_cents,
--                           'given_cents', o.designated_cents + o.fee_cover_cents,
--                           'gift_count', o.gift_count
--                         )
--                         ORDER BY o.currency COLLATE "C" ASC NULLS LAST
--                       )
--                  FROM organization AS o
--              ), '[]'::jsonb)
--            ),
--            'completeness', (
--              SELECT pg_catalog.jsonb_build_object(
--                       'complete', u.references = 0,
--                       'population_gift_count', (SELECT pg_catalog.count(DISTINCT r.gift_key) FROM r),
--                       'unresolved_reference_count', u.references
--                     )
--                FROM unresolved AS u
--            )
--          )
--     INTO v_result;
--
--   RETURN v_result;
-- END;
-- $function$;
--
-- ALTER FUNCTION public.staff_giving_report(text, date, date, jsonb, text, integer) OWNER TO postgres;
-- REVOKE ALL ON FUNCTION public.staff_giving_report(text, date, date, jsonb, text, integer)
--   FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
-- GRANT EXECUTE ON FUNCTION public.staff_giving_report(text, date, date, jsonb, text, integer) TO authenticated;
--
-- DROP FUNCTION private.giving_report_request(text, date, date, jsonb, integer);
--
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- The checked request of one report call: the slice, the period, the page
-- size and the filters, and the caller's two donor audiences. The report and
-- its members both read their filters and audiences here, so a row and its
-- members never disagree on who is shown. Call it after the caller check.
CREATE FUNCTION private.giving_report_request(
  p_slice text,
  p_from date,
  p_to_exclusive date,
  p_filters jsonb,
  p_take integer
)
RETURNS TABLE(
  search text,
  organization_funds boolean,
  purpose text,
  finance_audience boolean,
  sees_anonymous boolean
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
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

ALTER FUNCTION private.giving_report_request(text, date, date, jsonb, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.giving_report_request(text, date, date, jsonb, integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- The staff giving report for the caller's organization: one page of groups
-- by (group, currency), the slice and organization totals per currency, and
-- the completeness of the whole period, read in one statement.
--
-- The export form keeps each donor's own row in place of the screen's
-- anonymous group, ignores the donor search and marks a donor row
-- identity_withheld when any of the donor's gifts is anonymous (a posted gift
-- unless its anonymity is exactly false) or the donor prefers anonymity. For
-- a caller outside finance a withheld row carries no donor id, label or
-- status, and its page key names its place among equal amounts, not the
-- donor. A posted donor the caller may not see stays in the anonymous group.
-- An unresolved reference or posted anonymity fails the export.
CREATE OR REPLACE FUNCTION public.staff_giving_report(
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

ALTER FUNCTION public.staff_giving_report(text, date, date, jsonb, text, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_giving_report(text, date, date, jsonb, text, integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.staff_giving_report(text, date, date, jsonb, text, integer) TO authenticated;

-- The gifts one report row counts, for a staff member who manages gifts: the
-- same population, filters and donor audiences as the report's view form,
-- one row per gift with the amount it adds to that row, keyed by (source,
-- gift) ascending. A posted gift with no donation keeps a NULL donation_id.
CREATE FUNCTION public.staff_giving_report_members(
  p_slice text,
  p_group_id text,
  p_currency text,
  p_from date,
  p_to_exclusive date,
  p_filters jsonb DEFAULT '{}'::jsonb,
  p_after_source text DEFAULT NULL::text,
  p_after_gift_id uuid DEFAULT NULL::uuid,
  p_take integer DEFAULT 1000
)
RETURNS TABLE(
  source text,
  gift_id uuid,
  donation_id uuid,
  canonical_date date,
  currency text,
  amount_cents bigint
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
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

ALTER FUNCTION public.staff_giving_report_members(text, text, text, date, date, jsonb, text, uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_giving_report_members(text, text, text, date, date, jsonb, text, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.staff_giving_report_members(text, text, text, date, date, jsonb, text, uuid, integer)
  TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
