-- AL-2671: the Partners page asks which partners have a gift, and no longer
-- downloads the worker's whole gift history to find out.
--
--   * public.missionary_partners_with_gifts(uuid[]), new: of the partners asked
--     about, those with at least one posted gift to the caller's ministry that
--     may be shown with their name. A gift refunded in full or voided counts,
--     because the page only decides between "No gifts yet" and a dash.
--
-- The rule is that of public.missionary_posted_effective_lines, which the page
-- read before:
--   - the gift has a line, other than the fee line, that goes to the worker
--     after fund corrections (private.posted_gift_line_targets);
--   - the gift is not anonymous after corrections
--     (private.posted_gift_revision_state);
--   - the partner is not restricted (private.worker_visible_donor_ids).
-- The answer holds ids the caller sent, so it names nobody new. The
-- organization and the worker come only from
-- private.require_caller_missionary_worker(). More than 250 ids are refused
-- (22023), so an answer is never cut short in silence.
--
-- Each partner's gifts are found through posted_gifts_tenant_donor_date_idx and
-- the search stops at the first match. OFFSET 0 keeps the planner from joining
-- the whole ledger when table statistics are missing.
--
-- Nothing is replaced and no row is touched. The running release does not call
-- this function. No table is locked.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the next
-- run at CREATE FUNCTION (42723). This file has committed when this read-only
-- check is true:
-- Check begins
-- SELECT count(*) = 1
--        AND bool_and(pg_get_userbyid(p.proowner) = 'postgres')
--        AND bool_and(p.prosecdef)
--        AND bool_and(has_function_privilege('authenticated', p.oid, 'EXECUTE'))
--        AND bool_and(NOT has_function_privilege('anon', p.oid, 'EXECUTE')) AS committed
--   FROM pg_proc AS p
--  WHERE p.oid = to_regprocedure('public.missionary_partners_with_gifts(uuid[])');
-- Check ends
-- If it is true, add the ledger row (docs/ops/release-job.md, "If the
-- migration committed but its ledger row is missing"). If it is false, nothing
-- was created: run this file again.
--
-- Grants: docs/security/function-execute-grants/al-2671-partners-with-gifts.md.
-- Down: run rollback_20270357354700_al2671_partners_with_gifts.sql as the
-- migrating postgres role, after the release that calls the reader is no longer
-- serving.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = '';

CREATE FUNCTION public.missionary_partners_with_gifts(p_donor_ids uuid[])
RETURNS TABLE (donor_id uuid)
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
  SELECT partner.donor_id
    FROM private.worker_visible_donor_ids(v_tenant_id, p_donor_ids) AS partner
   WHERE EXISTS (
     SELECT 1
       FROM public.posted_gifts AS gift
      WHERE gift.tenant_id = v_tenant_id
        AND gift.donor_id = partner.donor_id
        AND EXISTS (
          SELECT 1
            FROM private.posted_gift_line_targets AS target
           WHERE target.tenant_id = gift.tenant_id
             AND target.posted_gift_id = gift.id
             AND target.missionary_id = v_worker_id
             AND NOT target.is_fee_cover
          OFFSET 0
        )
        AND EXISTS (
          SELECT 1
            FROM private.posted_gift_revision_state AS state
           WHERE state.tenant_id = gift.tenant_id
             AND state.posted_gift_id = gift.id
             AND state.is_anonymous IS FALSE
          OFFSET 0
        )
     OFFSET 0
   );
END;
$function$;

ALTER FUNCTION public.missionary_partners_with_gifts(uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_partners_with_gifts(uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_partners_with_gifts(uuid[]) TO authenticated;

COMMENT ON FUNCTION public.missionary_partners_with_gifts(uuid[]) IS
  'AL-2671: of the partners asked about, those with a posted gift to the calling missionary''s ministry that may be shown with their name, refunded gifts included.';

COMMIT;
