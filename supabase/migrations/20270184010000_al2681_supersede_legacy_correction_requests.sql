-- Supersede any remaining pending legacy contribution correction requests
-- (posted_gift_id IS NULL AND status = 'pending') and dismiss their open or
-- in_progress approval tasks as the legacy correction execution path and
-- decision endpoint retire (AL-2681 / AL-2671).
--
-- Posted-gift change requests (posted_gift_id IS NOT NULL) and their tasks,
-- completed/dismissed/suppressed tasks, and unrelated tasks are untouched.
--
-- Locks for this transaction: ROW EXCLUSIVE on
-- public.contribution_correction_requests and public.mission_control_tasks
-- only for matching pending legacy rows and their open/in_progress approval
-- tasks (0 rows in seed/fixture). No DDL, no schema objects dropped
-- (expand-only).
--
-- Row triggers:
--   - public.contribution_correction_requests: no trigger fires
--     (enforce_contribution_correction_requests_tenant_refs only fires on
--     UPDATE OF tenant_id, donation_id, requested_by_profile_id,
--     decided_by_profile_id, applied_adjustment_id, approval_task_id,
--     follow_up_task_id).
--   - public.mission_control_tasks: deferred_payment_attention_task
--     (AFTER UPDATE OF status, urgency, issue_type, description) fires only
--     WHEN (NEW.source_module = 'payments'), so legacy approval tasks
--     (source_module = 'contribution_operations') do not trigger it.
--
-- Recovery probe:
--   SELECT
--     (SELECT count(*) FROM public.contribution_correction_requests
--       WHERE posted_gift_id IS NULL AND status = 'pending') AS pending_legacy,
--     (SELECT count(*) FROM public.contribution_correction_requests AS req
--        JOIN public.mission_control_tasks AS mct
--          ON mct.tenant_id = req.tenant_id AND mct.id = req.approval_task_id
--       WHERE req.posted_gift_id IS NULL
--         AND req.status = 'superseded'
--         AND req.decision_reason = 'Retired with the legacy correction path (AL-2681)'
--         AND mct.status IN ('open', 'in_progress')) AS open_superseded_tasks;
--   -- Expected: 0, 0
--
-- Down begins
--   -- Note: near-exact data rollback; earlier updated_at timestamps are lost,
--   -- and approval tasks that were in_progress return as open.
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   UPDATE public.contribution_correction_requests
--      SET status = 'pending',
--          decided_at = NULL,
--          decision_reason = NULL,
--          updated_at = now()
--    WHERE posted_gift_id IS NULL
--      AND status = 'superseded'
--      AND decision_reason = 'Retired with the legacy correction path (AL-2681)';
--   UPDATE public.mission_control_tasks
--      SET status = 'open',
--          dismissed_at = NULL,
--          dismissed_reason = NULL,
--          updated_at = now()
--    WHERE status = 'dismissed'
--      AND dismissed_reason = 'Retired with the legacy correction path (AL-2681)';
--   COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  v_superseded_count integer := 0;
  v_dismissed_task_count integer := 0;
BEGIN
  WITH superseded_requests AS (
    UPDATE public.contribution_correction_requests
       SET status = 'superseded',
           decided_at = now(),
           decision_reason = 'Retired with the legacy correction path (AL-2681)',
           updated_at = now()
     WHERE posted_gift_id IS NULL
       AND status = 'pending'
    RETURNING tenant_id, approval_task_id
  ),
  dismissed_tasks AS (
    UPDATE public.mission_control_tasks AS mct
       SET status = 'dismissed',
           dismissed_at = now(),
           dismissed_reason = 'Retired with the legacy correction path (AL-2681)',
           updated_at = now()
      FROM (
        SELECT DISTINCT tenant_id, approval_task_id
          FROM superseded_requests
         WHERE approval_task_id IS NOT NULL
      ) AS target_tasks
     WHERE mct.tenant_id = target_tasks.tenant_id
       AND mct.id = target_tasks.approval_task_id
       AND mct.status IN ('open', 'in_progress')
    RETURNING mct.id
  )
  SELECT (SELECT count(*) FROM superseded_requests),
         (SELECT count(*) FROM dismissed_tasks)
    INTO v_superseded_count, v_dismissed_task_count;

  RAISE NOTICE 'Superseded % pending legacy contribution correction request(s) and dismissed % open approval task(s) (AL-2681).',
    v_superseded_count,
    v_dismissed_task_count;
END;
$$;

COMMIT;
