-- Register the membership/invitation.requested consumer before opening this command.
-- Down: rollback_20270127010000_wp3c_invitation_dispatch_activate.sql.
-- Only routine and schema ACLs/catalogs change at deploy. The runtime locks the tenant,
-- then the issuer's assignment; the existing producer writes the invitation and its dispatch atomically.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.member_invitation_sender_ready(p_tenant uuid)
RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
  SELECT coalesce(p_tenant = nullif(pg_catalog.current_setting('app.current_tenant_id', true),'')::uuid, false)
    AND EXISTS(SELECT 1 FROM public.tenant_email_settings s
    WHERE s.tenant_id=p_tenant AND s.is_connected AND s.domain_authenticated
      AND nullif(btrim(s.resend_api_key_encrypted),'') IS NOT NULL
      AND nullif(btrim(s.default_from_email),'') IS NOT NULL)
$$;

CREATE OR REPLACE FUNCTION private.member_invitation_handoff_allowed(p_tenant uuid,p_email text)
RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
  WITH scope AS (SELECT p_tenant AS tenant, public.normalize_email(p_email) AS email,
    public.mail_suppression_key(p_email) AS suppression,public.login_ids_at_address(p_email) AS logins)
  SELECT coalesce(p_tenant = nullif(pg_catalog.current_setting('app.current_tenant_id', true),'')::uuid, false)
    AND s.email IS NOT NULL AND s.suppression IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.email_suppressions e WHERE e.tenant_id=s.tenant AND e.email=s.suppression
      HAVING count(*)>50 OR bool_or(e.suppression_type IN ('bounce','spam','manual')))
    AND NOT EXISTS (
      SELECT a.party_id FROM public.account_links a
      JOIN public.donors d ON d.party_id=a.party_id AND d.tenant_id=a.tenant_id
      WHERE a.tenant_id=s.tenant AND a.user_id=ANY(s.logins)
      GROUP BY a.party_id HAVING count(DISTINCT d.id)>1)
    AND NOT EXISTS (SELECT 1 FROM public.donors d WHERE d.tenant_id=s.tenant AND d.do_not_contact AND
      (d.email_normalized=s.email OR d.profile_id=ANY(s.logins) OR EXISTS (
        SELECT 1 FROM public.account_links a WHERE a.tenant_id=s.tenant AND a.party_id=d.party_id AND a.user_id=ANY(s.logins))))
    AND NOT EXISTS (SELECT 1 FROM public.membership_invitations i WHERE i.tenant_id=s.tenant AND i.email_normalized=s.email AND i.delivery_mode='email'
      AND ((i.status='issued' AND i.expires_at>statement_timestamp()) OR EXISTS (
        SELECT 1 FROM public.email_send_logs l WHERE l.tenant_id=s.tenant AND l.source_id=i.id AND l.purpose='auth_invitation'
          AND l.status IN ('pending','submitting','unknown'))))
  FROM scope s
$$;

CREATE OR REPLACE FUNCTION private.check_member_invitation_accept_host()
RETURNS trigger LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM 1 FROM private.core_surface_hosts h WHERE h.surface=NEW.role::text AND h.host=NEW.issuance_host FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation is invalid or no longer available' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END;
$$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE FUNCTION tenant_guard.create_member_invitation(
  p_tenant_id uuid, p_email text, p_role text, p_staff_role text,
  p_is_tenant_admin boolean, p_reason text, p_issuance_key uuid
) RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  actor tenant_guard.command_context;
  delivery text;
  answer jsonb;
  invitation public.membership_invitations%ROWTYPE;
BEGIN
  actor := tenant_guard.begin_human_command(p_tenant_id,'people.manage_members');
  PERFORM private.require_fresh_staff_proof(actor.tenant_id,actor.actor_id);
  IF private.lock_tenant(actor.tenant_id) IS DISTINCT FROM 'active' THEN
    RAISE insufficient_privilege;
  END IF;
  SELECT i.delivery_mode INTO delivery FROM public.membership_invitations i
    WHERE i.tenant_id=actor.tenant_id AND i.issuance_key=p_issuance_key;
  IF NOT FOUND THEN
    delivery := CASE WHEN private.member_invitation_sender_ready(actor.tenant_id) THEN 'email' ELSE 'member_handoff' END;
  END IF;
  answer := tenant_guard.prepare_member_invitation(p_tenant_id,p_email,p_role,p_staff_role,
    p_is_tenant_admin,p_reason,p_issuance_key,delivery);
  SELECT i.* INTO STRICT invitation FROM public.membership_invitations i
    WHERE i.tenant_id=actor.tenant_id AND i.id=(answer->>'invitation_id')::uuid;
  RETURN answer || jsonb_build_object('expires_at',invitation.expires_at,'role',invitation.role,
    'staff_role',invitation.staff_role,'is_tenant_admin',invitation.is_tenant_admin);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.create_member_invitation(uuid,text,text,text,boolean,text,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.create_member_invitation(uuid,text,text,text,boolean,text,uuid) TO authenticated;
CREATE FUNCTION tenant_guard.read_member_invitation_dispatch(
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
REVOKE ALL ON FUNCTION tenant_guard.read_member_invitation_dispatch(uuid,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_member_invitation_dispatch(uuid,uuid,uuid) TO service_role;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.create_member_invitation(
  p_tenant_id uuid, p_email text, p_role text, p_staff_role text,
  p_is_tenant_admin boolean, p_reason text, p_issuance_key uuid
) RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
  SELECT tenant_guard.create_member_invitation(p_tenant_id,p_email,p_role,p_staff_role,p_is_tenant_admin,p_reason,p_issuance_key);
$$;
REVOKE ALL ON FUNCTION public.create_member_invitation(uuid,text,text,text,boolean,text,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.create_member_invitation(uuid,text,text,text,boolean,text,uuid) TO authenticated;

CREATE FUNCTION public.read_member_invitation_dispatch(
  p_expected_tenant_id uuid, p_dispatch_id uuid, p_invitation_id uuid
) RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant FROM public.workflow_dispatch_requests AS r
    WHERE r.tenant_id = p_expected_tenant_id AND r.id = p_dispatch_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN tenant_guard.read_member_invitation_dispatch(v_tenant,p_dispatch_id,p_invitation_id);
END;
$$;
REVOKE ALL ON FUNCTION public.read_member_invitation_dispatch(uuid,uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.read_member_invitation_dispatch(uuid,uuid,uuid) TO service_role;

DROP FUNCTION public.tenant_membership_invitations(uuid);
CREATE FUNCTION public.tenant_membership_invitations(p_tenant_id UUID)
RETURNS TABLE (
  id UUID,
  tenant_id UUID,
  email TEXT,
  role TEXT,
  staff_role TEXT,
  is_tenant_admin BOOLEAN,
  purpose TEXT,
  delivery_mode TEXT,
  status TEXT,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ,
  mail_delivery TEXT
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_assignment UUID;
BEGIN
  v_assignment := authz.caller_assignment(p_tenant_id, 'staff');
  IF v_assignment IS NULL
     OR NOT ('people.manage_members' = ANY (authz.assignment_capabilities(v_assignment))) THEN
    RAISE EXCEPTION 'Forbidden: listing invitations requires people.manage_members in this tenant.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
    SELECT
      i.id,
      i.tenant_id,
      i.email,
      i.role::TEXT,
      i.staff_role::TEXT,
      i.is_tenant_admin,
      i.purpose,
      i.delivery_mode,
      i.status,
      i.expires_at,
      i.created_at,
      CASE
        WHEN r.id IS NULL THEN NULL
        WHEN l.status IN ('sent','delivered') THEN 'sent'
        WHEN l.status = 'bounced' OR (l.status = 'suppressed' AND l.consent->>'suppression_type' = 'bounce') THEN 'bounced'
        WHEN l.status = 'complained' OR (l.status = 'suppressed' AND l.consent->>'suppression_type' = 'spam') THEN 'spam'
        WHEN l.status = 'suppressed' AND l.error_code = 'do_not_contact' THEN 'do_not_contact'
        WHEN l.status = 'suppressed' THEN 'suppressed'
        WHEN l.status IN ('unknown','submitting') THEN 'uncertain'
        WHEN l.status = 'not_sent' AND l.error_code = 'sender_missing' THEN 'sender_unready'
        WHEN l.status IN ('failed','not_sent') THEN 'not_sent'
        WHEN r.last_error_code = 'invitation_sender_unready' THEN 'sender_unready'
        WHEN r.last_error_code = 'invitation_reissue_required' OR r.status = 'dead_letter' THEN 'not_sent'
        ELSE 'waiting'
      END
    FROM public.membership_invitations AS i
    LEFT JOIN public.workflow_dispatch_requests AS r
      ON r.id = i.dispatch_id AND r.tenant_id = i.tenant_id AND r.subject_id = i.id::text
      AND r.product_area = 'identity' AND r.subject_type = 'membership_invitation'
      AND r.workflow_name = 'membership/invitation.requested'
      AND i.status = 'issued' AND i.purpose = 'member_invite' AND i.delivery_mode = 'email'
    LEFT JOIN public.email_send_logs AS l
      ON l.tenant_id = r.tenant_id AND l.source_kind = 'auth_request' AND l.source_id = i.id
      AND l.purpose = 'auth_invitation'
      AND l.idempotency_key = 'auth/' || r.tenant_id::text || '/' || r.id::text || '/auth_invitation'
    WHERE i.tenant_id = p_tenant_id
    ORDER BY i.created_at DESC, i.id;
END;
$$;

COMMENT ON FUNCTION public.tenant_membership_invitations(UUID) IS
  'Non-secret listing of membership invitations for a tenant, callable only by '
  'a live staff assignment holding people.manage_members in an active tenant '
  '(AL-2676 WP3c, R6). Never exposes selector or verifier_digest.';

ALTER FUNCTION public.tenant_membership_invitations(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.tenant_membership_invitations(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.tenant_membership_invitations(UUID) TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
