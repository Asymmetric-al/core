-- AL-3339, ISM-23. The single-conversation dialog names the inbox the
-- agent reviewed. Hold the conversation lock from that check through the
-- original command, which still owns the move, assignment and audit writes.
-- The five-argument command stays available to the running release.
--
-- Recovery. A second run stops at CREATE FUNCTION (42723) and changes
-- nothing. The helper and both signatures exist once the transaction commits.
-- Check begins
-- SELECT pg_catalog.to_regprocedure('tenant_guard.support_move_conversation(uuid,text,text,text,boolean,text)') IS NOT NULL
--    AND pg_catalog.to_regprocedure('public.support_move_conversation(uuid,text,text,text,boolean,text)') IS NOT NULL
--    AND pg_catalog.to_regprocedure('tenant_guard.support_move_staff_access(uuid,uuid)') IS NOT NULL;
-- Check ends
--
-- Down: rollback_20270357369050_al3339_support_move_source.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.support_move_conversation(
  p_tenant_id UUID,
  p_conversation_id TEXT,
  p_destination_inbox_id TEXT,
  p_reason TEXT,
  p_confirm_resolved BOOLEAN,
  p_source_inbox_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_inbox_id TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  IF (p_source_inbox_id ~ '[^[:space:]]') IS NOT TRUE THEN
    RAISE EXCEPTION 'A source inbox is required.' USING ERRCODE = '22023';
  END IF;

  SELECT c.inbox_id INTO v_inbox_id
    FROM public.support_conversations AS c
   WHERE c.tenant_id = v_ctx.tenant_id AND c.id = p_conversation_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'failed', 'conversationId', p_conversation_id,
      'code', 'conversation_not_found',
      'message', 'This conversation is not available to move.'
    );
  END IF;

  IF v_inbox_id IS DISTINCT FROM p_source_inbox_id THEN
    RETURN pg_catalog.jsonb_build_object(
      'status', 'failed', 'conversationId', p_conversation_id,
      'code', 'source_inbox_changed',
      'message', 'This conversation has moved to another inbox. Refresh and review it before moving it again.'
    );
  END IF;

  RETURN tenant_guard.support_move_conversation(
    v_ctx.tenant_id, p_conversation_id, p_destination_inbox_id, p_reason, p_confirm_resolved
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.support_move_conversation(UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.support_move_conversation(UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT)
  TO authenticated;

-- The staff membership can end while the Support agent stays active.
-- A concurrent revoke must settle before we retain that assignment, or
-- wait until this move commits. Each command already holds the conversation.
CREATE FUNCTION tenant_guard.support_move_staff_access(p_tenant_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM authz.memberships AS m
     WHERE m.tenant_id = p_tenant_id AND m.user_id = p_user_id
       AND m.role = 'staff' AND m.is_active AND m.revoked_at IS NULL
     FOR SHARE OF m
  );
$$;

REVOKE ALL ON FUNCTION tenant_guard.support_move_staff_access(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

DO $moves$
DECLARE
  target regprocedure;
  definition text;
  prior constant text := 'AND a.id = v_conv.assignee_agent_id;';
  revised constant text := 'AND a.id = v_conv.assignee_agent_id AND tenant_guard.support_move_staff_access(a.tenant_id, a.user_id);';
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'tenant_guard.support_move_conversation(uuid,text,text,text,boolean)'::regprocedure,
    'tenant_guard.support_bulk_move_conversations(uuid,text[],text,text,boolean)'::regprocedure,
    'tenant_guard.support_retry_bulk_move(uuid,uuid,boolean)'::regprocedure
  ] LOOP
    definition := pg_catalog.pg_get_functiondef(target);
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, prior)) <> 2 THEN
      RAISE EXCEPTION 'Unexpected assignee check in %', target;
    END IF;
    EXECUTE pg_catalog.replace(definition, prior, revised);
  END LOOP;
END;
$moves$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.support_move_conversation(
  p_tenant_id UUID,
  p_conversation_id TEXT,
  p_destination_inbox_id TEXT,
  p_reason TEXT,
  p_confirm_resolved BOOLEAN,
  p_source_inbox_id TEXT
)
RETURNS JSONB
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.support_move_conversation(
    p_tenant_id, p_conversation_id, p_destination_inbox_id, p_reason, p_confirm_resolved, p_source_inbox_id
  );
$$;

REVOKE ALL ON FUNCTION public.support_move_conversation(UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.support_move_conversation(UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT)
  TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
