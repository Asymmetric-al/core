-- AL-612. Thin /crm/tasks work-queue reader over the existing safe authorized
-- task projection (public.mission_control_attention_items) joined to
-- public.mission_control_tasks assignment and lifecycle metadata inside
-- tenant_guard's existing scope (20261123030300, 20270357364050).
-- Locks. Two new functions only; no table locks, no schema changes, no new
-- table or column grants.
-- Recovery. A second run stops at CREATE FUNCTION (42723). Check for commit with
--   SELECT to_regprocedure('public.crm_task_rows(uuid,text)') IS NOT NULL;
-- Down: rollback_20270357475155_al612_crm_tasks.sql

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION tenant_guard.crm_task_assignments(p_tenant_id uuid)
RETURNS TABLE (
  task_id uuid,
  status text,
  due_at timestamptz,
  assigned_to_me boolean,
  is_assigned boolean,
  created_at timestamptz,
  updated_at timestamptz
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_caps text[];
  v_caller uuid;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.crm.manage');
  v_caps := authz.assignment_capabilities(v_ctx.assignment_id);
  v_caller := private.caller_profile_id();

  RETURN QUERY
    SELECT t.id AS task_id,
           t.status,
           t.due_at,
           (v_caller IS NOT NULL AND t.assignee_profile_id IS NOT DISTINCT FROM v_caller) AS assigned_to_me,
           (t.assignee_profile_id IS NOT NULL) AS is_assigned,
           t.created_at,
           t.updated_at
      FROM public.mission_control_tasks AS t
     WHERE t.tenant_id = v_ctx.tenant_id
       AND t.status IN ('open', 'in_progress')
       AND t.source_module NOT LIKE 'member_care%'
       AND EXISTS (
         SELECT 1
           FROM public.mission_control_attention_items AS a
          WHERE a.tenant_id = t.tenant_id
            AND a.task_id = t.id
            AND a.status = 'open'
            AND a.issue_type <> 'crm_post_failed'
            AND a.issue_type NOT LIKE 'member_care%'
            AND (a.issue_type NOT IN (
                  'payment_event_deferred', 'payment_unmatched',
                  'payment_refund_review', 'payment_dispute',
                  'recurring_request_unconfirmed', 'receipt_answer_missing',
                  'recurring_reconciliation', 'recurring_retry_fired',
                  'recurring_skip_paid', 'recurring_pause_paid',
                  'recurring_subscription_conflict', 'recurring_resume_blocked',
                  'recurring_collection_changed', 'recurring_pause_overran'
                 )
                 OR 'contributions.apply_corrections' = ANY(v_caps))
            AND (a.issue_type NOT IN ('payment_account_disconnected', 'payment_account_restricted')
                 OR 'payments.manage_account' = ANY(v_caps))
       );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.crm_task_assignments(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.crm_task_assignments(uuid) TO authenticated;
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.crm_task_assignments(uuid) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.crm_task_rows(p_tenant_id uuid, p_term text DEFAULT NULL)
RETURNS TABLE (
  tenant_id uuid,
  task_id uuid,
  summary text,
  summary_sort text,
  issue_type text,
  urgency text,
  urgency_rank smallint,
  status text,
  due_at timestamptz,
  assigned_to_me boolean,
  is_assigned boolean,
  first_seen_at timestamptz,
  last_seen_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz
)
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_tasks jsonb;
BEGIN
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(m)), '[]'::jsonb)
    INTO v_tasks
    FROM tenant_guard.crm_task_assignments(p_tenant_id) AS m;

  IF authz.current_tenant_id() IS DISTINCT FROM p_tenant_id
     OR authz.staff_read() IS NOT TRUE
     OR authz.assignment_holds('admin.crm.manage') IS NOT TRUE THEN
    RAISE EXCEPTION 'CRM staff access required' USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.jsonb_array_length(v_tasks) = 0 THEN
    RETURN;
  END IF;

  RETURN QUERY
    WITH term AS MATERIALIZED (
      SELECT s.plain, s.pattern
        FROM authz.search_term(p_term) AS s
       WHERE p_term IS NOT NULL AND pg_catalog.btrim(p_term) <> ''
    ),
    visible_attention AS (
      SELECT DISTINCT ON (a.task_id)
             a.tenant_id,
             a.task_id,
             a.summary,
             a.issue_type,
             a.urgency,
             a.first_seen_at,
             a.last_seen_at
        FROM public.mission_control_attention_items AS a
       WHERE a.tenant_id = p_tenant_id
         AND a.task_id IS NOT NULL
         AND a.status = 'open'
         AND a.issue_type <> 'crm_post_failed'
         AND a.issue_type NOT LIKE 'member_care%'
       ORDER BY a.task_id, a.last_seen_at DESC, a.id DESC
    )
    SELECT a.tenant_id,
           a.task_id,
           a.summary,
           pg_catalog.left(a.summary, 200) AS summary_sort,
           a.issue_type,
           a.urgency,
           CASE a.urgency
             WHEN 'critical' THEN 0::smallint
             WHEN 'high' THEN 1::smallint
             ELSE 2::smallint
           END AS urgency_rank,
           m.status,
           m.due_at,
           m.assigned_to_me,
           m.is_assigned,
           a.first_seen_at,
           a.last_seen_at,
           m.created_at,
           m.updated_at
      FROM visible_attention AS a
      JOIN pg_catalog.jsonb_to_recordset(v_tasks) AS m(
             task_id uuid,
             status text,
             due_at timestamptz,
             assigned_to_me boolean,
             is_assigned boolean,
             created_at timestamptz,
             updated_at timestamptz
           )
        ON m.task_id = a.task_id
     WHERE p_term IS NULL
        OR pg_catalog.btrim(p_term) = ''
        OR EXISTS (
          SELECT 1
            FROM term
           WHERE authz.search_matches(a.summary, term.plain, term.pattern)
              OR authz.search_matches(
                   pg_catalog.replace(a.issue_type, '_', ' '),
                   term.plain,
                   term.pattern
                 )
        );
END;
$$;

REVOKE ALL ON FUNCTION public.crm_task_rows(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.crm_task_rows(uuid, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
