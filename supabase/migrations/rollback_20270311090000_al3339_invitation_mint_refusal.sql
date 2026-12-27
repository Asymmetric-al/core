-- Roll the worker back first. Restore the service reader from 20270127010000.
BEGIN;
SET LOCAL lock_timeout = '5s';
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.read_member_invitation_dispatch(
  p_tenant_id uuid, p_dispatch_id uuid, p_invitation_id uuid
) RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  work jsonb;
  tenant_status text;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  tenant_status := private.share_lock_tenant(p_tenant_id);
  SELECT pg_catalog.jsonb_build_object(
    'status', r.status, 'dispatch_attempts', r.dispatch_attempts,
    'last_error_code', r.last_error_code, 'inviter_user_id', i.invited_by,
    'host_remapped', coalesce(
      tenant_status = 'active'
      AND i.status = 'issued'
      AND i.invited_by IS NOT NULL
      AND i.expires_at > pg_catalog.clock_timestamp()
      AND i.minted_at IS NULL
      AND i.recipient_digest = pg_catalog.sha256(pg_catalog.convert_to(i.email_normalized, 'UTF8'))
      AND i.issuance_host IS DISTINCT FROM private.protected_link_host(p_tenant_id, 0, i.role::text),
      false
    )
  ) INTO work
    FROM public.workflow_dispatch_requests AS r
    JOIN public.membership_invitations AS i
      ON i.tenant_id = r.tenant_id AND i.dispatch_id = r.id AND i.id = p_invitation_id
   WHERE r.tenant_id = p_tenant_id AND r.id = p_dispatch_id
     AND r.product_area = 'identity' AND r.workflow_name = 'membership/invitation.requested'
     AND r.subject_type = 'membership_invitation' AND r.subject_id = i.id::text
     AND i.purpose = 'member_invite' AND i.delivery_mode = 'email';
  RETURN work;
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
COMMIT;
