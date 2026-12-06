-- AL-2681 (the Eve human commands, pull request B). Saving an Eve
-- notification channel or recipient in Mission Control becomes a human
-- command of the command lane, run on the caller's own session. Neither
-- takes an organization or an actor: the organization is the request's
-- (authz.request_tenant_id(), which the server sets from the selected
-- assignment) and the actor is the session's caller.
--
-- 1. private.eve_governance_version(): the global governance state's
--    version, for the guard; a postgres-owned definer, so the guard reads one
--    number and not the governance table.
-- 2. private.eve_notification_recipient_eligible(tenant, profile): whether
--    the profile is a live administrator of the organization with an email,
--    the condition of public.validate_eve_notification_recipient(); a
--    postgres-owned definer, so the guard reads no profile or membership.
-- 3. What the guard may do for the commands, and nothing more: update a
--    channel's settings, insert and update a recipient's two flags, and
--    insert an audit event. Its existing grants on these tables stay.
-- 4. Two guard-owned definers, each opening with
--    tenant_guard.begin_human_command(<tenant>, 'eve.manage') and then
--    refusing a caller who is not on the platform operator list or whose
--    session has one factor (42501 eve_notification_operator_required), as
--    the route's operator gate does:
--    set_eve_notification_channel(tenant, channel, enabled, paused, minimum
--    severity, rich detail, request id) writes the organization's two
--    channel defaults where they are missing (both disabled and paused;
--    email 'medium', 'platform-owners', 21600 seconds; Discord 'high',
--    'discord:ops-primary', 3600 seconds; three attempts, a 60-second retry
--    base; the governance version), then changes only the settings it is
--    given, stamping the governance version; an unknown channel is 22023
--    invalid_eve_notification_channel;
--    set_eve_notification_recipient(tenant, profile, enabled, opted out,
--    request id) sets the two flags of a live administrator of the
--    organization with an email; any other profile, another organization's
--    among them, answers P0002 missing_eve_notification_recipient and
--    nothing is written.
--    Each writes the audit event the route wrote through the service key
--    (notification.configuration_updated, the caller as actor and
--    initiator, the request id as evidence, the change in the order the
--    route's schema gives it), in the same transaction as the change.
-- 5. Two public wrappers of the same names (SECURITY INVOKER, authenticated
--    only) pass authz.request_tenant_id() and the caller's arguments.
-- 6. The service key keeps only what a caller that remains needs, whatever
--    it held before (hosted Supabase's default privileges gave it ALL when
--    these tables were made): every privilege is revoked, then what stays is
--    granted. On eve_notification_channel_configs and
--    eve_notification_recipient_configs it keeps SELECT alone: the Mission
--    Control page reads both (packages/api/src/eve/notifications/store.ts),
--    and the notification lane's invoker list
--    public.due_eve_notification_records and its delivery sweep
--    (packages/eve-runtime/src/notifications/sweep.ts) read the channels.
--    The one writer of the channels it may still call,
--    public.ensure_eve_notification_channels(finding), stays: it takes a
--    finding, acts in the finding's organization, and only inserts the
--    missing defaults, off and paused (20261223020000). On
--    public.eve_run_summaries it keeps SELECT, INSERT and UPDATE, which the
--    governance decisions' upsert and the Eve settings' list of recent runs
--    use (packages/api/src/eve/governance/store.ts), and loses DELETE, which no
--    caller uses: the retention run deletes run summaries as a definer or
--    under the guard.
--
-- Observed PostgreSQL 17 locks (guarded by SET LOCAL lock_timeout = '5s'):
--   - ACCESS EXCLUSIVE and SHARE UPDATE EXCLUSIVE on the two private helpers
--     and the two public wrappers, whose owner or comment is set
--   - ACCESS SHARE on public.eve_governance_state, public.profiles and
--     authz.memberships, which the new SQL-language bodies are checked
--     against
--   - no lock on a table for the GRANT and REVOKE statements, which change
--     the catalog only; no row is read or written
-- If the lock limit stops it, nothing is applied; run it again when the
-- notification settings are quiet. It has run when
--   SELECT to_regprocedure('public.set_eve_notification_recipient(uuid, boolean, boolean, uuid)') IS NOT NULL;
-- answers true.
--
-- Between this migration and the promotion of apps/admin, the older build's
-- saves of a channel or a recipient answer an error and write nothing (its
-- service-key writes are refused), and so does its page, which writes the
-- channel defaults before it reads them. The notification lane works as
-- before. So in that window staff cannot pause or switch off a channel or
-- remove a recipient through Mission Control while the lane still delivers:
-- a notice they wanted stopped can still go out. What still stops one: the
-- emergency off in Mission Control's Eve settings, which delivery checks
-- before each notice, and, for an email, ending the recipient's
-- administrator membership, after which delivery cancels it.
--
-- Down, an operator's last resort, only after the build that calls these
-- commands is rolled back. Rows written meanwhile stay. It gives the service
-- key back what hosted Supabase held before this migration: SELECT, INSERT,
-- UPDATE and DELETE on the two configuration tables, and DELETE beside its
-- SELECT, INSERT and UPDATE on public.eve_run_summaries. A replay without
-- the hosted default privileges held no DELETE on these three tables; there
-- the Down grants it. As written:
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   DROP FUNCTION public.set_eve_notification_channel(text, boolean, boolean, text, boolean, uuid);
--   DROP FUNCTION public.set_eve_notification_recipient(uuid, boolean, boolean, uuid);
--   SET LOCAL ROLE tenant_guard;
--   DROP FUNCTION tenant_guard.set_eve_notification_channel(uuid, text, boolean, boolean, text, boolean, uuid);
--   DROP FUNCTION tenant_guard.set_eve_notification_recipient(uuid, uuid, boolean, boolean, uuid);
--   RESET ROLE;
--   DROP FUNCTION private.eve_notification_recipient_eligible(uuid, uuid);
--   DROP FUNCTION private.eve_governance_version();
--   REVOKE SELECT (minimum_severity, rich_detail_enabled),
--     UPDATE (enabled, paused, minimum_severity, rich_detail_enabled, policy_version, updated_at)
--     ON TABLE public.eve_notification_channel_configs FROM tenant_guard;
--   REVOKE INSERT (tenant_id, profile_id, enabled, opted_out),
--     UPDATE (enabled, opted_out, updated_at)
--     ON TABLE public.eve_notification_recipient_configs FROM tenant_guard;
--   REVOKE INSERT (tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
--     initiator_type, initiator_id, policy_id, policy_status, governance_state_version,
--     action, target, result, tool_name, model_role, evidence_summary, change_summary,
--     decision_summary, debug_metadata, redaction_version)
--     ON TABLE public.eve_audit_events FROM tenant_guard;
--   GRANT INSERT, UPDATE, DELETE ON TABLE public.eve_notification_channel_configs,
--     public.eve_notification_recipient_configs TO service_role;
--   GRANT DELETE ON TABLE public.eve_run_summaries TO service_role;
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. The governance version, for the guard.
CREATE FUNCTION private.eve_governance_version()
RETURNS BIGINT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT g.state_version
    FROM public.eve_governance_state AS g
   WHERE g.id = 'global';
$$;

COMMENT ON FUNCTION private.eve_governance_version() IS
  'The global Eve governance state''s version. For tenant_guard''s Eve human '
  'commands only (AL-2681).';

ALTER FUNCTION private.eve_governance_version() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eve_governance_version() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.eve_governance_version() TO tenant_guard;

-- 2. Who may receive the organization's notification email.
CREATE FUNCTION private.eve_notification_recipient_eligible(
  p_tenant_id UUID,
  p_profile_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.profiles AS p
      JOIN authz.memberships AS m ON m.user_id = p.user_id
     WHERE p.id = p_profile_id
       AND p.email ~ '[^[:space:]]'
       AND m.tenant_id = p_tenant_id
       AND m.role = 'staff'::authz.membership_role
       AND m.is_tenant_admin
       AND m.is_active
       AND m.revoked_at IS NULL
  );
$$;

COMMENT ON FUNCTION private.eve_notification_recipient_eligible(UUID, UUID) IS
  'Whether a profile is a live administrator of the organization with an '
  'email, as public.validate_eve_notification_recipient() requires. For '
  'tenant_guard''s Eve human commands only (AL-2681).';

ALTER FUNCTION private.eve_notification_recipient_eligible(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.eve_notification_recipient_eligible(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.eve_notification_recipient_eligible(UUID, UUID) TO tenant_guard;

-- 3. What the guard may do for the commands.
GRANT SELECT (minimum_severity, rich_detail_enabled),
  UPDATE (enabled, paused, minimum_severity, rich_detail_enabled, policy_version, updated_at)
  ON TABLE public.eve_notification_channel_configs TO tenant_guard;
GRANT INSERT (tenant_id, profile_id, enabled, opted_out),
  UPDATE (enabled, opted_out, updated_at)
  ON TABLE public.eve_notification_recipient_configs TO tenant_guard;
GRANT INSERT (tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
    initiator_type, initiator_id, policy_id, policy_status, governance_state_version,
    action, target, result, tool_name, model_role, evidence_summary, change_summary,
    decision_summary, debug_metadata, redaction_version)
  ON TABLE public.eve_audit_events TO tenant_guard;

-- 4. The guard's commands.
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.set_eve_notification_channel(
  p_tenant_id UUID,
  p_channel TEXT,
  p_enabled BOOLEAN,
  p_paused BOOLEAN,
  p_minimum_severity TEXT,
  p_rich_detail_enabled BOOLEAN,
  p_request_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_version BIGINT;
  v_change TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
  IF NOT private.is_platform_operator(v_ctx.actor_id)
     OR COALESCE(tenant_guard.request_claims() ->> 'aal', '') <> 'aal2' THEN
    RAISE EXCEPTION 'eve_notification_operator_required' USING ERRCODE = '42501';
  END IF;
  v_profile := private.caller_profile_id();
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'eve: the caller has no profile' USING ERRCODE = '42501';
  END IF;
  IF p_channel IS NULL OR p_channel NOT IN ('email', 'discord') THEN
    RAISE EXCEPTION 'invalid_eve_notification_channel' USING ERRCODE = '22023';
  END IF;
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'invalid_eve_notification_request' USING ERRCODE = '22023';
  END IF;
  v_version := private.eve_governance_version();
  IF v_version IS NULL THEN
    RAISE EXCEPTION 'eve_governance_state_unavailable' USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.eve_notification_channel_configs (
    tenant_id, channel, enabled, paused, minimum_severity, rich_detail_enabled,
    destination_key, dedupe_window_seconds, max_attempts, retry_base_seconds,
    policy_version
  ) VALUES
    (v_ctx.tenant_id, 'email', false, true, 'medium', false,
     'platform-owners', 21600, 3, 60, v_version),
    (v_ctx.tenant_id, 'discord', false, true, 'high', false,
     'discord:ops-primary', 3600, 3, 60, v_version)
  ON CONFLICT (tenant_id, channel) DO NOTHING;

  UPDATE public.eve_notification_channel_configs AS c
     SET enabled = COALESCE(p_enabled, c.enabled),
         paused = COALESCE(p_paused, c.paused),
         minimum_severity = COALESCE(p_minimum_severity, c.minimum_severity),
         rich_detail_enabled = COALESCE(p_rich_detail_enabled, c.rich_detail_enabled),
         policy_version = v_version,
         updated_at = pg_catalog.now()
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.channel = p_channel;

  v_change := '{"kind":"channel","channel":' || pg_catalog.to_json(p_channel)::TEXT
    || CASE WHEN p_enabled IS NULL THEN '' ELSE ',"enabled":' || p_enabled::TEXT END
    || CASE WHEN p_paused IS NULL THEN '' ELSE ',"paused":' || p_paused::TEXT END
    || CASE WHEN p_minimum_severity IS NULL THEN ''
            ELSE ',"minimumSeverity":' || pg_catalog.to_json(p_minimum_severity)::TEXT END
    || CASE WHEN p_rich_detail_enabled IS NULL THEN ''
            ELSE ',"richDetailEnabled":' || p_rich_detail_enabled::TEXT END
    || '}';

  INSERT INTO public.eve_audit_events (
    tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
    initiator_type, initiator_id, policy_id, policy_status,
    governance_state_version, action, target, result, tool_name, model_role,
    evidence_summary, change_summary, decision_summary, debug_metadata,
    redaction_version
  ) VALUES (
    v_ctx.tenant_id, v_ctx.actor_id::TEXT, v_profile, 'super_admin', 'admin',
    'authenticated_admin', v_ctx.actor_id::TEXT,
    'eve-email-discord-notifications-v1', 'updated', v_version,
    'notification.configuration_updated', 'notification:' || p_channel,
    'succeeded', 'eve_notification_configuration', 'not_used',
    '{"requestId":"' || p_request_id::TEXT || '"}', v_change,
    'notification.configuration_updated succeeded. Rationale: A platform owner '
      || 'changed an app-owned notification setting.. Policy: '
      || 'eve-email-discord-notifications-v1 (updated). Risk: External operator '
      || 'delivery configuration. Follow-up: Pause or disable the channel in '
      || 'Mission Control..',
    '{}'::JSONB, 'eve-audit-v1'
  );

  RETURN pg_catalog.jsonb_build_object('channel', p_channel, 'updated', true);
END;
$$;

CREATE FUNCTION tenant_guard.set_eve_notification_recipient(
  p_tenant_id UUID,
  p_profile_id UUID,
  p_enabled BOOLEAN,
  p_opted_out BOOLEAN,
  p_request_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_profile UUID;
  v_version BIGINT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'eve.manage');
  IF NOT private.is_platform_operator(v_ctx.actor_id)
     OR COALESCE(tenant_guard.request_claims() ->> 'aal', '') <> 'aal2' THEN
    RAISE EXCEPTION 'eve_notification_operator_required' USING ERRCODE = '42501';
  END IF;
  v_profile := private.caller_profile_id();
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'eve: the caller has no profile' USING ERRCODE = '42501';
  END IF;
  IF p_profile_id IS NULL OR p_enabled IS NULL OR p_opted_out IS NULL
     OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'invalid_eve_notification_recipient' USING ERRCODE = '22023';
  END IF;
  IF NOT private.eve_notification_recipient_eligible(v_ctx.tenant_id, p_profile_id) THEN
    RAISE EXCEPTION 'missing_eve_notification_recipient' USING ERRCODE = 'P0002';
  END IF;
  v_version := private.eve_governance_version();
  IF v_version IS NULL THEN
    RAISE EXCEPTION 'eve_governance_state_unavailable' USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.eve_notification_recipient_configs AS r (
    tenant_id, profile_id, enabled, opted_out
  ) VALUES (
    v_ctx.tenant_id, p_profile_id, p_enabled, p_opted_out
  )
  ON CONFLICT (tenant_id, profile_id) DO UPDATE
     SET enabled = EXCLUDED.enabled,
         opted_out = EXCLUDED.opted_out,
         updated_at = pg_catalog.now();

  INSERT INTO public.eve_audit_events (
    tenant_id, actor_id, actor_profile_id, actor_role, identity_mode,
    initiator_type, initiator_id, policy_id, policy_status,
    governance_state_version, action, target, result, tool_name, model_role,
    evidence_summary, change_summary, decision_summary, debug_metadata,
    redaction_version
  ) VALUES (
    v_ctx.tenant_id, v_ctx.actor_id::TEXT, v_profile, 'super_admin', 'admin',
    'authenticated_admin', v_ctx.actor_id::TEXT,
    'eve-email-discord-notifications-v1', 'updated', v_version,
    'notification.configuration_updated',
    'notification-recipient:' || p_profile_id::TEXT,
    'succeeded', 'eve_notification_configuration', 'not_used',
    '{"requestId":"' || p_request_id::TEXT || '"}',
    '{"kind":"recipient","profileId":"' || p_profile_id::TEXT
      || '","enabled":' || p_enabled::TEXT
      || ',"optedOut":' || p_opted_out::TEXT || '}',
    'notification.configuration_updated succeeded. Rationale: A platform owner '
      || 'changed an app-owned notification setting.. Policy: '
      || 'eve-email-discord-notifications-v1 (updated). Risk: External operator '
      || 'delivery configuration. Follow-up: Pause or disable the channel in '
      || 'Mission Control..',
    '{}'::JSONB, 'eve-audit-v1'
  );

  RETURN pg_catalog.jsonb_build_object(
    'profileId', p_profile_id,
    'enabled', p_enabled,
    'optedOut', p_opted_out
  );
END;
$$;

REVOKE ALL ON FUNCTION
  tenant_guard.set_eve_notification_channel(UUID, TEXT, BOOLEAN, BOOLEAN, TEXT, BOOLEAN, UUID),
  tenant_guard.set_eve_notification_recipient(UUID, UUID, BOOLEAN, BOOLEAN, UUID)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  tenant_guard.set_eve_notification_channel(UUID, TEXT, BOOLEAN, BOOLEAN, TEXT, BOOLEAN, UUID),
  tenant_guard.set_eve_notification_recipient(UUID, UUID, BOOLEAN, BOOLEAN, UUID)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- 5. The public wrappers.
CREATE FUNCTION public.set_eve_notification_channel(
  p_channel TEXT,
  p_enabled BOOLEAN,
  p_paused BOOLEAN,
  p_minimum_severity TEXT,
  p_rich_detail_enabled BOOLEAN,
  p_request_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.set_eve_notification_channel(
    authz.request_tenant_id(), p_channel, p_enabled, p_paused,
    p_minimum_severity, p_rich_detail_enabled, p_request_id
  );
$$;

CREATE FUNCTION public.set_eve_notification_recipient(
  p_profile_id UUID,
  p_enabled BOOLEAN,
  p_opted_out BOOLEAN,
  p_request_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.set_eve_notification_recipient(
    authz.request_tenant_id(), p_profile_id, p_enabled, p_opted_out, p_request_id
  );
$$;

ALTER FUNCTION public.set_eve_notification_channel(TEXT, BOOLEAN, BOOLEAN, TEXT, BOOLEAN, UUID) OWNER TO postgres;
ALTER FUNCTION public.set_eve_notification_recipient(UUID, BOOLEAN, BOOLEAN, UUID) OWNER TO postgres;

REVOKE ALL ON FUNCTION
  public.set_eve_notification_channel(TEXT, BOOLEAN, BOOLEAN, TEXT, BOOLEAN, UUID),
  public.set_eve_notification_recipient(UUID, BOOLEAN, BOOLEAN, UUID)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  public.set_eve_notification_channel(TEXT, BOOLEAN, BOOLEAN, TEXT, BOOLEAN, UUID),
  public.set_eve_notification_recipient(UUID, BOOLEAN, BOOLEAN, UUID)
  TO authenticated;

COMMENT ON FUNCTION public.set_eve_notification_channel(TEXT, BOOLEAN, BOOLEAN, TEXT, BOOLEAN, UUID) IS
  'Eve human command (eve.manage, platform operator with two factors): '
  'changes one notification channel of the request''s organization and '
  'audits the change (AL-2681).';
COMMENT ON FUNCTION public.set_eve_notification_recipient(UUID, BOOLEAN, BOOLEAN, UUID) IS
  'Eve human command (eve.manage, platform operator with two factors): sets '
  'whether a live administrator of the request''s organization receives its '
  'notification email, and audits the change (AL-2681).';

-- 6. The service key keeps only what a caller that remains needs.
REVOKE ALL ON TABLE
  public.eve_notification_channel_configs,
  public.eve_notification_recipient_configs,
  public.eve_run_summaries
  FROM service_role;
GRANT SELECT ON TABLE
  public.eve_notification_channel_configs,
  public.eve_notification_recipient_configs
  TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.eve_run_summaries TO service_role;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
