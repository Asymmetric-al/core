-- EXPAND-EXCEPTION: Replaces private.eve_notification_recipient_eligible, public.validate_eve_notification_recipient and tenant_guard.read_eve_notification_worker_context in place, each from its definition in force (pg_get_functiondef), keeping signature, return type, marks, owner and grants. The final REVOKE removes only this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-2910
--
-- AL-2910: an organization's administrator gets Eve's email notices only while
-- they are also on the platform operator list (ADR-0241;
-- openspec/contracts/eve-email-discord-notifications.md). An interim step: the
-- change add-eve-email-discord-notifications, task 2.1b, later moves the
-- recipient setting out of the organization's tables.
--
-- 1. private.eve_notification_recipient_eligible(uuid, uuid) also asks
--    private.is_platform_operator, the one test of the list. The settings
--    command (tenant_guard.set_eve_notification_recipient, not changed)
--    already asks it.
-- 2. The trigger function public.validate_eve_notification_recipient() asks
--    that function in place of its own copy of the condition, so a direct
--    write of a setting is judged by the same rule. A stored setting can
--    still be switched off for anyone.
-- 3. tenant_guard.read_eve_notification_worker_context answers one more key,
--    recipient_eligible: NULL for Discord, and for email whether item 1 holds
--    for the record's recipient at that moment and their setting is on and not
--    opted out. The delivery worker cancels a notice it answers false for, a
--    notice already queued included.
--
-- No row is rewritten: a stored setting that names a person item 1 refuses
-- stays stored. A notice may still be queued for it; the release that carries
-- this file cancels that notice and sends nothing.
--
-- Expand-only. It replaces three functions from their live definitions
-- (pg_get_functiondef) with the same signature, return type, marks, owner and
-- grants; tenant_guard's own is replaced as tenant_guard, which holds CREATE
-- on its schema only for that. The running release ignores the new key.
--
-- Recovery. The file runs again unchanged: every statement is CREATE OR
-- REPLACE, COMMENT, or a GRANT, REVOKE or role change of its own, and none
-- changes a row. If it committed and only the ledger row 20270312004000 is
-- missing, this read-only check answers true:
-- Check begins
-- SELECT bool_and(strpos(p.prosrc, w.word) > 0)
--   FROM (VALUES
--     ('private.eve_notification_recipient_eligible(uuid,uuid)', 'is_platform_operator'),
--     ('public.validate_eve_notification_recipient()', 'eve_notification_recipient_eligible'),
--     ('tenant_guard.read_eve_notification_worker_context(uuid,uuid)', 'recipient_eligible')
--   ) AS w (sig, word)
--   JOIN pg_catalog.pg_proc AS p ON p.oid = w.sig::regprocedure;
-- Check ends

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
       AND private.is_platform_operator(p.user_id)
  );
$function$;

COMMENT ON FUNCTION private.eve_notification_recipient_eligible(uuid, uuid) IS
  'Whether a profile may get Eve''s email notices of an organization: on the platform operator list, a live administrator there, with an email. For public.validate_eve_notification_recipient(), tenant_guard''s Eve human commands and the notification worker''s read (AL-2681, AL-2910).';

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

  IF NOT private.eve_notification_recipient_eligible(NEW.tenant_id, NEW.profile_id) THEN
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
  v_recipient_profile_id UUID;
  v_recipient_eligible BOOLEAN;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  SELECT r.channel, r.recipient_profile_id
    INTO v_channel, v_recipient_profile_id
    FROM public.eve_notification_records AS r
   WHERE r.id = p_notification_id;

  IF v_channel IS NULL THEN
    RAISE EXCEPTION 'read_eve_notification_worker_context: notification not found'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_catalog.to_jsonb(c) INTO v_config
    FROM public.eve_notification_channel_configs AS c
   WHERE c.channel = v_channel;

  IF v_channel = 'email' THEN
    v_recipient_eligible := EXISTS (
      SELECT 1
        FROM public.eve_notification_recipient_configs AS rc
       WHERE rc.profile_id = v_recipient_profile_id
         AND rc.enabled
         AND NOT rc.opted_out
    ) AND private.eve_notification_recipient_eligible(
      tenant_guard.current_tenant_id(), v_recipient_profile_id
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'notification_id', p_notification_id,
    'governance', private.eve_governance_snapshot(),
    'channel', v_channel,
    'channel_config', v_config,
    'recipient_eligible', v_recipient_eligible
  );
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
