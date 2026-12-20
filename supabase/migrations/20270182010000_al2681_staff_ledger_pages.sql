-- EXPAND-EXCEPTION: The revokes on the two replaced effective-line readers restate existing exclusions: service_role lacks EXECUTE on posted_gift_effective_lines_for_staff, authenticated lacks EXECUTE on posted_gift_effective_lines_for_tenant, and PUBLIC, anon and tenant_guard lack EXECUTE on both. The same transaction restores the authenticated and service_role grants. issue=AL-2681
-- AL-2681 / AL-2671. Add distinctly named keyset posted-ledger line page RPCs
-- (`private.tenant_posted_lines_page` and `public.staff_posted_lines_page`)
-- and upgrade the internals of `public.posted_gift_effective_lines_for_staff`
-- and `public.posted_gift_effective_lines_for_tenant` to PL/pgSQL with
-- `plan_cache_mode = force_custom_plan`, single-call scope resolution,
-- candidate-keyed worker/fund/donor access paths, and a deterministic final
-- `line_number` tiebreaker. Existing signatures, column names/types/order,
-- owners, and grants stay intact. Expand-only; no table or index DDL.
--
-- Down restores `public.posted_gift_effective_lines_for_staff` from
-- 20261231020000 and `public.posted_gift_effective_lines_for_tenant` from
-- 20261231030000 with their owners and grants, and drops the new keyset page
-- functions.
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- SET LOCAL statement_timeout = '30s';
--
-- CREATE OR REPLACE FUNCTION public.posted_gift_effective_lines_for_staff(
--   p_donor_id UUID DEFAULT NULL,
--   p_fund_id UUID DEFAULT NULL,
--   p_missionary_id UUID DEFAULT NULL,
--   p_date_from DATE DEFAULT NULL,
--   p_date_to DATE DEFAULT NULL
-- )
-- RETURNS TABLE (
--   tenant_id UUID,
--   posted_gift_id UUID,
--   fund_id UUID,
--   missionary_id UUID,
--   legal_entity_id UUID,
--   donor_id UUID,
--   gift_date DATE,
--   currency TEXT,
--   effective_amount_cents BIGINT,
--   recorded_outside_asym BOOLEAN
-- )
-- LANGUAGE sql
-- STABLE
-- PARALLEL UNSAFE
-- SECURITY DEFINER
-- SET search_path = ''
-- AS $fn$
--   SELECT v.tenant_id,
--          v.posted_gift_id,
--          v.fund_id,
--          v.missionary_id,
--          v.legal_entity_id,
--          visible.donor_id,
--          v.gift_date,
--          v.currency,
--          v.effective_amount_cents,
--          v.recorded_outside_asym
--     FROM private.posted_gift_current_lines AS v
--     CROSS JOIN LATERAL (
--       SELECT CASE WHEN v.is_anonymous IS FALSE
--                     OR (SELECT authz.assignment_is('staff', ARRAY['finance']::authz.staff_role[]))
--                     OR (SELECT authz.assignment_is_tenant_admin())
--                   THEN v.donor_id END AS donor_id
--     ) AS visible
--    WHERE v.tenant_id = (SELECT authz.current_tenant_id())
--      AND (SELECT authz.staff_read())
--      AND (p_donor_id IS NULL OR visible.donor_id = p_donor_id)
--      AND (p_fund_id IS NULL OR v.fund_id = p_fund_id)
--      AND (p_missionary_id IS NULL OR v.missionary_id = p_missionary_id)
--      AND (p_date_from IS NULL OR v.gift_date >= p_date_from)
--      AND (p_date_to IS NULL OR v.gift_date <= p_date_to)
--    ORDER BY v.gift_date DESC, v.posted_gift_id, v.fund_id NULLS LAST, v.missionary_id NULLS LAST;
-- $fn$;
-- ALTER FUNCTION public.posted_gift_effective_lines_for_staff(uuid, uuid, uuid, date, date) OWNER TO postgres;
-- REVOKE ALL ON FUNCTION public.posted_gift_effective_lines_for_staff(uuid, uuid, uuid, date, date)
--   FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
-- GRANT EXECUTE ON FUNCTION public.posted_gift_effective_lines_for_staff(uuid, uuid, uuid, date, date) TO authenticated;
--
-- CREATE OR REPLACE FUNCTION public.posted_gift_effective_lines_for_tenant(p_tenant_id uuid, p_donor_id uuid DEFAULT NULL::uuid, p_fund_id uuid DEFAULT NULL::uuid, p_missionary_id uuid DEFAULT NULL::uuid, p_date_from date DEFAULT NULL::date, p_date_to date DEFAULT NULL::date)
--  RETURNS TABLE(tenant_id uuid, posted_gift_id uuid, donation_id uuid, fund_id uuid, missionary_id uuid, legal_entity_id uuid, donor_id uuid, is_anonymous boolean, gift_date date, currency text, effective_amount_cents bigint, fee_cover_amount_cents bigint, recorded_outside_asym boolean, posted_at timestamp with time zone)
--  LANGUAGE sql
--  STABLE PARALLEL UNSAFE SECURITY DEFINER
--  SET search_path TO ''
-- AS $function$
--   SELECT v.tenant_id,
--          v.posted_gift_id,
--          g.donation_id,
--          v.fund_id,
--          v.missionary_id,
--          v.legal_entity_id,
--          CASE WHEN p_missionary_id IS NULL OR NOT v.is_anonymous THEN v.donor_id END,
--          v.is_anonymous,
--          v.gift_date,
--          v.currency,
--          v.effective_amount_cents,
--          CASE WHEN v.is_void THEN 0 ELSE private.refund_fee_balance(g.tenant_id,g.id) END,
--          v.recorded_outside_asym,
--          g.posted_at
--     FROM private.posted_gift_current_lines AS v
--     JOIN public.posted_gifts AS g
--       ON g.tenant_id = v.tenant_id
--      AND g.id = v.posted_gift_id
--    WHERE v.tenant_id = p_tenant_id
--      AND (p_donor_id IS NULL OR (v.donor_id = p_donor_id AND (p_missionary_id IS NULL OR NOT v.is_anonymous)))
--      AND (p_fund_id IS NULL OR v.fund_id = p_fund_id)
--      AND (p_missionary_id IS NULL OR v.missionary_id = p_missionary_id)
--      AND (p_date_from IS NULL OR v.gift_date >= p_date_from)
--      AND (p_date_to IS NULL OR v.gift_date <= p_date_to)
--    ORDER BY v.gift_date DESC, v.posted_gift_id, v.fund_id NULLS LAST, v.missionary_id NULLS LAST;
-- $function$;
-- ALTER FUNCTION public.posted_gift_effective_lines_for_tenant(uuid, uuid, uuid, uuid, date, date) OWNER TO postgres;
-- REVOKE ALL ON FUNCTION public.posted_gift_effective_lines_for_tenant(uuid, uuid, uuid, uuid, date, date)
--   FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
-- GRANT EXECUTE ON FUNCTION public.posted_gift_effective_lines_for_tenant(uuid, uuid, uuid, uuid, date, date) TO service_role;
--
-- DROP FUNCTION public.staff_posted_lines_page(uuid, uuid, uuid, date, date, date, uuid, integer, integer);
-- DROP FUNCTION private.tenant_posted_lines_page(uuid, uuid, uuid, uuid, date, date, date, uuid, integer, integer);
-- DROP FUNCTION private.tenant_posted_lines_page_rows(uuid, uuid, uuid, uuid, date, date, date, uuid, integer, integer, boolean);
--
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- Internal keyset page core shared by private.tenant_posted_lines_page and
-- public.staff_posted_lines_page. Supports excluding anonymous gifts ahead of
-- LIMIT when a caller without anonymous-donor visibility filters by donor_id,
-- preventing both information leakage and short middle pages.
CREATE FUNCTION private.tenant_posted_lines_page_rows(
  p_tenant_id uuid,
  p_donor_id uuid,
  p_fund_id uuid,
  p_worker_id uuid,
  p_from date,
  p_to date,
  p_after_date date,
  p_after_gift_id uuid,
  p_after_line integer,
  p_take integer,
  p_exclude_anonymous boolean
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
SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
AS $function$
DECLARE
  v_cursor_parts integer;
  v_exclude_anon boolean := COALESCE(p_exclude_anonymous, FALSE);
BEGIN
  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'p_tenant_id is required.'
      USING ERRCODE = '22023';
  END IF;

  IF p_take IS NULL OR p_take < 1 OR p_take > 1000 THEN
    RAISE EXCEPTION 'p_take must be between 1 and 1000.'
      USING ERRCODE = '22023';
  END IF;

  v_cursor_parts :=
    (p_after_date IS NOT NULL)::integer
    + (p_after_gift_id IS NOT NULL)::integer
    + (p_after_line IS NOT NULL)::integer;

  IF v_cursor_parts NOT IN (0, 3) THEN
    RAISE EXCEPTION 'Cursor components (p_after_date, p_after_gift_id, p_after_line) must all be supplied or all be NULL.'
      USING ERRCODE = '22023';
  END IF;

  IF p_from IS NOT NULL AND p_to IS NOT NULL AND p_from > p_to THEN
    RETURN;
  END IF;

  IF p_donor_id IS NOT NULL THEN
    RETURN QUERY
    WITH page_lines AS MATERIALIZED (
      SELECT g.tenant_id,
             g.id AS posted_gift_id,
             l.id AS posted_gift_line_id,
             g.gift_date,
             l.line_number
        FROM public.posted_gifts AS g
        JOIN public.posted_gift_lines AS l
          ON l.tenant_id = g.tenant_id
         AND l.posted_gift_id = g.id
         AND NOT l.is_fee_cover
       WHERE g.tenant_id = p_tenant_id
         AND g.donor_id = p_donor_id
         AND (p_from IS NULL OR g.gift_date >= p_from)
         AND (p_to IS NULL OR g.gift_date <= p_to)
         AND (
           p_after_date IS NULL
           OR (
             (g.gift_date, g.id) <= (p_after_date, p_after_gift_id)
             AND (g.gift_date, g.id, l.line_number) < (p_after_date, p_after_gift_id, p_after_line)
           )
         )
         AND (
           NOT v_exclude_anon
           OR EXISTS (
             SELECT 1
               FROM private.posted_gift_revision_state AS rs
              WHERE rs.tenant_id = g.tenant_id
                AND rs.posted_gift_id = g.id
                AND rs.is_anonymous IS FALSE
              OFFSET 0
           )
         )
         AND (
           (p_fund_id IS NULL AND p_worker_id IS NULL)
           OR EXISTS (
             SELECT 1
               FROM private.posted_gift_line_targets AS t
              WHERE t.tenant_id = g.tenant_id
                AND t.posted_gift_id = g.id
                AND t.id = l.id
                AND (p_fund_id IS NULL OR t.fund_id = p_fund_id)
                AND (p_worker_id IS NULL OR t.missionary_id = p_worker_id)
              OFFSET 0
           )
         )
       ORDER BY g.gift_date DESC, g.id DESC, l.line_number DESC
       LIMIT p_take
    )
    SELECT v.tenant_id,
           v.posted_gift_id,
           v.fund_id,
           v.missionary_id,
           v.legal_entity_id,
           v.donor_id,
           v.gift_date,
           v.currency,
           v.effective_amount_cents,
           v.recorded_outside_asym,
           v.posted_gift_line_id,
           v.line_number,
           v.designation,
           v.is_anonymous,
           v.is_void
      FROM page_lines AS p
      CROSS JOIN LATERAL (
        SELECT cur.*
          FROM private.posted_gift_current_lines AS cur
         WHERE cur.tenant_id = p.tenant_id
           AND cur.posted_gift_id = p.posted_gift_id
           AND cur.posted_gift_line_id = p.posted_gift_line_id
        OFFSET 0
      ) AS v
     ORDER BY p.gift_date DESC, p.posted_gift_id DESC, p.line_number DESC;
    RETURN;
  END IF;

  IF p_worker_id IS NOT NULL THEN
    RETURN QUERY
    WITH worker_funds AS MATERIALIZED (
      SELECT f.id AS fund_id
        FROM public.funds AS f
       WHERE f.tenant_id = p_tenant_id
         AND f.missionary_id = p_worker_id
    ),
    candidates AS MATERIALIZED (
      SELECT l.posted_gift_id,
             l.id AS posted_gift_line_id,
             l.line_number
        FROM public.posted_gift_lines AS l
       WHERE l.tenant_id = p_tenant_id
         AND l.missionary_id = p_worker_id
         AND NOT l.is_fee_cover
      UNION
      SELECT l.posted_gift_id,
             l.id AS posted_gift_line_id,
             l.line_number
        FROM worker_funds AS wf
        JOIN public.posted_gift_lines AS l
          ON l.tenant_id = p_tenant_id
         AND l.fund_id = wf.fund_id
       WHERE NOT l.is_fee_cover
      UNION
      SELECT l.posted_gift_id,
             l.id AS posted_gift_line_id,
             l.line_number
        FROM worker_funds AS wf
        JOIN public.posted_gift_successors AS s
          ON s.tenant_id = p_tenant_id
         AND s.action = 'fund_correction'
         AND s.fund_id = wf.fund_id
        JOIN public.posted_gift_lines AS l
          ON l.tenant_id = p_tenant_id
         AND l.posted_gift_id = s.posted_gift_id
         AND l.id = s.posted_gift_line_id
       WHERE NOT l.is_fee_cover
    ),
    ordered_candidates AS (
      SELECT g.tenant_id,
             g.id AS posted_gift_id,
             c.posted_gift_line_id,
             g.gift_date,
             c.line_number
        FROM candidates AS c
        JOIN public.posted_gifts AS g
          ON g.tenant_id = p_tenant_id
         AND g.id = c.posted_gift_id
       WHERE (p_from IS NULL OR g.gift_date >= p_from)
         AND (p_to IS NULL OR g.gift_date <= p_to)
         AND (
           p_after_date IS NULL
           OR (
             (g.gift_date, g.id) <= (p_after_date, p_after_gift_id)
             AND (g.gift_date, g.id, c.line_number) < (p_after_date, p_after_gift_id, p_after_line)
           )
         )
       ORDER BY g.gift_date DESC, g.id DESC, c.line_number DESC
       OFFSET 0
    ),
    page_lines AS MATERIALIZED (
      SELECT d.tenant_id,
             d.posted_gift_id,
             d.posted_gift_line_id,
             d.gift_date,
             d.line_number
        FROM ordered_candidates AS d
        JOIN LATERAL (
          SELECT t.fund_id,
                 t.missionary_id
            FROM private.posted_gift_line_targets AS t
           WHERE t.tenant_id = d.tenant_id
             AND t.posted_gift_id = d.posted_gift_id
             AND t.id = d.posted_gift_line_id
           OFFSET 0
        ) AS target
          ON target.missionary_id = p_worker_id
         AND (p_fund_id IS NULL OR target.fund_id = p_fund_id)
       WHERE NOT v_exclude_anon
          OR EXISTS (
            SELECT 1
              FROM private.posted_gift_revision_state AS rs
             WHERE rs.tenant_id = d.tenant_id
               AND rs.posted_gift_id = d.posted_gift_id
               AND rs.is_anonymous IS FALSE
             OFFSET 0
          )
       ORDER BY d.gift_date DESC, d.posted_gift_id DESC, d.line_number DESC
       LIMIT p_take
    )
    SELECT v.tenant_id,
           v.posted_gift_id,
           v.fund_id,
           v.missionary_id,
           v.legal_entity_id,
           v.donor_id,
           v.gift_date,
           v.currency,
           v.effective_amount_cents,
           v.recorded_outside_asym,
           v.posted_gift_line_id,
           v.line_number,
           v.designation,
           v.is_anonymous,
           v.is_void
      FROM page_lines AS p
      CROSS JOIN LATERAL (
        SELECT cur.*
          FROM private.posted_gift_current_lines AS cur
         WHERE cur.tenant_id = p.tenant_id
           AND cur.posted_gift_id = p.posted_gift_id
           AND cur.posted_gift_line_id = p.posted_gift_line_id
        OFFSET 0
      ) AS v
     ORDER BY p.gift_date DESC, p.posted_gift_id DESC, p.line_number DESC;
    RETURN;
  END IF;

  IF p_fund_id IS NOT NULL THEN
    RETURN QUERY
    WITH candidates AS MATERIALIZED (
      SELECT l.posted_gift_id,
             l.id AS posted_gift_line_id,
             l.line_number
        FROM public.posted_gift_lines AS l
       WHERE l.tenant_id = p_tenant_id
         AND l.fund_id = p_fund_id
         AND NOT l.is_fee_cover
      UNION
      SELECT l.posted_gift_id,
             l.id AS posted_gift_line_id,
             l.line_number
        FROM public.posted_gift_successors AS s
        JOIN public.posted_gift_lines AS l
          ON l.tenant_id = p_tenant_id
         AND l.posted_gift_id = s.posted_gift_id
         AND l.id = s.posted_gift_line_id
       WHERE s.tenant_id = p_tenant_id
         AND s.action = 'fund_correction'
         AND s.fund_id = p_fund_id
         AND NOT l.is_fee_cover
    ),
    ordered_candidates AS (
      SELECT g.tenant_id,
             g.id AS posted_gift_id,
             c.posted_gift_line_id,
             g.gift_date,
             c.line_number
        FROM candidates AS c
        JOIN public.posted_gifts AS g
          ON g.tenant_id = p_tenant_id
         AND g.id = c.posted_gift_id
       WHERE (p_from IS NULL OR g.gift_date >= p_from)
         AND (p_to IS NULL OR g.gift_date <= p_to)
         AND (
           p_after_date IS NULL
           OR (
             (g.gift_date, g.id) <= (p_after_date, p_after_gift_id)
             AND (g.gift_date, g.id, c.line_number) < (p_after_date, p_after_gift_id, p_after_line)
           )
         )
       ORDER BY g.gift_date DESC, g.id DESC, c.line_number DESC
       OFFSET 0
    ),
    page_lines AS MATERIALIZED (
      SELECT d.tenant_id,
             d.posted_gift_id,
             d.posted_gift_line_id,
             d.gift_date,
             d.line_number
        FROM ordered_candidates AS d
        JOIN LATERAL (
          SELECT t.fund_id
            FROM private.posted_gift_line_targets AS t
           WHERE t.tenant_id = d.tenant_id
             AND t.posted_gift_id = d.posted_gift_id
             AND t.id = d.posted_gift_line_id
           OFFSET 0
        ) AS target
          ON target.fund_id = p_fund_id
       WHERE NOT v_exclude_anon
          OR EXISTS (
            SELECT 1
              FROM private.posted_gift_revision_state AS rs
             WHERE rs.tenant_id = d.tenant_id
               AND rs.posted_gift_id = d.posted_gift_id
               AND rs.is_anonymous IS FALSE
             OFFSET 0
          )
       ORDER BY d.gift_date DESC, d.posted_gift_id DESC, d.line_number DESC
       LIMIT p_take
    )
    SELECT v.tenant_id,
           v.posted_gift_id,
           v.fund_id,
           v.missionary_id,
           v.legal_entity_id,
           v.donor_id,
           v.gift_date,
           v.currency,
           v.effective_amount_cents,
           v.recorded_outside_asym,
           v.posted_gift_line_id,
           v.line_number,
           v.designation,
           v.is_anonymous,
           v.is_void
      FROM page_lines AS p
      CROSS JOIN LATERAL (
        SELECT cur.*
          FROM private.posted_gift_current_lines AS cur
         WHERE cur.tenant_id = p.tenant_id
           AND cur.posted_gift_id = p.posted_gift_id
           AND cur.posted_gift_line_id = p.posted_gift_line_id
        OFFSET 0
      ) AS v
     ORDER BY p.gift_date DESC, p.posted_gift_id DESC, p.line_number DESC;
    RETURN;
  END IF;

  RETURN QUERY
  WITH page_lines AS MATERIALIZED (
    SELECT g.tenant_id,
           g.id AS posted_gift_id,
           l.id AS posted_gift_line_id,
           g.gift_date,
           l.line_number
      FROM public.posted_gifts AS g
      JOIN public.posted_gift_lines AS l
        ON l.tenant_id = g.tenant_id
       AND l.posted_gift_id = g.id
       AND NOT l.is_fee_cover
     WHERE g.tenant_id = p_tenant_id
       AND (p_from IS NULL OR g.gift_date >= p_from)
       AND (p_to IS NULL OR g.gift_date <= p_to)
       AND (
         p_after_date IS NULL
         OR (
           (g.gift_date, g.id) <= (p_after_date, p_after_gift_id)
           AND (g.gift_date, g.id, l.line_number) < (p_after_date, p_after_gift_id, p_after_line)
         )
       )
       AND (
         NOT v_exclude_anon
         OR EXISTS (
           SELECT 1
             FROM private.posted_gift_revision_state AS rs
            WHERE rs.tenant_id = g.tenant_id
              AND rs.posted_gift_id = g.id
              AND rs.is_anonymous IS FALSE
            OFFSET 0
         )
       )
     ORDER BY g.gift_date DESC, g.id DESC, l.line_number DESC
     LIMIT p_take
  )
  SELECT v.tenant_id,
         v.posted_gift_id,
         v.fund_id,
         v.missionary_id,
         v.legal_entity_id,
         v.donor_id,
         v.gift_date,
         v.currency,
         v.effective_amount_cents,
         v.recorded_outside_asym,
         v.posted_gift_line_id,
         v.line_number,
         v.designation,
         v.is_anonymous,
         v.is_void
    FROM page_lines AS p
    CROSS JOIN LATERAL (
      SELECT cur.*
        FROM private.posted_gift_current_lines AS cur
       WHERE cur.tenant_id = p.tenant_id
         AND cur.posted_gift_id = p.posted_gift_id
         AND cur.posted_gift_line_id = p.posted_gift_line_id
      OFFSET 0
    ) AS v
   ORDER BY p.gift_date DESC, p.posted_gift_id DESC, p.line_number DESC;
END;
$function$;

ALTER FUNCTION private.tenant_posted_lines_page_rows(uuid, uuid, uuid, uuid, date, date, date, uuid, integer, integer, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.tenant_posted_lines_page_rows(uuid, uuid, uuid, uuid, date, date, date, uuid, integer, integer, boolean)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.tenant_posted_lines_page(
  p_tenant_id uuid,
  p_donor_id uuid DEFAULT NULL::uuid,
  p_fund_id uuid DEFAULT NULL::uuid,
  p_worker_id uuid DEFAULT NULL::uuid,
  p_from date DEFAULT NULL::date,
  p_to date DEFAULT NULL::date,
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
SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
AS $function$
BEGIN
  RETURN QUERY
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
    FROM private.tenant_posted_lines_page_rows(
      p_tenant_id,
      p_donor_id,
      p_fund_id,
      p_worker_id,
      p_from,
      p_to,
      p_after_date,
      p_after_gift_id,
      p_after_line,
      p_take,
      FALSE
    ) AS r;
END;
$function$;

ALTER FUNCTION private.tenant_posted_lines_page(uuid, uuid, uuid, uuid, date, date, date, uuid, integer, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.tenant_posted_lines_page(uuid, uuid, uuid, uuid, date, date, date, uuid, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION public.staff_posted_lines_page(
  p_donor_id uuid DEFAULT NULL::uuid,
  p_fund_id uuid DEFAULT NULL::uuid,
  p_worker_id uuid DEFAULT NULL::uuid,
  p_from date DEFAULT NULL::date,
  p_to date DEFAULT NULL::date,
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
  v_staff_read boolean;
  v_can_see_anonymous boolean;
BEGIN
  v_tenant_id := authz.current_tenant_id();
  v_staff_read := COALESCE(authz.staff_read(), FALSE);

  IF v_tenant_id IS NULL OR NOT v_staff_read THEN
    RAISE EXCEPTION 'Active staff assignment is required.'
      USING ERRCODE = '42501';
  END IF;

  v_can_see_anonymous :=
    COALESCE(
      authz.assignment_is('staff'::authz.membership_role, ARRAY['finance']::authz.staff_role[]),
      FALSE
    )
    OR COALESCE(authz.assignment_is_tenant_admin(), FALSE);

  IF NOT v_can_see_anonymous AND p_donor_id IS NOT NULL THEN
    RETURN QUERY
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
      FROM private.tenant_posted_lines_page_rows(
        v_tenant_id,
        p_donor_id,
        p_fund_id,
        p_worker_id,
        p_from,
        p_to,
        p_after_date,
        p_after_gift_id,
        p_after_line,
        p_take,
        TRUE
      ) AS r;
    RETURN;
  END IF;

  RETURN QUERY
  SELECT r.tenant_id,
         r.posted_gift_id,
         r.fund_id,
         r.missionary_id,
         r.legal_entity_id,
         CASE WHEN v_can_see_anonymous OR r.is_anonymous IS FALSE THEN r.donor_id END AS donor_id,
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
      p_donor_id,
      p_fund_id,
      p_worker_id,
      p_from,
      p_to,
      p_after_date,
      p_after_gift_id,
      p_after_line,
      p_take
    ) AS r;
END;
$function$;

ALTER FUNCTION public.staff_posted_lines_page(uuid, uuid, uuid, date, date, date, uuid, integer, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_posted_lines_page(uuid, uuid, uuid, date, date, date, uuid, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.staff_posted_lines_page(uuid, uuid, uuid, date, date, date, uuid, integer, integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.posted_gift_effective_lines_for_staff(
  p_donor_id uuid DEFAULT NULL::uuid,
  p_fund_id uuid DEFAULT NULL::uuid,
  p_missionary_id uuid DEFAULT NULL::uuid,
  p_date_from date DEFAULT NULL::date,
  p_date_to date DEFAULT NULL::date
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
  recorded_outside_asym boolean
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
  v_staff_read boolean;
  v_can_see_anonymous boolean;
BEGIN
  v_tenant_id := authz.current_tenant_id();
  v_staff_read := COALESCE(authz.staff_read(), FALSE);

  IF v_tenant_id IS NULL OR NOT v_staff_read THEN
    RETURN;
  END IF;

  IF p_date_from IS NOT NULL AND p_date_to IS NOT NULL AND p_date_from > p_date_to THEN
    RETURN;
  END IF;

  v_can_see_anonymous :=
    COALESCE(
      authz.assignment_is('staff'::authz.membership_role, ARRAY['finance']::authz.staff_role[]),
      FALSE
    )
    OR COALESCE(authz.assignment_is_tenant_admin(), FALSE);

  IF p_donor_id IS NOT NULL THEN
    RETURN QUERY
    SELECT v.tenant_id,
           v.posted_gift_id,
           v.fund_id,
           v.missionary_id,
           v.legal_entity_id,
           CASE WHEN v_can_see_anonymous OR v.is_anonymous IS FALSE THEN v.donor_id END AS donor_id,
           v.gift_date,
           v.currency,
           v.effective_amount_cents,
           v.recorded_outside_asym
      FROM public.posted_gifts AS g
      JOIN public.posted_gift_lines AS l
        ON l.tenant_id = g.tenant_id
       AND l.posted_gift_id = g.id
       AND NOT l.is_fee_cover
      CROSS JOIN LATERAL (
        SELECT cur.*
          FROM private.posted_gift_current_lines AS cur
         WHERE cur.tenant_id = g.tenant_id
           AND cur.posted_gift_id = g.id
           AND cur.posted_gift_line_id = l.id
        OFFSET 0
      ) AS v
     WHERE g.tenant_id = v_tenant_id
       AND g.donor_id = p_donor_id
       AND (p_date_from IS NULL OR g.gift_date >= p_date_from)
       AND (p_date_to IS NULL OR g.gift_date <= p_date_to)
       AND (v_can_see_anonymous OR v.is_anonymous IS FALSE)
       AND (p_fund_id IS NULL OR v.fund_id = p_fund_id)
       AND (p_missionary_id IS NULL OR v.missionary_id = p_missionary_id)
     ORDER BY v.gift_date DESC, v.posted_gift_id, v.fund_id NULLS LAST, v.missionary_id NULLS LAST, v.line_number;
    RETURN;
  END IF;

  IF p_missionary_id IS NOT NULL THEN
    RETURN QUERY
    WITH worker_funds AS MATERIALIZED (
      SELECT f.id AS fund_id
        FROM public.funds AS f
       WHERE f.tenant_id = v_tenant_id
         AND f.missionary_id = p_missionary_id
    ),
    candidates AS MATERIALIZED (
      SELECT l.posted_gift_id,
             l.id AS posted_gift_line_id
        FROM public.posted_gift_lines AS l
       WHERE l.tenant_id = v_tenant_id
         AND l.missionary_id = p_missionary_id
         AND NOT l.is_fee_cover
      UNION
      SELECT l.posted_gift_id,
             l.id AS posted_gift_line_id
        FROM worker_funds AS wf
        JOIN public.posted_gift_lines AS l
          ON l.tenant_id = v_tenant_id
         AND l.fund_id = wf.fund_id
       WHERE NOT l.is_fee_cover
      UNION
      SELECT l.posted_gift_id,
             l.id AS posted_gift_line_id
        FROM worker_funds AS wf
        JOIN public.posted_gift_successors AS s
          ON s.tenant_id = v_tenant_id
         AND s.action = 'fund_correction'
         AND s.fund_id = wf.fund_id
        JOIN public.posted_gift_lines AS l
          ON l.tenant_id = v_tenant_id
         AND l.posted_gift_id = s.posted_gift_id
         AND l.id = s.posted_gift_line_id
       WHERE NOT l.is_fee_cover
    )
    SELECT v.tenant_id,
           v.posted_gift_id,
           v.fund_id,
           v.missionary_id,
           v.legal_entity_id,
           CASE WHEN v_can_see_anonymous OR v.is_anonymous IS FALSE THEN v.donor_id END AS donor_id,
           v.gift_date,
           v.currency,
           v.effective_amount_cents,
           v.recorded_outside_asym
      FROM candidates AS c
      JOIN public.posted_gifts AS g
        ON g.tenant_id = v_tenant_id
       AND g.id = c.posted_gift_id
      JOIN LATERAL (
        SELECT t.fund_id,
               t.missionary_id
          FROM private.posted_gift_line_targets AS t
         WHERE t.tenant_id = g.tenant_id
           AND t.posted_gift_id = g.id
           AND t.id = c.posted_gift_line_id
         OFFSET 0
      ) AS target
        ON target.missionary_id = p_missionary_id
       AND (p_fund_id IS NULL OR target.fund_id = p_fund_id)
      CROSS JOIN LATERAL (
        SELECT cur.*
          FROM private.posted_gift_current_lines AS cur
         WHERE cur.tenant_id = g.tenant_id
           AND cur.posted_gift_id = g.id
           AND cur.posted_gift_line_id = c.posted_gift_line_id
        OFFSET 0
      ) AS v
     WHERE (p_date_from IS NULL OR g.gift_date >= p_date_from)
       AND (p_date_to IS NULL OR g.gift_date <= p_date_to)
     ORDER BY v.gift_date DESC, v.posted_gift_id, v.fund_id NULLS LAST, v.missionary_id NULLS LAST, v.line_number;
    RETURN;
  END IF;

  IF p_fund_id IS NOT NULL THEN
    RETURN QUERY
    WITH candidates AS MATERIALIZED (
      SELECT l.posted_gift_id,
             l.id AS posted_gift_line_id
        FROM public.posted_gift_lines AS l
       WHERE l.tenant_id = v_tenant_id
         AND l.fund_id = p_fund_id
         AND NOT l.is_fee_cover
      UNION
      SELECT l.posted_gift_id,
             l.id AS posted_gift_line_id
        FROM public.posted_gift_successors AS s
        JOIN public.posted_gift_lines AS l
          ON l.tenant_id = v_tenant_id
         AND l.posted_gift_id = s.posted_gift_id
         AND l.id = s.posted_gift_line_id
       WHERE s.tenant_id = v_tenant_id
         AND s.action = 'fund_correction'
         AND s.fund_id = p_fund_id
         AND NOT l.is_fee_cover
    )
    SELECT v.tenant_id,
           v.posted_gift_id,
           v.fund_id,
           v.missionary_id,
           v.legal_entity_id,
           CASE WHEN v_can_see_anonymous OR v.is_anonymous IS FALSE THEN v.donor_id END AS donor_id,
           v.gift_date,
           v.currency,
           v.effective_amount_cents,
           v.recorded_outside_asym
      FROM candidates AS c
      JOIN public.posted_gifts AS g
        ON g.tenant_id = v_tenant_id
       AND g.id = c.posted_gift_id
      JOIN LATERAL (
        SELECT t.fund_id
          FROM private.posted_gift_line_targets AS t
         WHERE t.tenant_id = g.tenant_id
           AND t.posted_gift_id = g.id
           AND t.id = c.posted_gift_line_id
         OFFSET 0
      ) AS target
        ON target.fund_id = p_fund_id
      CROSS JOIN LATERAL (
        SELECT cur.*
          FROM private.posted_gift_current_lines AS cur
         WHERE cur.tenant_id = g.tenant_id
           AND cur.posted_gift_id = g.id
           AND cur.posted_gift_line_id = c.posted_gift_line_id
        OFFSET 0
      ) AS v
     WHERE (p_date_from IS NULL OR g.gift_date >= p_date_from)
       AND (p_date_to IS NULL OR g.gift_date <= p_date_to)
     ORDER BY v.gift_date DESC, v.posted_gift_id, v.fund_id NULLS LAST, v.missionary_id NULLS LAST, v.line_number;
    RETURN;
  END IF;

  RETURN QUERY
  SELECT v.tenant_id,
         v.posted_gift_id,
         v.fund_id,
         v.missionary_id,
         v.legal_entity_id,
         CASE WHEN v_can_see_anonymous OR v.is_anonymous IS FALSE THEN v.donor_id END AS donor_id,
         v.gift_date,
         v.currency,
         v.effective_amount_cents,
         v.recorded_outside_asym
    FROM public.posted_gifts AS g
    JOIN public.posted_gift_lines AS l
      ON l.tenant_id = g.tenant_id
     AND l.posted_gift_id = g.id
     AND NOT l.is_fee_cover
    CROSS JOIN LATERAL (
      SELECT cur.*
        FROM private.posted_gift_current_lines AS cur
       WHERE cur.tenant_id = g.tenant_id
         AND cur.posted_gift_id = g.id
         AND cur.posted_gift_line_id = l.id
      OFFSET 0
    ) AS v
   WHERE g.tenant_id = v_tenant_id
     AND (p_date_from IS NULL OR g.gift_date >= p_date_from)
     AND (p_date_to IS NULL OR g.gift_date <= p_date_to)
   ORDER BY v.gift_date DESC, v.posted_gift_id, v.fund_id NULLS LAST, v.missionary_id NULLS LAST, v.line_number;
END;
$function$;

ALTER FUNCTION public.posted_gift_effective_lines_for_staff(uuid, uuid, uuid, date, date) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.posted_gift_effective_lines_for_staff(uuid, uuid, uuid, date, date)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.posted_gift_effective_lines_for_staff(uuid, uuid, uuid, date, date) TO authenticated;

CREATE OR REPLACE FUNCTION public.posted_gift_effective_lines_for_tenant(
  p_tenant_id uuid,
  p_donor_id uuid DEFAULT NULL::uuid,
  p_fund_id uuid DEFAULT NULL::uuid,
  p_missionary_id uuid DEFAULT NULL::uuid,
  p_date_from date DEFAULT NULL::date,
  p_date_to date DEFAULT NULL::date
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
BEGIN
  IF p_tenant_id IS NULL THEN
    RETURN;
  END IF;

  IF p_date_from IS NOT NULL AND p_date_to IS NOT NULL AND p_date_from > p_date_to THEN
    RETURN;
  END IF;

  IF p_donor_id IS NOT NULL THEN
    RETURN QUERY
    SELECT v.tenant_id,
           v.posted_gift_id,
           g.donation_id,
           v.fund_id,
           v.missionary_id,
           v.legal_entity_id,
           CASE WHEN p_missionary_id IS NULL OR v.is_anonymous IS FALSE THEN v.donor_id END AS donor_id,
           v.is_anonymous,
           v.gift_date,
           v.currency,
           v.effective_amount_cents,
           CASE WHEN v.is_void THEN 0::bigint ELSE private.refund_fee_balance(g.tenant_id, g.id) END AS fee_cover_amount_cents,
           v.recorded_outside_asym,
           g.posted_at
      FROM public.posted_gifts AS g
      JOIN public.posted_gift_lines AS l
        ON l.tenant_id = g.tenant_id
       AND l.posted_gift_id = g.id
       AND NOT l.is_fee_cover
      CROSS JOIN LATERAL (
        SELECT cur.*
          FROM private.posted_gift_current_lines AS cur
         WHERE cur.tenant_id = g.tenant_id
           AND cur.posted_gift_id = g.id
           AND cur.posted_gift_line_id = l.id
        OFFSET 0
      ) AS v
     WHERE g.tenant_id = p_tenant_id
       AND g.donor_id = p_donor_id
       AND (p_date_from IS NULL OR g.gift_date >= p_date_from)
       AND (p_date_to IS NULL OR g.gift_date <= p_date_to)
       AND (p_missionary_id IS NULL OR v.is_anonymous IS FALSE)
       AND (p_fund_id IS NULL OR v.fund_id = p_fund_id)
       AND (p_missionary_id IS NULL OR v.missionary_id = p_missionary_id)
     ORDER BY v.gift_date DESC, v.posted_gift_id, v.fund_id NULLS LAST, v.missionary_id NULLS LAST, v.line_number;
    RETURN;
  END IF;

  IF p_missionary_id IS NOT NULL THEN
    RETURN QUERY
    WITH worker_funds AS MATERIALIZED (
      SELECT f.id AS fund_id
        FROM public.funds AS f
       WHERE f.tenant_id = p_tenant_id
         AND f.missionary_id = p_missionary_id
    ),
    candidates AS MATERIALIZED (
      SELECT l.posted_gift_id,
             l.id AS posted_gift_line_id
        FROM public.posted_gift_lines AS l
       WHERE l.tenant_id = p_tenant_id
         AND l.missionary_id = p_missionary_id
         AND NOT l.is_fee_cover
      UNION
      SELECT l.posted_gift_id,
             l.id AS posted_gift_line_id
        FROM worker_funds AS wf
        JOIN public.posted_gift_lines AS l
          ON l.tenant_id = p_tenant_id
         AND l.fund_id = wf.fund_id
       WHERE NOT l.is_fee_cover
      UNION
      SELECT l.posted_gift_id,
             l.id AS posted_gift_line_id
        FROM worker_funds AS wf
        JOIN public.posted_gift_successors AS s
          ON s.tenant_id = p_tenant_id
         AND s.action = 'fund_correction'
         AND s.fund_id = wf.fund_id
        JOIN public.posted_gift_lines AS l
          ON l.tenant_id = p_tenant_id
         AND l.posted_gift_id = s.posted_gift_id
         AND l.id = s.posted_gift_line_id
       WHERE NOT l.is_fee_cover
    )
    SELECT v.tenant_id,
           v.posted_gift_id,
           g.donation_id,
           v.fund_id,
           v.missionary_id,
           v.legal_entity_id,
           CASE WHEN v.is_anonymous IS FALSE THEN v.donor_id END AS donor_id,
           v.is_anonymous,
           v.gift_date,
           v.currency,
           v.effective_amount_cents,
           CASE WHEN v.is_void THEN 0::bigint ELSE private.refund_fee_balance(g.tenant_id, g.id) END AS fee_cover_amount_cents,
           v.recorded_outside_asym,
           g.posted_at
      FROM candidates AS c
      JOIN public.posted_gifts AS g
        ON g.tenant_id = p_tenant_id
       AND g.id = c.posted_gift_id
      JOIN LATERAL (
        SELECT t.fund_id,
               t.missionary_id
          FROM private.posted_gift_line_targets AS t
         WHERE t.tenant_id = g.tenant_id
           AND t.posted_gift_id = g.id
           AND t.id = c.posted_gift_line_id
         OFFSET 0
      ) AS target
        ON target.missionary_id = p_missionary_id
       AND (p_fund_id IS NULL OR target.fund_id = p_fund_id)
      CROSS JOIN LATERAL (
        SELECT cur.*
          FROM private.posted_gift_current_lines AS cur
         WHERE cur.tenant_id = g.tenant_id
           AND cur.posted_gift_id = g.id
           AND cur.posted_gift_line_id = c.posted_gift_line_id
        OFFSET 0
      ) AS v
     WHERE (p_date_from IS NULL OR g.gift_date >= p_date_from)
       AND (p_date_to IS NULL OR g.gift_date <= p_date_to)
     ORDER BY v.gift_date DESC, v.posted_gift_id, v.fund_id NULLS LAST, v.missionary_id NULLS LAST, v.line_number;
    RETURN;
  END IF;

  IF p_fund_id IS NOT NULL THEN
    RETURN QUERY
    WITH candidates AS MATERIALIZED (
      SELECT l.posted_gift_id,
             l.id AS posted_gift_line_id
        FROM public.posted_gift_lines AS l
       WHERE l.tenant_id = p_tenant_id
         AND l.fund_id = p_fund_id
         AND NOT l.is_fee_cover
      UNION
      SELECT l.posted_gift_id,
             l.id AS posted_gift_line_id
        FROM public.posted_gift_successors AS s
        JOIN public.posted_gift_lines AS l
          ON l.tenant_id = p_tenant_id
         AND l.posted_gift_id = s.posted_gift_id
         AND l.id = s.posted_gift_line_id
       WHERE s.tenant_id = p_tenant_id
         AND s.action = 'fund_correction'
         AND s.fund_id = p_fund_id
         AND NOT l.is_fee_cover
    )
    SELECT v.tenant_id,
           v.posted_gift_id,
           g.donation_id,
           v.fund_id,
           v.missionary_id,
           v.legal_entity_id,
           v.donor_id,
           v.is_anonymous,
           v.gift_date,
           v.currency,
           v.effective_amount_cents,
           CASE WHEN v.is_void THEN 0::bigint ELSE private.refund_fee_balance(g.tenant_id, g.id) END AS fee_cover_amount_cents,
           v.recorded_outside_asym,
           g.posted_at
      FROM candidates AS c
      JOIN public.posted_gifts AS g
        ON g.tenant_id = p_tenant_id
       AND g.id = c.posted_gift_id
      JOIN LATERAL (
        SELECT t.fund_id
          FROM private.posted_gift_line_targets AS t
         WHERE t.tenant_id = g.tenant_id
           AND t.posted_gift_id = g.id
           AND t.id = c.posted_gift_line_id
         OFFSET 0
      ) AS target
        ON target.fund_id = p_fund_id
      CROSS JOIN LATERAL (
        SELECT cur.*
          FROM private.posted_gift_current_lines AS cur
         WHERE cur.tenant_id = g.tenant_id
           AND cur.posted_gift_id = g.id
           AND cur.posted_gift_line_id = c.posted_gift_line_id
        OFFSET 0
      ) AS v
     WHERE (p_date_from IS NULL OR g.gift_date >= p_date_from)
       AND (p_date_to IS NULL OR g.gift_date <= p_date_to)
     ORDER BY v.gift_date DESC, v.posted_gift_id, v.fund_id NULLS LAST, v.missionary_id NULLS LAST, v.line_number;
    RETURN;
  END IF;

  RETURN QUERY
  SELECT v.tenant_id,
         v.posted_gift_id,
         g.donation_id,
         v.fund_id,
         v.missionary_id,
         v.legal_entity_id,
         v.donor_id,
         v.is_anonymous,
         v.gift_date,
         v.currency,
         v.effective_amount_cents,
         CASE WHEN v.is_void THEN 0::bigint ELSE private.refund_fee_balance(g.tenant_id, g.id) END AS fee_cover_amount_cents,
         v.recorded_outside_asym,
         g.posted_at
    FROM public.posted_gifts AS g
    JOIN public.posted_gift_lines AS l
      ON l.tenant_id = g.tenant_id
     AND l.posted_gift_id = g.id
     AND NOT l.is_fee_cover
    CROSS JOIN LATERAL (
      SELECT cur.*
        FROM private.posted_gift_current_lines AS cur
       WHERE cur.tenant_id = g.tenant_id
         AND cur.posted_gift_id = g.id
         AND cur.posted_gift_line_id = l.id
      OFFSET 0
    ) AS v
   WHERE g.tenant_id = p_tenant_id
     AND (p_date_from IS NULL OR g.gift_date >= p_date_from)
     AND (p_date_to IS NULL OR g.gift_date <= p_date_to)
   ORDER BY v.gift_date DESC, v.posted_gift_id, v.fund_id NULLS LAST, v.missionary_id NULLS LAST, v.line_number;
END;
$function$;

ALTER FUNCTION public.posted_gift_effective_lines_for_tenant(uuid, uuid, uuid, uuid, date, date) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.posted_gift_effective_lines_for_tenant(uuid, uuid, uuid, uuid, date, date)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.posted_gift_effective_lines_for_tenant(uuid, uuid, uuid, uuid, date, date) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
