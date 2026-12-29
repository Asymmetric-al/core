-- Rollback of 20270357366632_al2899_case_files.sql.
-- Refuses while an upload or a kept file of a sealed case exists: a kept file
-- cannot be deleted, and nothing else says which case it belongs to.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.sealed_care_files, private.stored_files
  IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.stored_files WHERE kind = 'sealed_care_file') THEN
    RAISE EXCEPTION 'Files of sealed cases exist: this migration cannot be rolled back'
      USING ERRCODE = '55000';
  END IF;
END;
$$;

DROP FUNCTION public.start_sealed_care_file(TEXT, TEXT, BIGINT);
DROP FUNCTION public.pending_sealed_care_file(UUID);
DROP FUNCTION public.add_sealed_care_file(UUID, UUID, TEXT);
DROP FUNCTION public.sealed_care_case_files(UUID, TIMESTAMPTZ, UUID);
DROP FUNCTION public.open_sealed_care_file(UUID);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.start_sealed_care_file(UUID, TEXT, TEXT, BIGINT);
DROP FUNCTION tenant_guard.pending_sealed_care_file(UUID, UUID);
DROP FUNCTION tenant_guard.add_sealed_care_file(UUID, UUID, UUID, TEXT);
DROP FUNCTION tenant_guard.sealed_care_case_files(UUID, UUID, TIMESTAMPTZ, UUID);
DROP FUNCTION tenant_guard.open_sealed_care_file(UUID, UUID);

CREATE OR REPLACE FUNCTION tenant_guard.sealed_care_case_log(
  p_tenant_id UUID,
  p_case_id UUID,
  p_before TIMESTAMPTZ,
  p_before_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_items JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'care.access');
  IF tenant_guard.sealed_care_standing(v_ctx.tenant_id, p_case_id, v_ctx.actor_id) IS DISTINCT FROM 'lead' THEN
    RAISE EXCEPTION 'Not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'id', page.id,
             'action', page.action,
             'actor_name', private.profile_display_name(page.actor_user_id),
             'person_name', CASE
               WHEN page.person_user_id IS NOT NULL
               THEN private.profile_display_name(page.person_user_id)
             END,
             'care_role', page.care_role,
             'logged_at', page.logged_at
           ) ORDER BY page.logged_at DESC, page.id DESC
         ), '[]'::JSONB)
    INTO v_items
    FROM (
      SELECT l.id, l.action, l.actor_user_id, l.person_user_id, l.care_role, l.logged_at
        FROM private.sealed_care_log AS l
       WHERE l.tenant_id = v_ctx.tenant_id
         AND (
           l.case_id = p_case_id
           OR l.intake_id IN (
             SELECT i.id
               FROM private.sealed_care_intakes AS i
              WHERE i.tenant_id = v_ctx.tenant_id AND i.case_id = p_case_id
           )
         )
         AND (p_before IS NULL OR p_before_id IS NULL OR (l.logged_at, l.id) < (p_before, p_before_id))
       ORDER BY l.logged_at DESC, l.id DESC
       LIMIT 51
    ) AS page;

  RETURN pg_catalog.jsonb_build_object(
    'items', CASE WHEN pg_catalog.jsonb_array_length(v_items) > 50 THEN v_items - 50 ELSE v_items END,
    'has_more', pg_catalog.jsonb_array_length(v_items) > 50
  );
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP INDEX private.sealed_care_log_file_idx;
ALTER TABLE private.sealed_care_log
  DROP CONSTRAINT sealed_care_log_file_check,
  DROP CONSTRAINT sealed_care_log_file_same_tenant_fk,
  DROP CONSTRAINT sealed_care_log_action_check,
  ADD CONSTRAINT sealed_care_log_action_check CHECK (action IN (
    'case_started', 'case_closed', 'case_reopened',
    'participant_added', 'participant_removed', 'participant_changed',
    'entry_added', 'case_opened', 'case_opened_in_emergency',
    'emergency_started', 'emergency_ended', 'case_taken_over',
    'emergency_reviewed',
    'receiver_named', 'receiver_removed',
    'intake_transferred', 'intake_opened', 'intake_opened_in_emergency',
    'intake_closed', 'intake_reopened', 'intake_linked'
  ));
ALTER TABLE private.sealed_care_log DROP COLUMN file_id;
DROP TABLE private.sealed_care_files;
DELETE FROM private.file_kinds WHERE kind = 'sealed_care_file';

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
