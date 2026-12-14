-- EXPAND-EXCEPTION: The revoke on public.missionary_posted_effective_lines(date) restates existing exclusions: PUBLIC, anon, service_role and tenant_guard lack EXECUTE on it, and the same transaction restores the authenticated grant. issue=AL-2681
-- AL-2681 / AL-2671. Add the worker-scoped keyset posted-ledger line page RPC
-- (`public.missionary_posted_lines_page`) delegating to
-- `private.tenant_posted_lines_page`, and upgrade
-- `public.missionary_posted_effective_lines(date)` to resolve the caller worker
-- once with `plan_cache_mode = force_custom_plan` while hiding donor identity
-- for both anonymous gifts and restricted donors. Existing signature, column
-- names/types/order, owner, and grants stay intact. Expand-only; no table or
-- index DDL.
--
-- Down restores `public.missionary_posted_effective_lines(date)` from
-- 20270138010000 with its owner and grants and drops
-- `public.missionary_posted_lines_page(date, date, uuid, integer, integer)`.
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- SET LOCAL statement_timeout = '30s';
--
-- CREATE OR REPLACE FUNCTION public.missionary_posted_effective_lines(
--   p_date_from DATE DEFAULT NULL
-- )
-- RETURNS TABLE(
--   tenant_id UUID,
--   posted_gift_id UUID,
--   donation_id UUID,
--   fund_id UUID,
--   missionary_id UUID,
--   legal_entity_id UUID,
--   donor_id UUID,
--   is_anonymous BOOLEAN,
--   gift_date DATE,
--   currency TEXT,
--   effective_amount_cents BIGINT,
--   fee_cover_amount_cents BIGINT,
--   recorded_outside_asym BOOLEAN,
--   posted_at TIMESTAMPTZ
-- )
-- LANGUAGE plpgsql
-- STABLE
-- PARALLEL UNSAFE
-- SECURITY DEFINER
-- SET search_path = ''
-- AS $$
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
--   SELECT l.tenant_id,
--          l.posted_gift_id,
--          l.donation_id,
--          l.fund_id,
--          l.missionary_id,
--          l.legal_entity_id,
--          CASE WHEN l.is_anonymous IS FALSE THEN l.donor_id ELSE NULL END,
--          l.is_anonymous,
--          l.gift_date,
--          l.currency,
--          l.effective_amount_cents,
--          l.fee_cover_amount_cents,
--          l.recorded_outside_asym,
--          l.posted_at
--     FROM public.posted_gift_effective_lines_for_tenant(
--       v_scope.tenant_id, NULL, NULL, v_scope.worker_id, p_date_from, NULL
--     ) AS l;
-- END;
-- $$;
-- ALTER FUNCTION public.missionary_posted_effective_lines(DATE) OWNER TO postgres;
-- REVOKE ALL ON FUNCTION public.missionary_posted_effective_lines(DATE)
--   FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
-- GRANT EXECUTE ON FUNCTION public.missionary_posted_effective_lines(DATE) TO authenticated;
--
-- DROP FUNCTION public.missionary_posted_lines_page(date, date, uuid, integer, integer);
--
-- NOTIFY pgrst, 'reload schema';
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE FUNCTION public.missionary_posted_lines_page(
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
  donor_visibility AS MATERIALIZED (
    SELECT d.donor_id,
           COALESCE(private.donor_is_restricted_by_id(v_tenant_id, d.donor_id), TRUE) AS is_restricted
      FROM (
        SELECT DISTINCT p.donor_id
          FROM page_rows AS p
         WHERE p.is_anonymous IS FALSE
           AND p.donor_id IS NOT NULL
      ) AS d
  )
  SELECT p.tenant_id,
         p.posted_gift_id,
         p.fund_id,
         p.missionary_id,
         p.legal_entity_id,
         CASE
           WHEN p.is_anonymous IS FALSE
                AND COALESCE(dv.is_restricted, TRUE) IS FALSE
             THEN p.donor_id
         END AS donor_id,
         p.gift_date,
         p.currency,
         p.effective_amount_cents,
         p.recorded_outside_asym,
         p.posted_gift_line_id,
         p.line_number,
         p.designation,
         (
           p.is_anonymous IS NOT FALSE
           OR p.donor_id IS NULL
           OR COALESCE(dv.is_restricted, TRUE) IS NOT FALSE
         ) AS is_anonymous,
         p.is_void
    FROM page_rows AS p
    LEFT JOIN donor_visibility AS dv
      ON dv.donor_id = p.donor_id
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
  donor_visibility AS MATERIALIZED (
    SELECT d.donor_id,
           COALESCE(private.donor_is_restricted_by_id(v_tenant_id, d.donor_id), TRUE) AS is_restricted
      FROM (
        SELECT DISTINCT r.donor_id
          FROM raw_rows AS r
         WHERE r.is_anonymous IS FALSE
           AND r.donor_id IS NOT NULL
      ) AS d
  )
  SELECT r.tenant_id,
         r.posted_gift_id,
         r.donation_id,
         r.fund_id,
         r.missionary_id,
         r.legal_entity_id,
         CASE
           WHEN r.is_anonymous IS FALSE
                AND COALESCE(dv.is_restricted, TRUE) IS FALSE
             THEN r.donor_id
         END AS donor_id,
         (
           r.is_anonymous IS NOT FALSE
           OR r.donor_id IS NULL
           OR COALESCE(dv.is_restricted, TRUE) IS NOT FALSE
         ) AS is_anonymous,
         r.gift_date,
         r.currency,
         r.effective_amount_cents,
         r.fee_cover_amount_cents,
         r.recorded_outside_asym,
         r.posted_at
    FROM raw_rows AS r
    LEFT JOIN donor_visibility AS dv
      ON dv.donor_id = r.donor_id
   ORDER BY r.row_ord;
END;
$function$;

ALTER FUNCTION public.missionary_posted_effective_lines(date) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_posted_effective_lines(date)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_posted_effective_lines(date) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
