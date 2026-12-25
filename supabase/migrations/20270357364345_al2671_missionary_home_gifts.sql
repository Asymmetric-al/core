-- AL-2671: missionary Home reads the gifts it lists, and no longer downloads
-- the worker's whole gift history and every partner to find them.
--
--   * private.worker_posted_gifts(uuid, uuid, date, integer), new, owner only:
--     a worker's posted gifts with something left after refunds, newest first,
--     each once, in one pass over the ledger.
--   * public.missionary_recent_gifts(), new: the calling missionary's newest
--     250 of them. The partner's id is given only where the partner is named
--     to that missionary.
--   * public.missionary_named_partners(uuid[]), new: name, email and picture of
--     the partners asked about who are named to the calling missionary.
--
-- The figures are those of public.missionary_posted_gift_history, added up per
-- gift as the application did. A gift with no entry and no successor row is
-- what was posted: its lines, amounts, anonymity and worker are read directly.
-- Every other gift is read through private.posted_gift_current_lines, which
-- owns the rules for refunds, voids and corrections. The naming rule is
-- private.donor_named_to_worker, as in public.missionary_own_partners.
--
-- The intake row, which says whether a gift is monthly, is joined by
-- organization and id only, and its format is looked at afterwards. With the
-- format in the join, tables without statistics led to a plan that read every
-- intake row of the organization again for each gift.
--
-- The organization and the worker come only from
-- private.require_caller_missionary_worker(). More than 250 partner ids are
-- refused (22023), so an answer is never cut short in silence.
--
-- Nothing is replaced and no row is touched. The running release does not call
-- these functions. No table is locked.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the next
-- run at CREATE FUNCTION (42723). This file has committed when this read-only
-- check is true:
-- Check begins
-- SELECT count(*) = 3
--        AND bool_and(pg_get_userbyid(p.proowner) = 'postgres')
--        AND bool_and(NOT has_function_privilege('anon', p.oid, 'EXECUTE'))
--        AND bool_and(has_function_privilege('authenticated', p.oid, 'EXECUTE') = p.prosecdef) AS committed
--   FROM pg_proc AS p
--  WHERE p.oid IN (
--    to_regprocedure('private.worker_posted_gifts(uuid, uuid, date, integer)'),
--    to_regprocedure('public.missionary_recent_gifts()'),
--    to_regprocedure('public.missionary_named_partners(uuid[])')
--  );
-- Check ends
-- If it is true, add the ledger row (docs/ops/release-job.md, "If the
-- migration committed but its ledger row is missing"). If it is false, nothing
-- was created: run this file again.
--
-- Grants: docs/security/function-execute-grants/al-2671-missionary-home-gifts.md.
-- Down: run this file's rollback_ file as the migrating postgres role, after the
-- release that calls the readers is no longer serving.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = '';

CREATE FUNCTION private.worker_posted_gifts(
  p_tenant_id uuid,
  p_worker_id uuid,
  p_date_from date,
  p_limit integer
)
RETURNS TABLE (
  posted_gift_id uuid,
  donor_id uuid,
  gift_date date,
  currency text,
  amount_cents bigint,
  is_recurring boolean
)
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $function$
  WITH worker_funds AS MATERIALIZED (
    SELECT f.id
      FROM public.funds AS f
     WHERE f.tenant_id = p_tenant_id
       AND f.missionary_id = p_worker_id
  ),
  candidates AS MATERIALIZED (
    SELECT l.posted_gift_id, l.id, l.amount
      FROM public.posted_gift_lines AS l
     WHERE l.tenant_id = p_tenant_id
       AND l.missionary_id = p_worker_id
       AND NOT l.is_fee_cover
    UNION
    SELECT l.posted_gift_id, l.id, l.amount
      FROM worker_funds AS wf
      JOIN public.posted_gift_lines AS l
        ON l.tenant_id = p_tenant_id
       AND l.fund_id = wf.id
     WHERE NOT l.is_fee_cover
    UNION
    SELECT l.posted_gift_id, l.id, l.amount
      FROM worker_funds AS wf
      JOIN public.posted_gift_successors AS s
        ON s.tenant_id = p_tenant_id
       AND s.action = 'fund_correction'
       AND s.fund_id = wf.id
      JOIN public.posted_gift_lines AS l
        ON l.tenant_id = p_tenant_id
       AND l.posted_gift_id = s.posted_gift_id
       AND l.id = s.posted_gift_line_id
     WHERE NOT l.is_fee_cover
  ),
  dated AS MATERIALIZED (
    SELECT g.id AS posted_gift_id,
           g.donor_id,
           g.donation_id,
           g.gift_date,
           g.currency,
           g.is_anonymous,
           c.id AS line_id,
           c.amount,
           EXISTS (
             SELECT 1
               FROM public.posted_gift_successors AS s
              WHERE s.tenant_id = p_tenant_id
                AND s.posted_gift_id = g.id
           )
           OR EXISTS (
             SELECT 1
               FROM public.posted_gift_entries AS e
              WHERE e.tenant_id = p_tenant_id
                AND e.posted_gift_id = g.id
           ) AS changed
      FROM candidates AS c
      JOIN public.posted_gifts AS g
        ON g.tenant_id = p_tenant_id
       AND g.id = c.posted_gift_id
     WHERE p_date_from IS NULL
        OR g.gift_date >= p_date_from
  ),
  effective AS (
    SELECT d.posted_gift_id, d.donor_id, d.donation_id, d.gift_date, d.currency,
           d.is_anonymous, d.amount AS cents
      FROM dated AS d
     WHERE NOT d.changed
    UNION ALL
    SELECT d.posted_gift_id, d.donor_id, d.donation_id, d.gift_date, d.currency,
           v.is_anonymous, v.effective_amount_cents
      FROM dated AS d
     CROSS JOIN LATERAL (
       SELECT cur.missionary_id, cur.is_anonymous, cur.effective_amount_cents
         FROM private.posted_gift_current_lines AS cur
        WHERE cur.tenant_id = p_tenant_id
          AND cur.posted_gift_id = d.posted_gift_id
          AND cur.posted_gift_line_id = d.line_id
       OFFSET 0
     ) AS v
     WHERE d.changed
       AND v.missionary_id = p_worker_id
  ),
  newest AS MATERIALIZED (
    SELECT e.posted_gift_id, e.donor_id, e.donation_id, e.gift_date, e.currency,
           pg_catalog.bool_and(e.is_anonymous IS FALSE) AS open,
           pg_catalog.sum(GREATEST(0::bigint, e.cents))::bigint AS cents
      FROM effective AS e
     GROUP BY e.posted_gift_id, e.donor_id, e.donation_id, e.gift_date, e.currency
    HAVING pg_catalog.sum(GREATEST(0::bigint, e.cents)) > 0
     ORDER BY e.gift_date DESC, e.posted_gift_id DESC
     LIMIT p_limit
  )
  SELECT n.posted_gift_id,
         CASE WHEN n.open THEN n.donor_id END,
         n.gift_date,
         n.currency,
         n.cents,
         (intake.is_recurring AND intake.intake_format = 'line_based') IS TRUE
    FROM newest AS n
    LEFT JOIN public.donations AS intake
      ON intake.tenant_id = p_tenant_id
     AND intake.id = n.donation_id
   ORDER BY n.gift_date DESC, n.posted_gift_id DESC;
$function$;

ALTER FUNCTION private.worker_posted_gifts(uuid, uuid, date, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.worker_posted_gifts(uuid, uuid, date, integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMENT ON FUNCTION private.worker_posted_gifts(uuid, uuid, date, integer) IS
  'AL-2671: a worker''s posted gifts with money left after refunds, newest first, without the donor of an anonymous gift.';

CREATE FUNCTION public.missionary_recent_gifts()
RETURNS TABLE (
  posted_gift_id uuid,
  donor_id uuid,
  gift_date date,
  currency text,
  amount_cents bigint,
  is_recurring boolean
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
ROWS 250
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
  SELECT gift.posted_gift_id,
         CASE
           WHEN private.donor_named_to_worker(donor, v_worker_id)
             THEN gift.donor_id
         END,
         gift.gift_date,
         gift.currency,
         gift.amount_cents,
         gift.is_recurring
    FROM private.worker_posted_gifts(v_tenant_id, v_worker_id, NULL, 250) AS gift
    LEFT JOIN public.donors AS donor
      ON donor.tenant_id = v_tenant_id
     AND donor.id = gift.donor_id
   ORDER BY gift.gift_date DESC, gift.posted_gift_id DESC;
END;
$function$;

ALTER FUNCTION public.missionary_recent_gifts() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_recent_gifts()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_recent_gifts() TO authenticated;

COMMENT ON FUNCTION public.missionary_recent_gifts() IS
  'AL-2671: the calling missionary''s newest 250 posted gifts with money left after refunds, with the partner''s id only where the partner is named to them.';

CREATE FUNCTION public.missionary_named_partners(p_donor_ids uuid[])
RETURNS TABLE (
  id uuid,
  name text,
  email text,
  avatar_url text
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
ROWS 100
SET search_path = ''
AS $function$
DECLARE
  v_tenant_id uuid;
  v_worker_id uuid;
BEGIN
  SELECT s.out_tenant_id, s.out_worker_id
    INTO v_tenant_id, v_worker_id
    FROM private.require_caller_missionary_worker() AS s;

  IF pg_catalog.cardinality(p_donor_ids) > 250 THEN
    RAISE EXCEPTION 'Ask about at most 250 partners at a time.'
      USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT donor.id, donor.name, donor.email, donor.avatar_url
    FROM public.donors AS donor
   WHERE donor.tenant_id = v_tenant_id
     AND donor.id = ANY (p_donor_ids)
     AND private.donor_named_to_worker(donor, v_worker_id);
END;
$function$;

ALTER FUNCTION public.missionary_named_partners(uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_named_partners(uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_named_partners(uuid[]) TO authenticated;

COMMENT ON FUNCTION public.missionary_named_partners(uuid[]) IS
  'AL-2671: of the partners asked about, name, email and picture of those named to the calling missionary.';

NOTIFY pgrst, 'reload schema';

COMMIT;
