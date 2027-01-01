-- Down for 20270357366822_al1806_receiving_connection.sql (AL-1806). Restore the application release
-- from before AL-1806 first: the one with AL-1806 asks mail_receiving_key_known whenever somebody
-- connects Resend or sends a test. Then run this as the migrating role, after the down files of the
-- later AL-1806 migrations.
--
-- It refuses once an organization has moved to its own address: without these tables the shared path
-- would take that organization's mail again by the domain of a recipient. Roll forward instead.
--
-- Before that it removes the receiving keys, signing secrets and findings of setups that never took
-- mail. Those keys still exist at Resend. An administrator deletes them there.
--
-- Locks, until COMMIT: ACCESS EXCLUSIVE on public.tenants, because the dropped tables point to it, and
-- then on public.tenant_email_settings. Every request that reads an organization waits that long: run
-- it in a quiet period. Each wait ends after five seconds (55P03). A request that already holds one of
-- the two can also make it a deadlock (40P01). Both change nothing: run the file again.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.tenants, public.tenant_email_settings IN ACCESS EXCLUSIVE MODE;

DO $moved$
BEGIN
  IF EXISTS (SELECT 1 FROM private.tenant_resend_moved_domains) THEN
    RAISE EXCEPTION 'An organization has moved to its own address for arriving mail. Roll forward instead.'
      USING ERRCODE = '55000';
  END IF;
END $moved$;

DROP FUNCTION
  public.disconnect_tenant_email_after_review(uuid, jsonb),
  public.mail_receiving_status(uuid, uuid, text), public.mail_receiving_key_known(uuid, uuid, text, text),
  public.mail_receiving_save_key(uuid, uuid, text, integer, jsonb),
  public.mail_receiving_check_context(uuid, uuid, text),
  public.mail_receiving_record_check(uuid, uuid, text, integer, jsonb),
  public.mail_receiving_domain_context(uuid, uuid, text),
  public.mail_receiving_record_domain(uuid, uuid, text, jsonb),
  public.mail_receiving_change(uuid, uuid, text, integer, text, text, jsonb),
  public.mail_receiving_sealed(uuid, integer), public.mail_receiving_reseal(uuid, uuid, text, text, text);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
-- Restore the exact single-argument session command from 20270144010000 and keep its grants.
CREATE OR REPLACE FUNCTION tenant_guard.disconnect_tenant_email_settings(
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

-- Restore the exact save of the sender from 20270144010000, which keeps its grants too.
CREATE OR REPLACE FUNCTION tenant_guard.upsert_tenant_email_settings(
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

DROP FUNCTION
  tenant_guard.disconnect_tenant_email_settings(uuid, jsonb),
  tenant_guard.mail_receiving_status(uuid, uuid, uuid, text),
  tenant_guard.mail_receiving_key_known(uuid, uuid, uuid, text),
  tenant_guard.mail_receiving_save_key(uuid, uuid, uuid, text, integer, jsonb),
  tenant_guard.mail_receiving_check_context(uuid, uuid, uuid, text),
  tenant_guard.mail_receiving_record_check(uuid, uuid, uuid, text, integer, jsonb),
  tenant_guard.mail_receiving_domain_context(uuid, uuid, uuid, text),
  tenant_guard.mail_receiving_record_domain(uuid, uuid, uuid, text, jsonb),
  tenant_guard.mail_receiving_change(uuid, uuid, uuid, text, integer, text, text, jsonb);
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION tenant_guard.require_receiving_administrator(uuid, uuid, uuid);
DROP TRIGGER end_receiving_with_connection ON public.tenant_email_settings;
DROP FUNCTION
  private.mail_receiving_reviewed(uuid, jsonb), private.mail_receiving_impact(uuid),
  private.end_receiving_with_connection(), private.note_receiving_change(uuid, uuid, text, jsonb),
  private.drop_receiving_lookups(uuid), private.end_receiving_lookup(uuid, integer, uuid),
  private.owe_receiving_lookup(uuid, integer, timestamptz),
  private.asked_in_time(timestamptz), private.last_good_receiving_check(uuid, integer),
  private.end_receiving_secrets(uuid, text, text, text, integer), private.mail_receiving_sent(uuid, text),
  private.lock_mail_receiving(uuid), private.note_moved_domains(uuid, uuid, text),
  private.mail_on_shared_path(uuid, text), private.mail_receiving_held(uuid),
  private.mail_receiving_elsewhere(uuid, text[], text[]), private.mail_domain_claims(text[]),
  private.receiving_account_in_use(uuid, integer),
  private.mail_receiving_domain_records(uuid, uuid, text), private.mail_receiving_connections(uuid),
  private.mail_receiving_domains(uuid, integer), private.mail_receiving_now(uuid);
DROP TABLE
  private.tenant_resend_lookups, private.tenant_resend_moved_domains, private.tenant_resend_evidence,
  private.tenant_resend_secret_revisions, private.tenant_resend_receiving, private.tenant_resend_accounts,
  private.mail_receiving_sources;
ALTER TABLE public.tenant_email_settings DROP CONSTRAINT tenant_email_settings_tenant_id_id_key;

COMMIT;
