-- AL-3339 / ISM-16. A staff withdrawal applies only to an approved update.
-- The author may have edited it back into review since the dialog opened.
-- Check the state under the existing post lock, before any write or audit.
-- No table change, data rewrite, grant change or new lock order.
-- An application rollback needs no SQL. To restore the earlier behavior,
-- restore tenant_guard.review_ministry_update from 20261129070000_wp7_2a_images.sql
-- in a forward migration. That would allow stale withdrawals again.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION tenant_guard.review_ministry_update(
  p_ctx tenant_guard.command_context,
  p_post_id UUID,
  p_decision TEXT,
  p_version INTEGER,
  p_reason TEXT
)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_reason TEXT;
  v_ministry UUID;
  v_post RECORD;
  v_withheld BOOLEAN;
BEGIN
  PERFORM tenant_guard.lock_live_assignment(p_ctx, 'updates.review');
  v_reason := private.normalize_safety_text(p_reason);
  IF p_decision IN ('rejected', 'withdrawn') AND v_reason IS NULL THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;
  SELECT post.ministry_assignment_id
    INTO v_ministry
    FROM public.posts AS post
   WHERE post.id = p_post_id
     AND post.tenant_id = p_ctx.tenant_id;
  IF v_ministry IS NOT NULL THEN
    SELECT party.security_level IN ('restricted', 'high_risk') OR party.do_not_publish
      INTO v_withheld
      FROM public.missionaries AS worker
      JOIN public.parties AS party
        ON party.tenant_id = worker.tenant_id
       AND party.id = worker.party_id
     WHERE worker.tenant_id = p_ctx.tenant_id
       AND worker.id = v_ministry
       FOR SHARE OF party;
  END IF;
  SELECT post.id, post.review_state, post.status, post.author_user_id,
         post.ministry_assignment_id, post.content_version
    INTO v_post
    FROM public.posts AS post
   WHERE post.id = p_post_id
     AND post.tenant_id = p_ctx.tenant_id
     FOR UPDATE;
  IF NOT FOUND
     OR v_post.ministry_assignment_id IS DISTINCT FROM v_ministry
     OR v_post.status IS DISTINCT FROM 'published' THEN
    RAISE EXCEPTION 'tenant_guard: no such update in this tenant' USING ERRCODE = '42501';
  END IF;
  IF p_decision = 'approved' THEN
    IF v_post.author_user_id IS NOT DISTINCT FROM p_ctx.actor_id OR v_post.author_user_id IS NULL THEN
      RAISE EXCEPTION 'tenant_guard: an update is approved by a person other than its author'
        USING ERRCODE = '42501';
    END IF;
    IF v_post.review_state IS DISTINCT FROM 'submitted' THEN
      RAISE EXCEPTION 'Only a submitted update can be approved' USING ERRCODE = '22023';
    END IF;
    IF v_withheld THEN
      RAISE EXCEPTION 'The worker''s updates are withheld while they are restricted'
        USING ERRCODE = '22023';
    END IF;
  ELSIF p_decision = 'rejected' THEN
    IF v_post.review_state IS DISTINCT FROM 'submitted' THEN
      RAISE EXCEPTION 'Only a submitted update can be rejected' USING ERRCODE = '22023';
    END IF;
  ELSIF p_decision = 'withdrawn' THEN
    IF v_post.review_state = 'withdrawn' THEN
      RAISE EXCEPTION 'The update is already withdrawn' USING ERRCODE = '22023';
    ELSIF v_post.review_state IS DISTINCT FROM 'approved' THEN
      RAISE EXCEPTION 'Only an approved update can be withdrawn by a reviewer' USING ERRCODE = '22023';
    END IF;
  ELSE
    RAISE EXCEPTION 'Unknown decision' USING ERRCODE = '22023';
  END IF;
  IF p_decision IN ('approved', 'rejected') AND v_post.content_version IS DISTINCT FROM p_version THEN
    RAISE EXCEPTION 'The update changed since it was read' USING ERRCODE = '22023';
  END IF;
  UPDATE public.posts AS post
     SET review_state = p_decision,
         reviewed_by = p_ctx.actor_id,
         reviewed_by_assignment_id = p_ctx.assignment_id,
         reviewed_at = pg_catalog.now(),
         review_reason = v_reason
   WHERE post.id = v_post.id;
  IF p_decision = 'approved' THEN
    PERFORM private.record_media_uses(p_ctx.tenant_id, v_post.id, p_ctx.actor_id);
  END IF;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    p_ctx.tenant_id,
    p_ctx.actor_id,
    'ministry_update.' || p_decision,
    'post',
    v_post.id::TEXT,
    pg_catalog.jsonb_build_object('assignment_id', p_ctx.assignment_id, 'reason', v_reason)
  );
END;
$$;

COMMIT;
