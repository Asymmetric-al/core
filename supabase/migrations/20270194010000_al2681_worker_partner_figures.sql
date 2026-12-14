-- EXPAND-EXCEPTION: The revokes on public.missionary_posted_lines_page(date, date, uuid, integer, integer), public.missionary_posted_effective_lines(date) and public.missionary_own_partners(uuid[], integer, integer) restate existing exclusions: PUBLIC, anon, service_role and tenant_guard lack EXECUTE on each, and the same transaction restores the authenticated grant. issue=AL-2681
-- AL-2681 / AL-2671. Write once, as the private owner-only helper
-- `private.worker_visible_donor_ids(uuid, uuid[])`, the rule for what a
-- worker may see of a donor on a gift (not anonymous to the recipient, and
-- the donor not restricted, failing closed), and use it in the worker ledger
-- page, the worker line reader and the worker partner reader. The partner
-- reader's money figures now come from the worker's own current lines
-- (designated money to this worker, no donor-paid fee) instead of the donor
-- snapshot; a donor the helper hides gets the figures of a donor with no
-- visible gift, and no row through gifts.
-- Restriction fails closed (a missing donor row or a null answer hides the
-- donor) and is checked once per distinct donor. gift_count stays the stored
-- value, because the running release adds its own posted count to it.
-- Signatures, column lists, marks, owners and grants stay as they are.
-- Expand-only; no table or index DDL.
--
-- Down restores `public.missionary_own_partners` from its body on the base,
-- `public.missionary_posted_lines_page` and
-- `public.missionary_posted_effective_lines` from 20270188010000, with their
-- owners and grants, then drops the helper.
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- SET LOCAL statement_timeout = '30s';
--
-- CREATE OR REPLACE FUNCTION public.missionary_own_partners(p_donor_ids uuid[] DEFAULT NULL::uuid[], p_limit integer DEFAULT NULL::integer, p_offset integer DEFAULT 0)
--  RETURNS TABLE(id uuid, tenant_id uuid, name text, email text, phone text, mobile text, work_phone text, preferred_contact text, avatar_url text, location text, type text, status text, giving_preferences jsonb, total_given bigint, first_gift_date date, last_gift_date timestamp with time zone, last_gift_amount bigint, gift_count integer, frequency text, joined_date date, tags text[], score numeric, address jsonb, website text, organization text, title text, birthday date, anniversary date, spouse text, notes text, has_active_pledge boolean, created_at timestamp with time zone, updated_at timestamp with time zone, donor_is_restricted_party boolean, named_to_worker boolean)
--  LANGUAGE plpgsql
--  STABLE PARALLEL UNSAFE SECURITY DEFINER
--  SET search_path TO ''
-- AS $function$
-- DECLARE
--   v_scope RECORD;
-- BEGIN
--   SELECT s.out_tenant_id AS tenant_id,
--          s.out_user_id AS user_id,
--          s.out_assignment_id AS assignment_id,
--          s.out_worker_id AS worker_id
--     INTO v_scope
--     FROM private.require_caller_missionary_worker() AS s;
--
--   IF p_donor_ids IS NULL THEN
--     RETURN QUERY
--     SELECT d.id,
--            d.tenant_id,
--            CASE WHEN flags.visible THEN d.name ELSE NULL END,
--            CASE WHEN flags.visible THEN d.email ELSE NULL END,
--            CASE WHEN flags.visible THEN d.phone ELSE NULL END,
--            CASE WHEN flags.visible THEN d.mobile ELSE NULL END,
--            CASE WHEN flags.visible THEN d.work_phone ELSE NULL END,
--            CASE WHEN flags.visible THEN d.preferred_contact ELSE NULL END,
--            CASE WHEN flags.visible THEN d.avatar_url ELSE NULL END,
--            CASE WHEN flags.visible THEN d.location ELSE NULL END,
--            NULL::TEXT,
--            NULL::TEXT,
--            NULL::JSONB,
--            d.total_given,
--            d.first_gift_date,
--            d.last_gift_date,
--            d.last_gift_amount,
--            d.gift_count,
--            d.frequency,
--            NULL::DATE,
--            NULL::TEXT[],
--            NULL::NUMERIC,
--            NULL::JSONB,
--            CASE WHEN flags.visible THEN d.website ELSE NULL END,
--            CASE WHEN flags.visible THEN d.organization ELSE NULL END,
--            NULL::TEXT,
--            CASE WHEN flags.visible THEN d.birthday ELSE NULL END,
--            CASE WHEN flags.visible THEN d.anniversary ELSE NULL END,
--            CASE WHEN flags.visible THEN d.spouse ELSE NULL END,
--            NULL::TEXT,
--            EXISTS (
--              SELECT 1
--                FROM public.donor_pledges AS pl
--               WHERE pl.tenant_id = v_scope.tenant_id
--                 AND pl.missionary_id = v_scope.worker_id
--                 AND pl.donor_id = d.id
--                 AND pg_catalog.lower(pl.status) = 'active'
--            ),
--            d.created_at,
--            NULL::TIMESTAMPTZ,
--            CASE WHEN flags.visible THEN FALSE ELSE NULL END,
--            flags.visible
--       FROM public.donors AS d
--       CROSS JOIN LATERAL (
--         SELECT private.donor_named_to_worker(d, v_scope.worker_id) AS visible
--       ) AS flags
--      WHERE d.tenant_id = v_scope.tenant_id
--        AND d.ministry_assignment_id = v_scope.worker_id
--      ORDER BY d.created_at DESC NULLS LAST, d.id ASC
--      LIMIT CASE
--        WHEN p_limit IS NULL THEN NULL
--        ELSE GREATEST(0, LEAST(p_limit, 250))
--      END
--      OFFSET GREATEST(0, COALESCE(p_offset, 0));
--     RETURN;
--   END IF;
--
--   RETURN QUERY
--   SELECT d.id,
--          d.tenant_id,
--          CASE WHEN flags.visible THEN d.name ELSE NULL END,
--          CASE WHEN flags.visible THEN d.email ELSE NULL END,
--          CASE WHEN flags.visible THEN d.phone ELSE NULL END,
--          CASE WHEN flags.visible THEN d.mobile ELSE NULL END,
--          CASE WHEN flags.visible THEN d.work_phone ELSE NULL END,
--          CASE WHEN flags.visible THEN d.preferred_contact ELSE NULL END,
--          CASE WHEN flags.visible THEN d.avatar_url ELSE NULL END,
--          CASE WHEN flags.visible THEN d.location ELSE NULL END,
--          NULL::TEXT,
--          NULL::TEXT,
--          NULL::JSONB,
--          CASE WHEN flags.own_ministry THEN d.total_given ELSE NULL END,
--          CASE WHEN flags.own_ministry THEN d.first_gift_date ELSE NULL END,
--          CASE WHEN flags.own_ministry THEN d.last_gift_date ELSE NULL END,
--          CASE WHEN flags.own_ministry THEN d.last_gift_amount ELSE NULL END,
--          CASE WHEN flags.own_ministry THEN d.gift_count ELSE NULL END,
--          CASE WHEN flags.own_ministry THEN d.frequency ELSE NULL END,
--          NULL::DATE,
--          NULL::TEXT[],
--          NULL::NUMERIC,
--          NULL::JSONB,
--          CASE WHEN flags.visible THEN d.website ELSE NULL END,
--          CASE WHEN flags.visible THEN d.organization ELSE NULL END,
--          NULL::TEXT,
--          CASE WHEN flags.visible THEN d.birthday ELSE NULL END,
--          CASE WHEN flags.visible THEN d.anniversary ELSE NULL END,
--          CASE WHEN flags.visible THEN d.spouse ELSE NULL END,
--          NULL::TEXT,
--          CASE WHEN flags.own_ministry THEN EXISTS (
--            SELECT 1
--              FROM public.donor_pledges AS pl
--             WHERE pl.tenant_id = v_scope.tenant_id
--               AND pl.missionary_id = v_scope.worker_id
--               AND pl.donor_id = d.id
--               AND pg_catalog.lower(pl.status) = 'active'
--          ) ELSE NULL END,
--          CASE WHEN flags.own_ministry THEN d.created_at ELSE NULL END,
--          NULL::TIMESTAMPTZ,
--          CASE WHEN flags.visible THEN FALSE ELSE NULL END,
--          flags.visible
--     FROM public.donors AS d
--     CROSS JOIN LATERAL (
--       SELECT (d.ministry_assignment_id = v_scope.worker_id) AS own_ministry,
--              private.donor_named_to_worker(d, v_scope.worker_id) AS visible
--     ) AS flags
--    WHERE d.tenant_id = v_scope.tenant_id
--      AND d.id = ANY (p_donor_ids)
--      AND (
--        d.ministry_assignment_id = v_scope.worker_id
--        OR EXISTS (
--          SELECT 1
--            FROM public.donations AS g
--           WHERE g.tenant_id = v_scope.tenant_id
--             AND g.missionary_id = v_scope.worker_id
--             AND g.donor_id = d.id
--        )
--        OR EXISTS (
--          SELECT 1
--            FROM public.donor_pledges AS pl
--           WHERE pl.tenant_id = v_scope.tenant_id
--             AND pl.missionary_id = v_scope.worker_id
--             AND pl.donor_id = d.id
--        )
--        OR EXISTS (
--          SELECT 1
--            FROM public.posted_gift_effective_lines_for_tenant(
--              v_scope.tenant_id, NULL, NULL, v_scope.worker_id, NULL, NULL
--            ) AS pg_line
--           WHERE pg_line.donor_id = d.id
--        )
--      )
--    ORDER BY d.created_at DESC NULLS LAST, d.id ASC;
-- END;
-- $function$;
-- ALTER FUNCTION public.missionary_own_partners(uuid[], integer, integer) OWNER TO postgres;
-- REVOKE ALL ON FUNCTION public.missionary_own_partners(uuid[], integer, integer)
--   FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
-- GRANT EXECUTE ON FUNCTION public.missionary_own_partners(uuid[], integer, integer) TO authenticated;
--
-- CREATE OR REPLACE FUNCTION public.missionary_posted_lines_page(
--   p_from date DEFAULT NULL::date,
--   p_after_date date DEFAULT NULL::date,
--   p_after_gift_id uuid DEFAULT NULL::uuid,
--   p_after_line integer DEFAULT NULL::integer,
--   p_take integer DEFAULT 100
-- )
-- RETURNS TABLE(
--   tenant_id uuid,
--   posted_gift_id uuid,
--   fund_id uuid,
--   missionary_id uuid,
--   legal_entity_id uuid,
--   donor_id uuid,
--   gift_date date,
--   currency text,
--   effective_amount_cents bigint,
--   recorded_outside_asym boolean,
--   posted_gift_line_id uuid,
--   line_number integer,
--   designation text,
--   is_anonymous boolean,
--   is_void boolean
-- )
-- LANGUAGE plpgsql
-- STABLE
-- PARALLEL UNSAFE
-- SECURITY DEFINER
-- SET search_path = ''
-- SET plan_cache_mode = force_custom_plan
-- AS $function$
-- DECLARE
--   v_tenant_id uuid;
--   v_worker_id uuid;
-- BEGIN
--   SELECT s.out_tenant_id, s.out_worker_id
--     INTO v_tenant_id, v_worker_id
--     FROM private.require_caller_missionary_worker() AS s;
--
--   RETURN QUERY
--   WITH page_rows AS MATERIALIZED (
--     SELECT r.tenant_id,
--            r.posted_gift_id,
--            r.fund_id,
--            r.missionary_id,
--            r.legal_entity_id,
--            r.donor_id,
--            r.gift_date,
--            r.currency,
--            r.effective_amount_cents,
--            r.recorded_outside_asym,
--            r.posted_gift_line_id,
--            r.line_number,
--            r.designation,
--            r.is_anonymous,
--            r.is_void
--       FROM private.tenant_posted_lines_page(
--         v_tenant_id,
--         NULL,
--         NULL,
--         v_worker_id,
--         p_from,
--         NULL,
--         p_after_date,
--         p_after_gift_id,
--         p_after_line,
--         p_take
--       ) AS r
--   ),
--   donor_visibility AS MATERIALIZED (
--     SELECT d.donor_id,
--            COALESCE(private.donor_is_restricted_by_id(v_tenant_id, d.donor_id), TRUE) AS is_restricted
--       FROM (
--         SELECT DISTINCT p.donor_id
--           FROM page_rows AS p
--          WHERE p.is_anonymous IS FALSE
--            AND p.donor_id IS NOT NULL
--       ) AS d
--   )
--   SELECT p.tenant_id,
--          p.posted_gift_id,
--          p.fund_id,
--          p.missionary_id,
--          p.legal_entity_id,
--          CASE
--            WHEN p.is_anonymous IS FALSE
--                 AND COALESCE(dv.is_restricted, TRUE) IS FALSE
--              THEN p.donor_id
--          END AS donor_id,
--          p.gift_date,
--          p.currency,
--          p.effective_amount_cents,
--          p.recorded_outside_asym,
--          p.posted_gift_line_id,
--          p.line_number,
--          p.designation,
--          (
--            p.is_anonymous IS NOT FALSE
--            OR p.donor_id IS NULL
--            OR COALESCE(dv.is_restricted, TRUE) IS NOT FALSE
--          ) AS is_anonymous,
--          p.is_void
--     FROM page_rows AS p
--     LEFT JOIN donor_visibility AS dv
--       ON dv.donor_id = p.donor_id
--    ORDER BY p.gift_date DESC, p.posted_gift_id DESC, p.line_number DESC;
-- END;
-- $function$;
--
-- ALTER FUNCTION public.missionary_posted_lines_page(date, date, uuid, integer, integer) OWNER TO postgres;
-- REVOKE ALL ON FUNCTION public.missionary_posted_lines_page(date, date, uuid, integer, integer)
--   FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
-- GRANT EXECUTE ON FUNCTION public.missionary_posted_lines_page(date, date, uuid, integer, integer) TO authenticated;
--
-- CREATE OR REPLACE FUNCTION public.missionary_posted_effective_lines(
--   p_date_from date DEFAULT NULL::date
-- )
-- RETURNS TABLE(
--   tenant_id uuid,
--   posted_gift_id uuid,
--   donation_id uuid,
--   fund_id uuid,
--   missionary_id uuid,
--   legal_entity_id uuid,
--   donor_id uuid,
--   is_anonymous boolean,
--   gift_date date,
--   currency text,
--   effective_amount_cents bigint,
--   fee_cover_amount_cents bigint,
--   recorded_outside_asym boolean,
--   posted_at timestamp with time zone
-- )
-- LANGUAGE plpgsql
-- STABLE
-- PARALLEL UNSAFE
-- SECURITY DEFINER
-- SET search_path = ''
-- SET plan_cache_mode = force_custom_plan
-- AS $function$
-- DECLARE
--   v_tenant_id uuid;
--   v_worker_id uuid;
-- BEGIN
--   SELECT s.out_tenant_id, s.out_worker_id
--     INTO v_tenant_id, v_worker_id
--     FROM private.require_caller_missionary_worker() AS s;
--
--   RETURN QUERY
--   WITH raw_rows AS MATERIALIZED (
--     SELECT l.tenant_id,
--            l.posted_gift_id,
--            l.donation_id,
--            l.fund_id,
--            l.missionary_id,
--            l.legal_entity_id,
--            l.donor_id,
--            l.is_anonymous,
--            l.gift_date,
--            l.currency,
--            l.effective_amount_cents,
--            l.fee_cover_amount_cents,
--            l.recorded_outside_asym,
--            l.posted_at,
--            l.ordinality AS row_ord
--       FROM public.posted_gift_effective_lines_for_tenant(
--         v_tenant_id,
--         NULL,
--         NULL,
--         v_worker_id,
--         p_date_from,
--         NULL
--       ) WITH ORDINALITY AS l
--   ),
--   donor_visibility AS MATERIALIZED (
--     SELECT d.donor_id,
--            COALESCE(private.donor_is_restricted_by_id(v_tenant_id, d.donor_id), TRUE) AS is_restricted
--       FROM (
--         SELECT DISTINCT r.donor_id
--           FROM raw_rows AS r
--          WHERE r.is_anonymous IS FALSE
--            AND r.donor_id IS NOT NULL
--       ) AS d
--   )
--   SELECT r.tenant_id,
--          r.posted_gift_id,
--          r.donation_id,
--          r.fund_id,
--          r.missionary_id,
--          r.legal_entity_id,
--          CASE
--            WHEN r.is_anonymous IS FALSE
--                 AND COALESCE(dv.is_restricted, TRUE) IS FALSE
--              THEN r.donor_id
--          END AS donor_id,
--          (
--            r.is_anonymous IS NOT FALSE
--            OR r.donor_id IS NULL
--            OR COALESCE(dv.is_restricted, TRUE) IS NOT FALSE
--          ) AS is_anonymous,
--          r.gift_date,
--          r.currency,
--          r.effective_amount_cents,
--          r.fee_cover_amount_cents,
--          r.recorded_outside_asym,
--          r.posted_at
--     FROM raw_rows AS r
--     LEFT JOIN donor_visibility AS dv
--       ON dv.donor_id = r.donor_id
--    ORDER BY r.row_ord;
-- END;
-- $function$;
--
-- ALTER FUNCTION public.missionary_posted_effective_lines(date) OWNER TO postgres;
-- REVOKE ALL ON FUNCTION public.missionary_posted_effective_lines(date)
--   FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
-- GRANT EXECUTE ON FUNCTION public.missionary_posted_effective_lines(date) TO authenticated;
--
-- DROP FUNCTION private.worker_visible_donor_ids(uuid, uuid[]);
--
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE FUNCTION private.worker_visible_donor_ids(
  p_tenant_id uuid,
  p_donor_ids uuid[]
)
RETURNS TABLE(donor_id uuid)
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT d.donor_id
    FROM (
      SELECT DISTINCT u.donor_id
        FROM pg_catalog.unnest(p_donor_ids) AS u(donor_id)
       WHERE u.donor_id IS NOT NULL
    ) AS d
   WHERE COALESCE(private.donor_is_restricted_by_id(p_tenant_id, d.donor_id), TRUE) IS FALSE;
$function$;

ALTER FUNCTION private.worker_visible_donor_ids(uuid, uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.worker_visible_donor_ids(uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE OR REPLACE FUNCTION public.missionary_posted_lines_page(
  p_from date DEFAULT NULL::date,
  p_after_date date DEFAULT NULL::date,
  p_after_gift_id uuid DEFAULT NULL::uuid,
  p_after_line integer DEFAULT NULL::integer,
  p_take integer DEFAULT 100
)
RETURNS TABLE(
  tenant_id uuid,
  posted_gift_id uuid,
  fund_id uuid,
  missionary_id uuid,
  legal_entity_id uuid,
  donor_id uuid,
  gift_date date,
  currency text,
  effective_amount_cents bigint,
  recorded_outside_asym boolean,
  posted_gift_line_id uuid,
  line_number integer,
  designation text,
  is_anonymous boolean,
  is_void boolean
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
AS $function$
DECLARE
  v_tenant_id uuid;
  v_worker_id uuid;
BEGIN
  SELECT s.out_tenant_id, s.out_worker_id
    INTO v_tenant_id, v_worker_id
    FROM private.require_caller_missionary_worker() AS s;

  RETURN QUERY
  WITH page_rows AS MATERIALIZED (
    SELECT r.tenant_id,
           r.posted_gift_id,
           r.fund_id,
           r.missionary_id,
           r.legal_entity_id,
           r.donor_id,
           r.gift_date,
           r.currency,
           r.effective_amount_cents,
           r.recorded_outside_asym,
           r.posted_gift_line_id,
           r.line_number,
           r.designation,
           r.is_anonymous,
           r.is_void
      FROM private.tenant_posted_lines_page(
        v_tenant_id,
        NULL,
        NULL,
        v_worker_id,
        p_from,
        NULL,
        p_after_date,
        p_after_gift_id,
        p_after_line,
        p_take
      ) AS r
  ),
  visible_donors AS MATERIALIZED (
    SELECT v.donor_id
      FROM private.worker_visible_donor_ids(
        v_tenant_id,
        ARRAY(SELECT p.donor_id FROM page_rows AS p WHERE p.is_anonymous IS FALSE)
      ) AS v
  )
  SELECT p.tenant_id,
         p.posted_gift_id,
         p.fund_id,
         p.missionary_id,
         p.legal_entity_id,
         CASE
           WHEN p.is_anonymous IS FALSE AND vd.donor_id IS NOT NULL
             THEN p.donor_id
         END AS donor_id,
         p.gift_date,
         p.currency,
         p.effective_amount_cents,
         p.recorded_outside_asym,
         p.posted_gift_line_id,
         p.line_number,
         p.designation,
         (p.is_anonymous IS NOT FALSE OR vd.donor_id IS NULL) AS is_anonymous,
         p.is_void
    FROM page_rows AS p
    LEFT JOIN visible_donors AS vd
      ON vd.donor_id = p.donor_id
   ORDER BY p.gift_date DESC, p.posted_gift_id DESC, p.line_number DESC;
END;
$function$;

ALTER FUNCTION public.missionary_posted_lines_page(date, date, uuid, integer, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_posted_lines_page(date, date, uuid, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_posted_lines_page(date, date, uuid, integer, integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.missionary_posted_effective_lines(
  p_date_from date DEFAULT NULL::date
)
RETURNS TABLE(
  tenant_id uuid,
  posted_gift_id uuid,
  donation_id uuid,
  fund_id uuid,
  missionary_id uuid,
  legal_entity_id uuid,
  donor_id uuid,
  is_anonymous boolean,
  gift_date date,
  currency text,
  effective_amount_cents bigint,
  fee_cover_amount_cents bigint,
  recorded_outside_asym boolean,
  posted_at timestamp with time zone
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
AS $function$
DECLARE
  v_tenant_id uuid;
  v_worker_id uuid;
BEGIN
  SELECT s.out_tenant_id, s.out_worker_id
    INTO v_tenant_id, v_worker_id
    FROM private.require_caller_missionary_worker() AS s;

  RETURN QUERY
  WITH raw_rows AS MATERIALIZED (
    SELECT l.tenant_id,
           l.posted_gift_id,
           l.donation_id,
           l.fund_id,
           l.missionary_id,
           l.legal_entity_id,
           l.donor_id,
           l.is_anonymous,
           l.gift_date,
           l.currency,
           l.effective_amount_cents,
           l.fee_cover_amount_cents,
           l.recorded_outside_asym,
           l.posted_at,
           l.ordinality AS row_ord
      FROM public.posted_gift_effective_lines_for_tenant(
        v_tenant_id,
        NULL,
        NULL,
        v_worker_id,
        p_date_from,
        NULL
      ) WITH ORDINALITY AS l
  ),
  visible_donors AS MATERIALIZED (
    SELECT v.donor_id
      FROM private.worker_visible_donor_ids(
        v_tenant_id,
        ARRAY(SELECT r.donor_id FROM raw_rows AS r WHERE r.is_anonymous IS FALSE)
      ) AS v
  )
  SELECT r.tenant_id,
         r.posted_gift_id,
         r.donation_id,
         r.fund_id,
         r.missionary_id,
         r.legal_entity_id,
         CASE
           WHEN r.is_anonymous IS FALSE AND vd.donor_id IS NOT NULL
             THEN r.donor_id
         END AS donor_id,
         (r.is_anonymous IS NOT FALSE OR vd.donor_id IS NULL) AS is_anonymous,
         r.gift_date,
         r.currency,
         r.effective_amount_cents,
         r.fee_cover_amount_cents,
         r.recorded_outside_asym,
         r.posted_at
    FROM raw_rows AS r
    LEFT JOIN visible_donors AS vd
      ON vd.donor_id = r.donor_id
   ORDER BY r.row_ord;
END;
$function$;

ALTER FUNCTION public.missionary_posted_effective_lines(date) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_posted_effective_lines(date)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_posted_effective_lines(date) TO authenticated;

CREATE OR REPLACE FUNCTION public.missionary_own_partners(
  p_donor_ids uuid[] DEFAULT NULL::uuid[],
  p_limit integer DEFAULT NULL::integer,
  p_offset integer DEFAULT 0
)
RETURNS TABLE(
  id uuid,
  tenant_id uuid,
  name text,
  email text,
  phone text,
  mobile text,
  work_phone text,
  preferred_contact text,
  avatar_url text,
  location text,
  type text,
  status text,
  giving_preferences jsonb,
  total_given bigint,
  first_gift_date date,
  last_gift_date timestamp with time zone,
  last_gift_amount bigint,
  gift_count integer,
  frequency text,
  joined_date date,
  tags text[],
  score numeric,
  address jsonb,
  website text,
  organization text,
  title text,
  birthday date,
  anniversary date,
  spouse text,
  notes text,
  has_active_pledge boolean,
  created_at timestamp with time zone,
  updated_at timestamp with time zone,
  donor_is_restricted_party boolean,
  named_to_worker boolean
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_tenant_id uuid;
  v_worker_id uuid;
BEGIN
  SELECT s.out_tenant_id, s.out_worker_id
    INTO v_tenant_id, v_worker_id
    FROM private.require_caller_missionary_worker() AS s;

  RETURN QUERY
  WITH listed AS MATERIALIZED (
    SELECT d.id
      FROM public.donors AS d
     WHERE p_donor_ids IS NULL
       AND d.tenant_id = v_tenant_id
       AND d.ministry_assignment_id = v_worker_id
     ORDER BY d.created_at DESC NULLS LAST, d.id ASC
     LIMIT CASE
       WHEN p_limit IS NULL THEN NULL
       ELSE GREATEST(0, LEAST(p_limit, 250))
     END
     OFFSET GREATEST(0, COALESCE(p_offset, 0))
  ),
  asked AS MATERIALIZED (
    SELECT d.id
      FROM public.donors AS d
     WHERE p_donor_ids IS NOT NULL
       AND d.tenant_id = v_tenant_id
       AND d.id = ANY (p_donor_ids)
  ),
  visible_donors AS MATERIALIZED (
    SELECT v.donor_id
      FROM private.worker_visible_donor_ids(
        v_tenant_id,
        ARRAY(SELECT l.id FROM listed AS l UNION ALL SELECT a.id FROM asked AS a)
      ) AS v
  ),
  named_gifts AS MATERIALIZED (
    SELECT line.donor_id,
           line.posted_gift_id,
           line.gift_date,
           pg_catalog.sum(GREATEST(0::bigint, line.effective_amount_cents))::bigint AS cents
      FROM public.posted_gift_effective_lines_for_tenant(
        v_tenant_id, NULL, NULL, v_worker_id, NULL, NULL
      ) AS line
     WHERE EXISTS (SELECT 1 FROM visible_donors)
       AND line.is_anonymous IS FALSE
       AND line.donor_id IN (SELECT vd.donor_id FROM visible_donors AS vd)
     GROUP BY line.donor_id, line.posted_gift_id, line.gift_date
  ),
  figures AS (
    SELECT g.donor_id,
           pg_catalog.sum(g.cents)::bigint AS given_cents,
           pg_catalog.min(g.gift_date) FILTER (WHERE g.cents > 0) AS first_date,
           (pg_catalog.array_agg(g.gift_date ORDER BY g.gift_date DESC, g.posted_gift_id DESC)
              FILTER (WHERE g.cents > 0))[1] AS last_date,
           (pg_catalog.array_agg(g.cents ORDER BY g.gift_date DESC, g.posted_gift_id DESC)
              FILTER (WHERE g.cents > 0))[1] AS last_cents
      FROM named_gifts AS g
     GROUP BY g.donor_id
  ),
  roster AS (
    SELECT l.id
      FROM listed AS l
    UNION ALL
    SELECT a.id
      FROM asked AS a
      JOIN public.donors AS d
        ON d.tenant_id = v_tenant_id
       AND d.id = a.id
     WHERE d.ministry_assignment_id = v_worker_id
        OR EXISTS (
          SELECT 1
            FROM public.donations AS g
           WHERE g.tenant_id = v_tenant_id
             AND g.missionary_id = v_worker_id
             AND g.donor_id = d.id
        )
        OR EXISTS (
          SELECT 1
            FROM public.donor_pledges AS pl
           WHERE pl.tenant_id = v_tenant_id
             AND pl.missionary_id = v_worker_id
             AND pl.donor_id = d.id
        )
        OR EXISTS (
          SELECT 1
            FROM named_gifts AS ng
           WHERE ng.donor_id = d.id
        )
  )
  SELECT d.id,
         d.tenant_id,
         CASE WHEN flags.visible THEN d.name ELSE NULL END,
         CASE WHEN flags.visible THEN d.email ELSE NULL END,
         CASE WHEN flags.visible THEN d.phone ELSE NULL END,
         CASE WHEN flags.visible THEN d.mobile ELSE NULL END,
         CASE WHEN flags.visible THEN d.work_phone ELSE NULL END,
         CASE WHEN flags.visible THEN d.preferred_contact ELSE NULL END,
         CASE WHEN flags.visible THEN d.avatar_url ELSE NULL END,
         CASE WHEN flags.visible THEN d.location ELSE NULL END,
         NULL::TEXT,
         NULL::TEXT,
         NULL::JSONB,
         CASE WHEN flags.own_ministry THEN COALESCE(fig.given_cents, 0::bigint) END,
         CASE WHEN flags.own_ministry THEN fig.first_date END,
         CASE
           WHEN flags.own_ministry
             THEN pg_catalog.timezone('UTC', fig.last_date::timestamp without time zone)
         END,
         CASE WHEN flags.own_ministry THEN fig.last_cents END,
         CASE WHEN flags.own_ministry THEN d.gift_count ELSE NULL END,
         CASE WHEN flags.own_ministry THEN d.frequency ELSE NULL END,
         NULL::DATE,
         NULL::TEXT[],
         NULL::NUMERIC,
         NULL::JSONB,
         CASE WHEN flags.visible THEN d.website ELSE NULL END,
         CASE WHEN flags.visible THEN d.organization ELSE NULL END,
         NULL::TEXT,
         CASE WHEN flags.visible THEN d.birthday ELSE NULL END,
         CASE WHEN flags.visible THEN d.anniversary ELSE NULL END,
         CASE WHEN flags.visible THEN d.spouse ELSE NULL END,
         NULL::TEXT,
         CASE WHEN flags.own_ministry THEN EXISTS (
           SELECT 1
             FROM public.donor_pledges AS pl
            WHERE pl.tenant_id = v_tenant_id
              AND pl.missionary_id = v_worker_id
              AND pl.donor_id = d.id
              AND pg_catalog.lower(pl.status) = 'active'
         ) ELSE NULL END,
         CASE WHEN flags.own_ministry THEN d.created_at ELSE NULL END,
         NULL::TIMESTAMPTZ,
         CASE WHEN flags.visible THEN FALSE ELSE NULL END,
         flags.visible
    FROM roster AS r
    JOIN public.donors AS d
      ON d.tenant_id = v_tenant_id
     AND d.id = r.id
    CROSS JOIN LATERAL (
      SELECT (d.ministry_assignment_id = v_worker_id) AS own_ministry,
             private.donor_named_to_worker(d, v_worker_id) AS visible
    ) AS flags
    LEFT JOIN figures AS fig
      ON fig.donor_id = d.id
   ORDER BY d.created_at DESC NULLS LAST, d.id ASC;
END;
$function$;

ALTER FUNCTION public.missionary_own_partners(uuid[], integer, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_own_partners(uuid[], integer, integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_own_partners(uuid[], integer, integer) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
