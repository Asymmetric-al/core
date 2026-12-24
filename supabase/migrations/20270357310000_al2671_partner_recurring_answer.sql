-- AL-2671: the partner recurring reader answers named partners by the shared
-- naming rule.
--
-- tenant_guard.missionary_recurring_support returns the monthly gifts of the
-- calling worker, one row per line. private.donor_named_to_worker is the shared
-- rule that names a partner to a worker. This reader takes donor_id from it,
-- and p_donor_ids selects by that donor_id.
--
--   * private.donor_named_to_worker_by_id(uuid, uuid, uuid), new: the shared
--     rule for one donor of one organization, false when there is no such
--     donor. tenant_guard cannot read public.donors.giving_preferences, so it
--     asks by id, as it does with private.donor_is_restricted_by_id.
--   * tenant_guard.missionary_recurring_support(uuid, uuid[], integer),
--     replaced: donor_id is given for a gift made by name whose partner the
--     shared rule names, else null. The rows, their order, the limit and every
--     other key are the text the catalog holds.
--
-- The signature, owner, grants, search path and the public wrapper stay as
-- they are, so the running release goes on calling it.
--
-- Locks: metadata only, on the replaced function. No row is read or written.
--
-- Recovery. This file runs in one transaction. A second run fails at its first
-- check ("Unexpected definition of ...") and changes nothing, because the
-- reader is no longer the text it expects. The check is true only once this
-- file has committed. Then follow docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('private.donor_named_to_worker_by_id(uuid,uuid,uuid)') IS NOT NULL
--    AND pg_catalog.strpos(p.prosrc, 'private.donor_named_to_worker_by_id(') > 0 AS committed
--   FROM pg_catalog.pg_proc AS p
--  WHERE p.oid = pg_catalog.to_regprocedure('tenant_guard.missionary_recurring_support(uuid,uuid[],integer)');
-- Check ends
-- Version: 20270357310000.
--
-- Grants: docs/security/function-execute-grants/al-2671-partner-recurring-answer.md.
-- Down: rollback_20270357310000_al2671_partner_recurring_answer.sql.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $check$
BEGIN
  IF (SELECT pg_catalog.md5(p.prosrc)
        FROM pg_catalog.pg_proc AS p
       WHERE p.oid = pg_catalog.to_regprocedure('tenant_guard.missionary_recurring_support(uuid,uuid[],integer)')) IS DISTINCT FROM 'c2e4a30ea3eb0dc90251ea9e47134e6e' THEN
    RAISE EXCEPTION 'Unexpected definition of tenant_guard.missionary_recurring_support(uuid,uuid[],integer)';
  END IF;
END
$check$;

CREATE FUNCTION private.donor_named_to_worker_by_id(p_tenant_id uuid, p_donor_id uuid, p_worker_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(
    (
      SELECT private.donor_named_to_worker(d, p_worker_id)
        FROM public.donors AS d
       WHERE d.tenant_id = p_tenant_id
         AND d.id = p_donor_id
    ),
    FALSE
  );
$$;

ALTER FUNCTION private.donor_named_to_worker_by_id(uuid, uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.donor_named_to_worker_by_id(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.donor_named_to_worker_by_id(uuid, uuid, uuid) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.missionary_recurring_support(p_tenant uuid, p_donor_ids uuid[] DEFAULT NULL::uuid[], p_limit integer DEFAULT 100)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_worker uuid;
  v_limit integer;
  v_rows jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant, 'partners.add');

  IF v_ctx.role IS DISTINCT FROM 'missionary' THEN
    RAISE EXCEPTION 'active missionary assignment required' USING ERRCODE = '42501';
  END IF;

  v_worker := tenant_guard.own_ministry(v_ctx);
  v_limit := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500);

  WITH "support" AS (
    SELECT g.id AS group_id,
           g.created_at,
           g.commitment_status,
           g.currency,
           l.id AS line_id,
           CASE
             WHEN g.is_anonymous IS FALSE
              AND private.donor_named_to_worker_by_id(g.tenant_id, g.donor_id, v_worker)
             THEN g.donor_id
           END AS donor_id,
           (SELECT COALESCE(b.active_cents, t.amount_cents)
              FROM public.recurring_line_terms AS t
              JOIN public.recurring_cohorts AS c ON c.tenant_id = t.tenant_id AND c.group_id = t.group_id
              LEFT JOIN public.recurring_execution_legs AS x ON x.tenant_id = t.tenant_id AND x.cohort_id = c.id AND x.is_current
              LEFT JOIN public.recurring_item_bindings AS b ON b.tenant_id = t.tenant_id AND b.leg_id = x.id AND b.line_id = t.line_id AND b.is_current
             WHERE t.tenant_id = l.tenant_id AND t.group_id = l.group_id AND t.line_id = l.id AND t.by_kind = 'intake'
             ORDER BY t.version_num DESC
             LIMIT 1) AS amount_cents
      FROM public.recurring_lines AS l
      JOIN public.recurring_groups AS g ON g.tenant_id = l.tenant_id AND g.id = l.group_id
     WHERE l.tenant_id = v_ctx.tenant_id
       AND l.missionary_id = v_worker
       AND l.status = 'active'
       AND g.needs_proof IS FALSE
  ), "shown" AS (
    SELECT s.*
      FROM "support" AS s
     WHERE s.amount_cents IS NOT NULL
       AND (p_donor_ids IS NULL OR s.donor_id = ANY (p_donor_ids))
     ORDER BY s.created_at DESC, s.line_id
     LIMIT v_limit
  ), "skips" AS (
    SELECT DISTINCT ON (s.group_id) s.group_id,
           private.recurring_schedule_facts(v_ctx.tenant_id, c.id,
             CASE WHEN s.commitment_status IN ('active', 'past_due')
                  THEN private.recurring_next_date(e.giving_tz, e.anchor_day, e.final_date) END) AS facts
      FROM "shown" AS s
      JOIN public.recurring_cohorts AS c ON c.tenant_id = v_ctx.tenant_id AND c.group_id = s.group_id
      JOIN public.recurring_schedule_epochs AS e ON e.tenant_id = c.tenant_id AND e.cohort_id = c.id
     ORDER BY s.group_id, c.created_at DESC, c.id DESC, e.epoch_num DESC
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'donor_id', s.donor_id,
           'amount_cents', s.amount_cents,
           'currency', s.currency,
           'status', s.commitment_status,
           'next_date', sk.facts -> 'next_date',
           -- A donor's request is shown once it holds, never while it is open.
           'skipped_next', CASE WHEN sk.facts #>> '{skip,state}' = 'confirmed' THEN sk.facts #> '{skip,date}' END,
           'pause', CASE WHEN sk.facts #>> '{pause,state}' IN ('paused', 'resume_blocked')
                         THEN pg_catalog.jsonb_build_object('resumes_on', sk.facts #> '{pause,resumes_on}',
                           'indefinite', sk.facts #>> '{pause,starts_on}' IS NOT NULL AND sk.facts #>> '{pause,resumes_on}' IS NULL) END,
           'skipped_dates', COALESCE(sk.facts -> 'skipped_dates', '[]'::jsonb),
           'invoice_status', (
             SELECT i.invoice_status
               FROM public.recurring_invoices AS i
              WHERE i.tenant_id = v_ctx.tenant_id
                AND i.group_id = s.group_id
              ORDER BY i.period_start DESC NULLS LAST, i.period_end DESC NULLS LAST,
                       i.created_at DESC, i.id DESC
              LIMIT 1)
         ) ORDER BY s.created_at DESC, s.line_id), '[]'::jsonb)
    INTO v_rows
    FROM "shown" AS s
    LEFT JOIN "skips" AS sk ON sk.group_id = s.group_id;

  RETURN v_rows;
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
