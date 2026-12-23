-- Rollback of 20270311045000_al2910_eve_notice_recipients.sql (AL-2910).
-- Put the previous release back first: this release's delivery worker needs the
-- key recipient_eligible, which this file takes away. Each function returns to
-- the definition in force before 20270311045000, with its owner, marks and
-- grants unchanged.
-- After it, an administrator who is no platform operator may be named as a
-- recipient again, and a stored setting that names one works again, so pause
-- the email channel of every organization until the forward file is back.
BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.eve_notification_recipient_eligible(p_tenant_id uuid, p_profile_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

COMMENT ON FUNCTION private.eve_notification_recipient_eligible(uuid, uuid) IS
  'Whether a profile is a live administrator of the organization with an email, as public.validate_eve_notification_recipient() requires. For tenant_guard''s Eve human commands only (AL-2681).';

CREATE OR REPLACE FUNCTION public.validate_eve_notification_recipient()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.tenant_id = OLD.tenant_id
     AND NEW.profile_id = OLD.profile_id
     AND NOT (NEW.enabled AND NOT OLD.enabled)
     AND NOT (OLD.opted_out AND NOT NEW.opted_out) THEN
    RETURN NEW;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.profiles AS p
      JOIN authz.memberships AS m ON m.user_id = p.user_id
     WHERE p.id = NEW.profile_id
       AND p.email ~ '[^[:space:]]'
       AND m.tenant_id = NEW.tenant_id
       AND m.role = 'staff'::authz.membership_role
       AND m.is_tenant_admin
       AND m.is_active
       AND m.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'eve_notification_platform_owner_required';
  END IF;
  RETURN NEW;
END;
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.read_eve_notification_worker_context(p_tenant_id uuid, p_notification_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_channel TEXT;
  v_config JSONB;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  SELECT r.channel INTO v_channel
    FROM public.eve_notification_records AS r
   WHERE r.id = p_notification_id;

  IF v_channel IS NULL THEN
    RAISE EXCEPTION 'read_eve_notification_worker_context: notification not found'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_catalog.to_jsonb(c) INTO v_config
    FROM public.eve_notification_channel_configs AS c
   WHERE c.channel = v_channel;

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'notification_id', p_notification_id,
    'governance', private.eve_governance_snapshot(),
    'channel', v_channel,
    'channel_config', v_config
  );
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
