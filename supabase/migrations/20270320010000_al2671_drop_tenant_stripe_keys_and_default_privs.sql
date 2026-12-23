-- CONTRACT-MIGRATION: after-release=13 issue=AL-2671 Drops public.tenants.stripe_secret_key, stripe_publishable_key and stripe_webhook_secret, which release 13 neither reads nor writes: the per-organization Stripe client that read them is gone. The final REVOKE removes only this transaction's temporary CREATE grant on the tenant_guard schema.
-- AL-2671 / FR-47 and FR-45: an organization stores no Stripe key, a new
-- function runs for nobody until a grant names them, and a staff download of a
-- receipt PDF has an audit action.
--
-- 1. The three columns are dropped, without CASCADE. Payments run on the
--    platform's connected accounts (ADR 0234), so nothing reads or writes them,
--    and a key column with no reader is only a place for a secret to end up.
--    The file first takes public.tenants exclusively and refuses (55000) while
--    any organization holds a value, an empty string included, so it never
--    discards a key: move the value out and clear it, then release again.
-- 2. Postgres lets PUBLIC, and with it anon and authenticated, execute every
--    new function. A default of one schema can only add to that, never take it
--    away, so 20261024150000's ALTER DEFAULT PRIVILEGES IN SCHEMA tenant_guard
--    REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC changed nothing. The two roles
--    that own the chain's functions, postgres and tenant_guard, now each have
--    the default for every schema. No existing function changes: each already
--    names its grantees. tenant_guard sets its own, because a hosted postgres
--    may switch to that role but does not inherit it, and Postgres refuses it
--    ALTER DEFAULT PRIVILEGES FOR ROLE tenant_guard.
-- 3. tenant_guard.record_export_audit accepts the action
--    receipt_file_downloaded, under admin.gifts.manage, the capability of the
--    download route. It is replaced from its definition in force with that one
--    line added; signature, marks, owner, grants and every other line stay.
--
-- Locks: ACCESS EXCLUSIVE on public.tenants for a count over one row per
-- organization and a catalog change. lock_timeout = '5s' stops rather than
-- queue behind traffic.
--
-- Recovery. Nothing here is written to run twice: a run lost between its
-- COMMIT and its ledger row stops on the next run at its first DO block
-- (column "stripe_secret_key" does not exist, 42703). This file has committed
-- when this read-only check is true: SELECT NOT EXISTS (SELECT 1 FROM
-- pg_catalog.pg_attribute WHERE attrelid = 'public.tenants'::regclass AND
-- attname IN ('stripe_secret_key', 'stripe_publishable_key',
-- 'stripe_webhook_secret')) AND (SELECT count(*) = 2 FROM
-- pg_catalog.pg_default_acl WHERE defaclnamespace = 0 AND defaclobjtype = 'f'
-- AND defaclrole IN ('postgres'::regrole, 'tenant_guard'::regrole)).
-- Then follow the steps of docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing", with this check and this file's
-- version, 20270320010000, in place of the section's own.
--
-- Down: rollback_20270320010000_al2671_drop_tenant_stripe_keys_and_default_privs.sql.
-- Revert the application first: the staff receipt download answers 500 while
-- the database refuses its audit action.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.tenants IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  v_holders BIGINT;
BEGIN
  SELECT pg_catalog.count(*)
    INTO v_holders
    FROM public.tenants AS t
   WHERE t.stripe_secret_key IS NOT NULL
      OR t.stripe_publishable_key IS NOT NULL
      OR t.stripe_webhook_secret IS NOT NULL;

  IF v_holders > 0 THEN
    RAISE EXCEPTION '% organization(s) still hold a Stripe key in public.tenants; nothing was dropped.', v_holders
      USING ERRCODE = '55000';
  END IF;
END
$$;

ALTER TABLE public.tenants
  DROP COLUMN stripe_secret_key,
  DROP COLUMN stripe_publishable_key,
  DROP COLUMN stripe_webhook_secret;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

CREATE OR REPLACE FUNCTION tenant_guard.record_export_audit(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_action text, p_resource_type text, p_resource_id text, p_details jsonb, p_ip_address text, p_user_agent text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    WHEN 'receipt_file_downloaded' THEN 'admin.gifts.manage'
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
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
