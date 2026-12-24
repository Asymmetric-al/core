-- Down for 20270357310000_al2671_partner_recurring_answer.sql.
-- Restores tenant_guard.missionary_recurring_support as it was before that file
-- and drops private.donor_named_to_worker_by_id. Every application release works
-- with either text, so it can run before or after an application rollback.

BEGIN;

SET LOCAL lock_timeout = '5s';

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
              AND g.donor_id IS NOT NULL
              AND private.donor_is_restricted_by_id(g.tenant_id, g.donor_id) IS FALSE
              AND private.donor_is_anonymous_to_recipient_by_id(g.tenant_id, g.donor_id) IS FALSE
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

DROP FUNCTION private.donor_named_to_worker_by_id(uuid, uuid, uuid);

COMMIT;
