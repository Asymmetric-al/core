-- WP4b Wave 3: Settings, Moderation, Operations and Email (AL-2677).
-- Expand-only migration. Moves admin locations, Mission Control automations,
-- the workflow notification policy, PDF Studio templates, comment moderation,
-- Email Studio templates and Resend connection settings onto caller-token
-- RLS reads and tenant_guard human commands; adds the Ruling 3 (W4b-R26)
-- mail-secret readers, the Ruling 2 export and suppression audit writers, a
-- staff workflow-summary reader, and the hygiene fold-ins (exact email
-- dispatch context shape, required role-change concurrency token).
-- public.atomic_delete_comment_thread stays for the live release. The Down
-- keeps the stricter change_membership_role bodies: every caller of both
-- releases passes the concurrency token, so the refusal of a missing token
-- is compatible with a rolled-back build.
--
-- Check begins
-- SELECT
--   (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--     WHERE n.nspname = 'tenant_guard' AND p.proname IN (
--       'upsert_admin_location', 'delete_admin_location',
--       'save_mission_control_automation_rule',
--       'upsert_workflow_notification_policy',
--       'create_pdf_template', 'update_pdf_template', 'archive_pdf_template',
--       'update_admin_post_comment', 'delete_admin_post_comment_thread',
--       'create_email_template', 'update_email_template',
--       'delete_email_template', 'duplicate_email_template',
--       'restore_email_template_version',
--       'upsert_tenant_email_settings', 'disconnect_tenant_email_settings',
--       'mark_tenant_email_settings_inbound_proven', 'mail_read_test_sender',
--       'record_tenant_email_provider_facts',
--       'record_export_audit', 'record_mail_suppression_audit'
--     )) AS tenant_guard_count,
--   (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--     WHERE n.nspname = 'public' AND p.proname IN (
--       'admin_comment_authors', 'admin_workflow_run_summaries',
--       'mail_read_tenant_sender'
--     )) AS reader_count,
--   (SELECT count(*) FROM pg_policies
--     WHERE schemaname = 'public'
--       AND policyname = 'tenant_guard_dispatch_insert_allowlist') AS dispatch_policy;
-- Check ends
--
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
--
-- DROP FUNCTION IF EXISTS public.upsert_admin_location(uuid, uuid, text, double precision, double precision, text, text, text, text);
-- DROP FUNCTION IF EXISTS public.delete_admin_location(uuid, uuid);
-- DROP FUNCTION IF EXISTS public.save_mission_control_automation_rule(uuid, uuid, text, text, jsonb, jsonb, jsonb, text, boolean, text);
-- DROP FUNCTION IF EXISTS public.upsert_workflow_notification_policy(uuid, jsonb);
-- DROP FUNCTION IF EXISTS public.create_pdf_template(uuid, jsonb);
-- DROP FUNCTION IF EXISTS public.update_pdf_template(uuid, uuid, jsonb);
-- DROP FUNCTION IF EXISTS public.archive_pdf_template(uuid, uuid);
-- DROP FUNCTION IF EXISTS public.update_admin_post_comment(uuid, uuid, text);
-- DROP FUNCTION IF EXISTS public.delete_admin_post_comment_thread(uuid, uuid, text, text);
-- DROP FUNCTION IF EXISTS public.create_email_template(uuid, jsonb, jsonb);
-- DROP FUNCTION IF EXISTS public.update_email_template(uuid, uuid, integer, jsonb, jsonb, boolean);
-- DROP FUNCTION IF EXISTS public.delete_email_template(uuid, uuid);
-- DROP FUNCTION IF EXISTS public.duplicate_email_template(uuid, uuid, integer, jsonb);
-- DROP FUNCTION IF EXISTS public.restore_email_template_version(uuid, uuid, integer, integer, jsonb, boolean);
-- DROP FUNCTION IF EXISTS public.upsert_tenant_email_settings(uuid, jsonb);
-- DROP FUNCTION IF EXISTS public.disconnect_tenant_email_settings(uuid);
-- DROP FUNCTION IF EXISTS public.mark_tenant_email_settings_inbound_proven(uuid, timestamptz, text);
-- DROP FUNCTION IF EXISTS public.mail_read_test_sender(uuid, uuid);
-- DROP FUNCTION IF EXISTS public.record_tenant_email_provider_facts(uuid, uuid, timestamptz, jsonb);
-- DROP FUNCTION IF EXISTS public.mail_read_tenant_sender(uuid);
-- DROP FUNCTION IF EXISTS public.record_export_audit(uuid, uuid, text, text, text, jsonb, text, text);
-- DROP FUNCTION IF EXISTS public.record_mail_suppression_audit(uuid, jsonb);
-- DROP FUNCTION IF EXISTS public.admin_comment_authors(uuid[]);
-- DROP FUNCTION IF EXISTS public.admin_workflow_run_summaries();
--
-- GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
-- SET LOCAL ROLE tenant_guard;
-- DROP FUNCTION IF EXISTS tenant_guard.upsert_admin_location(uuid, uuid, text, double precision, double precision, text, text, text, text);
-- DROP FUNCTION IF EXISTS tenant_guard.delete_admin_location(uuid, uuid);
-- DROP FUNCTION IF EXISTS tenant_guard.save_mission_control_automation_rule(uuid, uuid, text, text, jsonb, jsonb, jsonb, text, boolean, text);
-- DROP FUNCTION IF EXISTS tenant_guard.upsert_workflow_notification_policy(uuid, jsonb);
-- DROP FUNCTION IF EXISTS tenant_guard.create_pdf_template(uuid, jsonb);
-- DROP FUNCTION IF EXISTS tenant_guard.update_pdf_template(uuid, uuid, jsonb);
-- DROP FUNCTION IF EXISTS tenant_guard.archive_pdf_template(uuid, uuid);
-- DROP FUNCTION IF EXISTS tenant_guard.update_admin_post_comment(uuid, uuid, text);
-- DROP FUNCTION IF EXISTS tenant_guard.delete_admin_post_comment_thread(uuid, uuid, text, text);
-- DROP FUNCTION IF EXISTS tenant_guard.create_email_template(uuid, jsonb, jsonb);
-- DROP FUNCTION IF EXISTS tenant_guard.update_email_template(uuid, uuid, integer, jsonb, jsonb, boolean);
-- DROP FUNCTION IF EXISTS tenant_guard.delete_email_template(uuid, uuid);
-- DROP FUNCTION IF EXISTS tenant_guard.duplicate_email_template(uuid, uuid, integer, jsonb);
-- DROP FUNCTION IF EXISTS tenant_guard.restore_email_template_version(uuid, uuid, integer, integer, jsonb, boolean);
-- DROP FUNCTION IF EXISTS tenant_guard.upsert_tenant_email_settings(uuid, jsonb);
-- DROP FUNCTION IF EXISTS tenant_guard.disconnect_tenant_email_settings(uuid);
-- DROP FUNCTION IF EXISTS tenant_guard.mark_tenant_email_settings_inbound_proven(uuid, uuid, timestamptz, text);
-- DROP FUNCTION IF EXISTS tenant_guard.mail_read_test_sender(uuid, uuid, uuid);
-- DROP FUNCTION IF EXISTS tenant_guard.record_tenant_email_provider_facts(uuid, uuid, uuid, timestamptz, jsonb);
-- DROP FUNCTION IF EXISTS tenant_guard.record_export_audit(uuid, uuid, uuid, text, text, text, jsonb, text, text);
-- DROP FUNCTION IF EXISTS tenant_guard.record_mail_suppression_audit(uuid, uuid, jsonb);
-- RESET ROLE;
-- REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
--
-- ALTER POLICY tenant_guard_dispatch_insert_allowlist ON public.workflow_dispatch_requests
--   RENAME TO member_invitation_dispatch_insert;
-- ALTER POLICY member_invitation_dispatch_insert ON public.workflow_dispatch_requests
--   WITH CHECK (
--     (product_area = 'identity' AND workflow_name = 'membership/invitation.requested'
--      AND subject_type = 'membership_invitation'
--      AND idempotency_key = ('membership/invitation/' || subject_id)
--      AND status = 'pending' AND context = '{}'::jsonb AND dispatch_attempts = 0)
--     OR (product_area = 'email' AND workflow_name = 'email/inbound-email.process.requested'
--      AND subject_type = 'email_inbound_message' AND status = 'pending' AND dispatch_attempts = 0
--      AND (idempotency_key LIKE ('inbound-email-retry/' || subject_id || '/%')
--        OR idempotency_key LIKE ('inbound-email-route-resume/' || subject_id || '/%'))));
--
-- DROP POLICY IF EXISTS "tenant_email_settings tenant admin select" ON public.tenant_email_settings;
-- DROP POLICY IF EXISTS tenant_guard_isolation_insert ON public.tenant_email_settings;
-- DROP POLICY IF EXISTS tenant_guard_isolation_update ON public.tenant_email_settings;
-- REVOKE SELECT ON TABLE public.tenant_email_settings FROM authenticated;
-- REVOKE INSERT, UPDATE ON TABLE public.tenant_email_settings FROM tenant_guard;
-- REVOKE SELECT ON TABLE public.tenant_email_settings FROM tenant_guard;
-- GRANT SELECT (id, tenant_id) ON TABLE public.tenant_email_settings TO tenant_guard;
--
-- DROP POLICY IF EXISTS "post_comments staff tenant select" ON public.post_comments;
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.post_comments;
-- REVOKE SELECT, UPDATE, DELETE ON TABLE public.post_comments FROM tenant_guard;
--
-- DROP POLICY IF EXISTS "email_templates tenant admin select" ON public.email_templates;
-- DROP POLICY IF EXISTS "email_template_versions tenant admin select" ON public.email_template_versions;
-- DROP POLICY IF EXISTS "email_template_system_bindings tenant admin select" ON public.email_template_system_bindings;
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.email_templates;
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.email_template_versions;
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.email_template_system_bindings;
-- REVOKE SELECT ON TABLE public.email_templates, public.email_template_versions,
--   public.email_template_system_bindings FROM authenticated;
-- REVOKE SELECT, INSERT, UPDATE ON TABLE public.email_templates, public.email_template_versions,
--   public.email_template_system_bindings FROM tenant_guard;
--
-- DROP POLICY IF EXISTS "pdf_templates tenant admin select" ON public.pdf_templates;
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.pdf_templates;
-- REVOKE SELECT ON TABLE public.pdf_templates FROM authenticated;
-- REVOKE SELECT, INSERT, UPDATE ON TABLE public.pdf_templates FROM tenant_guard;
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.pdf_template_versions;
-- REVOKE SELECT (id, tenant_id) ON TABLE public.pdf_template_versions FROM tenant_guard;
-- CREATE POLICY "authz staff tenant select pdf_templates" ON public.pdf_templates
--   FOR SELECT TO authenticated
--   USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.staff_read()));
--
-- DROP POLICY IF EXISTS "workflow_notification_policies staff tenant select" ON public.workflow_notification_policies;
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.workflow_notification_policies;
-- REVOKE SELECT ON TABLE public.workflow_notification_policies FROM authenticated;
-- REVOKE SELECT, INSERT, UPDATE ON TABLE public.workflow_notification_policies FROM tenant_guard;
--
-- DROP POLICY IF EXISTS "mission_control_automation_rules tenant admin select" ON public.mission_control_automation_rules;
-- DROP POLICY IF EXISTS "mission_control_automation_activity_logs tenant admin select" ON public.mission_control_automation_activity_logs;
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.mission_control_automation_rules;
-- REVOKE SELECT ON TABLE public.mission_control_automation_rules,
--   public.mission_control_automation_activity_logs FROM authenticated;
-- REVOKE SELECT, INSERT, UPDATE ON TABLE public.mission_control_automation_rules FROM tenant_guard;
--
-- DROP POLICY IF EXISTS "locations staff tenant select" ON public.locations;
-- DROP POLICY IF EXISTS tenant_guard_isolation ON public.locations;
-- REVOKE SELECT ON TABLE public.locations FROM authenticated;
-- REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLE public.locations FROM tenant_guard;
--
-- COMMIT;
-- SELECT pg_notify('pgrst', 'reload schema');
-- Down ends

BEGIN;

SET LOCAL lock_timeout = '5s';

-- ============================================================================
-- 1. Caller-token reads and tenant_guard table access
-- ============================================================================

GRANT SELECT ON TABLE public.locations TO authenticated;
CREATE POLICY "locations staff tenant select"
  ON public.locations
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.staff_read())
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.locations TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.locations
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

GRANT SELECT ON TABLE
  public.mission_control_automation_rules,
  public.mission_control_automation_activity_logs
  TO authenticated;
CREATE POLICY "mission_control_automation_rules tenant admin select"
  ON public.mission_control_automation_rules
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
  );
CREATE POLICY "mission_control_automation_activity_logs tenant admin select"
  ON public.mission_control_automation_activity_logs
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
  );

GRANT SELECT, INSERT, UPDATE ON TABLE public.mission_control_automation_rules TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.mission_control_automation_rules
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

GRANT SELECT ON TABLE public.workflow_notification_policies TO authenticated;
CREATE POLICY "workflow_notification_policies staff tenant select"
  ON public.workflow_notification_policies
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.staff_read())
  );

GRANT SELECT, INSERT, UPDATE ON TABLE public.workflow_notification_policies TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.workflow_notification_policies
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

DROP POLICY "authz staff tenant select pdf_templates" ON public.pdf_templates;
GRANT SELECT ON TABLE public.pdf_templates TO authenticated;
CREATE POLICY "pdf_templates tenant admin select"
  ON public.pdf_templates
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
  );

GRANT SELECT, INSERT, UPDATE ON TABLE public.pdf_templates TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.pdf_templates
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

GRANT SELECT (id, tenant_id) ON TABLE public.pdf_template_versions TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.pdf_template_versions
  FOR SELECT TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE POLICY "post_comments staff tenant select"
  ON public.post_comments
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.staff_read())
  );

GRANT SELECT, UPDATE, DELETE ON TABLE public.post_comments TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.post_comments
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

GRANT SELECT ON TABLE
  public.email_templates,
  public.email_template_versions,
  public.email_template_system_bindings
  TO authenticated;
CREATE POLICY "email_templates tenant admin select"
  ON public.email_templates
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
  );
CREATE POLICY "email_template_versions tenant admin select"
  ON public.email_template_versions
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
  );
CREATE POLICY "email_template_system_bindings tenant admin select"
  ON public.email_template_system_bindings
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
  );

GRANT SELECT, INSERT, UPDATE ON TABLE
  public.email_templates,
  public.email_template_versions,
  public.email_template_system_bindings
  TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.email_templates
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE POLICY tenant_guard_isolation ON public.email_template_versions
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE POLICY tenant_guard_isolation ON public.email_template_system_bindings
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

GRANT SELECT (
  id,
  tenant_id,
  is_connected,
  connection_verified_at,
  last_error,
  inbound_domain_proven,
  inbound_domain_proven_at,
  default_from_email,
  default_from_name,
  reply_to_email,
  resend_api_key_hint,
  domain_authenticated,
  dkim_verified,
  spf_verified,
  deliverability_score,
  webhook_url,
  validation_snapshot,
  updated_at
) ON TABLE public.tenant_email_settings TO authenticated;
CREATE POLICY "tenant_email_settings tenant admin select"
  ON public.tenant_email_settings
  FOR SELECT
  TO authenticated
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is_tenant_admin())
  );

GRANT SELECT (
  is_connected,
  connection_verified_at,
  last_error,
  inbound_domain_proven,
  inbound_domain_proven_at,
  default_from_email,
  default_from_name,
  reply_to_email,
  resend_api_key_encrypted,
  resend_api_key_hint,
  domain_authenticated,
  dkim_verified,
  spf_verified,
  deliverability_score,
  webhook_url,
  validation_snapshot,
  updated_at
) ON TABLE public.tenant_email_settings TO tenant_guard;
GRANT INSERT (
  tenant_id,
  is_connected,
  connection_verified_at,
  last_error,
  inbound_domain_proven,
  inbound_domain_proven_at,
  default_from_email,
  default_from_name,
  reply_to_email,
  resend_api_key_encrypted,
  resend_api_key_hint,
  domain_authenticated,
  dkim_verified,
  spf_verified,
  deliverability_score,
  webhook_url,
  validation_snapshot,
  created_by,
  updated_at
) ON TABLE public.tenant_email_settings TO tenant_guard;
GRANT UPDATE (
  is_connected,
  connection_verified_at,
  last_error,
  inbound_domain_proven,
  inbound_domain_proven_at,
  default_from_email,
  default_from_name,
  reply_to_email,
  resend_api_key_encrypted,
  resend_api_key_hint,
  domain_authenticated,
  dkim_verified,
  spf_verified,
  deliverability_score,
  webhook_url,
  validation_snapshot,
  updated_at
) ON TABLE public.tenant_email_settings TO tenant_guard;
CREATE POLICY tenant_guard_isolation_insert ON public.tenant_email_settings
  FOR INSERT TO tenant_guard
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE POLICY tenant_guard_isolation_update ON public.tenant_email_settings
  FOR UPDATE TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

ALTER POLICY member_invitation_dispatch_insert ON public.workflow_dispatch_requests
  WITH CHECK (
    (
      product_area = 'identity'
      AND workflow_name = 'membership/invitation.requested'
      AND subject_type = 'membership_invitation'
      AND idempotency_key = ('membership/invitation/' || subject_id)
      AND status = 'pending'
      AND context = '{}'::jsonb
      AND dispatch_attempts = 0
    )
    OR (
      product_area = 'email'
      AND workflow_name = 'email/inbound-email.process.requested'
      AND subject_type = 'email_inbound_message'
      AND status = 'pending'
      AND dispatch_attempts = 0
      AND (
        (
          context = pg_catalog.jsonb_build_object(
            'retryKind', context ->> 'retryKind',
            'requestedBy', context ->> 'requestedBy'
          )
          AND (context ->> 'retryKind') IN ('body', 'attachments')
          AND (context ->> 'requestedBy') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          AND idempotency_key LIKE (
            'inbound-email-retry/' || subject_id || '/' || (context ->> 'retryKind') || '/attempt-%'
          )
        )
        OR (
          context = pg_catalog.jsonb_build_object(
            'resumedByRouteId', context ->> 'resumedByRouteId'
          )
          AND (context ->> 'resumedByRouteId') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          AND idempotency_key = (
            'inbound-email-route-resume/' || subject_id || '/route-' || (context ->> 'resumedByRouteId')
          )
        )
      )
    )
  );
ALTER POLICY member_invitation_dispatch_insert ON public.workflow_dispatch_requests
  RENAME TO tenant_guard_dispatch_insert_allowlist;

-- ============================================================================
-- 2. Human commands: locations, automations, notification policy, PDF Studio
-- ============================================================================

CREATE FUNCTION tenant_guard.upsert_admin_location(
  p_tenant_id UUID,
  p_location_id UUID,
  p_title TEXT,
  p_lat DOUBLE PRECISION,
  p_lng DOUBLE PRECISION,
  p_type TEXT,
  p_linked_id TEXT,
  p_summary TEXT,
  p_status TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_title TEXT;
  v_summary TEXT;
  v_linked TEXT;
  v_row public.locations;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  v_title := pg_catalog.btrim(COALESCE(p_title, ''));
  v_summary := NULLIF(pg_catalog.btrim(COALESCE(p_summary, '')), '');
  IF v_title = ''
     OR p_lat IS NULL OR p_lng IS NULL
     OR p_lat NOT BETWEEN -90 AND 90
     OR p_lng NOT BETWEEN -180 AND 180
     OR p_type IS NULL OR p_type NOT IN ('missionary', 'project', 'custom', 'partner')
     OR p_status IS NULL OR p_status NOT IN ('draft', 'published')
     OR pg_catalog.char_length(COALESCE(v_summary, '')) > 5000 THEN
    RAISE EXCEPTION 'The location is not valid.' USING ERRCODE = '22023';
  END IF;
  v_linked := CASE
    WHEN p_type IN ('missionary', 'project')
      THEN NULLIF(pg_catalog.btrim(COALESCE(p_linked_id, '')), '')
    ELSE NULL
  END;

  IF p_location_id IS NULL THEN
    INSERT INTO public.locations AS l (
      tenant_id, title, lat, lng, type, linked_id, summary, status
    )
    VALUES (
      v_ctx.tenant_id, v_title, p_lat, p_lng, p_type, v_linked, v_summary, p_status
    )
    RETURNING l.* INTO v_row;
  ELSE
    PERFORM 1
      FROM public.locations AS l
     WHERE l.tenant_id = v_ctx.tenant_id
       AND l.id = p_location_id
       FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Location not found.' USING ERRCODE = 'P0002';
    END IF;
    UPDATE public.locations AS l
       SET title = v_title,
           lat = p_lat,
           lng = p_lng,
           type = p_type,
           linked_id = v_linked,
           summary = v_summary,
           status = p_status,
           updated_at = pg_catalog.now()
     WHERE l.tenant_id = v_ctx.tenant_id
       AND l.id = p_location_id
    RETURNING l.* INTO v_row;
  END IF;

  RETURN pg_catalog.to_jsonb(v_row);
END;
$$;

CREATE FUNCTION tenant_guard.delete_admin_location(
  p_tenant_id UUID,
  p_location_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  PERFORM 1
    FROM public.locations AS l
   WHERE l.tenant_id = v_ctx.tenant_id
     AND l.id = p_location_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Location not found.' USING ERRCODE = 'P0002';
  END IF;

  DELETE FROM public.locations AS l
   WHERE l.tenant_id = v_ctx.tenant_id
     AND l.id = p_location_id;

  RETURN pg_catalog.jsonb_build_object('deleted', true);
END;
$$;

CREATE FUNCTION tenant_guard.save_mission_control_automation_rule(
  p_tenant_id UUID,
  p_rule_id UUID,
  p_name TEXT,
  p_mode TEXT,
  p_trigger JSONB,
  p_conditions JSONB,
  p_actions JSONB,
  p_run_mode TEXT,
  p_enabled BOOLEAN,
  p_activation_status TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_is_tenant_admin BOOLEAN;
  v_profile UUID;
  v_row public.mission_control_automation_rules;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  SELECT m.is_tenant_admin
    INTO v_is_tenant_admin
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  IF v_is_tenant_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'Tenant administrator access is required to manage automations.'
      USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.btrim(COALESCE(p_name, '')) = ''
     OR p_mode IS NULL OR p_mode NOT IN ('simple', 'advanced')
     OR p_run_mode IS NULL OR p_run_mode NOT IN ('automatic', 'review_first')
     OR p_enabled IS NULL
     OR (p_activation_status IS NOT NULL
         AND p_activation_status NOT IN ('draft', 'ready', 'active', 'paused', 'disabled'))
     OR p_trigger IS NULL OR pg_catalog.jsonb_typeof(p_trigger) <> 'object'
     OR p_conditions IS NULL OR pg_catalog.jsonb_typeof(p_conditions) <> 'array'
     OR p_actions IS NULL OR pg_catalog.jsonb_typeof(p_actions) <> 'array' THEN
    RAISE EXCEPTION 'The automation rule is not valid.' USING ERRCODE = '22023';
  END IF;

  v_profile := private.caller_profile_id();

  IF p_rule_id IS NULL THEN
    INSERT INTO public.mission_control_automation_rules AS r (
      tenant_id, name, mode, trigger, conditions, actions, run_mode, enabled,
      activation_status, created_by, updated_by, updated_at
    )
    VALUES (
      v_ctx.tenant_id, p_name, p_mode, p_trigger, p_conditions, p_actions,
      p_run_mode, p_enabled, COALESCE(p_activation_status, 'draft'),
      v_profile, v_profile, pg_catalog.now()
    )
    RETURNING r.* INTO v_row;
  ELSE
    PERFORM 1
      FROM public.mission_control_automation_rules AS r
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.id = p_rule_id
       FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Automation rule not found.' USING ERRCODE = 'P0002';
    END IF;
    UPDATE public.mission_control_automation_rules AS r
       SET name = p_name,
           mode = p_mode,
           trigger = p_trigger,
           conditions = p_conditions,
           actions = p_actions,
           run_mode = p_run_mode,
           enabled = p_enabled,
           activation_status = COALESCE(p_activation_status, r.activation_status),
           updated_by = v_profile,
           updated_at = pg_catalog.now()
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.id = p_rule_id
    RETURNING r.* INTO v_row;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'id', v_row.id,
    'name', v_row.name,
    'mode', v_row.mode,
    'trigger', v_row.trigger,
    'conditions', v_row.conditions,
    'actions', v_row.actions,
    'run_mode', v_row.run_mode,
    'enabled', v_row.enabled,
    'activation_status', v_row.activation_status
  );
END;
$$;

CREATE FUNCTION tenant_guard.upsert_workflow_notification_policy(
  p_tenant_id UUID,
  p_overrides JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_is_tenant_admin BOOLEAN;
  v_row public.workflow_notification_policies;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  SELECT m.is_tenant_admin
    INTO v_is_tenant_admin
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  IF v_is_tenant_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'Tenant administrator access is required to manage notification policy.'
      USING ERRCODE = '42501';
  END IF;

  IF p_overrides IS NULL
     OR pg_catalog.jsonb_typeof(p_overrides) <> 'object'
     OR EXISTS (
       SELECT 1
         FROM pg_catalog.jsonb_each(p_overrides) AS entry(key, value)
        WHERE entry.key NOT IN ('urgentOnRetry', 'muteFailed')
           OR pg_catalog.jsonb_typeof(entry.value) <> 'array'
           OR pg_catalog.jsonb_array_length(entry.value) > 16
           OR EXISTS (
             SELECT 1
               FROM pg_catalog.jsonb_array_elements(entry.value) AS item(value)
              WHERE pg_catalog.jsonb_typeof(item.value) <> 'string'
                 OR pg_catalog.char_length(item.value #>> '{}') NOT BETWEEN 1 AND 64
           )
     ) THEN
    RAISE EXCEPTION 'Invalid notification policy.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.workflow_notification_policies AS w (
    tenant_id, overrides, updated_by_profile_id, updated_at
  )
  VALUES (v_ctx.tenant_id, p_overrides, v_ctx.actor_id, pg_catalog.now())
  ON CONFLICT (tenant_id) DO UPDATE
    SET overrides = EXCLUDED.overrides,
        updated_by_profile_id = EXCLUDED.updated_by_profile_id,
        updated_at = EXCLUDED.updated_at
  RETURNING w.* INTO v_row;

  RETURN pg_catalog.jsonb_build_object('overrides', v_row.overrides);
END;
$$;

CREATE FUNCTION tenant_guard.create_pdf_template(
  p_tenant_id UUID,
  p_payload JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_is_tenant_admin BOOLEAN;
  v_row public.pdf_templates;
  v_constraint TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  SELECT m.is_tenant_admin
    INTO v_is_tenant_admin
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  IF v_is_tenant_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'Tenant administrator access is required to manage PDF templates.'
      USING ERRCODE = '42501';
  END IF;

  IF p_payload IS NULL
     OR pg_catalog.jsonb_typeof(p_payload) <> 'object'
     OR pg_catalog.btrim(COALESCE(p_payload ->> 'name', '')) = ''
     OR pg_catalog.char_length(p_payload ->> 'name') > 160
     OR pg_catalog.jsonb_typeof(p_payload -> 'design') IS DISTINCT FROM 'object'
     OR COALESCE(p_payload ->> 'status', 'draft') NOT IN ('draft', 'published')
     OR COALESCE(p_payload ->> 'page_size', 'Letter') NOT IN ('A4', 'Letter', 'Legal')
     OR COALESCE(p_payload ->> 'orientation', 'portrait') NOT IN ('portrait', 'landscape')
     OR EXISTS (
       SELECT 1
         FROM (VALUES
                (p_payload ->> 'native_template_current_draft_version_id'),
                (p_payload ->> 'native_template_current_published_version_id')
              ) AS p(version_id)
        WHERE p.version_id IS NOT NULL
          AND NOT EXISTS (
            SELECT 1
              FROM public.pdf_template_versions AS v
             WHERE v.id = p.version_id::UUID
               AND v.tenant_id = v_ctx.tenant_id
          )
     ) THEN
    RAISE EXCEPTION 'The PDF template is not valid.' USING ERRCODE = '22023';
  END IF;

  BEGIN
    INSERT INTO public.pdf_templates AS t (
      id, tenant_id, name, description, thumbnail, design, html, category,
      page_size, orientation, margins, tags, status, is_default, engine,
      native_schema_version, native_template_current_draft_version_id,
      native_template_current_published_version_id, legacy_unlayer_project_id,
      migration_status, migration_report, created_by, updated_at
    )
    VALUES (
      COALESCE((p_payload ->> 'id')::UUID, pg_catalog.gen_random_uuid()),
      v_ctx.tenant_id,
      p_payload ->> 'name',
      p_payload ->> 'description',
      p_payload ->> 'thumbnail',
      p_payload -> 'design',
      p_payload ->> 'html',
      COALESCE(p_payload ->> 'category', 'custom'),
      COALESCE(p_payload ->> 'page_size', 'Letter'),
      COALESCE(p_payload ->> 'orientation', 'portrait'),
      COALESCE(
        p_payload -> 'margins',
        '{"top": 72, "right": 72, "bottom": 72, "left": 72}'::JSONB
      ),
      COALESCE(
        ARRAY(SELECT pg_catalog.jsonb_array_elements_text(p_payload -> 'tags')),
        '{}'::TEXT[]
      ),
      COALESCE(p_payload ->> 'status', 'draft'),
      COALESCE((p_payload ->> 'is_default')::BOOLEAN, false),
      COALESCE(p_payload ->> 'engine', 'unlayer'),
      (p_payload ->> 'native_schema_version')::INTEGER,
      (p_payload ->> 'native_template_current_draft_version_id')::UUID,
      (p_payload ->> 'native_template_current_published_version_id')::UUID,
      p_payload ->> 'legacy_unlayer_project_id',
      COALESCE(p_payload ->> 'migration_status', 'not_started'),
      COALESCE(p_payload -> 'migration_report', '{}'::JSONB),
      private.caller_profile_id(),
      pg_catalog.now()
    )
    RETURNING t.* INTO v_row;
  EXCEPTION
    WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
      IF v_constraint = 'pdf_templates_pkey' THEN
        RAISE EXCEPTION 'The PDF template is not valid.' USING ERRCODE = '22023';
      END IF;
      RAISE;
  END;

  RETURN pg_catalog.to_jsonb(v_row);
END;
$$;

CREATE FUNCTION tenant_guard.update_pdf_template(
  p_tenant_id UUID,
  p_template_id UUID,
  p_patch JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_is_tenant_admin BOOLEAN;
  v_row public.pdf_templates;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  SELECT m.is_tenant_admin
    INTO v_is_tenant_admin
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  IF v_is_tenant_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'Tenant administrator access is required to manage PDF templates.'
      USING ERRCODE = '42501';
  END IF;

  IF p_patch IS NULL
     OR pg_catalog.jsonb_typeof(p_patch) <> 'object'
     OR EXISTS (
       SELECT 1
         FROM pg_catalog.jsonb_object_keys(p_patch) AS k(key)
        WHERE k.key NOT IN (
          'name', 'description', 'thumbnail', 'design', 'html', 'category',
          'page_size', 'orientation', 'margins', 'tags', 'status', 'is_default',
          'engine', 'native_schema_version',
          'native_template_current_draft_version_id',
          'native_template_current_published_version_id',
          'legacy_unlayer_project_id', 'migration_status', 'migration_report'
        )
     )
     OR (p_patch ? 'name' AND (
          pg_catalog.btrim(COALESCE(p_patch ->> 'name', '')) = ''
          OR pg_catalog.char_length(p_patch ->> 'name') > 160))
     OR (p_patch ? 'design'
         AND pg_catalog.jsonb_typeof(p_patch -> 'design') IS DISTINCT FROM 'object')
     OR (p_patch ? 'status'
         AND (p_patch ->> 'status') NOT IN ('draft', 'published', 'archived'))
     OR (p_patch ? 'page_size'
         AND (p_patch ->> 'page_size') NOT IN ('A4', 'Letter', 'Legal'))
     OR (p_patch ? 'orientation'
         AND (p_patch ->> 'orientation') NOT IN ('portrait', 'landscape'))
     OR EXISTS (
       SELECT 1
         FROM (VALUES
                (p_patch ->> 'native_template_current_draft_version_id'),
                (p_patch ->> 'native_template_current_published_version_id')
              ) AS p(version_id)
        WHERE p.version_id IS NOT NULL
          AND NOT EXISTS (
            SELECT 1
              FROM public.pdf_template_versions AS v
             WHERE v.id = p.version_id::UUID
               AND v.tenant_id = v_ctx.tenant_id
          )
     ) THEN
    RAISE EXCEPTION 'The PDF template change is not valid.' USING ERRCODE = '22023';
  END IF;

  PERFORM 1
    FROM public.pdf_templates AS t
   WHERE t.tenant_id = v_ctx.tenant_id
     AND t.id = p_template_id
     AND t.status IS DISTINCT FROM 'archived'
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PDF template not found.' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.pdf_templates AS t
     SET name = CASE WHEN p_patch ? 'name' THEN p_patch ->> 'name' ELSE t.name END,
         description = CASE WHEN p_patch ? 'description' THEN p_patch ->> 'description' ELSE t.description END,
         thumbnail = CASE WHEN p_patch ? 'thumbnail' THEN p_patch ->> 'thumbnail' ELSE t.thumbnail END,
         design = CASE WHEN p_patch ? 'design' THEN p_patch -> 'design' ELSE t.design END,
         html = CASE WHEN p_patch ? 'html' THEN p_patch ->> 'html' ELSE t.html END,
         category = CASE WHEN p_patch ? 'category' THEN p_patch ->> 'category' ELSE t.category END,
         page_size = CASE WHEN p_patch ? 'page_size' THEN p_patch ->> 'page_size' ELSE t.page_size END,
         orientation = CASE WHEN p_patch ? 'orientation' THEN p_patch ->> 'orientation' ELSE t.orientation END,
         margins = CASE WHEN p_patch ? 'margins' THEN p_patch -> 'margins' ELSE t.margins END,
         tags = CASE
           WHEN p_patch ? 'tags'
             THEN COALESCE(ARRAY(SELECT pg_catalog.jsonb_array_elements_text(p_patch -> 'tags')), '{}'::TEXT[])
           ELSE t.tags
         END,
         status = CASE WHEN p_patch ? 'status' THEN p_patch ->> 'status' ELSE t.status END,
         is_default = CASE WHEN p_patch ? 'is_default' THEN (p_patch ->> 'is_default')::BOOLEAN ELSE t.is_default END,
         engine = CASE WHEN p_patch ? 'engine' THEN p_patch ->> 'engine' ELSE t.engine END,
         native_schema_version = CASE
           WHEN p_patch ? 'native_schema_version' THEN (p_patch ->> 'native_schema_version')::INTEGER
           ELSE t.native_schema_version
         END,
         native_template_current_draft_version_id = CASE
           WHEN p_patch ? 'native_template_current_draft_version_id'
             THEN (p_patch ->> 'native_template_current_draft_version_id')::UUID
           ELSE t.native_template_current_draft_version_id
         END,
         native_template_current_published_version_id = CASE
           WHEN p_patch ? 'native_template_current_published_version_id'
             THEN (p_patch ->> 'native_template_current_published_version_id')::UUID
           ELSE t.native_template_current_published_version_id
         END,
         legacy_unlayer_project_id = CASE
           WHEN p_patch ? 'legacy_unlayer_project_id' THEN p_patch ->> 'legacy_unlayer_project_id'
           ELSE t.legacy_unlayer_project_id
         END,
         migration_status = CASE
           WHEN p_patch ? 'migration_status' THEN p_patch ->> 'migration_status'
           ELSE t.migration_status
         END,
         migration_report = CASE
           WHEN p_patch ? 'migration_report' THEN p_patch -> 'migration_report'
           ELSE t.migration_report
         END,
         updated_at = pg_catalog.now()
   WHERE t.tenant_id = v_ctx.tenant_id
     AND t.id = p_template_id
  RETURNING t.* INTO v_row;

  RETURN pg_catalog.to_jsonb(v_row);
END;
$$;

CREATE FUNCTION tenant_guard.archive_pdf_template(
  p_tenant_id UUID,
  p_template_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_is_tenant_admin BOOLEAN;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  SELECT m.is_tenant_admin
    INTO v_is_tenant_admin
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  IF v_is_tenant_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'Tenant administrator access is required to manage PDF templates.'
      USING ERRCODE = '42501';
  END IF;

  PERFORM 1
    FROM public.pdf_templates AS t
   WHERE t.tenant_id = v_ctx.tenant_id
     AND t.id = p_template_id
     AND t.status IS DISTINCT FROM 'archived'
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PDF template not found.' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.pdf_templates AS t
     SET status = 'archived',
         updated_at = pg_catalog.now()
   WHERE t.tenant_id = v_ctx.tenant_id
     AND t.id = p_template_id;

  RETURN pg_catalog.jsonb_build_object('archived', true);
END;
$$;

-- ============================================================================
-- 3. Human commands: comment moderation and Email Studio templates
-- ============================================================================

CREATE FUNCTION tenant_guard.update_admin_post_comment(
  p_tenant_id UUID,
  p_comment_id UUID,
  p_content TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_post_id UUID;
  v_row public.post_comments;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  SELECT c.post_id
    INTO v_post_id
    FROM public.post_comments AS c
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.id = p_comment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comment not found.' USING ERRCODE = 'P0002';
  END IF;

  PERFORM 1
    FROM public.posts AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.id = v_post_id
     FOR SHARE;
  PERFORM 1
    FROM public.post_comments AS c
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.id = p_comment_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comment not found.' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.post_comments AS c
     SET content = CASE
           WHEN p_content IS NULL THEN c.content
           ELSE pg_catalog.btrim(p_content)
         END,
         updated_at = pg_catalog.now()
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.id = p_comment_id
  RETURNING c.* INTO v_row;

  RETURN pg_catalog.jsonb_build_object(
    'id', v_row.id,
    'post_id', v_row.post_id,
    'parent_id', v_row.parent_id,
    'user_id', v_row.user_id,
    'content', v_row.content,
    'created_at', v_row.created_at,
    'updated_at', v_row.updated_at
  );
END;
$$;

CREATE FUNCTION tenant_guard.delete_admin_post_comment_thread(
  p_tenant_id UUID,
  p_comment_id UUID,
  p_ip_address TEXT,
  p_user_agent TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_post_id UUID;
  v_deleted_count INTEGER;
  v_comment_count INTEGER;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  SELECT c.post_id
    INTO v_post_id
    FROM public.post_comments AS c
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.id = p_comment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comment not found.' USING ERRCODE = 'P0002';
  END IF;

  PERFORM 1
    FROM public.posts AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.id = v_post_id
     FOR UPDATE;
  PERFORM 1
    FROM public.post_comments AS c
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.id = p_comment_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comment not found.' USING ERRCODE = 'P0002';
  END IF;

  WITH RECURSIVE thread(id, depth) AS (
    SELECT c.id, 0
      FROM public.post_comments AS c
     WHERE c.tenant_id = v_ctx.tenant_id
       AND c.id = p_comment_id
    UNION ALL
    SELECT child.id, thread.depth + 1
      FROM public.post_comments AS child, thread
     WHERE child.parent_id = thread.id
       AND child.tenant_id = v_ctx.tenant_id
       AND thread.depth < 64
  )
  DELETE FROM public.post_comments AS c
   USING thread
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.id = thread.id;
  GET DIAGNOSTICS v_deleted_count = ROW_COUNT;

  UPDATE public.posts AS p
     SET comment_count = GREATEST(COALESCE(p.comment_count, 0) - v_deleted_count, 0),
         updated_at = pg_catalog.now()
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.id = v_post_id
  RETURNING p.comment_count INTO v_comment_count;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details,
    ip_address, user_agent
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'comment_deleted_by_admin',
    'comment',
    p_comment_id::TEXT,
    pg_catalog.jsonb_build_object(
      'postId', v_post_id,
      'deletedCount', v_deleted_count
    ),
    p_ip_address,
    p_user_agent
  );

  RETURN pg_catalog.jsonb_build_object(
    'deleted', true,
    'deleted_count', v_deleted_count,
    'post_id', v_post_id,
    'comment_count', v_comment_count
  );
END;
$$;

CREATE FUNCTION tenant_guard.create_email_template(
  p_tenant_id UUID,
  p_payload JSONB,
  p_binding JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_is_tenant_admin BOOLEAN;
  v_profile UUID;
  v_now TIMESTAMPTZ;
  v_template public.email_templates;
  v_version public.email_template_versions;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  SELECT m.is_tenant_admin
    INTO v_is_tenant_admin
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  IF v_is_tenant_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'Tenant administrator access is required to manage email templates.'
      USING ERRCODE = '42501';
  END IF;

  IF p_payload IS NULL
     OR pg_catalog.jsonb_typeof(p_payload) <> 'object'
     OR pg_catalog.btrim(COALESCE(p_payload ->> 'name', '')) = ''
     OR (p_payload ->> 'builder') IS NULL
     OR pg_catalog.jsonb_typeof(p_payload -> 'design_json') IS DISTINCT FROM 'object'
     OR (p_payload ? 'editor_metadata'
         AND pg_catalog.jsonb_typeof(p_payload -> 'editor_metadata') <> 'object')
     OR (p_binding IS NOT NULL AND (
          pg_catalog.jsonb_typeof(p_binding) <> 'object'
          OR pg_catalog.btrim(COALESCE(p_binding ->> 'family_key', '')) = ''
          OR pg_catalog.btrim(COALESCE(p_binding ->> 'variant_key', '')) = ''
          OR pg_catalog.jsonb_typeof(p_binding -> 'required_merge_tags') IS DISTINCT FROM 'array'
          OR EXISTS (
            SELECT 1
              FROM pg_catalog.jsonb_array_elements(p_binding -> 'required_merge_tags') AS tag(value)
             WHERE pg_catalog.jsonb_typeof(tag.value) <> 'string'
          ))) THEN
    RAISE EXCEPTION 'The email template is not valid.' USING ERRCODE = '22023';
  END IF;

  v_profile := private.caller_profile_id();
  v_now := pg_catalog.now();

  INSERT INTO public.email_templates AS t (
    tenant_id, name, description, category, builder, builder_version,
    design_json, html_content, html_exported_at, text_content,
    text_exported_at, default_subject, default_preheader, editor_metadata,
    legacy_unlayer_project_id, is_active, is_system, created_by, updated_at
  )
  VALUES (
    v_ctx.tenant_id,
    p_payload ->> 'name',
    p_payload ->> 'description',
    COALESCE(p_payload ->> 'category', 'campaign'),
    p_payload ->> 'builder',
    p_payload ->> 'builder_version',
    p_payload -> 'design_json',
    p_payload ->> 'html_content',
    CASE WHEN COALESCE(p_payload ->> 'html_content', '') <> '' THEN v_now END,
    p_payload ->> 'text_content',
    CASE WHEN COALESCE(p_payload ->> 'text_content', '') <> '' THEN v_now END,
    p_payload ->> 'default_subject',
    p_payload ->> 'default_preheader',
    COALESCE(p_payload -> 'editor_metadata', '{}'::JSONB),
    (p_payload ->> 'legacy_unlayer_project_id')::INTEGER,
    COALESCE((p_payload ->> 'is_active')::BOOLEAN, true),
    COALESCE((p_payload ->> 'is_system')::BOOLEAN, false),
    v_profile,
    v_now
  )
  RETURNING t.* INTO v_template;

  INSERT INTO public.email_template_versions AS v (
    template_id, tenant_id, version, builder, builder_version, design_json,
    html_content, text_content, subject, preheader, editor_metadata, created_by
  )
  VALUES (
    v_template.id, v_template.tenant_id, v_template.version, v_template.builder,
    v_template.builder_version, v_template.design_json, v_template.html_content,
    v_template.text_content, v_template.default_subject,
    v_template.default_preheader, v_template.editor_metadata, v_profile
  )
  RETURNING v.* INTO v_version;

  IF p_binding IS NOT NULL AND v_template.is_active THEN
    INSERT INTO public.email_template_system_bindings AS b (
      tenant_id, template_id, family_key, variant_key, required_merge_tags,
      is_active, updated_at
    )
    VALUES (
      v_ctx.tenant_id,
      v_template.id,
      p_binding ->> 'family_key',
      p_binding ->> 'variant_key',
      ARRAY(SELECT pg_catalog.jsonb_array_elements_text(p_binding -> 'required_merge_tags')),
      true,
      v_now
    )
    ON CONFLICT (tenant_id, family_key, variant_key) DO UPDATE
      SET template_id = EXCLUDED.template_id,
          required_merge_tags = EXCLUDED.required_merge_tags,
          is_active = true,
          updated_at = EXCLUDED.updated_at;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'template', pg_catalog.to_jsonb(v_template),
    'version', pg_catalog.to_jsonb(v_version)
  );
END;
$$;

CREATE FUNCTION tenant_guard.update_email_template(
  p_tenant_id UUID,
  p_template_id UUID,
  p_expected_version INTEGER,
  p_patch JSONB,
  p_binding JSONB,
  p_sync_bindings BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_is_tenant_admin BOOLEAN;
  v_profile UUID;
  v_now TIMESTAMPTZ;
  v_current_version INTEGER;
  v_template public.email_templates;
  v_version public.email_template_versions;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  SELECT m.is_tenant_admin
    INTO v_is_tenant_admin
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  IF v_is_tenant_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'Tenant administrator access is required to manage email templates.'
      USING ERRCODE = '42501';
  END IF;

  IF p_patch IS NULL
     OR pg_catalog.jsonb_typeof(p_patch) <> 'object'
     OR EXISTS (
       SELECT 1
         FROM pg_catalog.jsonb_object_keys(p_patch) AS k(key)
        WHERE k.key NOT IN (
          'name', 'description', 'category', 'builder', 'builder_version',
          'design_json', 'html_content', 'text_content', 'default_subject',
          'default_preheader', 'editor_metadata', 'legacy_unlayer_project_id',
          'is_active'
        )
     )
     OR (p_patch ? 'name' AND pg_catalog.btrim(COALESCE(p_patch ->> 'name', '')) = '')
     OR (p_patch ? 'design_json'
         AND pg_catalog.jsonb_typeof(p_patch -> 'design_json') IS DISTINCT FROM 'object')
     OR (p_patch ? 'editor_metadata'
         AND pg_catalog.jsonb_typeof(p_patch -> 'editor_metadata') IS DISTINCT FROM 'object')
     OR p_sync_bindings IS NULL
     OR (p_binding IS NOT NULL AND (
          pg_catalog.jsonb_typeof(p_binding) <> 'object'
          OR pg_catalog.btrim(COALESCE(p_binding ->> 'family_key', '')) = ''
          OR pg_catalog.btrim(COALESCE(p_binding ->> 'variant_key', '')) = ''
          OR pg_catalog.jsonb_typeof(p_binding -> 'required_merge_tags') IS DISTINCT FROM 'array'
          OR EXISTS (
            SELECT 1
              FROM pg_catalog.jsonb_array_elements(p_binding -> 'required_merge_tags') AS tag(value)
             WHERE pg_catalog.jsonb_typeof(tag.value) <> 'string'
          ))) THEN
    RAISE EXCEPTION 'The email template change is not valid.' USING ERRCODE = '22023';
  END IF;

  SELECT t.version
    INTO v_current_version
    FROM public.email_templates AS t
   WHERE t.tenant_id = v_ctx.tenant_id
     AND t.id = p_template_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Email template not found.'
      USING ERRCODE = 'P0002', DETAIL = 'template_not_found';
  END IF;
  IF p_expected_version IS NOT NULL
     AND v_current_version IS DISTINCT FROM p_expected_version THEN
    RAISE EXCEPTION 'This template was changed by someone else; reload and try again.'
      USING ERRCODE = '40001';
  END IF;

  v_profile := private.caller_profile_id();
  v_now := pg_catalog.now();

  UPDATE public.email_templates AS t
     SET name = CASE WHEN p_patch ? 'name' THEN p_patch ->> 'name' ELSE t.name END,
         description = CASE WHEN p_patch ? 'description' THEN p_patch ->> 'description' ELSE t.description END,
         category = CASE WHEN p_patch ? 'category' THEN p_patch ->> 'category' ELSE t.category END,
         builder = CASE WHEN p_patch ? 'builder' THEN p_patch ->> 'builder' ELSE t.builder END,
         builder_version = CASE
           WHEN p_patch ? 'builder_version' THEN p_patch ->> 'builder_version'
           ELSE t.builder_version
         END,
         design_json = CASE WHEN p_patch ? 'design_json' THEN p_patch -> 'design_json' ELSE t.design_json END,
         html_content = CASE WHEN p_patch ? 'html_content' THEN p_patch ->> 'html_content' ELSE t.html_content END,
         html_exported_at = CASE
           WHEN p_patch ? 'html_content'
             THEN CASE WHEN COALESCE(p_patch ->> 'html_content', '') <> '' THEN v_now END
           ELSE t.html_exported_at
         END,
         text_content = CASE WHEN p_patch ? 'text_content' THEN p_patch ->> 'text_content' ELSE t.text_content END,
         text_exported_at = CASE
           WHEN p_patch ? 'text_content'
             THEN CASE WHEN COALESCE(p_patch ->> 'text_content', '') <> '' THEN v_now END
           ELSE t.text_exported_at
         END,
         default_subject = CASE
           WHEN p_patch ? 'default_subject' THEN p_patch ->> 'default_subject'
           ELSE t.default_subject
         END,
         default_preheader = CASE
           WHEN p_patch ? 'default_preheader' THEN p_patch ->> 'default_preheader'
           ELSE t.default_preheader
         END,
         editor_metadata = CASE
           WHEN p_patch ? 'editor_metadata' THEN p_patch -> 'editor_metadata'
           ELSE t.editor_metadata
         END,
         legacy_unlayer_project_id = CASE
           WHEN p_patch ? 'legacy_unlayer_project_id' THEN (p_patch ->> 'legacy_unlayer_project_id')::INTEGER
           ELSE t.legacy_unlayer_project_id
         END,
         is_active = CASE WHEN p_patch ? 'is_active' THEN (p_patch ->> 'is_active')::BOOLEAN ELSE t.is_active END,
         version = v_current_version + 1,
         updated_at = v_now
   WHERE t.tenant_id = v_ctx.tenant_id
     AND t.id = p_template_id
  RETURNING t.* INTO v_template;

  INSERT INTO public.email_template_versions AS v (
    template_id, tenant_id, version, builder, builder_version, design_json,
    html_content, text_content, subject, preheader, editor_metadata, created_by
  )
  VALUES (
    v_template.id, v_template.tenant_id, v_template.version, v_template.builder,
    v_template.builder_version, v_template.design_json, v_template.html_content,
    v_template.text_content, v_template.default_subject,
    v_template.default_preheader, v_template.editor_metadata, v_profile
  )
  RETURNING v.* INTO v_version;

  IF p_sync_bindings THEN
    UPDATE public.email_template_system_bindings AS b
       SET is_active = false,
           updated_at = v_now
     WHERE b.tenant_id = v_ctx.tenant_id
       AND b.template_id = v_template.id;
    IF v_template.is_active AND p_binding IS NOT NULL THEN
      INSERT INTO public.email_template_system_bindings AS b (
        tenant_id, template_id, family_key, variant_key, required_merge_tags,
        is_active, updated_at
      )
      VALUES (
        v_ctx.tenant_id,
        v_template.id,
        p_binding ->> 'family_key',
        p_binding ->> 'variant_key',
        ARRAY(SELECT pg_catalog.jsonb_array_elements_text(p_binding -> 'required_merge_tags')),
        true,
        v_now
      )
      ON CONFLICT (tenant_id, family_key, variant_key) DO UPDATE
        SET template_id = EXCLUDED.template_id,
            required_merge_tags = EXCLUDED.required_merge_tags,
            is_active = true,
            updated_at = EXCLUDED.updated_at;
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'template', pg_catalog.to_jsonb(v_template),
    'version', pg_catalog.to_jsonb(v_version)
  );
END;
$$;

CREATE FUNCTION tenant_guard.delete_email_template(
  p_tenant_id UUID,
  p_template_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_is_tenant_admin BOOLEAN;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  SELECT m.is_tenant_admin
    INTO v_is_tenant_admin
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  IF v_is_tenant_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'Tenant administrator access is required to manage email templates.'
      USING ERRCODE = '42501';
  END IF;

  PERFORM 1
    FROM public.email_templates AS t
   WHERE t.tenant_id = v_ctx.tenant_id
     AND t.id = p_template_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('deleted', false);
  END IF;

  v_now := pg_catalog.now();
  UPDATE public.email_templates AS t
     SET is_active = false,
         updated_at = v_now
   WHERE t.tenant_id = v_ctx.tenant_id
     AND t.id = p_template_id;
  UPDATE public.email_template_system_bindings AS b
     SET is_active = false,
         updated_at = v_now
   WHERE b.tenant_id = v_ctx.tenant_id
     AND b.template_id = p_template_id;

  RETURN pg_catalog.jsonb_build_object('deleted', true);
END;
$$;

CREATE FUNCTION tenant_guard.duplicate_email_template(
  p_tenant_id UUID,
  p_template_id UUID,
  p_expected_version INTEGER,
  p_binding JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_is_tenant_admin BOOLEAN;
  v_profile UUID;
  v_now TIMESTAMPTZ;
  v_source public.email_templates;
  v_template public.email_templates;
  v_version public.email_template_versions;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  SELECT m.is_tenant_admin
    INTO v_is_tenant_admin
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  IF v_is_tenant_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'Tenant administrator access is required to manage email templates.'
      USING ERRCODE = '42501';
  END IF;

  IF p_binding IS NOT NULL AND (
       pg_catalog.jsonb_typeof(p_binding) <> 'object'
       OR pg_catalog.btrim(COALESCE(p_binding ->> 'family_key', '')) = ''
       OR pg_catalog.btrim(COALESCE(p_binding ->> 'variant_key', '')) = ''
       OR pg_catalog.jsonb_typeof(p_binding -> 'required_merge_tags') IS DISTINCT FROM 'array'
       OR EXISTS (
         SELECT 1
           FROM pg_catalog.jsonb_array_elements(p_binding -> 'required_merge_tags') AS tag(value)
          WHERE pg_catalog.jsonb_typeof(tag.value) <> 'string'
       )) THEN
    RAISE EXCEPTION 'The email template binding is not valid.' USING ERRCODE = '22023';
  END IF;

  SELECT t.*
    INTO v_source
    FROM public.email_templates AS t
   WHERE t.tenant_id = v_ctx.tenant_id
     AND t.id = p_template_id
     FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Email template not found.'
      USING ERRCODE = 'P0002', DETAIL = 'template_not_found';
  END IF;
  IF p_expected_version IS NOT NULL
     AND v_source.version IS DISTINCT FROM p_expected_version THEN
    RAISE EXCEPTION 'This template was changed by someone else; reload and try again.'
      USING ERRCODE = '40001';
  END IF;

  v_profile := private.caller_profile_id();
  v_now := pg_catalog.now();

  INSERT INTO public.email_templates AS t (
    tenant_id, name, description, category, builder, builder_version,
    design_json, html_content, html_exported_at, text_content,
    text_exported_at, default_subject, default_preheader, editor_metadata,
    legacy_unlayer_project_id, is_active, is_system, created_by, updated_at
  )
  VALUES (
    v_ctx.tenant_id,
    v_source.name || ' (Copy)',
    v_source.description,
    v_source.category,
    v_source.builder,
    v_source.builder_version,
    v_source.design_json,
    v_source.html_content,
    CASE WHEN COALESCE(v_source.html_content, '') <> '' THEN v_now END,
    v_source.text_content,
    CASE WHEN COALESCE(v_source.text_content, '') <> '' THEN v_now END,
    v_source.default_subject,
    v_source.default_preheader,
    v_source.editor_metadata
      || pg_catalog.jsonb_build_object('duplicatedFromTemplateId', v_source.id),
    v_source.legacy_unlayer_project_id,
    true,
    false,
    v_profile,
    v_now
  )
  RETURNING t.* INTO v_template;

  INSERT INTO public.email_template_versions AS v (
    template_id, tenant_id, version, builder, builder_version, design_json,
    html_content, text_content, subject, preheader, editor_metadata, created_by
  )
  VALUES (
    v_template.id, v_template.tenant_id, v_template.version, v_template.builder,
    v_template.builder_version, v_template.design_json, v_template.html_content,
    v_template.text_content, v_template.default_subject,
    v_template.default_preheader, v_template.editor_metadata, v_profile
  )
  RETURNING v.* INTO v_version;

  IF p_binding IS NOT NULL THEN
    INSERT INTO public.email_template_system_bindings AS b (
      tenant_id, template_id, family_key, variant_key, required_merge_tags,
      is_active, updated_at
    )
    VALUES (
      v_ctx.tenant_id,
      v_template.id,
      p_binding ->> 'family_key',
      p_binding ->> 'variant_key',
      ARRAY(SELECT pg_catalog.jsonb_array_elements_text(p_binding -> 'required_merge_tags')),
      true,
      v_now
    )
    ON CONFLICT (tenant_id, family_key, variant_key) DO UPDATE
      SET template_id = EXCLUDED.template_id,
          required_merge_tags = EXCLUDED.required_merge_tags,
          is_active = true,
          updated_at = EXCLUDED.updated_at;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'template', pg_catalog.to_jsonb(v_template),
    'version', pg_catalog.to_jsonb(v_version)
  );
END;
$$;

CREATE FUNCTION tenant_guard.restore_email_template_version(
  p_tenant_id UUID,
  p_template_id UUID,
  p_version INTEGER,
  p_expected_version INTEGER,
  p_binding JSONB,
  p_sync_bindings BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_is_tenant_admin BOOLEAN;
  v_profile UUID;
  v_now TIMESTAMPTZ;
  v_current_version INTEGER;
  v_restored public.email_template_versions;
  v_template public.email_templates;
  v_version public.email_template_versions;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  SELECT m.is_tenant_admin
    INTO v_is_tenant_admin
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  IF v_is_tenant_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'Tenant administrator access is required to manage email templates.'
      USING ERRCODE = '42501';
  END IF;

  IF p_version IS NULL
     OR p_sync_bindings IS NULL
     OR (p_binding IS NOT NULL AND (
          pg_catalog.jsonb_typeof(p_binding) <> 'object'
          OR pg_catalog.btrim(COALESCE(p_binding ->> 'family_key', '')) = ''
          OR pg_catalog.btrim(COALESCE(p_binding ->> 'variant_key', '')) = ''
          OR pg_catalog.jsonb_typeof(p_binding -> 'required_merge_tags') IS DISTINCT FROM 'array'
          OR EXISTS (
            SELECT 1
              FROM pg_catalog.jsonb_array_elements(p_binding -> 'required_merge_tags') AS tag(value)
             WHERE pg_catalog.jsonb_typeof(tag.value) <> 'string'
          ))) THEN
    RAISE EXCEPTION 'The email template restore is not valid.' USING ERRCODE = '22023';
  END IF;

  SELECT t.version
    INTO v_current_version
    FROM public.email_templates AS t
   WHERE t.tenant_id = v_ctx.tenant_id
     AND t.id = p_template_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Email template not found.'
      USING ERRCODE = 'P0002', DETAIL = 'template_not_found';
  END IF;
  IF p_expected_version IS NOT NULL
     AND v_current_version IS DISTINCT FROM p_expected_version THEN
    RAISE EXCEPTION 'This template was changed by someone else; reload and try again.'
      USING ERRCODE = '40001';
  END IF;

  SELECT v.*
    INTO v_restored
    FROM public.email_template_versions AS v
   WHERE v.tenant_id = v_ctx.tenant_id
     AND v.template_id = p_template_id
     AND v.version = p_version;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Email template version not found.'
      USING ERRCODE = 'P0002', DETAIL = 'version_not_found';
  END IF;

  v_profile := private.caller_profile_id();
  v_now := pg_catalog.now();

  UPDATE public.email_templates AS t
     SET builder = v_restored.builder,
         builder_version = v_restored.builder_version,
         design_json = v_restored.design_json,
         html_content = v_restored.html_content,
         html_exported_at = CASE WHEN COALESCE(v_restored.html_content, '') <> '' THEN v_now END,
         text_content = v_restored.text_content,
         text_exported_at = CASE WHEN COALESCE(v_restored.text_content, '') <> '' THEN v_now END,
         default_subject = v_restored.subject,
         default_preheader = v_restored.preheader,
         editor_metadata = v_restored.editor_metadata
           || pg_catalog.jsonb_build_object('restoredFromVersion', v_restored.version),
         version = v_current_version + 1,
         updated_at = v_now
   WHERE t.tenant_id = v_ctx.tenant_id
     AND t.id = p_template_id
  RETURNING t.* INTO v_template;

  INSERT INTO public.email_template_versions AS v (
    template_id, tenant_id, version, builder, builder_version, design_json,
    html_content, text_content, subject, preheader, editor_metadata, created_by
  )
  VALUES (
    v_template.id, v_template.tenant_id, v_template.version, v_template.builder,
    v_template.builder_version, v_template.design_json, v_template.html_content,
    v_template.text_content, v_template.default_subject,
    v_template.default_preheader, v_template.editor_metadata, v_profile
  )
  RETURNING v.* INTO v_version;

  IF p_sync_bindings THEN
    UPDATE public.email_template_system_bindings AS b
       SET is_active = false,
           updated_at = v_now
     WHERE b.tenant_id = v_ctx.tenant_id
       AND b.template_id = v_template.id;
    IF v_template.is_active AND p_binding IS NOT NULL THEN
      INSERT INTO public.email_template_system_bindings AS b (
        tenant_id, template_id, family_key, variant_key, required_merge_tags,
        is_active, updated_at
      )
      VALUES (
        v_ctx.tenant_id,
        v_template.id,
        p_binding ->> 'family_key',
        p_binding ->> 'variant_key',
        ARRAY(SELECT pg_catalog.jsonb_array_elements_text(p_binding -> 'required_merge_tags')),
        true,
        v_now
      )
      ON CONFLICT (tenant_id, family_key, variant_key) DO UPDATE
        SET template_id = EXCLUDED.template_id,
            required_merge_tags = EXCLUDED.required_merge_tags,
            is_active = true,
            updated_at = EXCLUDED.updated_at;
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'template', pg_catalog.to_jsonb(v_template),
    'version', pg_catalog.to_jsonb(v_version)
  );
END;
$$;

-- ============================================================================
-- 4. Resend connection commands, mail-secret readers and Ruling 2 audit
-- ============================================================================

CREATE FUNCTION tenant_guard.upsert_tenant_email_settings(
  p_tenant_id UUID,
  p_settings JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_is_tenant_admin BOOLEAN;
  v_now TIMESTAMPTZ;
  v_result JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  SELECT m.is_tenant_admin
    INTO v_is_tenant_admin
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  IF v_is_tenant_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'Tenant administrator access is required to manage the Resend connection.'
      USING ERRCODE = '42501';
  END IF;

  IF p_settings IS NULL
     OR pg_catalog.jsonb_typeof(p_settings) <> 'object'
     OR EXISTS (
       SELECT 1
         FROM pg_catalog.jsonb_object_keys(p_settings) AS k(key)
        WHERE k.key NOT IN (
          'default_from_email', 'default_from_name', 'reply_to_email',
          'resend_api_key_encrypted', 'resend_api_key_hint', 'webhook_url'
        )
     )
     OR pg_catalog.btrim(COALESCE(p_settings ->> 'default_from_email', '')) = ''
     OR pg_catalog.btrim(COALESCE(p_settings ->> 'default_from_name', '')) = ''
     OR pg_catalog.btrim(COALESCE(p_settings ->> 'resend_api_key_encrypted', '')) = ''
     OR pg_catalog.btrim(COALESCE(p_settings ->> 'resend_api_key_hint', '')) = '' THEN
    RAISE EXCEPTION 'The Resend connection settings are not valid.' USING ERRCODE = '22023';
  END IF;

  v_now := pg_catalog.now();

  INSERT INTO public.tenant_email_settings AS s (
    tenant_id, is_connected, connection_verified_at, last_error,
    default_from_email, default_from_name, reply_to_email,
    resend_api_key_encrypted, resend_api_key_hint, domain_authenticated,
    dkim_verified, spf_verified, deliverability_score, webhook_url,
    validation_snapshot, inbound_domain_proven, inbound_domain_proven_at,
    created_by, updated_at
  )
  VALUES (
    v_ctx.tenant_id,
    true,
    v_now,
    NULL,
    p_settings ->> 'default_from_email',
    p_settings ->> 'default_from_name',
    NULLIF(p_settings ->> 'reply_to_email', ''),
    p_settings ->> 'resend_api_key_encrypted',
    p_settings ->> 'resend_api_key_hint',
    false,
    false,
    false,
    NULL,
    NULLIF(p_settings ->> 'webhook_url', ''),
    NULL,
    NULL,
    NULL,
    private.caller_profile_id(),
    v_now
  )
  ON CONFLICT (tenant_id) DO UPDATE
    SET is_connected = EXCLUDED.is_connected,
        connection_verified_at = EXCLUDED.connection_verified_at,
        last_error = EXCLUDED.last_error,
        default_from_email = EXCLUDED.default_from_email,
        default_from_name = EXCLUDED.default_from_name,
        reply_to_email = EXCLUDED.reply_to_email,
        resend_api_key_encrypted = EXCLUDED.resend_api_key_encrypted,
        resend_api_key_hint = EXCLUDED.resend_api_key_hint,
        domain_authenticated = EXCLUDED.domain_authenticated,
        dkim_verified = EXCLUDED.dkim_verified,
        spf_verified = EXCLUDED.spf_verified,
        deliverability_score = EXCLUDED.deliverability_score,
        webhook_url = EXCLUDED.webhook_url,
        validation_snapshot = EXCLUDED.validation_snapshot,
        inbound_domain_proven = EXCLUDED.inbound_domain_proven,
        inbound_domain_proven_at = EXCLUDED.inbound_domain_proven_at,
        updated_at = EXCLUDED.updated_at
  RETURNING pg_catalog.jsonb_build_object(
    'id', s.id,
    'tenant_id', s.tenant_id,
    'is_connected', s.is_connected,
    'connection_verified_at', s.connection_verified_at,
    'last_error', s.last_error,
    'inbound_domain_proven', s.inbound_domain_proven,
    'inbound_domain_proven_at', s.inbound_domain_proven_at,
    'default_from_email', s.default_from_email,
    'default_from_name', s.default_from_name,
    'reply_to_email', s.reply_to_email,
    'resend_api_key_hint', s.resend_api_key_hint,
    'domain_authenticated', s.domain_authenticated,
    'dkim_verified', s.dkim_verified,
    'spf_verified', s.spf_verified,
    'deliverability_score', s.deliverability_score,
    'webhook_url', s.webhook_url,
    'validation_snapshot', s.validation_snapshot,
    'updated_at', s.updated_at
  ) INTO v_result;

  RETURN v_result;
END;
$$;

CREATE FUNCTION tenant_guard.disconnect_tenant_email_settings(
  p_tenant_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_is_tenant_admin BOOLEAN;
  v_result JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');

  SELECT m.is_tenant_admin
    INTO v_is_tenant_admin
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  IF v_is_tenant_admin IS NOT TRUE THEN
    RAISE EXCEPTION 'Tenant administrator access is required to manage the Resend connection.'
      USING ERRCODE = '42501';
  END IF;

  UPDATE public.tenant_email_settings AS s
     SET is_connected = false,
         last_error = NULL,
         resend_api_key_encrypted = NULL,
         resend_api_key_hint = NULL,
         connection_verified_at = NULL,
         domain_authenticated = false,
         dkim_verified = false,
         spf_verified = false,
         deliverability_score = NULL,
         validation_snapshot = NULL,
         inbound_domain_proven = NULL,
         inbound_domain_proven_at = NULL,
         updated_at = pg_catalog.now()
   WHERE s.tenant_id = v_ctx.tenant_id
  RETURNING pg_catalog.jsonb_build_object(
    'id', s.id,
    'tenant_id', s.tenant_id,
    'is_connected', s.is_connected,
    'connection_verified_at', s.connection_verified_at,
    'last_error', s.last_error,
    'inbound_domain_proven', s.inbound_domain_proven,
    'inbound_domain_proven_at', s.inbound_domain_proven_at,
    'default_from_email', s.default_from_email,
    'default_from_name', s.default_from_name,
    'reply_to_email', s.reply_to_email,
    'resend_api_key_hint', s.resend_api_key_hint,
    'domain_authenticated', s.domain_authenticated,
    'dkim_verified', s.dkim_verified,
    'spf_verified', s.spf_verified,
    'deliverability_score', s.deliverability_score,
    'webhook_url', s.webhook_url,
    'validation_snapshot', s.validation_snapshot,
    'updated_at', s.updated_at
  ) INTO v_result;

  RETURN v_result;
END;
$$;

CREATE FUNCTION tenant_guard.mark_tenant_email_settings_inbound_proven(
  p_tenant_id UUID,
  p_settings_id UUID,
  p_connection_verified_at TIMESTAMPTZ,
  p_outcome TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_settings_id IS NULL
     OR p_connection_verified_at IS NULL
     OR p_outcome IS NULL
     OR p_outcome NOT IN ('recovered', 'incomplete') THEN
    RAISE EXCEPTION 'The inbound recovery outcome is not valid.' USING ERRCODE = '22023';
  END IF;

  UPDATE public.tenant_email_settings AS s
     SET last_error = CASE
           WHEN p_outcome = 'recovered' THEN NULL
           ELSE 'inbound_recovery_incomplete'
         END
   WHERE s.tenant_id = p_tenant_id
     AND s.id = p_settings_id
     AND s.connection_verified_at = p_connection_verified_at
     AND s.last_error = 'inbound_recovery_pending';

  RETURN FOUND;
END;
$$;

CREATE FUNCTION tenant_guard.mail_read_test_sender(
  p_tenant_id UUID,
  p_membership_id UUID,
  p_actor_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant_status TEXT;
  v_member RECORD;
  v_member_found BOOLEAN;
  v_result JSONB;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_tenant_status := private.share_lock_tenant(p_tenant_id);
  SELECT m.user_id, m.role::TEXT AS role, m.is_active, m.revoked_at, m.is_tenant_admin
    INTO v_member
    FROM authz.memberships AS m
   WHERE m.tenant_id = p_tenant_id
     AND m.id = p_membership_id
     FOR SHARE;
  v_member_found := FOUND;

  IF (v_tenant_status = 'active') IS NOT TRUE
     OR (
       v_member_found
       AND p_actor_user_id IS NOT NULL
       AND v_member.user_id = p_actor_user_id
       AND v_member.is_active
       AND v_member.revoked_at IS NULL
       AND v_member.role = 'staff'
       AND v_member.is_tenant_admin
     ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Tenant administrator access is required to send a test email.'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_catalog.jsonb_build_object(
           'id', s.id,
           'is_connected', s.is_connected,
           'default_from_email', s.default_from_email,
           'default_from_name', s.default_from_name,
           'reply_to_email', s.reply_to_email,
           'resend_api_key_encrypted', s.resend_api_key_encrypted
         )
    INTO v_result
    FROM public.tenant_email_settings AS s
   WHERE s.tenant_id = p_tenant_id;

  RETURN v_result;
END;
$$;

CREATE FUNCTION tenant_guard.record_tenant_email_provider_facts(
  p_tenant_id UUID,
  p_membership_id UUID,
  p_actor_user_id UUID,
  p_connection_verified_at TIMESTAMPTZ,
  p_facts JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant_status TEXT;
  v_member RECORD;
  v_member_found BOOLEAN;
  v_sender TEXT;
  v_proof TEXT;
  v_now TIMESTAMPTZ;
  v_result JSONB;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_tenant_status := private.share_lock_tenant(p_tenant_id);
  SELECT m.user_id, m.role::TEXT AS role, m.is_active, m.revoked_at, m.is_tenant_admin
    INTO v_member
    FROM authz.memberships AS m
   WHERE m.tenant_id = p_tenant_id
     AND m.id = p_membership_id
     FOR SHARE;
  v_member_found := FOUND;

  IF (v_tenant_status = 'active') IS NOT TRUE
     OR (
       v_member_found
       AND p_actor_user_id IS NOT NULL
       AND v_member.user_id = p_actor_user_id
       AND v_member.is_active
       AND v_member.revoked_at IS NULL
       AND v_member.role = 'staff'
       AND v_member.is_tenant_admin
     ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Tenant administrator access is required to manage the Resend connection.'
      USING ERRCODE = '42501';
  END IF;

  IF p_connection_verified_at IS NULL
     OR p_facts IS NULL
     OR pg_catalog.jsonb_typeof(p_facts) <> 'object'
     OR EXISTS (
       SELECT 1
         FROM pg_catalog.jsonb_object_keys(p_facts) AS k(key)
        WHERE k.key NOT IN (
          'domain_authenticated', 'dkim_verified', 'spf_verified',
          'deliverability_score', 'validation_snapshot', 'inbound_domain_proven'
        )
     )
     OR pg_catalog.jsonb_typeof(p_facts -> 'domain_authenticated') IS DISTINCT FROM 'boolean'
     OR pg_catalog.jsonb_typeof(p_facts -> 'dkim_verified') IS DISTINCT FROM 'boolean'
     OR pg_catalog.jsonb_typeof(p_facts -> 'spf_verified') IS DISTINCT FROM 'boolean'
     OR pg_catalog.jsonb_typeof(p_facts -> 'deliverability_score') IS DISTINCT FROM 'number'
     OR pg_catalog.jsonb_typeof(p_facts -> 'validation_snapshot') IS DISTINCT FROM 'object'
     OR COALESCE(pg_catalog.jsonb_typeof(p_facts -> 'inbound_domain_proven'), 'absent')
        NOT IN ('string', 'null') THEN
    RAISE EXCEPTION 'The provider facts are not valid.' USING ERRCODE = '22023';
  END IF;

  SELECT s.default_from_email
    INTO v_sender
    FROM public.tenant_email_settings AS s
   WHERE s.tenant_id = p_tenant_id
     AND s.is_connected
     AND s.connection_verified_at = p_connection_verified_at
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  v_proof := NULLIF(p_facts ->> 'inbound_domain_proven', '');
  IF v_proof IS NOT NULL
     AND pg_catalog.lower(v_proof)
         IS DISTINCT FROM pg_catalog.lower(pg_catalog.split_part(v_sender, '@', 2)) THEN
    RAISE EXCEPTION 'The proven inbound domain is not the sender''s domain.'
      USING ERRCODE = '22023';
  END IF;

  v_now := pg_catalog.now();
  UPDATE public.tenant_email_settings AS s
     SET domain_authenticated = (p_facts ->> 'domain_authenticated')::BOOLEAN,
         dkim_verified = (p_facts ->> 'dkim_verified')::BOOLEAN,
         spf_verified = (p_facts ->> 'spf_verified')::BOOLEAN,
         deliverability_score = (p_facts ->> 'deliverability_score')::INTEGER,
         validation_snapshot = p_facts -> 'validation_snapshot',
         inbound_domain_proven = v_proof,
         inbound_domain_proven_at = CASE WHEN v_proof IS NOT NULL THEN v_now END,
         last_error = CASE
           WHEN v_proof IS NOT NULL THEN 'inbound_recovery_pending'
           ELSE s.last_error
         END,
         updated_at = v_now
   WHERE s.tenant_id = p_tenant_id
     AND s.is_connected
     AND s.connection_verified_at = p_connection_verified_at
  RETURNING pg_catalog.jsonb_build_object(
    'id', s.id,
    'tenant_id', s.tenant_id,
    'is_connected', s.is_connected,
    'connection_verified_at', s.connection_verified_at,
    'last_error', s.last_error,
    'inbound_domain_proven', s.inbound_domain_proven,
    'inbound_domain_proven_at', s.inbound_domain_proven_at,
    'default_from_email', s.default_from_email,
    'default_from_name', s.default_from_name,
    'reply_to_email', s.reply_to_email,
    'resend_api_key_hint', s.resend_api_key_hint,
    'domain_authenticated', s.domain_authenticated,
    'dkim_verified', s.dkim_verified,
    'spf_verified', s.spf_verified,
    'deliverability_score', s.deliverability_score,
    'webhook_url', s.webhook_url,
    'validation_snapshot', s.validation_snapshot,
    'updated_at', s.updated_at
  ) INTO v_result;

  RETURN v_result;
END;
$$;

CREATE FUNCTION tenant_guard.record_export_audit(
  p_tenant_id UUID,
  p_membership_id UUID,
  p_actor_user_id UUID,
  p_action TEXT,
  p_resource_type TEXT,
  p_resource_id TEXT,
  p_details JSONB,
  p_ip_address TEXT,
  p_user_agent TEXT
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_capability TEXT;
  v_tenant_status TEXT;
  v_member RECORD;
  v_member_found BOOLEAN;
  v_id UUID;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_capability := CASE p_action
    WHEN 'crm_export_created' THEN 'admin.reports.view'
    WHEN 'support_report_exported' THEN 'admin.dashboard.access'
  END;
  IF v_capability IS NULL
     OR pg_catalog.btrim(COALESCE(p_resource_type, '')) = ''
     OR (p_details IS NOT NULL AND pg_catalog.jsonb_typeof(p_details) <> 'object') THEN
    RAISE EXCEPTION 'The export audit entry is not valid.' USING ERRCODE = '22023';
  END IF;

  v_tenant_status := private.share_lock_tenant(p_tenant_id);
  SELECT m.user_id, m.role::TEXT AS role, m.is_active, m.revoked_at
    INTO v_member
    FROM authz.memberships AS m
   WHERE m.tenant_id = p_tenant_id
     AND m.id = p_membership_id
     FOR SHARE;
  v_member_found := FOUND;

  IF (v_tenant_status = 'active') IS NOT TRUE
     OR (
       v_member_found
       AND p_actor_user_id IS NOT NULL
       AND v_member.user_id = p_actor_user_id
       AND v_member.is_active
       AND v_member.revoked_at IS NULL
       AND v_member.role = 'staff'
     ) IS NOT TRUE
     OR (v_capability = ANY (authz.assignment_capabilities(p_membership_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'The exporting assignment does not hold the authority this export requires.'
      USING ERRCODE = '42501';
  END IF;

  v_id := pg_catalog.gen_random_uuid();
  INSERT INTO public.audit_logs (
    id, tenant_id, user_id, action, resource_type, resource_id, details,
    ip_address, user_agent
  )
  VALUES (
    v_id,
    p_tenant_id,
    p_actor_user_id,
    p_action,
    p_resource_type,
    p_resource_id,
    COALESCE(p_details, '{}'::JSONB),
    p_ip_address,
    p_user_agent
  );

  RETURN v_id;
END;
$$;

CREATE FUNCTION tenant_guard.record_mail_suppression_audit(
  p_tenant_id UUID,
  p_email_send_log_id UUID,
  p_details JSONB
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id UUID;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_details IS NOT NULL AND pg_catalog.jsonb_typeof(p_details) <> 'object' THEN
    RAISE EXCEPTION 'The suppression audit entry is not valid.' USING ERRCODE = '22023';
  END IF;

  PERFORM 1
    FROM public.email_send_logs AS l
   WHERE l.tenant_id = p_tenant_id
     AND l.id = p_email_send_log_id
     AND (
       l.status = 'suppressed'
       OR (l.status = 'unknown' AND l.error_code = 'refused_after_call')
     );
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No suppressed send with that id in this organization.'
      USING ERRCODE = 'P0002';
  END IF;

  v_id := pg_catalog.gen_random_uuid();
  INSERT INTO public.audit_logs (
    id, tenant_id, user_id, action, resource_type, resource_id, details,
    ip_address, user_agent
  )
  VALUES (
    v_id,
    p_tenant_id,
    NULL,
    'email_send_suppressed',
    'email_send',
    p_email_send_log_id::TEXT,
    COALESCE(p_details, '{}'::JSONB),
    NULL,
    NULL
  );

  RETURN v_id;
END;
$$;

CREATE FUNCTION public.mail_read_tenant_sender(
  p_tenant_id UUID
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
           'id', s.id,
           'tenant_id', s.tenant_id,
           'is_connected', s.is_connected,
           'domain_authenticated', s.domain_authenticated,
           'default_from_email', s.default_from_email,
           'default_from_name', s.default_from_name,
           'reply_to_email', s.reply_to_email,
           'resend_api_key_encrypted', s.resend_api_key_encrypted
         )
    FROM public.tenant_email_settings AS s
   WHERE s.tenant_id = p_tenant_id;
$$;

CREATE FUNCTION public.admin_comment_authors(
  p_user_ids UUID[]
)
RETURNS TABLE (
  user_id UUID,
  profile_id UUID,
  first_name TEXT,
  last_name TEXT,
  full_name TEXT,
  avatar_url TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant_id UUID;
BEGIN
  v_tenant_id := authz.current_tenant_id();
  IF v_tenant_id IS NULL OR (authz.staff_read()) IS NOT TRUE THEN
    RAISE EXCEPTION 'Comment authors require an active staff assignment in the selected tenant.'
      USING ERRCODE = '42501';
  END IF;
  IF COALESCE(pg_catalog.cardinality(p_user_ids), 0) > 150 THEN
    RAISE EXCEPTION 'Comment authors accept at most 150 user IDs.' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
    SELECT DISTINCT ON (m.user_id)
           m.user_id,
           p.id,
           p.first_name,
           p.last_name,
           p.full_name,
           CASE
             WHEN p.avatar_url ~* '^(/(admin|missionary))?/api/media/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\?variant=(w320|w960|w1600)?)?$'
               THEN NULL
             ELSE p.avatar_url
           END
      FROM authz.memberships AS m
      JOIN public.profiles AS p ON p.user_id = m.user_id
     WHERE m.tenant_id = v_tenant_id
       AND m.user_id = ANY (p_user_ids)
     ORDER BY m.user_id, p.id;
END;
$$;

CREATE FUNCTION public.admin_workflow_run_summaries()
RETURNS TABLE (
  dispatch_request_id UUID,
  product_area TEXT,
  workflow_name TEXT,
  subject_type TEXT,
  subject_id TEXT,
  state TEXT,
  attempts INTEGER,
  last_error_code TEXT,
  created_at TIMESTAMPTZ,
  dispatched_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant_id UUID;
BEGIN
  v_tenant_id := authz.current_tenant_id();
  IF v_tenant_id IS NULL
     OR (authz.assignment_holds('admin.dashboard.access')) IS NOT TRUE THEN
    RAISE EXCEPTION 'Workflow summaries require Mission Control dashboard access in the selected tenant.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
    WITH recent AS (
      SELECT r.id, r.tenant_id, r.product_area, r.workflow_name,
             r.subject_type, r.subject_id, r.status, r.dispatch_attempts,
             r.last_error_code, r.created_at, r.dispatched_at
        FROM public.workflow_dispatch_requests AS r
       WHERE r.tenant_id = v_tenant_id
       ORDER BY r.created_at DESC
       LIMIT 50
    )
    SELECT r.id,
           r.product_area,
           r.workflow_name,
           r.subject_type,
           r.subject_id,
           CASE
             WHEN r.status = 'dispatched' AND saga.found THEN
               CASE saga.status
                 WHEN 'completed' THEN 'completed'
                 WHEN 'dead_letter' THEN 'dead_letter'
                 WHEN 'failed' THEN 'retrying'
                 ELSE 'processing'
               END
             WHEN r.status = 'dispatched' AND stripe.found THEN
               CASE
                 WHEN stripe.status IN ('processed', 'ignored') THEN 'completed'
                 WHEN stripe.status = 'dead_letter' THEN 'dead_letter'
                 WHEN stripe.status = 'failed' THEN 'retrying'
                 ELSE 'processing'
               END
             WHEN r.status = 'dispatched' AND inbound.found THEN
               CASE
                 WHEN inbound.support_message_id IS NOT NULL THEN 'completed'
                 WHEN inbound.review_held THEN 'action_required'
                 WHEN inbound.body_retrieval_status = 'failed' THEN 'failed'
                 ELSE 'processing'
               END
             WHEN r.status = 'dead_letter' THEN 'dead_letter'
             WHEN r.status = 'failed' THEN 'retrying'
             WHEN r.status = 'pending' THEN 'dispatching'
             ELSE 'processing'
           END,
           r.dispatch_attempts,
           r.last_error_code,
           r.created_at,
           r.dispatched_at
      FROM recent AS r
      LEFT JOIN LATERAL (
        SELECT true AS found, o.status
          FROM public.donation_saga_outbox AS o
         WHERE r.subject_type = 'donation_saga_outbox'
           AND o.tenant_id = r.tenant_id
           AND o.id::TEXT = r.subject_id
         LIMIT 1
      ) AS saga ON true
      LEFT JOIN LATERAL (
        SELECT true AS found, e.processing_status AS status
          FROM public.stripe_raw_events AS e
         WHERE r.subject_type = 'stripe_raw_event'
           AND e.tenant_id = r.tenant_id
           AND e.id::TEXT = r.subject_id
         LIMIT 1
      ) AS stripe ON true
      LEFT JOIN LATERAL (
        SELECT true AS found,
               i.support_message_id,
               i.body_retrieval_status,
               EXISTS (
                 SELECT 1
                   FROM public.support_inbound_routing_reviews AS v
                  WHERE v.tenant_id = i.tenant_id
                    AND v.inbound_email_id = i.id
                    AND v.status = 'pending'
               ) AS review_held
          FROM public.email_inbound_messages AS i
         WHERE r.subject_type = 'email_inbound_message'
           AND i.tenant_id = r.tenant_id
           AND i.id::TEXT = r.subject_id
         LIMIT 1
      ) AS inbound ON true
     ORDER BY r.created_at DESC;
END;
$$;

-- ============================================================================
-- 5. Grants, tenant_guard ownership and the required role-change token
-- ============================================================================

REVOKE ALL ON FUNCTION
  tenant_guard.upsert_admin_location(UUID, UUID, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT, TEXT, TEXT),
  tenant_guard.delete_admin_location(UUID, UUID),
  tenant_guard.save_mission_control_automation_rule(UUID, UUID, TEXT, TEXT, JSONB, JSONB, JSONB, TEXT, BOOLEAN, TEXT),
  tenant_guard.upsert_workflow_notification_policy(UUID, JSONB),
  tenant_guard.create_pdf_template(UUID, JSONB),
  tenant_guard.update_pdf_template(UUID, UUID, JSONB),
  tenant_guard.archive_pdf_template(UUID, UUID),
  tenant_guard.update_admin_post_comment(UUID, UUID, TEXT),
  tenant_guard.delete_admin_post_comment_thread(UUID, UUID, TEXT, TEXT),
  tenant_guard.create_email_template(UUID, JSONB, JSONB),
  tenant_guard.update_email_template(UUID, UUID, INTEGER, JSONB, JSONB, BOOLEAN),
  tenant_guard.delete_email_template(UUID, UUID),
  tenant_guard.duplicate_email_template(UUID, UUID, INTEGER, JSONB),
  tenant_guard.restore_email_template_version(UUID, UUID, INTEGER, INTEGER, JSONB, BOOLEAN),
  tenant_guard.upsert_tenant_email_settings(UUID, JSONB),
  tenant_guard.disconnect_tenant_email_settings(UUID),
  tenant_guard.mark_tenant_email_settings_inbound_proven(UUID, UUID, TIMESTAMPTZ, TEXT),
  tenant_guard.mail_read_test_sender(UUID, UUID, UUID),
  tenant_guard.record_tenant_email_provider_facts(UUID, UUID, UUID, TIMESTAMPTZ, JSONB),
  tenant_guard.record_export_audit(UUID, UUID, UUID, TEXT, TEXT, TEXT, JSONB, TEXT, TEXT),
  tenant_guard.record_mail_suppression_audit(UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  tenant_guard.upsert_admin_location(UUID, UUID, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT, TEXT, TEXT),
  tenant_guard.delete_admin_location(UUID, UUID),
  tenant_guard.save_mission_control_automation_rule(UUID, UUID, TEXT, TEXT, JSONB, JSONB, JSONB, TEXT, BOOLEAN, TEXT),
  tenant_guard.upsert_workflow_notification_policy(UUID, JSONB),
  tenant_guard.create_pdf_template(UUID, JSONB),
  tenant_guard.update_pdf_template(UUID, UUID, JSONB),
  tenant_guard.archive_pdf_template(UUID, UUID),
  tenant_guard.update_admin_post_comment(UUID, UUID, TEXT),
  tenant_guard.delete_admin_post_comment_thread(UUID, UUID, TEXT, TEXT),
  tenant_guard.create_email_template(UUID, JSONB, JSONB),
  tenant_guard.update_email_template(UUID, UUID, INTEGER, JSONB, JSONB, BOOLEAN),
  tenant_guard.delete_email_template(UUID, UUID),
  tenant_guard.duplicate_email_template(UUID, UUID, INTEGER, JSONB),
  tenant_guard.restore_email_template_version(UUID, UUID, INTEGER, INTEGER, JSONB, BOOLEAN),
  tenant_guard.upsert_tenant_email_settings(UUID, JSONB),
  tenant_guard.disconnect_tenant_email_settings(UUID)
  TO authenticated;

GRANT EXECUTE ON FUNCTION
  tenant_guard.mark_tenant_email_settings_inbound_proven(UUID, UUID, TIMESTAMPTZ, TEXT),
  tenant_guard.mail_read_test_sender(UUID, UUID, UUID),
  tenant_guard.record_tenant_email_provider_facts(UUID, UUID, UUID, TIMESTAMPTZ, JSONB),
  tenant_guard.record_export_audit(UUID, UUID, UUID, TEXT, TEXT, TEXT, JSONB, TEXT, TEXT),
  tenant_guard.record_mail_suppression_audit(UUID, UUID, JSONB)
  TO service_role;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.upsert_admin_location(UUID, UUID, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT, TEXT, TEXT)
  OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.delete_admin_location(UUID, UUID)
  OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.save_mission_control_automation_rule(UUID, UUID, TEXT, TEXT, JSONB, JSONB, JSONB, TEXT, BOOLEAN, TEXT)
  OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.upsert_workflow_notification_policy(UUID, JSONB)
  OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.create_pdf_template(UUID, JSONB)
  OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.update_pdf_template(UUID, UUID, JSONB)
  OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.archive_pdf_template(UUID, UUID)
  OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.update_admin_post_comment(UUID, UUID, TEXT)
  OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.delete_admin_post_comment_thread(UUID, UUID, TEXT, TEXT)
  OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.create_email_template(UUID, JSONB, JSONB)
  OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.update_email_template(UUID, UUID, INTEGER, JSONB, JSONB, BOOLEAN)
  OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.delete_email_template(UUID, UUID)
  OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.duplicate_email_template(UUID, UUID, INTEGER, JSONB)
  OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.restore_email_template_version(UUID, UUID, INTEGER, INTEGER, JSONB, BOOLEAN)
  OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.upsert_tenant_email_settings(UUID, JSONB)
  OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.disconnect_tenant_email_settings(UUID)
  OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.mark_tenant_email_settings_inbound_proven(UUID, UUID, TIMESTAMPTZ, TEXT)
  OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.mail_read_test_sender(UUID, UUID, UUID)
  OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.record_tenant_email_provider_facts(UUID, UUID, UUID, TIMESTAMPTZ, JSONB)
  OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.record_export_audit(UUID, UUID, UUID, TEXT, TEXT, TEXT, JSONB, TEXT, TEXT)
  OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.record_mail_suppression_audit(UUID, UUID, JSONB)
  OWNER TO tenant_guard;

SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.change_membership_role(p_tenant_id uuid, p_membership_id uuid, p_role text, p_staff_role text, p_is_tenant_admin boolean, p_reason text, p_expected_updated_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_reason TEXT;
  v_admin BOOLEAN;
  v_role authz.membership_role;
  v_staff authz.staff_role;
  v_tenant_status TEXT;
  v_target RECORD;
  v_existing RECORD;
  v_other_op RECORD;
  v_result UUID;
  v_admins UUID[];
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'people.manage_members');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  IF p_expected_updated_at IS NULL THEN
    RAISE EXCEPTION 'The membership concurrency token is required; reload and try again'
      USING ERRCODE = '22004';
  END IF;

  v_reason := pg_catalog.regexp_replace(
    COALESCE(p_reason, ''),
    '^[[:space:]]+|[[:space:]]+$',
    '',
    'g'
  );
  IF v_reason = '' THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;

  v_admin := COALESCE(p_is_tenant_admin, false);
  IF p_role IS NULL
     OR p_role NOT IN ('donor', 'missionary', 'staff')
     OR (p_role = 'staff' AND (
          p_staff_role IS NULL
          OR p_staff_role NOT IN ('finance', 'mobilizer', 'development', 'hr', 'member_care')
        ))
     OR (p_role <> 'staff' AND (p_staff_role IS NOT NULL OR v_admin)) THEN
    RAISE EXCEPTION 'This role cannot be granted by an organization administrator'
      USING ERRCODE = '42501';
  END IF;
  v_role := p_role::authz.membership_role;
  v_staff := p_staff_role::authz.staff_role;

  v_tenant_status := private.lock_tenant(v_ctx.tenant_id);
  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'tenant_guard: tenant is not active' USING ERRCODE = '42501';
  END IF;

  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.tenant_id = v_ctx.tenant_id
      AND ((m.is_tenant_admin AND m.is_active)
           OR m.id = v_ctx.assignment_id
           OR m.id = p_membership_id)
    ORDER BY m.id
      FOR UPDATE;

  IF NOT ('people.manage_members' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment does not hold the capability this command requires'
      USING ERRCODE = '42501';
  END IF;

  SELECT
    m.id,
    m.user_id,
    m.role,
    m.staff_role,
    m.is_tenant_admin,
    m.is_active,
    m.revoked_at,
    m.updated_at
  INTO v_target
  FROM authz.memberships AS m
  WHERE m.id = p_membership_id
    AND m.tenant_id = v_ctx.tenant_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No live membership with that id in this organization'
      USING ERRCODE = 'P0002';
  END IF;

  IF NOT v_target.is_active OR v_target.revoked_at IS NOT NULL THEN
    IF p_expected_updated_at IS NOT NULL
       AND v_target.updated_at IS DISTINCT FROM p_expected_updated_at THEN
      RAISE EXCEPTION 'This membership was changed by someone else; reload and try again'
        USING ERRCODE = '40001';
    END IF;
    RAISE EXCEPTION 'No live membership with that id in this organization'
      USING ERRCODE = 'P0002';
  END IF;

  IF p_expected_updated_at IS NOT NULL
     AND v_target.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'This membership was changed by someone else; reload and try again'
      USING ERRCODE = '40001';
  END IF;

  IF v_target.user_id = v_ctx.actor_id
     AND NOT (
       v_target.role = 'staff'
       AND v_role = 'staff'
       AND v_target.staff_role IS NOT DISTINCT FROM v_staff
       AND v_target.is_tenant_admin
       AND NOT v_admin
     ) THEN
    RAISE EXCEPTION 'Administrators cannot change their own role'
      USING ERRCODE = '42501';
  END IF;

  IF v_target.role <> 'staff' OR v_role <> 'staff' THEN
    RAISE EXCEPTION 'A role change keeps the row''s class: change the sub-role or the administrator flag of a staff row. Give a row of another class by invitation, and end one with revoke_membership'
      USING ERRCODE = '42501';
  END IF;

  IF v_target.staff_role IS NOT DISTINCT FROM v_staff
     AND v_target.is_tenant_admin = v_admin THEN
    RETURN pg_catalog.jsonb_build_object(
      'changed', false,
      'tenant_id', tenant_guard.current_tenant_id(),
      'user_id', v_target.user_id,
      'membership_id', v_target.id,
      'previous_membership_id', v_target.id,
      'role', v_role,
      'staff_role', v_staff,
      'is_tenant_admin', v_admin,
      'updated_at', v_target.updated_at
    );
  END IF;

  IF private.is_platform_operator(v_target.user_id) THEN
    RAISE EXCEPTION 'This person''s role cannot be changed here'
      USING ERRCODE = '42501';
  END IF;

  IF v_target.staff_role IS DISTINCT FROM v_staff
     AND EXISTS (
       SELECT 1
         FROM authz.memberships AS m
        WHERE m.user_id = v_target.user_id
          AND m.tenant_id = v_ctx.tenant_id
          AND m.role = v_role
          AND m.staff_role IS NOT DISTINCT FROM v_staff
          AND m.is_active
     ) THEN
    RAISE EXCEPTION 'This person already holds that role in this organization; change or revoke that row instead'
      USING ERRCODE = '23505';
  END IF;

  IF v_target.is_tenant_admin AND NOT v_admin THEN
    SELECT pg_catalog.array_agg(m.id)
      INTO v_admins
      FROM authz.memberships AS m
     WHERE m.tenant_id = v_ctx.tenant_id
       AND m.is_tenant_admin
       AND m.is_active
       AND m.id <> v_target.id;
    IF v_admins IS NULL THEN
      RAISE EXCEPTION 'This is the organization''s last administrator; make someone else an administrator first'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  v_now := GREATEST(
    pg_catalog.clock_timestamp(),
    v_target.updated_at + INTERVAL '1 microsecond'
  );

  IF v_target.staff_role IS NOT DISTINCT FROM v_staff THEN
    UPDATE authz.memberships AS m
       SET is_tenant_admin = v_admin,
           updated_at = v_now
     WHERE m.id = v_target.id
       AND m.tenant_id = v_ctx.tenant_id;
    v_result := v_target.id;
  ELSE
    UPDATE authz.memberships AS m
       SET is_active = false,
           updated_at = v_now
     WHERE m.id = v_target.id
       AND m.tenant_id = v_ctx.tenant_id;

    SELECT m.id
      INTO v_existing
      FROM authz.memberships AS m
     WHERE m.user_id = v_target.user_id
       AND m.tenant_id = v_ctx.tenant_id
       AND m.role = v_role
       AND m.staff_role IS NOT DISTINCT FROM v_staff
       FOR UPDATE;

    IF FOUND THEN
      UPDATE authz.memberships AS m
         SET is_active = true,
             is_tenant_admin = v_admin,
             granted_by = v_ctx.actor_id,
             updated_at = v_now
       WHERE m.id = v_existing.id
         AND m.tenant_id = v_ctx.tenant_id;
      v_result := v_existing.id;
    ELSE
      INSERT INTO authz.memberships (
        user_id,
        tenant_id,
        role,
        staff_role,
        is_tenant_admin,
        is_active,
        granted_by,
        updated_at
      )
      VALUES (
        v_target.user_id,
        v_ctx.tenant_id,
        v_role,
        v_staff,
        v_admin,
        true,
        v_ctx.actor_id,
        v_now
      )
      RETURNING id INTO v_result;
    END IF;
  END IF;

  IF v_admin THEN
    FOR v_other_op IN
      SELECT i.id, i.email_normalized, i.staff_role
        FROM public.membership_invitations AS i
       WHERE i.tenant_id = v_ctx.tenant_id
         AND i.purpose = 'operator_admin_invite'
         AND i.status = 'issued'
       ORDER BY i.id
         FOR UPDATE OF i
    LOOP
      UPDATE public.membership_invitations AS i
         SET status = 'revoked',
             revoked_at = v_now,
             revoked_by = v_ctx.actor_id,
             updated_at = v_now
       WHERE i.tenant_id = v_ctx.tenant_id
         AND i.id = v_other_op.id;

      INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
      VALUES (
        v_ctx.tenant_id,
        v_ctx.actor_id,
        'membership_invitation_revoked',
        'membership_invitation',
        v_other_op.id::TEXT,
        pg_catalog.jsonb_build_object(
          'reason', 'Superseded when tenant administrator flag was granted',
          'assignment_id', v_ctx.assignment_id,
          'invitation_id', v_other_op.id,
          'email', v_other_op.email_normalized,
          'role', 'staff',
          'staff_role', v_other_op.staff_role::TEXT,
          'is_tenant_admin', true,
          'purpose', 'operator_admin_invite',
          'revoked_at', v_now
        )
      );
    END LOOP;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'membership_role_changed',
    'membership',
    v_result::TEXT,
    pg_catalog.jsonb_build_object(
      'reason', v_reason,
      'assignment_id', v_ctx.assignment_id,
      'target_user_id', v_target.user_id,
      'from', pg_catalog.jsonb_build_object(
        'membership_id', v_target.id,
        'role', v_target.role,
        'staff_role', v_target.staff_role,
        'is_tenant_admin', v_target.is_tenant_admin
      ),
      'to', pg_catalog.jsonb_build_object(
        'membership_id', v_result,
        'role', v_role,
        'staff_role', v_staff,
        'is_tenant_admin', v_admin
      )
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'changed', true,
    'tenant_id', tenant_guard.current_tenant_id(),
    'user_id', v_target.user_id,
    'membership_id', v_result,
    'previous_membership_id', v_target.id,
    'role', v_role,
    'staff_role', v_staff,
    'is_tenant_admin', v_admin,
    'updated_at', v_now
  );
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- ============================================================================
-- 6. public wrappers and readers
-- ============================================================================

CREATE FUNCTION public.upsert_admin_location(
  p_tenant_id UUID,
  p_location_id UUID,
  p_title TEXT,
  p_lat DOUBLE PRECISION,
  p_lng DOUBLE PRECISION,
  p_type TEXT,
  p_linked_id TEXT,
  p_summary TEXT,
  p_status TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.upsert_admin_location(
    p_tenant_id,
    p_location_id,
    p_title,
    p_lat,
    p_lng,
    p_type,
    p_linked_id,
    p_summary,
    p_status
  );
$$;

CREATE FUNCTION public.delete_admin_location(
  p_tenant_id UUID,
  p_location_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.delete_admin_location(
    p_tenant_id,
    p_location_id
  );
$$;

CREATE FUNCTION public.save_mission_control_automation_rule(
  p_tenant_id UUID,
  p_rule_id UUID,
  p_name TEXT,
  p_mode TEXT,
  p_trigger JSONB,
  p_conditions JSONB,
  p_actions JSONB,
  p_run_mode TEXT,
  p_enabled BOOLEAN,
  p_activation_status TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.save_mission_control_automation_rule(
    p_tenant_id,
    p_rule_id,
    p_name,
    p_mode,
    p_trigger,
    p_conditions,
    p_actions,
    p_run_mode,
    p_enabled,
    p_activation_status
  );
$$;

CREATE FUNCTION public.upsert_workflow_notification_policy(
  p_tenant_id UUID,
  p_overrides JSONB
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.upsert_workflow_notification_policy(
    p_tenant_id,
    p_overrides
  );
$$;

CREATE FUNCTION public.create_pdf_template(
  p_tenant_id UUID,
  p_payload JSONB
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.create_pdf_template(
    p_tenant_id,
    p_payload
  );
$$;

CREATE FUNCTION public.update_pdf_template(
  p_tenant_id UUID,
  p_template_id UUID,
  p_patch JSONB
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.update_pdf_template(
    p_tenant_id,
    p_template_id,
    p_patch
  );
$$;

CREATE FUNCTION public.archive_pdf_template(
  p_tenant_id UUID,
  p_template_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.archive_pdf_template(
    p_tenant_id,
    p_template_id
  );
$$;

CREATE FUNCTION public.update_admin_post_comment(
  p_tenant_id UUID,
  p_comment_id UUID,
  p_content TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.update_admin_post_comment(
    p_tenant_id,
    p_comment_id,
    p_content
  );
$$;

CREATE FUNCTION public.delete_admin_post_comment_thread(
  p_tenant_id UUID,
  p_comment_id UUID,
  p_ip_address TEXT,
  p_user_agent TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.delete_admin_post_comment_thread(
    p_tenant_id,
    p_comment_id,
    p_ip_address,
    p_user_agent
  );
$$;

CREATE FUNCTION public.create_email_template(
  p_tenant_id UUID,
  p_payload JSONB,
  p_binding JSONB
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.create_email_template(
    p_tenant_id,
    p_payload,
    p_binding
  );
$$;

CREATE FUNCTION public.update_email_template(
  p_tenant_id UUID,
  p_template_id UUID,
  p_expected_version INTEGER,
  p_patch JSONB,
  p_binding JSONB,
  p_sync_bindings BOOLEAN
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.update_email_template(
    p_tenant_id,
    p_template_id,
    p_expected_version,
    p_patch,
    p_binding,
    p_sync_bindings
  );
$$;

CREATE FUNCTION public.delete_email_template(
  p_tenant_id UUID,
  p_template_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.delete_email_template(
    p_tenant_id,
    p_template_id
  );
$$;

CREATE FUNCTION public.duplicate_email_template(
  p_tenant_id UUID,
  p_template_id UUID,
  p_expected_version INTEGER,
  p_binding JSONB
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.duplicate_email_template(
    p_tenant_id,
    p_template_id,
    p_expected_version,
    p_binding
  );
$$;

CREATE FUNCTION public.restore_email_template_version(
  p_tenant_id UUID,
  p_template_id UUID,
  p_version INTEGER,
  p_expected_version INTEGER,
  p_binding JSONB,
  p_sync_bindings BOOLEAN
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.restore_email_template_version(
    p_tenant_id,
    p_template_id,
    p_version,
    p_expected_version,
    p_binding,
    p_sync_bindings
  );
$$;

CREATE FUNCTION public.upsert_tenant_email_settings(
  p_tenant_id UUID,
  p_settings JSONB
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.upsert_tenant_email_settings(
    p_tenant_id,
    p_settings
  );
$$;

CREATE FUNCTION public.disconnect_tenant_email_settings(
  p_tenant_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.disconnect_tenant_email_settings(
    p_tenant_id
  );
$$;

CREATE FUNCTION public.mark_tenant_email_settings_inbound_proven(
  p_settings_id UUID,
  p_connection_verified_at TIMESTAMPTZ,
  p_outcome TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant_id UUID;
BEGIN
  SELECT s.tenant_id
    INTO v_tenant_id
    FROM public.tenant_email_settings AS s
   WHERE s.id = p_settings_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  RETURN tenant_guard.mark_tenant_email_settings_inbound_proven(
    v_tenant_id,
    p_settings_id,
    p_connection_verified_at,
    p_outcome
  );
END;
$$;

CREATE FUNCTION public.mail_read_test_sender(
  p_membership_id UUID,
  p_actor_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant_id UUID;
BEGIN
  SELECT m.tenant_id
    INTO v_tenant_id
    FROM authz.memberships AS m
   WHERE m.id = p_membership_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tenant administrator access is required to send a test email.'
      USING ERRCODE = '42501';
  END IF;

  RETURN tenant_guard.mail_read_test_sender(
    v_tenant_id,
    p_membership_id,
    p_actor_user_id
  );
END;
$$;

CREATE FUNCTION public.record_tenant_email_provider_facts(
  p_membership_id UUID,
  p_actor_user_id UUID,
  p_connection_verified_at TIMESTAMPTZ,
  p_facts JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant_id UUID;
BEGIN
  SELECT m.tenant_id
    INTO v_tenant_id
    FROM authz.memberships AS m
   WHERE m.id = p_membership_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tenant administrator access is required to manage the Resend connection.'
      USING ERRCODE = '42501';
  END IF;

  RETURN tenant_guard.record_tenant_email_provider_facts(
    v_tenant_id,
    p_membership_id,
    p_actor_user_id,
    p_connection_verified_at,
    p_facts
  );
END;
$$;

CREATE FUNCTION public.record_export_audit(
  p_membership_id UUID,
  p_actor_user_id UUID,
  p_action TEXT,
  p_resource_type TEXT,
  p_resource_id TEXT,
  p_details JSONB,
  p_ip_address TEXT,
  p_user_agent TEXT
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant_id UUID;
BEGIN
  SELECT m.tenant_id
    INTO v_tenant_id
    FROM authz.memberships AS m
   WHERE m.id = p_membership_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The exporting assignment does not hold the authority this export requires.'
      USING ERRCODE = '42501';
  END IF;

  RETURN tenant_guard.record_export_audit(
    v_tenant_id,
    p_membership_id,
    p_actor_user_id,
    p_action,
    p_resource_type,
    p_resource_id,
    p_details,
    p_ip_address,
    p_user_agent
  );
END;
$$;

CREATE FUNCTION public.record_mail_suppression_audit(
  p_email_send_log_id UUID,
  p_details JSONB
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant_id UUID;
BEGIN
  SELECT l.tenant_id
    INTO v_tenant_id
    FROM public.email_send_logs AS l
   WHERE l.id = p_email_send_log_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No suppressed send with that id.' USING ERRCODE = 'P0002';
  END IF;

  RETURN tenant_guard.record_mail_suppression_audit(
    v_tenant_id,
    p_email_send_log_id,
    p_details
  );
END;
$$;

REVOKE ALL ON FUNCTION
  public.mark_tenant_email_settings_inbound_proven(UUID, TIMESTAMPTZ, TEXT),
  public.mail_read_test_sender(UUID, UUID),
  public.record_tenant_email_provider_facts(UUID, UUID, TIMESTAMPTZ, JSONB),
  public.mail_read_tenant_sender(UUID),
  public.record_export_audit(UUID, UUID, TEXT, TEXT, TEXT, JSONB, TEXT, TEXT),
  public.record_mail_suppression_audit(UUID, JSONB),
  public.admin_comment_authors(UUID[]),
  public.admin_workflow_run_summaries()
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  public.mark_tenant_email_settings_inbound_proven(UUID, TIMESTAMPTZ, TEXT),
  public.mail_read_test_sender(UUID, UUID),
  public.record_tenant_email_provider_facts(UUID, UUID, TIMESTAMPTZ, JSONB),
  public.mail_read_tenant_sender(UUID),
  public.record_export_audit(UUID, UUID, TEXT, TEXT, TEXT, JSONB, TEXT, TEXT),
  public.record_mail_suppression_audit(UUID, JSONB)
  TO service_role;

GRANT EXECUTE ON FUNCTION
  public.admin_comment_authors(UUID[]),
  public.admin_workflow_run_summaries()
  TO authenticated;

REVOKE ALL ON FUNCTION
  public.upsert_admin_location(UUID, UUID, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT, TEXT, TEXT),
  public.delete_admin_location(UUID, UUID),
  public.save_mission_control_automation_rule(UUID, UUID, TEXT, TEXT, JSONB, JSONB, JSONB, TEXT, BOOLEAN, TEXT),
  public.upsert_workflow_notification_policy(UUID, JSONB),
  public.create_pdf_template(UUID, JSONB),
  public.update_pdf_template(UUID, UUID, JSONB),
  public.archive_pdf_template(UUID, UUID),
  public.update_admin_post_comment(UUID, UUID, TEXT),
  public.delete_admin_post_comment_thread(UUID, UUID, TEXT, TEXT),
  public.create_email_template(UUID, JSONB, JSONB),
  public.update_email_template(UUID, UUID, INTEGER, JSONB, JSONB, BOOLEAN),
  public.delete_email_template(UUID, UUID),
  public.duplicate_email_template(UUID, UUID, INTEGER, JSONB),
  public.restore_email_template_version(UUID, UUID, INTEGER, INTEGER, JSONB, BOOLEAN),
  public.upsert_tenant_email_settings(UUID, JSONB),
  public.disconnect_tenant_email_settings(UUID)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  public.upsert_admin_location(UUID, UUID, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT, TEXT, TEXT),
  public.delete_admin_location(UUID, UUID),
  public.save_mission_control_automation_rule(UUID, UUID, TEXT, TEXT, JSONB, JSONB, JSONB, TEXT, BOOLEAN, TEXT),
  public.upsert_workflow_notification_policy(UUID, JSONB),
  public.create_pdf_template(UUID, JSONB),
  public.update_pdf_template(UUID, UUID, JSONB),
  public.archive_pdf_template(UUID, UUID),
  public.update_admin_post_comment(UUID, UUID, TEXT),
  public.delete_admin_post_comment_thread(UUID, UUID, TEXT, TEXT),
  public.create_email_template(UUID, JSONB, JSONB),
  public.update_email_template(UUID, UUID, INTEGER, JSONB, JSONB, BOOLEAN),
  public.delete_email_template(UUID, UUID),
  public.duplicate_email_template(UUID, UUID, INTEGER, JSONB),
  public.restore_email_template_version(UUID, UUID, INTEGER, INTEGER, JSONB, BOOLEAN),
  public.upsert_tenant_email_settings(UUID, JSONB),
  public.disconnect_tenant_email_settings(UUID)
  TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
