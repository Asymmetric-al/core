-- AL-3339: distinguish an outstanding invitation from an inactive one after a refused mint.
-- EXPAND-EXCEPTION: revoke only the temporary CREATE grant used to replace the guard-owned reader. issue=AL-3339
-- Down: rollback_20270311090000_al3339_invitation_mint_refusal.sql.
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
    'status', dispatch.status, 'dispatch_attempts', dispatch.dispatch_attempts,
    'last_error_code', dispatch.last_error_code, 'inviter_user_id', dispatch.invited_by,
    'live_unminted', dispatch.live_unminted,
    'host_remapped', coalesce(
      tenant_status = 'active'
      AND dispatch.live_unminted
      AND dispatch.issuance_host IS DISTINCT FROM private.protected_link_host(p_tenant_id, 0, dispatch.role::text),
      false
    )
  ) INTO work
  FROM (
    SELECT r.status, r.dispatch_attempts, r.last_error_code,
           i.invited_by, i.issuance_host, i.role,
           coalesce(
             tenant_status IN ('active', 'suspended')
             AND i.status = 'issued'
             AND i.invited_by IS NOT NULL
             AND i.expires_at > pg_catalog.clock_timestamp()
             AND i.minted_at IS NULL
             AND i.recipient_digest = pg_catalog.sha256(pg_catalog.convert_to(i.email_normalized, 'UTF8')),
             false
           ) AS live_unminted
      FROM public.workflow_dispatch_requests AS r
      JOIN public.membership_invitations AS i
        ON i.tenant_id = r.tenant_id AND i.dispatch_id = r.id AND i.id = p_invitation_id
     WHERE r.tenant_id = p_tenant_id AND r.id = p_dispatch_id
       AND r.product_area = 'identity' AND r.workflow_name = 'membership/invitation.requested'
       AND r.subject_type = 'membership_invitation' AND r.subject_id = i.id::text
       AND i.purpose = 'member_invite' AND i.delivery_mode = 'email'
  ) AS dispatch;
  RETURN work;
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
COMMIT;
