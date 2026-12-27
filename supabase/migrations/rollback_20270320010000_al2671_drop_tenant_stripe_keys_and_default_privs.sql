-- Rollback of 20270320010000_al2671_drop_tenant_stripe_keys_and_default_privs.sql.
-- Revert the application first: the staff receipt download answers 500 while
-- the database refuses its audit action, receipt_file_downloaded.
-- The three Stripe key columns return to public.tenants as they were, nullable
-- text with no grant of their own, and empty: the forward file dropped them
-- only while they held nothing. They come back after the table's other columns,
-- because Postgres cannot put a column back in its old place. A new function
-- of postgres or tenant_guard is again executable by PUBLIC until revoked, and
-- tenant_guard.record_export_audit returns to the definition in force before,
-- with its owner and grants unchanged. Audit rows already written stay.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.tenants
  ADD COLUMN stripe_secret_key TEXT,
  ADD COLUMN stripe_publishable_key TEXT,
  ADD COLUMN stripe_webhook_secret TEXT;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres GRANT EXECUTE ON FUNCTIONS TO PUBLIC;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO PUBLIC;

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
