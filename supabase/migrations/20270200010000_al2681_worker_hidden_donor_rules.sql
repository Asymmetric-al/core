-- EXPAND-EXCEPTION: The revokes on public.missionary_posted_lines_page(date, date, uuid, integer, integer), public.missionary_own_partners(uuid[], integer, integer) and public.missionary_own_follower_requests() restate existing exclusions: PUBLIC, anon, service_role and tenant_guard lack EXECUTE on each, and the same transaction restores the authenticated grant. The new private.worker_visible_donor_figures(uuid, uuid, uuid[]) is created owner-only. issue=AL-2681
-- AL-2681 / AL-2671. One rule for what a worker may know of a donor whose
-- gift they read: the donor is shown only when the gift is not anonymous to
-- the recipient and the donor is not restricted.
--
-- 1. The worker ledger page gives a line's staff-written designation label
--    only where it also gives the donor id; on a line whose donor is hidden
--    the label is NULL, as it is on a line with no designation correction.
-- 2. The worker partner reader, asked by id, returns a donor outside the
--    worker's ministry through an old donation or a pledge only when that
--    donor is visible (and the old donation is not anonymous), as it already
--    does through posted gifts. A partner of the worker's own ministry keeps
--    its row.
-- 3. The new owner-only helper private.worker_visible_donor_figures(uuid,
--    uuid, uuid[]) computes a visible donor's figures from the worker's own
--    current posted lines (designated money, no donor-paid fee). The partner
--    reader and the follower-request reader both read it, so there is one
--    sum. A follower request's donor_total_given is now that figure: the
--    posted ledger only, so old donation rows no longer count, and a
--    restricted donor or an anonymous-only giver reads 0.
-- Signatures, column lists, marks, owners and grants stay as they are.
-- Expand-only; no table or index DDL.
--
-- Down restores the three replaced functions from their bodies on the base,
-- with their owners and grants, then drops the helper.
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- SET LOCAL statement_timeout = '30s';
--
-- CREATE OR REPLACE FUNCTION public.missionary_posted_lines_page(p_from date DEFAULT NULL::date, p_after_date date DEFAULT NULL::date, p_after_gift_id uuid DEFAULT NULL::uuid, p_after_line integer DEFAULT NULL::integer, p_take integer DEFAULT 100)
--  RETURNS TABLE(tenant_id uuid, posted_gift_id uuid, fund_id uuid, missionary_id uuid, legal_entity_id uuid, donor_id uuid, gift_date date, currency text, effective_amount_cents bigint, recorded_outside_asym boolean, posted_gift_line_id uuid, line_number integer, designation text, is_anonymous boolean, is_void boolean)
--  LANGUAGE plpgsql
--  STABLE PARALLEL UNSAFE SECURITY DEFINER
--  SET search_path TO ''
--  SET plan_cache_mode TO 'force_custom_plan'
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
--   visible_donors AS MATERIALIZED (
--     SELECT v.donor_id
--       FROM private.worker_visible_donor_ids(
--         v_tenant_id,
--         ARRAY(SELECT p.donor_id FROM page_rows AS p WHERE p.is_anonymous IS FALSE)
--       ) AS v
--   )
--   SELECT p.tenant_id,
--          p.posted_gift_id,
--          p.fund_id,
--          p.missionary_id,
--          p.legal_entity_id,
--          CASE
--            WHEN p.is_anonymous IS FALSE AND vd.donor_id IS NOT NULL
--              THEN p.donor_id
--          END AS donor_id,
--          p.gift_date,
--          p.currency,
--          p.effective_amount_cents,
--          p.recorded_outside_asym,
--          p.posted_gift_line_id,
--          p.line_number,
--          p.designation,
--          (p.is_anonymous IS NOT FALSE OR vd.donor_id IS NULL) AS is_anonymous,
--          p.is_void
--     FROM page_rows AS p
--     LEFT JOIN visible_donors AS vd
--       ON vd.donor_id = p.donor_id
--    ORDER BY p.gift_date DESC, p.posted_gift_id DESC, p.line_number DESC;
-- END;
-- $function$;
-- ALTER FUNCTION public.missionary_posted_lines_page(date, date, uuid, integer, integer) OWNER TO postgres;
-- REVOKE ALL ON FUNCTION public.missionary_posted_lines_page(date, date, uuid, integer, integer)
--   FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
-- GRANT EXECUTE ON FUNCTION public.missionary_posted_lines_page(date, date, uuid, integer, integer) TO authenticated;
--
-- CREATE OR REPLACE FUNCTION public.missionary_own_partners(p_donor_ids uuid[] DEFAULT NULL::uuid[], p_limit integer DEFAULT NULL::integer, p_offset integer DEFAULT 0)
--  RETURNS TABLE(id uuid, tenant_id uuid, name text, email text, phone text, mobile text, work_phone text, preferred_contact text, avatar_url text, location text, type text, status text, giving_preferences jsonb, total_given bigint, first_gift_date date, last_gift_date timestamp with time zone, last_gift_amount bigint, gift_count integer, frequency text, joined_date date, tags text[], score numeric, address jsonb, website text, organization text, title text, birthday date, anniversary date, spouse text, notes text, has_active_pledge boolean, created_at timestamp with time zone, updated_at timestamp with time zone, donor_is_restricted_party boolean, named_to_worker boolean)
--  LANGUAGE plpgsql
--  STABLE PARALLEL UNSAFE SECURITY DEFINER
--  SET search_path TO ''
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
--   WITH listed AS MATERIALIZED (
--     SELECT d.id
--       FROM public.donors AS d
--      WHERE p_donor_ids IS NULL
--        AND d.tenant_id = v_tenant_id
--        AND d.ministry_assignment_id = v_worker_id
--      ORDER BY d.created_at DESC NULLS LAST, d.id ASC
--      LIMIT CASE
--        WHEN p_limit IS NULL THEN NULL
--        ELSE GREATEST(0, LEAST(p_limit, 250))
--      END
--      OFFSET GREATEST(0, COALESCE(p_offset, 0))
--   ),
--   asked AS MATERIALIZED (
--     SELECT d.id
--       FROM public.donors AS d
--      WHERE p_donor_ids IS NOT NULL
--        AND d.tenant_id = v_tenant_id
--        AND d.id = ANY (p_donor_ids)
--   ),
--   visible_donors AS MATERIALIZED (
--     SELECT v.donor_id
--       FROM private.worker_visible_donor_ids(
--         v_tenant_id,
--         ARRAY(SELECT l.id FROM listed AS l UNION ALL SELECT a.id FROM asked AS a)
--       ) AS v
--   ),
--   named_gifts AS MATERIALIZED (
--     SELECT line.donor_id,
--            line.posted_gift_id,
--            line.gift_date,
--            pg_catalog.sum(GREATEST(0::bigint, line.effective_amount_cents))::bigint AS cents
--       FROM public.posted_gift_effective_lines_for_tenant(
--         v_tenant_id, NULL, NULL, v_worker_id, NULL, NULL
--       ) AS line
--      WHERE EXISTS (SELECT 1 FROM visible_donors)
--        AND line.is_anonymous IS FALSE
--        AND line.donor_id IN (SELECT vd.donor_id FROM visible_donors AS vd)
--      GROUP BY line.donor_id, line.posted_gift_id, line.gift_date
--   ),
--   figures AS (
--     SELECT g.donor_id,
--            pg_catalog.sum(g.cents)::bigint AS given_cents,
--            pg_catalog.min(g.gift_date) FILTER (WHERE g.cents > 0) AS first_date,
--            (pg_catalog.array_agg(g.gift_date ORDER BY g.gift_date DESC, g.posted_gift_id DESC)
--               FILTER (WHERE g.cents > 0))[1] AS last_date,
--            (pg_catalog.array_agg(g.cents ORDER BY g.gift_date DESC, g.posted_gift_id DESC)
--               FILTER (WHERE g.cents > 0))[1] AS last_cents
--       FROM named_gifts AS g
--      GROUP BY g.donor_id
--   ),
--   roster AS (
--     SELECT l.id
--       FROM listed AS l
--     UNION ALL
--     SELECT a.id
--       FROM asked AS a
--       JOIN public.donors AS d
--         ON d.tenant_id = v_tenant_id
--        AND d.id = a.id
--      WHERE d.ministry_assignment_id = v_worker_id
--         OR EXISTS (
--           SELECT 1
--             FROM public.donations AS g
--            WHERE g.tenant_id = v_tenant_id
--              AND g.missionary_id = v_worker_id
--              AND g.donor_id = d.id
--         )
--         OR EXISTS (
--           SELECT 1
--             FROM public.donor_pledges AS pl
--            WHERE pl.tenant_id = v_tenant_id
--              AND pl.missionary_id = v_worker_id
--              AND pl.donor_id = d.id
--         )
--         OR EXISTS (
--           SELECT 1
--             FROM named_gifts AS ng
--            WHERE ng.donor_id = d.id
--         )
--   )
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
--          CASE WHEN flags.own_ministry THEN COALESCE(fig.given_cents, 0::bigint) END,
--          CASE WHEN flags.own_ministry THEN fig.first_date END,
--          CASE
--            WHEN flags.own_ministry
--              THEN pg_catalog.timezone('UTC', fig.last_date::timestamp without time zone)
--          END,
--          CASE WHEN flags.own_ministry THEN fig.last_cents END,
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
--             WHERE pl.tenant_id = v_tenant_id
--               AND pl.missionary_id = v_worker_id
--               AND pl.donor_id = d.id
--               AND pg_catalog.lower(pl.status) = 'active'
--          ) ELSE NULL END,
--          CASE WHEN flags.own_ministry THEN d.created_at ELSE NULL END,
--          NULL::TIMESTAMPTZ,
--          CASE WHEN flags.visible THEN FALSE ELSE NULL END,
--          flags.visible
--     FROM roster AS r
--     JOIN public.donors AS d
--       ON d.tenant_id = v_tenant_id
--      AND d.id = r.id
--     CROSS JOIN LATERAL (
--       SELECT (d.ministry_assignment_id = v_worker_id) AS own_ministry,
--              private.donor_named_to_worker(d, v_worker_id) AS visible
--     ) AS flags
--     LEFT JOIN figures AS fig
--       ON fig.donor_id = d.id
--    ORDER BY d.created_at DESC NULLS LAST, d.id ASC;
-- END;
-- $function$;
-- ALTER FUNCTION public.missionary_own_partners(uuid[], integer, integer) OWNER TO postgres;
-- REVOKE ALL ON FUNCTION public.missionary_own_partners(uuid[], integer, integer)
--   FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
-- GRANT EXECUTE ON FUNCTION public.missionary_own_partners(uuid[], integer, integer) TO authenticated;
--
-- CREATE OR REPLACE FUNCTION public.missionary_own_follower_requests()
--  RETURNS TABLE(id uuid, donor_id uuid, status text, access_level text, created_at timestamp with time zone, updated_at timestamp with time zone, donor_name text, donor_avatar_url text, donor_total_given bigint, donor_giving_preferences jsonb, donor_is_restricted_party boolean, donor_named_to_worker boolean)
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
--   RETURN QUERY
--   WITH posted_named AS (
--     SELECT v.donor_id,
--            COALESCE(pg_catalog.sum(GREATEST(0::BIGINT, v.effective_amount_cents)), 0)::BIGINT AS posted_cents
--       FROM public.posted_gift_effective_lines_for_tenant(v_scope.tenant_id, NULL, NULL, v_scope.worker_id) AS v
--      WHERE NOT v.is_anonymous
--        AND v.donor_id IS NOT NULL
--      GROUP BY v.donor_id
--   ),
--   legacy_named AS (
--     SELECT d.donor_id,
--            COALESCE(
--              pg_catalog.sum(
--                GREATEST(0::BIGINT, d.amount::BIGINT - COALESCE(d.refund_amount, 0)::BIGINT)
--              ),
--              0
--            )::BIGINT AS legacy_cents
--       FROM public.donations AS d
--      WHERE d.tenant_id = v_scope.tenant_id
--        AND d.missionary_id = v_scope.worker_id
--        AND d.donor_id IS NOT NULL
--        AND d.intake_format <> 'line_based'
--        AND d.status IN ('completed', 'succeeded', 'success')
--        AND COALESCE(d.is_anonymous, FALSE) = FALSE
--      GROUP BY d.donor_id
--   )
--   SELECT request.id,
--          CASE WHEN flags.named THEN request.donor_id ELSE NULL END,
--          request.status,
--          request.access_level,
--          request.created_at,
--          request.updated_at,
--          CASE WHEN flags.named THEN donor.name ELSE NULL END,
--          CASE WHEN flags.named THEN donor.avatar_url ELSE NULL END,
--          (COALESCE(lg.legacy_cents, 0::BIGINT) + COALESCE(pt.posted_cents, 0::BIGINT))::BIGINT,
--          NULL::JSONB,
--          NULL::BOOLEAN,
--          flags.named
--     FROM public.follower_requests AS request
--     JOIN public.donors AS donor
--       ON donor.id = request.donor_id
--      AND donor.tenant_id = request.tenant_id
--     CROSS JOIN LATERAL (
--       SELECT (
--                public.donor_is_restricted_party(donor) IS FALSE
--                AND COALESCE(
--                  pg_catalog.jsonb_typeof(donor.giving_preferences) = 'object'
--                  AND pg_catalog.jsonb_typeof(donor.giving_preferences -> 'defaultAnonymousToRecipient') = 'boolean'
--                  AND (donor.giving_preferences ->> 'defaultAnonymousToRecipient') = 'false',
--                  FALSE
--                )
--              ) AS named
--     ) AS flags
--     LEFT JOIN legacy_named AS lg
--       ON lg.donor_id = donor.id
--     LEFT JOIN posted_named AS pt
--       ON pt.donor_id = donor.id
--    WHERE request.tenant_id = v_scope.tenant_id
--      AND request.ministry_assignment_id = v_scope.worker_id
--    ORDER BY request.created_at DESC, request.id;
-- END;
-- $function$;
-- ALTER FUNCTION public.missionary_own_follower_requests() OWNER TO postgres;
-- REVOKE ALL ON FUNCTION public.missionary_own_follower_requests()
--   FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
-- GRANT EXECUTE ON FUNCTION public.missionary_own_follower_requests() TO authenticated;
--
-- DROP FUNCTION private.worker_visible_donor_figures(uuid, uuid, uuid[]);
--
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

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
         CASE
           WHEN p.is_anonymous IS FALSE AND vd.donor_id IS NOT NULL
             THEN p.designation
         END AS designation,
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
        ARRAY(SELECT a.id FROM asked AS a)
      ) AS v
  ),
  figures AS MATERIALIZED (
    SELECT f.donor_id,
           f.given_cents,
           f.first_date,
           f.last_date,
           f.last_cents
      FROM private.worker_visible_donor_figures(
        v_tenant_id,
        v_worker_id,
        ARRAY(SELECT l.id FROM listed AS l UNION ALL SELECT vd.donor_id FROM visible_donors AS vd)
      ) AS f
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
        OR (
          d.id IN (SELECT vd.donor_id FROM visible_donors AS vd)
          AND (
            EXISTS (
              SELECT 1
                FROM public.donations AS g
               WHERE g.tenant_id = v_tenant_id
                 AND g.missionary_id = v_worker_id
                 AND g.donor_id = d.id
                 AND COALESCE(g.is_anonymous, FALSE) IS FALSE
            )
            OR EXISTS (
              SELECT 1
                FROM public.donor_pledges AS pl
               WHERE pl.tenant_id = v_tenant_id
                 AND pl.missionary_id = v_worker_id
                 AND pl.donor_id = d.id
            )
          )
        )
        OR EXISTS (
          SELECT 1
            FROM figures AS fig
           WHERE fig.donor_id = d.id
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

CREATE FUNCTION private.worker_visible_donor_figures(
  p_tenant_id uuid,
  p_worker_id uuid,
  p_donor_ids uuid[]
)
RETURNS TABLE(
  donor_id uuid,
  given_cents bigint,
  first_date date,
  last_date date,
  last_cents bigint
)
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $function$
  WITH visible AS MATERIALIZED (
    SELECT v.donor_id
      FROM private.worker_visible_donor_ids(p_tenant_id, p_donor_ids) AS v
     WHERE p_tenant_id IS NOT NULL
       AND p_worker_id IS NOT NULL
  ),
  named_gifts AS MATERIALIZED (
    SELECT line.donor_id,
           line.posted_gift_id,
           line.gift_date,
           pg_catalog.sum(GREATEST(0::bigint, line.effective_amount_cents))::bigint AS cents
      FROM public.posted_gift_effective_lines_for_tenant(
        p_tenant_id, NULL, NULL, p_worker_id, NULL, NULL
      ) AS line
     WHERE EXISTS (SELECT 1 FROM visible)
       AND line.is_anonymous IS FALSE
       AND line.donor_id IN (SELECT vd.donor_id FROM visible AS vd)
     GROUP BY line.donor_id, line.posted_gift_id, line.gift_date
  )
  SELECT g.donor_id,
         pg_catalog.sum(g.cents)::bigint AS given_cents,
         pg_catalog.min(g.gift_date) FILTER (WHERE g.cents > 0) AS first_date,
         (pg_catalog.array_agg(g.gift_date ORDER BY g.gift_date DESC, g.posted_gift_id DESC)
            FILTER (WHERE g.cents > 0))[1] AS last_date,
         (pg_catalog.array_agg(g.cents ORDER BY g.gift_date DESC, g.posted_gift_id DESC)
            FILTER (WHERE g.cents > 0))[1] AS last_cents
    FROM named_gifts AS g
   GROUP BY g.donor_id;
$function$;

ALTER FUNCTION private.worker_visible_donor_figures(uuid, uuid, uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.worker_visible_donor_figures(uuid, uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE OR REPLACE FUNCTION public.missionary_own_follower_requests()
RETURNS TABLE(
  id uuid,
  donor_id uuid,
  status text,
  access_level text,
  created_at timestamp with time zone,
  updated_at timestamp with time zone,
  donor_name text,
  donor_avatar_url text,
  donor_total_given bigint,
  donor_giving_preferences jsonb,
  donor_is_restricted_party boolean,
  donor_named_to_worker boolean
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_scope RECORD;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_user_id AS user_id,
         s.out_assignment_id AS assignment_id,
         s.out_worker_id AS worker_id
    INTO v_scope
    FROM private.require_caller_missionary_worker() AS s;

  RETURN QUERY
  WITH requests AS MATERIALIZED (
    SELECT request.id AS request_id,
           request.donor_id AS requester_id,
           request.status AS request_status,
           request.access_level AS request_access_level,
           request.created_at AS request_created_at,
           request.updated_at AS request_updated_at,
           donor.name AS requester_name,
           donor.avatar_url AS requester_avatar_url,
           flags.named
      FROM public.follower_requests AS request
      JOIN public.donors AS donor
        ON donor.id = request.donor_id
       AND donor.tenant_id = request.tenant_id
      CROSS JOIN LATERAL (
        SELECT (
                 public.donor_is_restricted_party(donor) IS FALSE
                 AND COALESCE(
                   pg_catalog.jsonb_typeof(donor.giving_preferences) = 'object'
                   AND pg_catalog.jsonb_typeof(donor.giving_preferences -> 'defaultAnonymousToRecipient') = 'boolean'
                   AND (donor.giving_preferences ->> 'defaultAnonymousToRecipient') = 'false',
                   FALSE
                 )
               ) AS named
      ) AS flags
     WHERE request.tenant_id = v_scope.tenant_id
       AND request.ministry_assignment_id = v_scope.worker_id
  ),
  figures AS MATERIALIZED (
    SELECT f.donor_id AS requester_id,
           f.given_cents
      FROM private.worker_visible_donor_figures(
        v_scope.tenant_id,
        v_scope.worker_id,
        ARRAY(SELECT r.requester_id FROM requests AS r)
      ) AS f
  )
  SELECT r.request_id,
         CASE WHEN r.named THEN r.requester_id ELSE NULL END,
         r.request_status,
         r.request_access_level,
         r.request_created_at,
         r.request_updated_at,
         CASE WHEN r.named THEN r.requester_name ELSE NULL END,
         CASE WHEN r.named THEN r.requester_avatar_url ELSE NULL END,
         COALESCE(fig.given_cents, 0::bigint),
         NULL::jsonb,
         NULL::boolean,
         r.named
    FROM requests AS r
    LEFT JOIN figures AS fig
      ON fig.requester_id = r.requester_id
   ORDER BY r.request_created_at DESC, r.request_id;
END;
$function$;

ALTER FUNCTION public.missionary_own_follower_requests() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_own_follower_requests()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_own_follower_requests() TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
